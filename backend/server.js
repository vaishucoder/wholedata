'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');
const crypto = require('node:crypto');

const {
  db, UPLOAD_DIR, initDb, verifyPassword, hashPassword,
  getSettings, getSetting, setSetting, saveSettings, nextStudentId, nowIso
} = require('./src/db.js');
const {
  buildBundle, computeHomepage, settingsObject, toIso, parseArray, bool, int, slugify
} = require('./src/bundle.js');
const { parseCsv, toCsv } = require('./src/csv.js');
const { buildXlsx } = require('./src/xlsx.js');

initDb();

const PORT = Number(process.env.PORT || 5000);
const PUBLIC_SITE_URL = process.env.PUBLIC_SITE_URL || 'http://localhost:8000';
const MAX_BODY = 16 * 1024 * 1024;
const sessions = new Map();

/* =====================================================================
   helpers
   ===================================================================== */

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Webhook-Token',
    ...extraHeaders
  });
  res.end(payload);
}

function sendCsv(res, filename, rows) {
  const body = '\uFEFF' + toCsv(rows);
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function sendXlsx(res, filename, sheets) {
  const buf = buildXlsx(sheets);
  res.writeHead(200, {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(buf);
}

function safeFilename(name) {
  return String(name || 'x').replace(/[^a-z0-9._-]+/gi, '-').replace(/-+/g, '-');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Upload too large. Keep files under 5 MB.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function requireAdmin(req, res) {
  const header = req.headers.authorization || '';
  let token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token && req.url.startsWith('/api/admin/export/')) {
    token = new URL(req.url, 'http://localhost').searchParams.get('token') || '';
  }
  if (!token) {
    sendJson(res, 401, { error: 'Unauthorized: admin token required.' });
    return false;
  }
  if (sessions.has(token)) return true;
  const row = db.prepare('SELECT token FROM admin_sessions WHERE token = ?').get(token);
  if (row) {
    sessions.set(token, { loginTime: Date.now() });
    return true;
  }
  sendJson(res, 403, { error: 'Session expired. Please log in again.' });
  return false;
}

function cleanString(value, max = 5000) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function arr(value) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === '') return [];
  if (typeof value === 'object') return Object.values(value);
  return String(value).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

function strArr(value) {
  return arr(value).map(v => (typeof v === 'string' ? v : v && (v.label || v.title || v.name || ''))).map(v => cleanString(v)).filter(Boolean);
}

function jsonArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); if (Array.isArray(parsed)) return parsed; } catch { /* ignore */ }
  }
  return [];
}

function uniqueSlug(base, table, id) {
  let root = slugify(base);
  let candidate = root;
  let n = 2;
  const stmt = db.prepare(`SELECT id FROM ${table} WHERE slug = ?`);
  while (true) {
    const found = stmt.get(candidate);
    if (!found || (id && Number(found.id) === Number(id))) return candidate;
    candidate = `${root}-${n}`;
    n += 1;
  }
}

function isoOrNull(value) {
  return value ? toIso(value) : null;
}

function dayLabelFor(dateStr) {
  const start = getSetting('start_date', '');
  if (!start || !dateStr) return 'Day 1';
  const startDate = new Date(String(start).slice(0, 10) + 'T00:00:00Z');
  const thisDate = new Date(String(dateStr).slice(0, 10) + 'T00:00:00Z');
  if (isNaN(startDate) || isNaN(thisDate)) return 'Day 1';
  return `Day ${Math.floor((thisDate - startDate) / 864e5) + 1}`;
}

function istStamp(dateStr, timeStr) {
  if (!dateStr || !timeStr) return null;
  const d = String(dateStr).slice(0, 10);
  const t = String(timeStr).slice(0, 5);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{2}:\d{2}$/.test(t)) return null;
  return `${d}T${t}:00+05:30`;
}

function displayTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (isNaN(date)) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).format(date);
}

function autoStatus(startsAt, endsAt) {
  const now = Date.now();
  if (endsAt && Date.parse(endsAt) <= now) return 'completed';
  if (startsAt && Date.parse(startsAt) <= now) return 'ongoing';
  return 'upcoming';
}

/* =====================================================================
   Google Form response import
   ===================================================================== */

function normKey(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function headerMap(headers) {
  const map = {};
  headers.forEach((header, index) => {
    const key = normKey(header);
    if (!key) return;
    const isType = key.includes('type') && (key.includes('student') || key.includes('university') || key.includes('participant') || key.includes('college'));
    if (map.email === undefined && (key.includes('email') || key.includes('e mail'))) map.email = index;
    else if (!isType && map.proof === undefined && (key.includes('screenshot') || key.includes('proof') || key.includes('receipt') || (key.includes('drive') && key.includes('link')) || key.includes('payment photo'))) map.proof = index;
    else if (map.ref === undefined && (key.includes('transaction') || key.includes('txn') || key.includes('utr') || key.includes('reference') || key.includes('payment id') || key.includes('payment ref'))) map.ref = index;
    else if (isType && map.type === undefined) map.type = index;
    else if (map.college === undefined && !isType && (key.includes('college') || key.includes('university') || key.includes('institute'))) map.college = index;
    else if (map.name === undefined && key.includes('name')) map.name = index;
    else if (map.phone === undefined && (key.includes('phone') || key.includes('mobile') || key.includes('whatsapp') || key.includes('contact'))) map.phone = index;
    else if (map.roll === undefined && (key.includes('roll') || key.includes('enrol') || key.includes('student id'))) map.roll = index;
    else if (map.status === undefined && (key === 'status' || key.includes('verification status'))) map.status = index;
    else if (map.timestamp === undefined && key.includes('timestamp')) map.timestamp = index;
    else if (map.amount === undefined && (key.includes('amount') || key.includes('fee'))) map.amount = index;
  });
  return map;
}

function recordFromValues(get) {
  return {
    email: cleanString(get('email')),
    name: cleanString(get('name')),
    phone: cleanString(get('phone')),
    type: cleanString(get('type')),
    college: cleanString(get('college')),
    ref: cleanString(get('ref')),
    proof: cleanString(get('proof')),
    roll: cleanString(get('roll')),
    status: cleanString(get('status')),
    amount: cleanString(get('amount'))
  };
}

function recordsFromCsv(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length < 2) return [];
  const headers = rows[0];
  const map = headerMap(headers);
  if (map.email === undefined) {
    throw new HttpError(400, 'Could not find an email column in this CSV. Export the Google Form responses as CSV, then try again.');
  }
  return rows.slice(1).map(row => recordFromValues(key => {
    const i = map[key];
    return i === undefined ? '' : row[i];
  })).filter(r => r.email || r.name);
}

function recordsFromWebhook(body) {
  const data = body && body.data && typeof body.data === 'object' ? body.data : body;
  if (!data || typeof data !== 'object') throw new HttpError(400, 'Expected a JSON object.');
  const headers = Object.keys(data);
  const map = headerMap(headers);
  if (map.email === undefined) {
    const simple = ['email', 'name', 'phone', 'type', 'college', 'ref', 'proof'];
    if (!simple.some(k => data[k] !== undefined)) {
      throw new HttpError(400, 'No recognisable form fields in the payload.');
    }
    return [recordFromValues(k => data[k])];
  }
  return [recordFromValues(k => {
    const i = map[k];
    return i === undefined ? data[k] : data[headers[i]];
  })];
}

function inferUniversityType(record) {
  const explicit = String(record.type || '').toLowerCase();
  if (explicit.includes('internal') || explicit.includes('our university') || explicit.includes('same university') || explicit.includes('own')) return 'internal';
  if (explicit.includes('external') || explicit.includes('other')) return 'external';
  const home = String(getSetting('college_name', '')).trim().toLowerCase();
  const school = String(record.college || '').trim().toLowerCase();
  if (home && school && school === home) return 'internal';
  return 'external';
}

function findRegistrationByEmail(email) {
  return db.prepare('SELECT * FROM registrations WHERE lower(email) = lower(?)').get(email);
}

