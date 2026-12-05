'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const {
  db, UPLOAD_DIR, DEFAULT_ADMIN_PASSWORD, initDb, verifyPassword, hashPassword, transaction,
  getSettings, getSetting, setSetting, saveSettings, nextStudentId, nowIso
} = require('./src/db.js');
const {
  buildBundle: buildBundleFresh, computeHomepage, settingsObject, toIso, parseArray, bool, int, slugify
} = require('./src/bundle.js');
const { parseCsv, toCsv } = require('./src/csv.js');
const { buildXlsx } = require('./src/xlsx.js');

initDb();

const PORT = Number(process.env.PORT || 5000);
const PUBLIC_SITE_URL = process.env.PUBLIC_SITE_URL || 'http://localhost:8000';
const MAX_BODY = 8 * 1024 * 1024; // a 5 MB image grows by a third as base64
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const BUNDLE_TTL_MS = 15 * 1000;
const sessions = new Map();

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With'
};

/* ---------- public bundle cache ----------
   Every public page asks for the whole bundle. Building it runs several
   queries, so keep the result briefly and drop it whenever an admin saves. */
let bundleCache = null;
function buildBundle(options) {
  if (options && options.publishedOnly === false) return buildBundleFresh(options);
  if (bundleCache && Date.now() - bundleCache.at < BUNDLE_TTL_MS) return bundleCache.data;
  const data = buildBundleFresh();
  bundleCache = { at: Date.now(), data };
  return data;
}
function invalidateBundle() { bundleCache = null; }

/* ---------- simple in-memory rate limiter ---------- */
const buckets = new Map();
function clientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}
function rateLimit(req, name, limit, windowMs) {
  const key = `${name}:${clientIp(req)}`;
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start > windowMs) { b = { start: now, count: 0 }; buckets.set(key, b); }
  b.count += 1;
  if (b.count > limit) {
    const wait = Math.ceil((b.start + windowMs - now) / 60000);
    throw new HttpError(429, `Too many attempts. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`);
  }
}
function resetRateLimit(req, name) { buckets.delete(`${name}:${clientIp(req)}`); }
setInterval(() => {
  const now = Date.now();
  for (const [key, b] of buckets) if (now - b.start > 3600e3) buckets.delete(key);
}, 10 * 60 * 1000).unref();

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
  let payload = Buffer.from(JSON.stringify(data));
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    Vary: 'Accept-Encoding',
    ...SECURITY_HEADERS,
    ...CORS_HEADERS,
    ...extraHeaders
  };
  const accepts = String((res.req && res.req.headers['accept-encoding']) || '');
  if (payload.length > 1024 && /\bgzip\b/.test(accepts)) {
    payload = zlib.gzipSync(payload);
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = payload.length;
  res.writeHead(status, headers);
  res.end(payload);
}

function sendCsv(res, filename, rows) {
  const body = '\uFEFF' + toCsv(rows);
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...CORS_HEADERS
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
    ...SECURITY_HEADERS,
    ...CORS_HEADERS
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
        reject(new HttpError(413, 'Request too large. Keep images under 5 MB.'));
        req.resume();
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

function bearerToken(req) {
  const header = String(req.headers.authorization || '');
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function sqliteTime(value) {
  const t = Date.parse(String(value || '').replace(' ', 'T') + 'Z');
  return isNaN(t) ? 0 : t;
}

function dropSession(token) {
  sessions.delete(token);
  db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(token);
}

/* Sessions live for SESSION_TTL_MS after login. They survive restarts
   because they are stored in the database, and expired rows are removed. */
function sessionFor(token) {
  if (!token) return null;
  let s = sessions.get(token);
  if (!s) {
    const row = db.prepare('SELECT token, username, created_at FROM admin_sessions WHERE token = ?').get(token);
    if (!row) return null;
    s = { username: row.username, loginTime: sqliteTime(row.created_at) };
    sessions.set(token, s);
  }
  if (Date.now() - s.loginTime > SESSION_TTL_MS) {
    dropSession(token);
    return null;
  }
  return s;
}

function requireAdmin(req, res) {
  const token = bearerToken(req);
  if (!token) {
    sendJson(res, 401, { error: 'Unauthorized: admin token required.' });
    return false;
  }
  const session = sessionFor(token);
  if (!session) {
    sendJson(res, 401, { error: 'Session expired. Please log in again.' });
    return false;
  }
  req.admin = session;
  return true;
}

function pruneSessions() {
  const cutoff = new Date(Date.now() - SESSION_TTL_MS).toISOString().replace('T', ' ').slice(0, 19);
  db.prepare('DELETE FROM admin_sessions WHERE created_at < ?').run(cutoff);
  for (const [token, s] of sessions) if (Date.now() - s.loginTime > SESSION_TTL_MS) sessions.delete(token);
}

function usingDefaultPassword(username = 'admin') {
  const admin = db.prepare('SELECT password_hash FROM admins WHERE username = ?').get(username);
  return !!admin && verifyPassword(DEFAULT_ADMIN_PASSWORD, admin.password_hash);
}

/* Checks that uploaded bytes really are the image type they claim to be. */
function looksLikeImage(buf, mime) {
  if (!buf || buf.length < 12) return false;
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mime === 'image/png') return buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/gif') return buf.slice(0, 4).toString('ascii') === 'GIF8';
  if (mime === 'image/webp') return buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  return false;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PAYMENT_STATES = new Set(['pending', 'verified', 'rejected']);
const GENDERS = new Set(['', 'female', 'male', 'other', 'prefer-not']);

/* Indian mobile numbers: accepts +91 / 0 prefixes, spaces and dashes,
   and stores the plain 10 digits. Returns '' when the number is invalid. */
function normalisePhone(value) {
  let digits = String(value || '').replace(/\D+/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : '';
}

function paymentState(value, fallback = 'pending') {
  const v = cleanString(value, 20).toLowerCase();
  return PAYMENT_STATES.has(v) ? v : fallback;
}

function universityType(value) {
  return cleanString(value, 40) === 'internal' ? 'internal' : 'external';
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
   CSV column matching (used by the stall-application import)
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

function findRegistrationByEmail(email) {
  return db.prepare('SELECT * FROM registrations WHERE lower(email) = lower(?)').get(email);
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
           r.university_type, r.university_name, r.course, r.year_of_study, r.payment_ref, r.payment_status
    FROM student_events se
    LEFT JOIN registrations r ON r.student_id = se.student_id
    ORDER BY r.full_name ASC
  `).all();
  const byEvent = new Map();
  for (const l of links) {
    const k = Number(l.event_id);
    if (!byEvent.has(k)) byEvent.set(k, []);
    byEvent.get(k).push(l);
  }
  return events.map(e => ({ ...e, participants: byEvent.get(Number(e.id)) || [] }));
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
    ['Pass ID', 'Full Name', 'Email', 'Phone', 'Gender', 'University Type', 'University / College', 'Course', 'Year', 'Roll / Enrolment No.', 'City', 'Payment Ref', 'Payment Status', 'Events Count', 'Selected Events', 'Source', 'Notes', 'Registered At'],
    ...regs.map(r => [
      r.student_id, r.full_name, r.email, r.phone || '', r.gender || '', r.university_type,
      r.university_name || '', r.course || '', r.year_of_study || '', r.roll_number || '', r.city || '',
      r.payment_ref || '', r.payment_status, r.selected_events.length,
      r.selected_events.map(e => e.title).join(' | '), r.source || '', r.notes || '', r.created_at
    ])
  ];
}

function participationSheetRows() {
  const rows = [['Event', 'Category', 'Venue', 'When', 'Pass ID', 'Student Name', 'Email', 'Phone', 'University Type', 'College', 'Course', 'Year', 'Payment Ref', 'Payment Status']];
  for (const event of participationData()) {
    if (!event.participants.length) {
      rows.push([event.title, event.category, event.venue || '', event.starts_at || '', '', 'No participants yet', '', '', '', '', '', '', '', '']);
      continue;
    }
    for (const p of event.participants) {
      rows.push([
        event.title, event.category, event.venue || '', event.starts_at || '',
        p.student_id || '', p.full_name || '', p.email || '', p.phone || '',
        p.university_type || '', p.university_name || '', p.course || '', p.year_of_study || '',
        p.payment_ref || '', p.payment_status || ''
      ]);
    }
  }
  return rows;
}

function eventSheet(event) {
  const participants = db.prepare(`
    SELECT se.student_id, r.full_name, r.email, r.phone, r.university_type, r.university_name,
           r.course, r.year_of_study, r.payment_ref, r.payment_status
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
    ['Pass ID', 'Student Name', 'Email', 'Phone', 'University Type', 'College', 'Course', 'Year', 'Payment Ref', 'Payment Status'],
    ...participants.map(p => [
      p.student_id || '', p.full_name || '', p.email || '', p.phone || '',
      p.university_type || '', p.university_name || '', p.course || '', p.year_of_study || '',
      p.payment_ref || '', p.payment_status || ''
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

function publicStudent(reg, enrolled) {
  return {
    student_id: reg.student_id,
    full_name: reg.full_name,
    university_type: reg.university_type,
    university_name: reg.university_name || '',
    course: reg.course || '',
    year_of_study: reg.year_of_study || '',
    payment_status: reg.payment_status,
    created_at: reg.created_at,
    enrolled_events: enrolled
  };
}

function enrolledEvents(studentId) {
  return db.prepare('SELECT event_id AS id, event_title AS title FROM student_events WHERE student_id = ? ORDER BY id ASC').all(studentId);
}

/* Public self-registration on the fest website. */
function submitRegistration(body) {
  const settings = getSettings();
  if (settings.registration_open !== undefined && !bool(settings.registration_open)) {
    throw new HttpError(403, 'Registration is currently closed.');
  }

  /* Bots fill every field, people never see this one. */
  if (cleanString(body.website, 200)) throw new HttpError(400, 'Could not submit the form. Please try again.');

  const fullName = cleanString(body.full_name, 120).replace(/\s+/g, ' ');
  const email = cleanString(body.email, 200).toLowerCase();
  const phone = normalisePhone(body.phone);
  const gender = cleanString(body.gender, 20).toLowerCase();
  const uniType = universityType(body.university_type);
  const homeCollege = cleanString(settings.college_name, 200);
  const universityName = cleanString(body.university_name, 200) || (uniType === 'internal' ? homeCollege : '');
  const course = cleanString(body.course, 120);
  const year = cleanString(body.year_of_study, 40);
  const roll = cleanString(body.roll_number, 60);
  const city = cleanString(body.city, 80);
  const paymentRef = cleanString(body.payment_ref, 120);

  if (fullName.length < 2) throw new HttpError(400, 'Enter your full name.');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (!phone) throw new HttpError(400, 'Enter a valid 10-digit mobile number.');
  if (!GENDERS.has(gender)) throw new HttpError(400, 'Choose a valid gender option.');
  if (!universityName) throw new HttpError(400, 'Enter your university or college name.');
  if (!course) throw new HttpError(400, 'Enter your course, for example B.Tech CSE or BBA.');
  if (!year) throw new HttpError(400, 'Choose your year of study.');
  if (!bool(body.consent)) throw new HttpError(400, 'Please accept the fest rules to continue.');

  const publishedEvents = db.prepare('SELECT id, title, registration_open FROM events WHERE is_published = 1').all();
  const ids = [...new Set((Array.isArray(body.selected_event_ids) ? body.selected_event_ids : []).map(v => int(v)).filter(Boolean))];
  const max = Math.min(int(settings.max_events_per_student, 5), publishedEvents.length);
  const min = Math.min(int(settings.min_events_per_student, 3), max);
  if (!publishedEvents.length) throw new HttpError(409, 'No events are open for registration yet.');
  if (ids.length < min || ids.length > max) {
    throw new HttpError(400, `Choose between ${min} and ${max} events.`);
  }
  const chosen = publishedEvents.filter(e => ids.includes(Number(e.id)));
  if (chosen.length !== ids.length) throw new HttpError(400, 'One of the selected events is no longer available. Refresh and try again.');
  const closed = chosen.find(e => !bool(e.registration_open));
  if (closed) throw new HttpError(400, `Registration for “${closed.title}” is closed. Pick another event.`);

  if (findRegistrationByEmail(email)) {
    throw new HttpError(409, 'This email is already registered. Use “Check your pass” below with your pass ID, or contact the organisers.');
  }
  if (db.prepare('SELECT 1 FROM registrations WHERE phone = ?').get(phone)) {
    throw new HttpError(409, 'This mobile number is already registered. Use “Check your pass” below, or contact the organisers.');
  }

  const studentId = transaction(() => {
    const id = nextStudentId();
    db.prepare(`
      INSERT INTO registrations (
        student_id, full_name, email, phone, gender, university_type, university_name,
        course, year_of_study, roll_number, city, payment_ref, payment_status, source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'website', ?)
    `).run(id, fullName, email, phone, gender, uniType, universityName, course, year, roll, city, paymentRef, nowIso());
    const link = db.prepare('INSERT OR IGNORE INTO student_events (student_id, event_id, event_title) VALUES (?, ?, ?)');
    for (const event of chosen) link.run(id, event.id, event.title);
    return id;
  });

  const student = db.prepare('SELECT * FROM registrations WHERE student_id = ?').get(studentId);
  return {
    success: true,
    message: 'You are registered. Save your pass ID and show it at the entry desk.',
    student: { ...publicStudent(student, enrolledEvents(studentId)), email: student.email, phone: student.phone }
  };
}

/* Looking up a pass needs the pass ID AND the email used to register,
   so nobody can read other students' details by guessing IDs. */
function lookupPass(body) {
  const passId = cleanString(body.pass_id, 40).toUpperCase();
  const email = cleanString(body.email, 200).toLowerCase();
  if (!passId || !email) throw new HttpError(400, 'Enter your pass ID and the email you registered with.');
  const reg = db.prepare('SELECT * FROM registrations WHERE student_id = ? AND lower(email) = ?').get(passId, email);
  if (!reg) throw new HttpError(404, 'No pass matches that pass ID and email.');
  return { registered: true, student: publicStudent(reg, enrolledEvents(reg.student_id)) };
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
  const method = String(req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.writeHead(204, { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' });
    return res.end();
  }

  /* A malformed URL such as /%E0%A4%A must not crash the process. */
  let parsedUrl;
  let pathname;
  try {
    parsedUrl = url.parse(req.url, true);
    pathname = decodeURIComponent(parsedUrl.pathname || '/');
  } catch {
    return sendJson(res, 400, { error: 'Malformed URL.' });
  }

  /* Any admin write can change public content: drop the cached bundle when it finishes. */
  if (method !== 'GET' && pathname.startsWith('/api/admin/')) {
    invalidateBundle();
    res.on('finish', invalidateBundle);
  }

  try {
    /* ---------- uploaded images ---------- */
    if (pathname.startsWith('/uploads/') && method === 'GET') {
      const name = pathname.slice('/uploads/'.length);
      if (!/^[a-z0-9._-]+$/i.test(name)) return sendJson(res, 400, { error: 'Invalid file name.' });
      const filePath = path.join(UPLOAD_DIR, name);
      if (!filePath.startsWith(UPLOAD_DIR + path.sep) || !fs.existsSync(filePath)) return sendJson(res, 404, { error: 'File not found.' });
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'public, max-age=604800, immutable',
        ...SECURITY_HEADERS,
        'Access-Control-Allow-Origin': '*'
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
        venue: e.venue, starts_at: e.starts_at, when_note: e.when_note, team_size: e.team_size,
        registration_open: e.registration_open
      }));
      return sendJson(res, 200, {
        short_name: bundle.settings.short_name,
        edition: bundle.settings.edition,
        fest_name: [bundle.settings.short_name, bundle.settings.edition].filter(Boolean).join(' '),
        college_name: bundle.settings.college_name,
        contact_email: bundle.settings.contact_email,
        contact_phone: bundle.settings.contact_phone,
        registration_fee: settings.registration_fee || '',
        min_events: Math.min(int(settings.min_events_per_student, 3), Math.max(1, events.length)),
        max_events: Math.min(int(settings.max_events_per_student, 5), Math.max(1, events.length)),
        registration_open: settings.registration_open === undefined ? true : bool(settings.registration_open),
        instructions: settings.registration_instructions || '',
        available_events: events
      });
    }

    if (pathname === '/api/registration/submit' && method === 'POST') {
      rateLimit(req, 'register', 60, 15 * 60 * 1000); // generous: a campus shares one IP
      return sendJson(res, 201, submitRegistration(await readBody(req)));
    }

    if (pathname === '/api/registration/status' && method === 'POST') {
      rateLimit(req, 'pass-lookup', 60, 15 * 60 * 1000);
      return sendJson(res, 200, lookupPass(await readBody(req)));
    }

    /* ---------- admin auth ---------- */
    if (pathname === '/api/admin/login' && method === 'POST') {
      rateLimit(req, 'login', 10, 15 * 60 * 1000);
      const body = await readBody(req);
      const username = cleanString(body.username, 80);
      const password = String(body.password || '');
      const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
      if (!admin || !verifyPassword(password, admin.password_hash)) {
        throw new HttpError(401, 'Invalid admin credentials.');
      }
      resetRateLimit(req, 'login');
      pruneSessions();
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, { username: admin.username, loginTime: Date.now() });
      db.prepare('INSERT OR REPLACE INTO admin_sessions (token, username) VALUES (?, ?)').run(token, admin.username);
      return sendJson(res, 200, {
        success: true,
        token,
        username: admin.username,
        default_password: password === DEFAULT_ADMIN_PASSWORD
      });
    }

    if (pathname === '/api/admin/logout' && method === 'POST') {
      const token = bearerToken(req);
      if (token) dropSession(token);
      return sendJson(res, 200, { success: true });
    }

    if (pathname === '/api/admin/me' && method === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, {
        authenticated: true,
        role: 'admin',
        username: req.admin.username,
        default_password: usingDefaultPassword(req.admin.username || 'admin')
      });
    }

    if (pathname === '/api/admin/password' && method === 'POST') {
      if (!requireAdmin(req, res)) return;
      rateLimit(req, 'password', 10, 15 * 60 * 1000);
      const body = await readBody(req);
      const username = req.admin.username || 'admin';
      const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
      if (!admin || !verifyPassword(String(body.current_password || ''), admin.password_hash)) {
        throw new HttpError(400, 'Current password is incorrect.');
      }
      const next = String(body.new_password || '');
      if (next.length < 8) throw new HttpError(400, 'The new password must be at least 8 characters.');
      if (next === DEFAULT_ADMIN_PASSWORD) throw new HttpError(400, 'Choose a password other than the default one.');
      db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword(next), admin.id);
      /* Sign out every other session that used the old password. */
      const current = bearerToken(req);
      db.prepare('DELETE FROM admin_sessions WHERE username = ? AND token <> ?').run(username, current);
      for (const [token, s] of sessions) if (token !== current && s.username === username) sessions.delete(token);
      return sendJson(res, 200, { success: true, message: 'Password updated. Other devices have been signed out.' });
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
      const fullName = cleanString(body.full_name, 120);
      const email = cleanString(body.email, 200).toLowerCase();
      const phoneRaw = cleanString(body.phone, 40);
      const phone = phoneRaw ? normalisePhone(phoneRaw) : '';
      if (!fullName) throw new HttpError(400, 'Student name is required.');
      if (!EMAIL_RE.test(email)) throw new HttpError(400, 'A valid email is required.');
      if (phoneRaw && !phone) throw new HttpError(400, 'Enter a valid 10-digit mobile number, or leave it empty.');
      if (findRegistrationByEmail(email)) throw new HttpError(409, 'A registration with this email already exists. Edit it instead.');
      const eventIds = (Array.isArray(body.selected_event_ids) ? body.selected_event_ids : []).map(v => int(v)).filter(Boolean);
      const created = transaction(() => {
        const studentId = nextStudentId();
        const result = db.prepare(`
          INSERT INTO registrations (
            student_id, full_name, email, phone, gender, university_type, university_name,
            course, year_of_study, roll_number, city,
            payment_ref, payment_proof_url, payment_status, source, notes, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)
        `).run(
          studentId, fullName, email, phone, cleanString(body.gender, 20), universityType(body.university_type),
          cleanString(body.university_name, 200), cleanString(body.course, 120), cleanString(body.year_of_study, 40),
          cleanString(body.roll_number, 60), cleanString(body.city, 80),
          cleanString(body.payment_ref, 120), cleanString(body.payment_proof_url, 1000),
          paymentState(body.payment_status), cleanString(body.notes, 2000), nowIso()
        );
        const insertLink = db.prepare('INSERT OR IGNORE INTO student_events (student_id, event_id, event_title) VALUES (?, ?, ?)');
        const findEvent = db.prepare('SELECT id, title FROM events WHERE id = ?');
        for (const eventId of eventIds) {
          const event = findEvent.get(eventId);
          if (event) insertLink.run(studentId, event.id, event.title);
        }
        return { id: Number(result.lastInsertRowid), studentId };
      });
      return sendJson(res, 201, { success: true, id: created.id, student_id: created.studentId });
    }

    const adminRegistration = pathname.match(/^\/api\/admin\/registrations\/(\d+)$/);
    if (adminRegistration) {
      if (!requireAdmin(req, res)) return;
      const id = Number(adminRegistration[1]);
      const current = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);
      if (!current) throw new HttpError(404, 'Registration not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        const pick = (key, max) => (body[key] !== undefined ? cleanString(body[key], max) : (current[key] || ''));
        const email = body.email !== undefined ? cleanString(body.email, 200).toLowerCase() : current.email;
        if (!EMAIL_RE.test(email)) throw new HttpError(400, 'A valid email is required.');
        if (email !== String(current.email).toLowerCase()) {
          const clash = db.prepare('SELECT id FROM registrations WHERE lower(email) = ? AND id <> ?').get(email, id);
          if (clash) throw new HttpError(409, 'Another registration already uses this email.');
        }
        let phone = current.phone || '';
        if (body.phone !== undefined) {
          const raw = cleanString(body.phone, 40);
          phone = raw ? normalisePhone(raw) : '';
          if (raw && !phone) throw new HttpError(400, 'Enter a valid 10-digit mobile number, or leave it empty.');
        }
        const fullName = pick('full_name', 120);
        if (!fullName) throw new HttpError(400, 'Student name is required.');
        transaction(() => {
          db.prepare(`
            UPDATE registrations SET full_name = ?, email = ?, phone = ?, gender = ?, university_type = ?, university_name = ?,
              course = ?, year_of_study = ?, roll_number = ?, city = ?,
              payment_ref = ?, payment_proof_url = ?, payment_status = ?, notes = ?, updated_at = ?
            WHERE id = ?
          `).run(
            fullName, email, phone, pick('gender', 20),
            body.university_type !== undefined ? universityType(body.university_type) : current.university_type,
            pick('university_name', 200), pick('course', 120), pick('year_of_study', 40),
            pick('roll_number', 60), pick('city', 80),
            pick('payment_ref', 120), pick('payment_proof_url', 1000),
            body.payment_status !== undefined ? paymentState(body.payment_status, current.payment_status) : current.payment_status,
            pick('notes', 2000), nowIso(), id
          );
          if (Array.isArray(body.selected_event_ids)) {
            db.prepare('DELETE FROM student_events WHERE student_id = ?').run(current.student_id);
            const insert = db.prepare('INSERT OR IGNORE INTO student_events (student_id, event_id, event_title) VALUES (?, ?, ?)');
            const findEvent = db.prepare('SELECT id, title FROM events WHERE id = ?');
            for (const eventId of body.selected_event_ids.map(v => int(v)).filter(Boolean)) {
              const event = findEvent.get(eventId);
              if (event) insert.run(current.student_id, event.id, event.title);
            }
          }
        });
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        transaction(() => {
          db.prepare('DELETE FROM student_events WHERE student_id = ?').run(current.student_id);
          db.prepare('DELETE FROM registrations WHERE id = ?').run(id);
        });
        return sendJson(res, 200, { success: true });
      }
    }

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
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'csv-import', ?)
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
      if (!looksLikeImage(raw, mime)) throw new HttpError(400, 'That file is not a valid ' + allowed[mime].toUpperCase() + ' image.');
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
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Frame-Options': 'DENY',
        'X-Robots-Tag': 'noindex, nofollow',
        ...SECURITY_HEADERS
      });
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
    console.error('[Server error]', method, pathname, error);
    if (res.headersSent) return res.destroy();
    return sendJson(res, 500, { error: 'Something went wrong on the server. Please try again.' });
  }
});

/* Keep running if a request handler throws outside its try/catch. */
process.on('unhandledRejection', err => console.error('[Unhandled rejection]', err));

server.requestTimeout = 60 * 1000;
server.headersTimeout = 30 * 1000;

if (require.main === module) {
  server.listen(PORT, () => {
    console.log('=======================================================');
    console.log(`Daksham API       : http://localhost:${PORT}`);
    console.log(`Admin panel       : http://localhost:${PORT}/admin`);
    console.log(`Public site       : ${PUBLIC_SITE_URL}`);
    if (usingDefaultPassword()) {
      console.log(`WARNING           : admin still uses the default password "${DEFAULT_ADMIN_PASSWORD}". Change it in Fest Settings.`);
    }
    console.log('=======================================================');
  });
}

module.exports = { server };