function importFormRecords(records, { verify = false, source = 'google-form' } = {}) {
  const summary = { imported: 0, updated: 0, skipped: 0, errors: [] };
  const insert = db.prepare(`
    INSERT INTO registrations (
      student_id, full_name, email, phone, university_type, university_name,
      payment_ref, payment_proof_url, payment_status, source, notes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const update = db.prepare(`
    UPDATE registrations SET
      full_name = ?, phone = ?, university_type = ?, university_name = ?,
      payment_ref = ?, payment_proof_url = ?, payment_status = ?, source = ?, notes = ?, updated_at = ?
    WHERE id = ?
  `);

  for (const record of records) {
    const email = cleanString(record.email, 200).toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      summary.skipped += 1;
      summary.errors.push(`Skipped a row without a valid email${record.name ? ` (${record.name})` : ''}.`);
      continue;
    }
    const statusText = String(record.status || '').toLowerCase();
    const paymentStatus = verify || statusText.includes('verif') || statusText.includes('paid')
      ? 'verified'
      : 'pending';
    const notes = record.roll ? `Roll/Student ID: ${record.roll}` : '';
    const existing = findRegistrationByEmail(email);

    if (existing) {
      update.run(
        record.name || existing.full_name,
        record.phone || existing.phone || '',
        inferUniversityType(record),
        record.college || existing.university_name || '',
        record.ref || existing.payment_ref || '',
        record.proof || existing.payment_proof_url || '',
        existing.payment_status === 'verified' ? 'verified' : paymentStatus,
        source,
        [existing.notes, notes].filter(Boolean).join(' | '),
        nowIso(),
        existing.id
      );
      summary.updated += 1;
    } else {
      insert.run(
        nextStudentId(),
        record.name || 'Student',
        email,
        record.phone || '',
        inferUniversityType(record),
        record.college || '',
        record.ref || '',
        record.proof || '',
        paymentStatus,
        source,
        notes,
        nowIso()
      );
      summary.imported += 1;
    }
  }
  return summary;
}

/* =====================================================================
   read models for admin tables and exports
   ===================================================================== */

function registrationsWithEvents() {
  const regs = db.prepare('SELECT * FROM registrations ORDER BY id DESC').all();
  const links = db.prepare('SELECT * FROM student_events ORDER BY id ASC').all();
  const map = new Map();
  for (const link of links) {
    if (!map.has(link.student_id)) map.set(link.student_id, []);
    map.get(link.student_id).push({ id: link.event_id, title: link.event_title });
  }
  return regs.map(r => ({
    ...r,
    selected_events: map.get(r.student_id) || []
  }));
}

function participationData() {
  const events = db.prepare('SELECT id, title, category, starts_at, venue FROM events ORDER BY title ASC').all();
  const links = db.prepare(`
    SELECT se.event_id, se.student_id, r.full_name, r.email, r.phone,
           r.university_type, r.university_name, r.payment_ref, r.payment_status
    FROM student_events se
    LEFT JOIN registrations r ON r.student_id = se.student_id
    ORDER BY r.full_name ASC
  `).all();
  return events.map(e => ({
    ...e,
    participants: links.filter(l => Number(l.event_id) === Number(e.id))
  }));
}

function stallRegistrationData() {
  return db.prepare(`
    SELECT sr.*, s.name AS stall_name, s.stall_number
    FROM stall_registrations sr
    LEFT JOIN stalls s ON s.id = sr.stall_id
    ORDER BY sr.id DESC
  `).all();
}

function registrationSheetRows() {
  const regs = registrationsWithEvents();
  return [
    ['Pass ID', 'Full Name', 'Email', 'Phone', 'University Type', 'University / College', 'Payment Ref', 'Payment Status', 'Payment Proof', 'Events Count', 'Selected Events', 'Source', 'Registered At'],
    ...regs.map(r => [
      r.student_id, r.full_name, r.email, r.phone || '', r.university_type,
      r.university_name || '', r.payment_ref || '', r.payment_status,
      r.payment_proof_url || '', r.selected_events.length,
      r.selected_events.map(e => e.title).join(' | '), r.source || '', r.created_at
    ])
  ];
}

function participationSheetRows() {
  const rows = [['Event', 'Category', 'Venue', 'When', 'Pass ID', 'Student Name', 'Email', 'Phone', 'University Type', 'College', 'Payment Ref', 'Payment Status']];
  for (const event of participationData()) {
    if (!event.participants.length) {
      rows.push([event.title, event.category, event.venue || '', event.starts_at || '', '', 'No participants yet', '', '', '', '', '', '']);
      continue;
    }
    for (const p of event.participants) {
      rows.push([
        event.title, event.category, event.venue || '', event.starts_at || '',
        p.student_id || '', p.full_name || '', p.email || '', p.phone || '',
        p.university_type || '', p.university_name || '', p.payment_ref || '', p.payment_status || ''
      ]);
    }
  }
  return rows;
}

function eventSheet(event) {
  const participants = db.prepare(`
    SELECT se.student_id, r.full_name, r.email, r.phone, r.university_type, r.university_name, r.payment_ref, r.payment_status
    FROM student_events se
    LEFT JOIN registrations r ON r.student_id = se.student_id
    WHERE se.event_id = ?
    ORDER BY r.full_name ASC
  `).all(event.id);
  return [
    ['Event', event.title],
    ['Category', event.category],
    ['Venue', event.venue || ''],
    ['When', event.starts_at || event.when_note || 'To be announced'],
    [],
    ['Pass ID', 'Student Name', 'Email', 'Phone', 'University Type', 'College', 'Payment Ref', 'Payment Status'],
    ...participants.map(p => [
      p.student_id || '', p.full_name || '', p.email || '', p.phone || '',
      p.university_type || '', p.university_name || '', p.payment_ref || '', p.payment_status || ''
    ])
  ];
}

function stallSheetRows() {
  const stalls = db.prepare(`
    SELECT s.*, (SELECT COUNT(*) FROM stall_registrations sr WHERE sr.stall_id = s.id) AS registrations
    FROM stalls s ORDER BY s.stall_number ASC, s.id ASC
  `).all();
  return [
    ['Stall No.', 'Name', 'Category', 'Location', 'Description', 'Contact', 'Published', 'Registrations', 'Created At'],
    ...stalls.map(s => [s.stall_number, s.name, s.category, s.location || '', s.description || '', s.contact_info || '', bool(s.is_published) ? 'Yes' : 'No', s.registrations, s.created_at])
  ];
}

function stallRegistrationSheetRows() {
  const rows = [['Stall', 'Stall No.', 'Team / Business', 'Contact Person', 'Email', 'Phone', 'College', 'Description', 'Payment Ref', 'Proof', 'Status', 'Source', 'Registered At']];
  for (const r of stallRegistrationData()) {
    rows.push([
      r.stall_name || 'Unassigned', r.stall_number || '', r.team_name || '', r.full_name,
      r.email || '', r.phone || '', r.college || '', r.description || '',
      r.payment_ref || '', r.payment_proof_url || '', r.status || '', r.source || '', r.created_at
    ]);
  }
  return rows;
}

function allWorkbook() {
  const sheets = [
    { name: 'Registrations', rows: registrationSheetRows() },
    { name: 'Event Participation', rows: participationSheetRows() },
    { name: 'Stalls', rows: stallSheetRows() },
    { name: 'Stall Registrations', rows: stallRegistrationSheetRows() }
  ];
  const used = new Set(['registrations', 'event participation', 'stalls', 'stall registrations']);
  for (const event of db.prepare('SELECT * FROM events ORDER BY sort_order ASC, id ASC').all()) {
    let base = String(event.title || `Event ${event.id}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 28).trim() || `Event ${event.id}`;
    let name = base;
    let n = 2;
    while (used.has(name.toLowerCase())) { name = `${base} ${n}`; n += 1; }
    used.add(name.toLowerCase());
    sheets.push({ name, rows: eventSheet(event) });
  }
  return sheets;
}

/* =====================================================================
   registration submit
   ===================================================================== */

function submitRegistration(body) {
  const settings = getSettings();
  if (settings.registration_open !== undefined && !bool(settings.registration_open)) {
    throw new HttpError(403, 'Registration is currently closed.');
  }

  const fullName = cleanString(body.full_name, 200);
  const email = cleanString(body.email, 200).toLowerCase();
  const phone = cleanString(body.phone, 40);
  const universityType = cleanString(body.university_type, 40) === 'internal' ? 'internal' : 'external';
  const universityName = cleanString(body.university_name, 200);
  const paymentRef = cleanString(body.payment_ref, 120);
  const proof = cleanString(body.payment_proof_url, 1000);

  if (!fullName) throw new HttpError(400, 'Full name is required.');
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'A valid email is required.');
  if (!paymentRef) throw new HttpError(400, 'The Google Form transaction ID / payment reference is required. Your entry fee must be paid first.');
  if (!universityName) throw new HttpError(400, 'University / college name is required.');

  const publishedEvents = db.prepare('SELECT id, title FROM events WHERE is_published = 1').all();
  const ids = [...new Set((Array.isArray(body.selected_event_ids) ? body.selected_event_ids : []).map(v => int(v)).filter(Boolean))];
  const max = Math.min(int(settings.max_events_per_student, 5), publishedEvents.length);
  const min = Math.min(int(settings.min_events_per_student, 3), max);
  if (ids.length < min || ids.length > max) {
    throw new HttpError(400, `Choose between ${min} and ${max} events.`);
  }
  const chosen = publishedEvents.filter(e => ids.includes(Number(e.id)));
  if (chosen.length !== ids.length) throw new HttpError(400, 'One of the selected events is no longer available. Refresh and try again.');

  if (bool(settings.require_form_record)) {
    const imported = findRegistrationByEmail(email);
    if (!imported || imported.source === 'portal') {
      throw new HttpError(403, 'We have not received your Google Form response yet. Submit the form (or ask the organisers to import it), then try again.');
    }
  }

  const byRef = paymentRef
    ? db.prepare('SELECT * FROM registrations WHERE lower(payment_ref) = lower(?)').get(paymentRef)
    : null;
  let reg = findRegistrationByEmail(email);

  if (reg) {
    const enrolled = db.prepare('SELECT COUNT(*) AS c FROM student_events WHERE student_id = ?').get(reg.student_id).c;
    if (enrolled > 0) {
      throw new HttpError(409, `This email is already registered. Your pass ID is ${reg.student_id}.`);
    }
    if (reg.payment_ref && paymentRef && reg.payment_ref.toLowerCase() !== paymentRef.toLowerCase()) {
      throw new HttpError(409, 'This email is already linked to a different payment. Contact the organisers with your transaction ID.');
    }
  } else if (byRef) {
    if (byRef.email.toLowerCase() !== email) {
      throw new HttpError(409, 'This transaction ID is already linked to another registration. Contact the organisers.');
    }
    reg = byRef;
  }

  let studentId;
  if (reg) {
    studentId = reg.student_id;
    db.prepare(`
      UPDATE registrations SET
        full_name = ?, phone = ?, university_type = ?, university_name = ?,
        payment_ref = ?, payment_proof_url = ?, source = 'portal', updated_at = ?
      WHERE id = ?
    `).run(
      fullName, phone || reg.phone || '', universityType,
      universityName || reg.university_name || '',
      paymentRef || reg.payment_ref || '', proof || reg.payment_proof_url || '',
      nowIso(), reg.id
    );
  } else {
    studentId = nextStudentId();
    db.prepare(`
      INSERT INTO registrations (
        student_id, full_name, email, phone, university_type, university_name,
        payment_ref, payment_proof_url, payment_status, source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'portal', ?)
    `).run(studentId, fullName, email, phone, universityType, universityName, paymentRef, proof, nowIso());
  }

  const insertLink = db.prepare('INSERT OR IGNORE INTO student_events (student_id, event_id, event_title) VALUES (?, ?, ?)');
  for (const event of chosen) insertLink.run(studentId, event.id, event.title);

  const student = db.prepare('SELECT * FROM registrations WHERE student_id = ?').get(studentId);
  const enrolled = db.prepare('SELECT event_id AS id, event_title AS title FROM student_events WHERE student_id = ? ORDER BY id ASC').all(studentId);

  return {
    success: true,
    message: student.payment_status === 'verified'
      ? 'Registration confirmed. Your fest pass is ready.'
      : 'Pass created. Payment is awaiting verification by the organisers.',
    student: {
      student_id: student.student_id,
      full_name: student.full_name,
      email: student.email,
      phone: student.phone,
      university_type: student.university_type,
      university_name: student.university_name,
      payment_status: student.payment_status,
      enrolled_events: enrolled
    }
  };
}

/* =====================================================================
   server
   ===================================================================== */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.pdf': 'application/pdf'
};

const server = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const pathname = decodeURIComponent(parsedUrl.pathname || '/');
  const method = String(req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Webhook-Token'
    });
    return res.end();
  }

  try {
    /* ---------- uploaded images ---------- */
    if (pathname.startsWith('/uploads/') && method === 'GET') {
      const name = pathname.slice('/uploads/'.length);
      if (!/^[a-z0-9._-]+$/i.test(name)) return sendJson(res, 400, { error: 'Invalid file name.' });
      const filePath = path.join(UPLOAD_DIR, name);
      if (!filePath.startsWith(UPLOAD_DIR) || !fs.existsSync(filePath)) return sendJson(res, 404, { error: 'File not found.' });
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'public, max-age=86400'
      });
      return fs.createReadStream(filePath).pipe(res);
    }

    /* ---------- public data ---------- */
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, {
        status: 'healthy',
        service: 'daksham-fest-api',
        public_site: PUBLIC_SITE_URL,
        timestamp: new Date().toISOString()
      });
    }

    if ((pathname === '/rest/v1/rpc/site_bundle' || pathname === '/api/site_bundle' || pathname === '/api/bundle') && (method === 'GET' || method === 'POST')) {
      return sendJson(res, 200, buildBundle());
    }

    if (pathname === '/api/homepage' && method === 'GET') {
      return sendJson(res, 200, computeHomepage(buildBundle()));
    }

    if (pathname === '/api/settings' && method === 'GET') {
      const bundle = buildBundle();
      return sendJson(res, 200, bundle.settings);
    }

    if (pathname === '/api/events' && method === 'GET') {
      const bundle = buildBundle();
      let events = bundle.events;
      const category = parsedUrl.query.category;
      if (category) events = events.filter(e => e.category === String(category).toLowerCase());
      if (parsedUrl.query.featured === '1' || parsedUrl.query.featured === 'true') events = events.filter(e => e.is_featured);
      if (parsedUrl.query.search) {
        const q = String(parsedUrl.query.search).toLowerCase();
        events = events.filter(e => [e.title, e.tagline, e.venue, e.category_name].join(' ').toLowerCase().includes(q));
      }
      return sendJson(res, 200, events);
    }

    const eventDetail = pathname.match(/^\/api\/events\/([^/]+)$/);
    if (eventDetail && method === 'GET') {
      const key = eventDetail[1];
      const event = buildBundle().events.find(e => String(e.id) === key || e.slug === key);
      if (!event) throw new HttpError(404, 'Event not found.');
      return sendJson(res, 200, event);
    }

    if (pathname === '/api/stalls' && method === 'GET') {
      let stalls = buildBundle().stalls;
      if (parsedUrl.query.category) stalls = stalls.filter(s => s.category === parsedUrl.query.category);
      return sendJson(res, 200, stalls);
    }

    const stallDetail = pathname.match(/^\/api\/stalls\/(\d+)$/);
    if (stallDetail && method === 'GET') {
      const stall = buildBundle().stalls.find(s => Number(s.id) === Number(stallDetail[1]));
      if (!stall) throw new HttpError(404, 'Stall not found.');
      return sendJson(res, 200, stall);
    }

    if (pathname === '/api/announcements' && method === 'GET') {
      return sendJson(res, 200, buildBundle().announcements);
    }

    if (pathname === '/api/schedule' && method === 'GET') {
      const schedule = buildBundle().schedule;
      const grouped = { all: schedule };
      for (const item of schedule) {
        const day = item.day || 'Day 1';
        if (!grouped[day]) grouped[day] = [];
        grouped[day].push(item);
      }
      return sendJson(res, 200, grouped);
    }

    if (pathname === '/api/about' && method === 'GET') {
      const bundle = buildBundle();
      return sendJson(res, 200, {
        about_text: bundle.settings.intro,
        settings: bundle.settings,
        team_members: bundle.team,
        contact_email: bundle.settings.contact_email,
        contact_phone: bundle.settings.contact_phone,
        contact_address: bundle.settings.address,
        social_links: bundle.settings.socials
      });
    }

    /* ---------- registration ---------- */
    if (pathname === '/api/registration/config' && method === 'GET') {
      const settings = getSettings();
      const bundle = buildBundle();
      const events = bundle.events.map(e => ({
        id: e.id, title: e.title, category: e.category_name, category_slug: e.category,
        venue: e.venue, starts_at: e.starts_at, when_note: e.when_note, team_size: e.team_size
      }));
      return sendJson(res, 200, {
        short_name: bundle.settings.short_name,
        edition: bundle.settings.edition,
        fest_name: [bundle.settings.short_name, bundle.settings.edition].filter(Boolean).join(' '),
        google_form_url: settings.google_form_url || '',
        form_configured: !!settings.google_form_url,
        registration_fee: settings.registration_fee || '',
        min_events: Math.min(int(settings.min_events_per_student, 3), Math.max(1, events.length)),
        max_events: Math.min(int(settings.max_events_per_student, 5), Math.max(1, events.length)),
        registration_open: settings.registration_open === undefined ? true : bool(settings.registration_open),
        instructions: settings.registration_instructions || '',
        require_form_record: bool(settings.require_form_record),
        available_events: events
      });
    }

    if (pathname === '/api/registration/lookup' && method === 'GET') {
      const email = cleanString(parsedUrl.query.email, 200).toLowerCase();
      const ref = cleanString(parsedUrl.query.ref, 120);
      if (!email || !ref) throw new HttpError(400, 'Enter both your email and transaction ID.');
      const reg = findRegistrationByEmail(email);
      const refMatches = reg && (!reg.payment_ref || reg.payment_ref.toLowerCase() === ref.toLowerCase());
      if (!reg || !refMatches) return sendJson(res, 200, { found: false });
      const enrolled = db.prepare('SELECT event_id AS id, event_title AS title FROM student_events WHERE student_id = ?').all(reg.student_id);
      return sendJson(res, 200, {
        found: true,
        already_enrolled: enrolled.length > 0,
        student: {
          student_id: reg.student_id,
          full_name: reg.full_name,
          email: reg.email,
          phone: reg.phone || '',
          university_type: reg.university_type,
          university_name: reg.university_name || '',
          payment_status: reg.payment_status
        },
        enrolled_events: enrolled
      });
    }

    if (pathname === '/api/registration/submit' && method === 'POST') {
      return sendJson(res, 201, submitRegistration(await readBody(req)));
    }

    const statusMatch = pathname.match(/^\/api\/registration\/status\/(.+)$/);
    if (statusMatch && method === 'GET') {
      const key = decodeURIComponent(statusMatch[1]);
      const reg = db.prepare('SELECT * FROM registrations WHERE student_id = ? OR lower(email) = lower(?)').get(key, key);
      if (!reg) return sendJson(res, 404, { registered: false, message: 'No registration found for that pass ID or email.' });
      const events = db.prepare('SELECT event_id AS id, event_title AS title FROM student_events WHERE student_id = ?').all(reg.student_id);
      return sendJson(res, 200, {
        registered: true,
        student: {
          student_id: reg.student_id,
          full_name: reg.full_name,
          email: reg.email,
          phone: reg.phone || '',
          university_type: reg.university_type,
          university_name: reg.university_name || '',
          payment_status: reg.payment_status,
          created_at: reg.created_at,
          enrolled_events: events
        }
      });
    }

    /* Google Apps Script / Zapier hook: Form submit -> portal registration. */
    if (pathname === '/api/webhooks/google-form' && method === 'POST') {
      const settings = getSettings();
      const token = parsedUrl.query.token || req.headers['x-webhook-token'];
      if (!settings.webhook_token || token !== settings.webhook_token) {
        throw new HttpError(401, 'Invalid webhook token.');
      }
      const summary = importFormRecords(recordsFromWebhook(await readBody(req)), { source: 'google-form-webhook' });
      return sendJson(res, 200, { success: true, ...summary });
    }

    /* ---------- admin auth ---------- */
    if (pathname === '/api/admin/login' && method === 'POST') {
      const body = await readBody(req);
      const username = cleanString(body.username, 80);
      const password = String(body.password || '');
      const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
      if (!admin || !verifyPassword(password, admin.password_hash)) {
        throw new HttpError(401, 'Invalid admin credentials.');
      }
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, { loginTime: Date.now() });
      db.prepare('INSERT OR REPLACE INTO admin_sessions (token, username) VALUES (?, ?)').run(token, admin.username);
      return sendJson(res, 200, { success: true, token, username: admin.username });
    }

    if (pathname === '/api/admin/logout' && method === 'POST') {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7) : '';
      if (token) {
        sessions.delete(token);
        db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(token);
      }
      return sendJson(res, 200, { success: true });
    }

    if (pathname === '/api/admin/me' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, { authenticated: true, role: 'admin' });
    }

    if (pathname === '/api/admin/password' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const admin = db.prepare("SELECT * FROM admins WHERE username = 'admin'").get();
      if (!admin || !verifyPassword(String(body.current_password || ''), admin.password_hash)) {
        throw new HttpError(400, 'Current password is incorrect.');
      }
      const next = String(body.new_password || '');
      if (next.length < 6) throw new HttpError(400, 'The new password must be at least 6 characters.');
      db.prepare("UPDATE admins SET password_hash = ? WHERE username = 'admin'").run(hashPassword(next));
      return sendJson(res, 200, { success: true, message: 'Password updated.' });
    }

    /* ---------- admin dashboard ---------- */
    if (pathname === '/api/admin/stats' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const count = (sql, ...params) => db.prepare(sql).get(...params).c;
      return sendJson(res, 200, {
        total_events: count('SELECT COUNT(*) AS c FROM events'),
        published_events: count('SELECT COUNT(*) AS c FROM events WHERE is_published = 1'),
        featured_events: count('SELECT COUNT(*) AS c FROM events WHERE is_published = 1 AND is_featured = 1'),
        total_stalls: count('SELECT COUNT(*) AS c FROM stalls'),
        published_stalls: count('SELECT COUNT(*) AS c FROM stalls WHERE is_published = 1'),
        total_announcements: count('SELECT COUNT(*) AS c FROM announcements'),
        active_announcements: count('SELECT COUNT(*) AS c FROM announcements WHERE is_active = 1'),
        total_registrations: count('SELECT COUNT(*) AS c FROM registrations'),
        verified_registrations: count("SELECT COUNT(*) AS c FROM registrations WHERE payment_status = 'verified'"),
        pending_registrations: count("SELECT COUNT(*) AS c FROM registrations WHERE payment_status = 'pending'"),
        internal_students: count("SELECT COUNT(*) AS c FROM registrations WHERE university_type = 'internal'"),
        external_students: count("SELECT COUNT(*) AS c FROM registrations WHERE university_type = 'external'"),
        stall_registrations: count('SELECT COUNT(*) AS c FROM stall_registrations'),
        media_files: count('SELECT COUNT(*) AS c FROM media'),
        team_members: count('SELECT COUNT(*) AS c FROM team_members'),
        sponsors: count('SELECT COUNT(*) AS c FROM sponsors'),
        schedule_slots: count('SELECT COUNT(*) AS c FROM schedule')
      });
    }

    /* ---------- admin settings ---------- */
    if (pathname === '/api/admin/settings' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, getSettings());
    }

    if (pathname === '/api/admin/settings' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const saved = saveSettings(body);
      return sendJson(res, 200, { success: true, settings: saved });
    }

    if (pathname === '/api/admin/webhook-token' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const token = crypto.randomBytes(18).toString('hex');
      setSetting('webhook_token', token);
      return sendJson(res, 200, { success: true, webhook_token: token });
    }

    /* ---------- admin events ---------- */
    if (pathname === '/api/admin/events' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, buildBundle({ publishedOnly: false }).events);
    }

    if (pathname === '/api/admin/events' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const title = cleanString(body.title, 200);
      const category = cleanString(body.category, 80);
      if (!title || !category) throw new HttpError(400, 'Event title and category are required.');
      const slug = uniqueSlug(body.slug || title, 'events');
      const startsAt = isoOrNull(body.starts_at);
      const endsAt = isoOrNull(body.ends_at);
      const result = db.prepare(`
        INSERT INTO events (
          slug, title, category, glyph, short_description, full_description, rules,
          starts_at, ends_at, when_note, duration, venue, image_url, registration_url,
          registration_open, registration_deadline, fee, prize_pool, team_size,
          rounds, judging, skills, challenge, contact_person, contact_phone,
          is_featured, is_published, sort_order, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        slug, title, category, cleanString(body.glyph, 20), cleanString(body.tagline, 500),
        String(body.description || ''), JSON.stringify(strArr(body.rules)),
        startsAt, endsAt, cleanString(body.when_note, 200), cleanString(body.duration, 80),
        cleanString(body.venue, 200), cleanString(body.image_url, 1000), cleanString(body.registration_url, 1000),
        bool(body.registration_open) ? 1 : 0, isoOrNull(body.registration_deadline),
        cleanString(body.entry_fee, 200), cleanString(body.prize, 200), cleanString(body.team_size, 120),
        JSON.stringify(jsonArray(body.rounds)), JSON.stringify(jsonArray(body.judging)),
        JSON.stringify(strArr(body.skills)), cleanString(body.challenge, 1000),
        cleanString(body.contact_person, 200), cleanString(body.contact_phone, 80),
        bool(body.is_featured) ? 1 : 0, body.is_published === false || body.is_published === 0 || body.is_published === '0' ? 0 : 1,
        int(body.sort_order), nowIso()
      );
      return sendJson(res, 201, { success: true, id: Number(result.lastInsertRowid), slug });
    }

    const adminEvent = pathname.match(/^\/api\/admin\/events\/(\d+)$/);
    if (adminEvent) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminEvent[1]);
      const current = db.prepare('SELECT * FROM events WHERE id = ?').get(id);
      if (!current) throw new HttpError(404, 'Event not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        const title = body.title !== undefined ? cleanString(body.title, 200) : current.title;
        const slug = body.slug !== undefined ? uniqueSlug(body.slug || title, 'events', id) : current.slug;
        db.prepare(`
          UPDATE events SET
            slug = ?, title = ?, category = ?, glyph = ?, short_description = ?, full_description = ?,
            rules = ?, starts_at = ?, ends_at = ?, when_note = ?, duration = ?, venue = ?,
            image_url = ?, registration_url = ?, registration_open = ?, registration_deadline = ?,
            fee = ?, prize_pool = ?, team_size = ?, rounds = ?, judging = ?, skills = ?,
            challenge = ?, contact_person = ?, contact_phone = ?, is_featured = ?, is_published = ?,
            sort_order = ?, updated_at = ?
          WHERE id = ?
        `).run(
          slug, title, body.category !== undefined ? cleanString(body.category, 80) : current.category,
          body.glyph !== undefined ? cleanString(body.glyph, 20) : current.glyph,
          body.tagline !== undefined ? cleanString(body.tagline, 500) : current.short_description,
          body.description !== undefined ? String(body.description || '') : current.full_description,
          body.rules !== undefined ? JSON.stringify(strArr(body.rules)) : current.rules,
          body.starts_at !== undefined ? isoOrNull(body.starts_at) : current.starts_at,
          body.ends_at !== undefined ? isoOrNull(body.ends_at) : current.ends_at,
          body.when_note !== undefined ? cleanString(body.when_note, 200) : current.when_note,
          body.duration !== undefined ? cleanString(body.duration, 80) : current.duration,
          body.venue !== undefined ? cleanString(body.venue, 200) : current.venue,
          body.image_url !== undefined ? cleanString(body.image_url, 1000) : current.image_url,
          body.registration_url !== undefined ? cleanString(body.registration_url, 1000) : current.registration_url,
          body.registration_open !== undefined ? (bool(body.registration_open) ? 1 : 0) : current.registration_open,
          body.registration_deadline !== undefined ? isoOrNull(body.registration_deadline) : current.registration_deadline,
          body.entry_fee !== undefined ? cleanString(body.entry_fee, 200) : current.fee,
          body.prize !== undefined ? cleanString(body.prize, 200) : current.prize_pool,
          body.team_size !== undefined ? cleanString(body.team_size, 120) : current.team_size,
          body.rounds !== undefined ? JSON.stringify(jsonArray(body.rounds)) : current.rounds,
          body.judging !== undefined ? JSON.stringify(jsonArray(body.judging)) : current.judging,
          body.skills !== undefined ? JSON.stringify(strArr(body.skills)) : current.skills,
          body.challenge !== undefined ? cleanString(body.challenge, 1000) : current.challenge,
          body.contact_person !== undefined ? cleanString(body.contact_person, 200) : current.contact_person,
          body.contact_phone !== undefined ? cleanString(body.contact_phone, 80) : current.contact_phone,
          body.is_featured !== undefined ? (bool(body.is_featured) ? 1 : 0) : current.is_featured,
          body.is_published !== undefined ? (bool(body.is_published) ? 1 : 0) : current.is_published,
          body.sort_order !== undefined ? int(body.sort_order) : current.sort_order,
          nowIso(), id
        );
        return sendJson(res, 200, { success: true, message: 'Event updated.', slug });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM events WHERE id = ?').run(id);
        db.prepare('DELETE FROM student_events WHERE event_id = ?').run(id);
        db.prepare('UPDATE schedule SET event_id = NULL WHERE event_id = ?').run(id);
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin stalls ---------- */
    if (pathname === '/api/admin/stalls' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, buildBundle({ publishedOnly: false }).stalls);
    }

    if (pathname === '/api/admin/stalls' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const name = cleanString(body.name, 200);
      const number = cleanString(body.stall_number, 40);
      if (!name || !number) throw new HttpError(400, 'Stall name and stall number are required.');
      const result = db.prepare(`
        INSERT INTO stalls (name, category, description, stall_number, location, image_url, contact_info, glyph, sort_order, is_published, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        name, cleanString(body.category, 80) || 'General', String(body.description || ''),
        number, cleanString(body.location, 200), cleanString(body.image_url, 1000),
        cleanString(body.contact, 300), cleanString(body.glyph, 20), int(body.sort_order),
        body.is_published === false || body.is_published === 0 || body.is_published === '0' ? 0 : 1,
        nowIso()
      );
      return sendJson(res, 201, { success: true, id: Number(result.lastInsertRowid) });
    }

    const adminStall = pathname.match(/^\/api\/admin\/stalls\/(\d+)$/);
    if (adminStall) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminStall[1]);
      const current = db.prepare('SELECT * FROM stalls WHERE id = ?').get(id);
      if (!current) throw new HttpError(404, 'Stall not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        db.prepare(`
          UPDATE stalls SET name = ?, category = ?, description = ?, stall_number = ?, location = ?,
            image_url = ?, contact_info = ?, glyph = ?, sort_order = ?, is_published = ?, updated_at = ?
          WHERE id = ?
        `).run(
          body.name !== undefined ? cleanString(body.name, 200) : current.name,
          body.category !== undefined ? cleanString(body.category, 80) : current.category,
          body.description !== undefined ? String(body.description || '') : current.description,
          body.stall_number !== undefined ? cleanString(body.stall_number, 40) : current.stall_number,
          body.location !== undefined ? cleanString(body.location, 200) : current.location,
          body.image_url !== undefined ? cleanString(body.image_url, 1000) : current.image_url,
          body.contact !== undefined ? cleanString(body.contact, 300) : current.contact_info,
          body.glyph !== undefined ? cleanString(body.glyph, 20) : current.glyph,
          body.sort_order !== undefined ? int(body.sort_order) : current.sort_order,
          body.is_published !== undefined ? (bool(body.is_published) ? 1 : 0) : current.is_published,
          nowIso(), id
        );
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM stalls WHERE id = ?').run(id);
        db.prepare('UPDATE stall_registrations SET stall_id = NULL WHERE stall_id = ?').run(id);
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin announcements ---------- */
    if (pathname === '/api/admin/announcements' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT * FROM announcements ORDER BY pinned DESC, id DESC').all());
    }

    if (pathname === '/api/admin/announcements' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const title = cleanString(body.title, 200);
      const content = cleanString(body.content, 5000);
      if (!title || !content) throw new HttpError(400, 'Announcement title and content are required.');
      const result = db.prepare(`
        INSERT INTO announcements (title, content, priority, is_active, show_banner, show_popup, pinned, link_url, link_label, starts_at, expires_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        title, content, cleanString(body.priority, 20) || 'normal',
        body.is_active === false || body.is_active === 0 ? 0 : 1,
        bool(body.show_banner) ? 1 : 0, bool(body.show_popup) ? 1 : 0, bool(body.pinned) ? 1 : 0,
        cleanString(body.link_url, 1000), cleanString(body.link_label, 120),
        isoOrNull(body.starts_at), isoOrNull(body.expires_at), nowIso()
      );
      return sendJson(res, 201, { success: true, id: Number(result.lastInsertRowid) });
    }

    const adminAnnouncement = pathname.match(/^\/api\/admin\/announcements\/(\d+)$/);
    if (adminAnnouncement) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminAnnouncement[1]);
      const current = db.prepare('SELECT * FROM announcements WHERE id = ?').get(id);
      if (!current) throw new HttpError(404, 'Announcement not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        db.prepare(`
          UPDATE announcements SET title = ?, content = ?, priority = ?, is_active = ?, show_banner = ?,
            show_popup = ?, pinned = ?, link_url = ?, link_label = ?, starts_at = ?, expires_at = ?, updated_at = ?
          WHERE id = ?
        `).run(
          body.title !== undefined ? cleanString(body.title, 200) : current.title,
          body.content !== undefined ? cleanString(body.content, 5000) : current.content,
          body.priority !== undefined ? cleanString(body.priority, 20) : current.priority,
          body.is_active !== undefined ? (bool(body.is_active) ? 1 : 0) : current.is_active,
          body.show_banner !== undefined ? (bool(body.show_banner) ? 1 : 0) : current.show_banner,
          body.show_popup !== undefined ? (bool(body.show_popup) ? 1 : 0) : current.show_popup,
          body.pinned !== undefined ? (bool(body.pinned) ? 1 : 0) : current.pinned,
          body.link_url !== undefined ? cleanString(body.link_url, 1000) : current.link_url,
          body.link_label !== undefined ? cleanString(body.link_label, 120) : current.link_label,
          body.starts_at !== undefined ? isoOrNull(body.starts_at) : current.starts_at,
          body.expires_at !== undefined ? isoOrNull(body.expires_at) : current.expires_at,
          nowIso(), id
        );
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin schedule ---------- */
    if (pathname === '/api/admin/schedule' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const rows = db.prepare(`
        SELECT s.*, e.title AS event_title FROM schedule s
        LEFT JOIN events e ON e.id = s.event_id
        ORDER BY s.day ASC, s.starts_at ASC, s.id ASC
      `).all();
      return sendJson(res, 200, rows);
    }

    if (pathname === '/api/admin/schedule' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const title = cleanString(body.title, 200);
      if (!title) throw new HttpError(400, 'Activity title is required.');
      const startsAt = isoOrNull(body.starts_at) || istStamp(body.date, body.start_time);
      const endsAt = isoOrNull(body.ends_at) || istStamp(body.date, body.end_time) || startsAt;
      if (!startsAt) throw new HttpError(400, 'Pick a date and start time.');
      const day = cleanString(body.day, 20) || dayLabelFor(startsAt);
      const result = db.prepare(`
        INSERT INTO schedule (day, title, category, event_id, starts_at, ends_at, start_time, end_time, venue, description, status, is_published, sort_order, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        day, title, cleanString(body.category, 60), body.event_id ? int(body.event_id) : null,
        startsAt, endsAt, displayTime(startsAt), displayTime(endsAt),
        cleanString(body.venue, 200), cleanString(body.description, 2000),
        cleanString(body.status, 20) || autoStatus(startsAt, endsAt),
        body.is_published === false || body.is_published === 0 ? 0 : 1,
        int(body.sort_order), nowIso()
      );
      return sendJson(res, 201, { success: true, id: Number(result.lastInsertRowid) });
    }

    const adminSchedule = pathname.match(/^\/api\/admin\/schedule\/(\d+)$/);
    if (adminSchedule) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminSchedule[1]);
      const current = db.prepare('SELECT * FROM schedule WHERE id = ?').get(id);
      if (!current) throw new HttpError(404, 'Schedule slot not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        const startsAt = body.starts_at !== undefined ? isoOrNull(body.starts_at)
          : (body.date || body.start_time) ? (istStamp(body.date, body.start_time) || current.starts_at) : current.starts_at;
        const endsAt = body.ends_at !== undefined ? isoOrNull(body.ends_at)
          : (body.date || body.end_time) ? (istStamp(body.date, body.end_time) || current.ends_at) : current.ends_at;
        db.prepare(`
          UPDATE schedule SET day = ?, title = ?, category = ?, event_id = ?, starts_at = ?, ends_at = ?,
            start_time = ?, end_time = ?, venue = ?, description = ?, status = ?, is_published = ?, sort_order = ?, updated_at = ?
          WHERE id = ?
        `).run(
          body.day !== undefined ? cleanString(body.day, 20) : (body.date ? dayLabelFor(body.date) : current.day),
          body.title !== undefined ? cleanString(body.title, 200) : current.title,
          body.category !== undefined ? cleanString(body.category, 60) : current.category,
          body.event_id !== undefined ? (body.event_id ? int(body.event_id) : null) : current.event_id,
          startsAt, endsAt, displayTime(startsAt), displayTime(endsAt),
          body.venue !== undefined ? cleanString(body.venue, 200) : current.venue,
          body.description !== undefined ? cleanString(body.description, 2000) : current.description,
          body.status !== undefined ? cleanString(body.status, 20) : autoStatus(startsAt, endsAt),
          body.is_published !== undefined ? (bool(body.is_published) ? 1 : 0) : current.is_published,
          body.sort_order !== undefined ? int(body.sort_order) : current.sort_order,
          nowIso(), id
        );
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM schedule WHERE id = ?').run(id);
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin categories ---------- */
    if (pathname === '/api/admin/categories' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT * FROM categories ORDER BY sort_order ASC, id ASC').all());
    }

    if (pathname === '/api/admin/categories' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const name = cleanString(body.name, 100);
      if (!name) throw new HttpError(400, 'Category name is required.');
      const slug = uniqueSlug(body.slug || name, 'categories');
      const result = db.prepare('INSERT INTO categories (slug, name, glyph, sort_order) VALUES (?, ?, ?, ?)')
        .run(slug, name, cleanString(body.glyph, 10), int(body.sort_order));
      return sendJson(res, 201, { success: true, id: Number(result.lastInsertRowid), slug });
    }

    const adminCategory = pathname.match(/^\/api\/admin\/categories\/(\d+)$/);
    if (adminCategory) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminCategory[1]);
      const current = db.prepare('SELECT * FROM categories WHERE id = ?').get(id);
      if (!current) throw new HttpError(404, 'Category not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        db.prepare('UPDATE categories SET name = ?, glyph = ?, sort_order = ? WHERE id = ?')
          .run(
            body.name !== undefined ? cleanString(body.name, 100) : current.name,
            body.glyph !== undefined ? cleanString(body.glyph, 10) : current.glyph,
            body.sort_order !== undefined ? int(body.sort_order) : current.sort_order,
            id
          );
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        const used = db.prepare('SELECT COUNT(*) AS c FROM events WHERE lower(category) = lower(?)').get(current.slug).c;
        if (used > 0) throw new HttpError(409, `${used} event(s) use this category. Move them first.`);
        db.prepare('DELETE FROM categories WHERE id = ?').run(id);
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin sponsors / team ---------- */
    if (pathname === '/api/admin/sponsors' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT * FROM sponsors ORDER BY tier_rank ASC, sort_order ASC, id ASC').all());
    }
    if (pathname === '/api/admin/sponsors' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const name = cleanString(body.name, 200);
      if (!name) throw new HttpError(400, 'Sponsor name is required.');
      const result = db.prepare('INSERT INTO sponsors (name, tier, tier_rank, logo_url, website_url, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
        .run(name, cleanString(body.tier, 80) || 'Partner', int(body.tier_rank, 9), cleanString(body.logo_url, 1000), cleanString(body.website_url, 1000), int(body.sort_order));
      return sendJson(res, 201, { success: true, id: Number(result.lastInsertRowid) });
    }
    const adminSponsor = pathname.match(/^\/api\/admin\/sponsors\/(\d+)$/);
    if (adminSponsor) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminSponsor[1]);
      if (method === 'DELETE') {
        db.prepare('DELETE FROM sponsors WHERE id = ?').run(id);
        return sendJson(res, 200, { success: true });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        db.prepare('UPDATE sponsors SET name = ?, tier = ?, tier_rank = ?, logo_url = ?, website_url = ?, sort_order = ? WHERE id = ?')
          .run(cleanString(body.name, 200), cleanString(body.tier, 80), int(body.tier_rank, 9), cleanString(body.logo_url, 1000), cleanString(body.website_url, 1000), int(body.sort_order), id);
        return sendJson(res, 200, { success: true });
      }
    }

    if (pathname === '/api/admin/team' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT * FROM team_members ORDER BY sort_order ASC, id ASC').all());
    }
    if (pathname === '/api/admin/team' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const name = cleanString(body.name, 200);
      if (!name) throw new HttpError(400, 'Team member name is required.');
      const result = db.prepare('INSERT INTO team_members (name, role, team_group, contact, photo_url, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
        .run(name, cleanString(body.role, 120), cleanString(body.team_group, 80) || 'Team', cleanString(body.contact, 200), cleanString(body.photo_url, 1000), int(body.sort_order));
      return sendJson(res, 201, { success: true, id: Number(result.lastInsertRowid) });
    }
    const adminTeam = pathname.match(/^\/api\/admin\/team\/(\d+)$/);
    if (adminTeam) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminTeam[1]);
      if (method === 'DELETE') {
        db.prepare('DELETE FROM team_members WHERE id = ?').run(id);
        return sendJson(res, 200, { success: true });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        db.prepare('UPDATE team_members SET name = ?, role = ?, team_group = ?, contact = ?, photo_url = ?, sort_order = ? WHERE id = ?')
          .run(cleanString(body.name, 200), cleanString(body.role, 120), cleanString(body.team_group, 80), cleanString(body.contact, 200), cleanString(body.photo_url, 1000), int(body.sort_order), id);
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin registrations ---------- */
    if (pathname === '/api/admin/registrations' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, registrationsWithEvents());
    }

    if (pathname === '/api/admin/registrations' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const fullName = cleanString(body.full_name, 200);
      const email = cleanString(body.email, 200).toLowerCase();
      if (!fullName) throw new HttpError(400, 'Student name is required.');
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'A valid email is required.');
      if (findRegistrationByEmail(email)) throw new HttpError(409, 'A registration with this email already exists. Edit it instead.');
      const studentId = nextStudentId();
      const result = db.prepare(`
        INSERT INTO registrations (
          student_id, full_name, email, phone, university_type, university_name,
          payment_ref, payment_proof_url, payment_status, source, notes, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)
      `).run(
        studentId, fullName, email, cleanString(body.phone, 40),
        cleanString(body.university_type, 40) === 'internal' ? 'internal' : 'external',
        cleanString(body.university_name, 200), cleanString(body.payment_ref, 120),
        cleanString(body.payment_proof_url, 1000), cleanString(body.payment_status, 20) || 'pending',
        cleanString(body.notes, 2000), nowIso()
      );
      const insertLink = db.prepare('INSERT OR IGNORE INTO student_events (student_id, event_id, event_title) VALUES (?, ?, ?)');
      for (const eventId of (Array.isArray(body.selected_event_ids) ? body.selected_event_ids : []).map(v => int(v)).filter(Boolean)) {
        const event = db.prepare('SELECT id, title FROM events WHERE id = ?').get(eventId);
        if (event) insertLink.run(studentId, event.id, event.title);
      }
      return sendJson(res, 201, { success: true, id: Number(result.lastInsertRowid), student_id: studentId });
    }

    const adminRegistration = pathname.match(/^\/api\/admin\/registrations\/(\d+)$/);
    if (adminRegistration) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminRegistration[1]);
      const current = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);
      if (!current) throw new HttpError(404, 'Registration not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        db.prepare(`
          UPDATE registrations SET full_name = ?, email = ?, phone = ?, university_type = ?, university_name = ?,
            payment_ref = ?, payment_proof_url = ?, payment_status = ?, notes = ?, updated_at = ?
          WHERE id = ?
        `).run(
          body.full_name !== undefined ? cleanString(body.full_name, 200) : current.full_name,
          body.email !== undefined ? cleanString(body.email, 200).toLowerCase() : current.email,
          body.phone !== undefined ? cleanString(body.phone, 40) : current.phone,
          body.university_type !== undefined ? cleanString(body.university_type, 40) : current.university_type,
          body.university_name !== undefined ? cleanString(body.university_name, 200) : current.university_name,
          body.payment_ref !== undefined ? cleanString(body.payment_ref, 120) : current.payment_ref,
          body.payment_proof_url !== undefined ? cleanString(body.payment_proof_url, 1000) : current.payment_proof_url,
          body.payment_status !== undefined ? cleanString(body.payment_status, 20) : current.payment_status,
          body.notes !== undefined ? cleanString(body.notes, 2000) : current.notes,
          nowIso(), id
        );
        if (Array.isArray(body.selected_event_ids)) {
          db.prepare('DELETE FROM student_events WHERE student_id = ?').run(current.student_id);
          const insert = db.prepare('INSERT OR IGNORE INTO student_events (student_id, event_id, event_title) VALUES (?, ?, ?)');
          for (const eventId of body.selected_event_ids.map(v => int(v)).filter(Boolean)) {
            const event = db.prepare('SELECT id, title FROM events WHERE id = ?').get(eventId);
            if (event) insert.run(current.student_id, event.id, event.title);
          }
        }
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM registrations WHERE id = ?').run(id);
        db.prepare('DELETE FROM student_events WHERE student_id = ?').run(current.student_id);
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin stall registrations ---------- */
    if (pathname === '/api/admin/stall-registrations' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, stallRegistrationData());
    }

    if (pathname === '/api/admin/stall-registrations' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const fullName = cleanString(body.full_name, 200);
      if (!fullName) throw new HttpError(400, 'Contact person name is required.');
      const result = db.prepare(`
        INSERT INTO stall_registrations (stall_id, team_name, full_name, email, phone, college, description, payment_ref, payment_proof_url, status, source, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        body.stall_id ? int(body.stall_id) : null, cleanString(body.team_name, 200), fullName,
        cleanString(body.email, 200).toLowerCase(), cleanString(body.phone, 40), cleanString(body.college, 200),
        cleanString(body.description, 2000), cleanString(body.payment_ref, 120), cleanString(body.payment_proof_url, 1000),
        cleanString(body.status, 20) || 'pending', 'admin', nowIso()
      );
      return sendJson(res, 201, { success: true, id: Number(result.lastInsertRowid) });
    }

    const adminStallReg = pathname.match(/^\/api\/admin\/stall-registrations\/(\d+)$/);
    if (adminStallReg) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminStallReg[1]);
      const current = db.prepare('SELECT * FROM stall_registrations WHERE id = ?').get(id);
      if (!current) throw new HttpError(404, 'Stall registration not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        db.prepare(`
          UPDATE stall_registrations SET stall_id = ?, team_name = ?, full_name = ?, email = ?, phone = ?,
            college = ?, description = ?, payment_ref = ?, payment_proof_url = ?, status = ?, updated_at = ?
          WHERE id = ?
        `).run(
          body.stall_id !== undefined ? (body.stall_id ? int(body.stall_id) : null) : current.stall_id,
          body.team_name !== undefined ? cleanString(body.team_name, 200) : current.team_name,
          body.full_name !== undefined ? cleanString(body.full_name, 200) : current.full_name,
          body.email !== undefined ? cleanString(body.email, 200).toLowerCase() : current.email,
          body.phone !== undefined ? cleanString(body.phone, 40) : current.phone,
          body.college !== undefined ? cleanString(body.college, 200) : current.college,
          body.description !== undefined ? cleanString(body.description, 2000) : current.description,
          body.payment_ref !== undefined ? cleanString(body.payment_ref, 120) : current.payment_ref,
          body.payment_proof_url !== undefined ? cleanString(body.payment_proof_url, 1000) : current.payment_proof_url,
          body.status !== undefined ? cleanString(body.status, 20) : current.status,
          nowIso(), id
        );
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        db.prepare('DELETE FROM stall_registrations WHERE id = ?').run(id);
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- Google Form import ---------- */
    if (pathname === '/api/admin/import/google-form' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      if (!body.csv) throw new HttpError(400, 'Upload the CSV exported from your Google Form responses sheet.');
      const records = recordsFromCsv(String(body.csv));
      const summary = importFormRecords(records, { verify: !!body.verify });
      return sendJson(res, 200, { success: true, ...summary, total_rows: records.length });
    }

    if (pathname === '/api/admin/import/stalls' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      if (!body.csv) throw new HttpError(400, 'Upload a CSV first.');
      const rows = parseCsv(String(body.csv));
      if (rows.length < 2) throw new HttpError(400, 'The CSV is empty.');
      const map = headerMap(rows[0]);
      let imported = 0;
      let skipped = 0;
      const insert = db.prepare(`
        INSERT INTO stall_registrations (stall_id, team_name, full_name, email, phone, college, description, payment_ref, payment_proof_url, status, source, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'google-form', ?)
      `);
      for (const row of rows.slice(1)) {
        const get = key => (map[key] === undefined ? '' : row[map[key]] || '');
        const email = cleanString(get('email'), 200).toLowerCase();
        const name = cleanString(get('name'), 200);
        if (!email && !name) { skipped += 1; continue; }
        insert.run(
          null, cleanString(get('college'), 200), name || 'Stall applicant', email,
          cleanString(get('phone'), 40), cleanString(get('college'), 200), cleanString(get('amount'), 500),
          cleanString(get('ref'), 120), cleanString(get('proof'), 1000),
          body.verify ? 'verified' : 'pending', nowIso()
        );
        imported += 1;
      }
      return sendJson(res, 200, { success: true, imported, skipped });
    }

    /* ---------- media ---------- */
    if (pathname === '/api/admin/media' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT * FROM media ORDER BY id DESC').all());
    }

    if (pathname === '/api/admin/upload' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      const body = await readBody(req);
      const match = String(body.data || '').match(/^data:([a-z0-9/+.-]+);base64,(.+)$/i);
      const mime = cleanString(body.mime || (match && match[1]), 80).toLowerCase();
      const allowed = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
      if (!allowed[mime]) throw new HttpError(400, 'Only JPEG, PNG, WebP and GIF images are allowed.');
      const raw = Buffer.from(match ? match[2] : String(body.data || ''), 'base64');
      if (!raw.length) throw new HttpError(400, 'The image is empty.');
      if (raw.length > 5 * 1024 * 1024) throw new HttpError(413, 'Images must be 5 MB or smaller.');
      const filename = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${allowed[mime]}`;
      fs.writeFileSync(path.join(UPLOAD_DIR, filename), raw);
      const url = `/uploads/${filename}`;
      const result = db.prepare('INSERT INTO media (filename, url, mime, size, alt) VALUES (?, ?, ?, ?, ?)')
        .run(filename, url, mime, raw.length, cleanString(body.alt, 200));
      return sendJson(res, 201, {
        success: true,
        media: { id: Number(result.lastInsertRowid), filename, url, mime, size: raw.length }
      });
    }

    const adminMedia = pathname.match(/^\/api\/admin\/media\/(\d+)$/);
    if (adminMedia && method === 'DELETE') {
      if (!requireAdmin(req, res)) return;
      const row = db.prepare('SELECT * FROM media WHERE id = ?').get(Number(adminMedia[1]));
      if (!row) throw new HttpError(404, 'File not found.');
      const fileName = path.basename(row.filename);
      const filePath = path.join(UPLOAD_DIR, fileName);
      if (filePath.startsWith(UPLOAD_DIR) && fs.existsSync(filePath)) fs.unlinkSync(filePath);
      db.prepare('DELETE FROM media WHERE id = ?').run(row.id);
      return sendJson(res, 200, { success: true });
    }

    /* ---------- exports ---------- */
    if (pathname.startsWith('/api/admin/export/') && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      const stamp = new Date().toISOString().slice(0, 10);

      if (pathname === '/api/admin/export/registrations.csv') {
        return sendCsv(res, `Daksham-Registrations-${stamp}.csv`, registrationSheetRows());
      }
      if (pathname === '/api/admin/export/registrations.xlsx') {
        return sendXlsx(res, `Daksham-Registrations-${stamp}.xlsx`, [{ name: 'Registrations', rows: registrationSheetRows() }]);
      }
      if (pathname === '/api/admin/export/events-participation.csv' || pathname === '/api/admin/export/events.csv') {
        return sendCsv(res, `Daksham-Event-Participation-${stamp}.csv`, participationSheetRows());
      }
      if (pathname === '/api/admin/export/events-participation.xlsx' || pathname === '/api/admin/export/events.xlsx') {
        const sheets = [{ name: 'All Participants', rows: participationSheetRows() }];
        const used = new Set(['all participants']);
        for (const event of db.prepare('SELECT * FROM events ORDER BY sort_order ASC, id ASC').all()) {
          let base = String(event.title || `Event ${event.id}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 28).trim() || `Event ${event.id}`;
          let name = base;
          let n = 2;
          while (used.has(name.toLowerCase())) { name = `${base} ${n}`; n += 1; }
          used.add(name.toLowerCase());
          sheets.push({ name, rows: eventSheet(event) });
        }
        return sendXlsx(res, `Daksham-Event-Participation-${stamp}.xlsx`, sheets);
      }
      const eventExport = pathname.match(/^\/api\/admin\/export\/events\/(\d+)\/participants\.(csv|xlsx)$/);
      if (eventExport) {
        const event = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(eventExport[1]));
        if (!event) throw new HttpError(404, 'Event not found.');
        const safe = safeFilename(event.slug || event.title);
        if (eventExport[2] === 'csv') return sendCsv(res, `${safe}-participants-${stamp}.csv`, eventSheet(event));
        return sendXlsx(res, `${safe}-participants-${stamp}.xlsx`, [{ name: 'Participants', rows: eventSheet(event) }]);
      }
      if (pathname === '/api/admin/export/stalls.csv') {
        return sendCsv(res, `Daksham-Stalls-${stamp}.csv`, stallSheetRows());
      }
      if (pathname === '/api/admin/export/stalls.xlsx') {
        return sendXlsx(res, `Daksham-Stalls-${stamp}.xlsx`, [{ name: 'Stalls', rows: stallSheetRows() }]);
      }
      if (pathname === '/api/admin/export/stall-registrations.csv') {
        return sendCsv(res, `Daksham-Stall-Registrations-${stamp}.csv`, stallRegistrationSheetRows());
      }
      if (pathname === '/api/admin/export/stall-registrations.xlsx') {
        return sendXlsx(res, `Daksham-Stall-Registrations-${stamp}.xlsx`, [{ name: 'Stall Registrations', rows: stallRegistrationSheetRows() }]);
      }
      if (pathname === '/api/admin/export/all.xlsx') {
        return sendXlsx(res, `Daksham-Master-Report-${stamp}.xlsx`, allWorkbook());
      }
    }

    /* ---------- static: admin + root ---------- */
    if (pathname === '/admin' || pathname === '/admin/' || pathname === '/admin/index.html') {
      const adminPath = path.join(__dirname, 'public', 'admin.html');
      if (!fs.existsSync(adminPath)) throw new HttpError(404, 'Admin UI not found.');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return fs.createReadStream(adminPath).pipe(res);
    }

    if (pathname === '/' || pathname === '/index.html') {
      res.writeHead(302, { Location: PUBLIC_SITE_URL, 'Cache-Control': 'no-store' });
      return res.end();
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }

    return sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
  } catch (error) {
    if (error instanceof HttpError) {
      return sendJson(res, error.status, { error: error.message, ...error.extra });
    }
    console.error('[Server error]', error);
    return sendJson(res, 500, { error: 'Internal server error.', detail: error.message });
  }
});

server.listen(PORT, () => {
  console.log('=======================================================');
  console.log(`Daksham API       : http://localhost:${PORT}`);
  console.log(`Admin panel       : http://localhost:${PORT}/admin`);
  console.log(`Public site       : ${PUBLIC_SITE_URL}`);
  console.log('Default admin     : admin / admin123 (change it in Fest Settings)');
  console.log('=======================================================');
});
