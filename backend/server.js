'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const url = require('node:url');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const {
  col, UPLOAD_DIR, ID_CARD_DIR, DEFAULT_ADMIN_PASSWORD, initDb, verifyPassword, hashPassword,
  withTransaction, nextId, nextTicketId, getSettings, getSetting, saveSettings, nowIso
} = require('./src/db.js');
const {
  buildBundle: buildBundleFresh, computeHomepage, settingsObject, toIso, parseArray, bool, int, slugify
} = require('./src/bundle.js');
const { ObjectId } = require('mongodb');
const { parseCsv, toCsv } = require('./src/csv.js');
const { buildXlsx } = require('./src/xlsx.js');

/* The database connects asynchronously. Requests that arrive before it is
   ready wait on this promise rather than failing. */
let dbReady = initDb();
dbReady.catch(err => {
  console.error('[DB] Could not connect to MongoDB:', err.message);
});

const PORT = Number(process.env.PORT || 5000);
const PUBLIC_SITE_URL = process.env.PUBLIC_SITE_URL || 'http://localhost:8000';
// Campus networks often put many students behind one public IP. Keep this
// configurable so the limit can match the actual registration traffic.
const REGISTRATION_RATE_LIMIT = Math.max(1, Number.parseInt(process.env.REGISTRATION_RATE_LIMIT || '300', 10) || 300);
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
async function buildBundle(options) {
  if (options && options.publishedOnly === false) return buildBundleFresh(options);
  if (bundleCache && Date.now() - bundleCache.at < BUNDLE_TTL_MS) return bundleCache.data;
  const data = await buildBundleFresh();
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

async function dropSession(token) {
  sessions.delete(token);
  await col('admin_sessions').deleteOne({ _id: token });
}

/* Sessions live for SESSION_TTL_MS after login. They survive restarts
   because they are stored in the database, and expired rows are removed. */
async function sessionFor(token) {
  if (!token) return null;
  let s = sessions.get(token);
  if (!s) {
    const row = await col('admin_sessions').findOne({ _id: token });
    if (!row) return null;
    s = { username: row.username, loginTime: Date.parse(row.created_at) || 0 };
    sessions.set(token, s);
  }
  if (Date.now() - s.loginTime > SESSION_TTL_MS) {
    await dropSession(token);
    return null;
  }
  return s;
}

async function requireAdmin(req, res) {
  const token = bearerToken(req);
  if (!token) {
    sendJson(res, 401, { error: 'Unauthorized: admin token required.' });
    return false;
  }
  const session = await sessionFor(token);
  if (!session) {
    sendJson(res, 401, { error: 'Session expired. Please log in again.' });
    return false;
  }
  req.admin = session;
  return true;
}

async function pruneSessions() {
  const cutoff = new Date(Date.now() - SESSION_TTL_MS).toISOString();
  await col('admin_sessions').deleteMany({ created_at: { $lt: cutoff } });
  for (const [token, s] of sessions) if (Date.now() - s.loginTime > SESSION_TTL_MS) sessions.delete(token);
}

async function usingDefaultPassword(username = 'admin') {
  const admin = await col('admins').findOne({ username }, { projection: { password_hash: 1 } });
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

/* Indian mobile numbers: accepts +91 / 0 prefixes, spaces and dashes,
   and stores the plain 10 digits. Returns '' when the number is invalid. */
function normalisePhone(value) {
  let digits = String(value || '').replace(/\D+/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : '';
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

async function uniqueSlug(base, collection, id) {
  const root = slugify(base);
  let candidate = root;
  let n = 2;
  while (true) {
    const found = await col(collection).findOne({ slug: candidate }, { projection: { id: 1 } });
    if (!found || (id && Number(found.id) === Number(id))) return candidate;
    candidate = `${root}-${n}`;
    n += 1;
  }
}

function isoOrNull(value) {
  return value ? toIso(value) : null;
}

async function dayLabelFor(dateStr) {
  const start = await getSetting('start_date', '');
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

/* =====================================================================
   students: fest registration, payment check and tickets
   ===================================================================== */

const UNIVERSITY_TYPES = new Set(['geu', 'other']);
const STUDENT_STATES = new Set(['pending', 'approved', 'rejected']);

/* 'geu' = this university's own students, 'other' = any outside college. */
function universityType(value) {
  const v = cleanString(value, 20).toLowerCase();
  return UNIVERSITY_TYPES.has(v) ? v : 'other';
}

function studentState(value, fallback = 'pending') {
  const v = cleanString(value, 20).toLowerCase();
  return STUDENT_STATES.has(v) ? v : fallback;
}

/* A UTR / transaction reference as printed by UPI apps: 12 digits for most
   banks, but other lengths exist, so accept 6-30 letters and digits. */
function normaliseUtr(value) {
  const v = cleanString(value, 40).toUpperCase().replace(/[\s-]+/g, '');
  return /^[A-Z0-9]{6,30}$/.test(v) ? v : '';
}

/* The fee each student type pays, read live from Fest Settings. */
function feeFor(settings, type) {
  const raw = type === 'geu' ? settings.fee_internal : settings.fee_external;
  const amount = Number(String(raw == null ? '' : raw).replace(/[^0-9.]/g, ''));
  if (Number.isFinite(amount) && amount >= 0) return Math.round(amount);
  return type === 'geu' ? 50 : 150;
}

async function paymentConfig() {
  const settings = await getSettings();
  return {
    settings,
    fee_internal: feeFor(settings, 'geu'),
    fee_external: feeFor(settings, 'other'),
    currency_symbol: cleanString(settings.currency_symbol, 5) || '\u20b9',
    upi_id: cleanString(settings.upi_id, 120),
    upi_payee_name: cleanString(settings.upi_payee_name, 120),
    upi_qr_url: cleanString(settings.upi_qr_url, 1000)
  };
}

/* What a student may see about their own registration. Never includes the
   stored ID card path or another student's details. */
function selfView(student) {
  return {
    ticket_id: student.ticket_id || null,
    full_name: student.full_name,
    email: student.email,
    phone: student.phone,
    university_type: student.university_type,
    university_name: student.university_name || '',
    enrollment_number: student.enrollment_number || '',
    amount: student.amount,
    utr: student.utr || '',
    status: student.status,
    reject_reason: student.status === 'rejected' ? (student.reject_reason || '') : '',
    checked_in_at: student.checked_in_at || null,
    created_at: student.created_at
  };
}

/* Saves an ID card photo outside the public folder, under a random name. */
function saveIdCard(dataUrl) {
  const match = String(dataUrl || '').match(/^data:([a-z0-9/+.-]+);base64,(.+)$/i);
  if (!match) throw new HttpError(400, 'Upload a photo of your college ID card.');
  const mime = match[1].toLowerCase();
  const allowed = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  if (!allowed[mime]) throw new HttpError(400, 'The ID card must be a JPG, PNG or WebP image.');
  const raw = Buffer.from(match[2], 'base64');
  if (!raw.length) throw new HttpError(400, 'The ID card image is empty.');
  if (raw.length > 3 * 1024 * 1024) throw new HttpError(413, 'Keep the ID card photo under 3 MB.');
  if (!looksLikeImage(raw, mime)) throw new HttpError(400, 'That file is not a valid image.');
  const filename = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${allowed[mime]}`;
  fs.writeFileSync(path.join(ID_CARD_DIR, filename), raw);
  return filename;
}

/* ---------- public: register for the fest ---------- */
async function submitRegistration(body) {
  const config = await paymentConfig();
  const settings = config.settings;
  if (settings.registration_open !== undefined && !bool(settings.registration_open)) {
    throw new HttpError(403, 'Registration is currently closed.');
  }

  /* Bots fill every field; people never see this one. */
  if (cleanString(body.website, 200)) throw new HttpError(400, 'Could not submit the form. Please try again.');

  const fullName = cleanString(body.full_name, 120).replace(/\s+/g, ' ');
  const email = cleanString(body.email, 200).toLowerCase();
  const phone = normalisePhone(body.phone);
  const uniType = universityType(body.university_type);
  const homeCollege = cleanString(settings.college_name, 200) || 'Graphic Era University';
  const universityName = uniType === 'geu' ? homeCollege : cleanString(body.university_name, 200);
  const enrollment = cleanString(body.enrollment_number, 60);
  const utr = normaliseUtr(body.utr);

  if (fullName.length < 2) throw new HttpError(400, 'Enter your full name.');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  if (!phone) throw new HttpError(400, 'Enter a valid 10-digit mobile number.');
  if (!universityName) throw new HttpError(400, 'Enter your college or university name.');
  if (!utr) throw new HttpError(400, 'Enter the UTR / transaction ID from your payment app.');
  if (!bool(body.consent)) throw new HttpError(400, 'Please accept the fest rules to continue.');

  /* Check for duplicates before writing the image to disk. */
  const existing = await col('students').findOne(
    { $or: [{ email }, { phone }] },
    { projection: { email: 1, phone: 1 } }
  );
  if (existing) {
    throw new HttpError(409, existing.email === email
      ? 'This email is already registered. Use \u201cCheck my registration\u201d to see its status.'
      : 'This mobile number is already registered. Use \u201cCheck my registration\u201d to see its status.');
  }
  if (await col('students').findOne({ utr }, { projection: { _id: 1 } })) {
    throw new HttpError(409, 'That UTR / transaction ID has already been used. Check the number and try again.');
  }

  const idCard = saveIdCard(body.id_card);
  const amount = uniType === 'geu' ? config.fee_internal : config.fee_external;
  const now = nowIso();

  const doc = {
    ticket_id: null,
    full_name: fullName,
    email,
    phone,
    university_type: uniType,
    university_name: universityName,
    enrollment_number: enrollment,
    id_card_file: idCard,
    amount,
    utr,
    status: 'pending',
    reject_reason: '',
    reviewed_at: null,
    reviewed_by: '',
    checked_in_at: null,
    source: 'website',
    notes: '',
    created_at: now,
    updated_at: now
  };

  try {
    await col('students').insertOne(doc);
  } catch (err) {
    /* A unique index rejected it: another request got in first. */
    try { fs.unlinkSync(path.join(ID_CARD_DIR, idCard)); } catch { /* already gone */ }
    if (err && err.code === 11000) {
      const key = Object.keys(err.keyPattern || {})[0] || '';
      if (key === 'utr') throw new HttpError(409, 'That UTR / transaction ID has already been used.');
      throw new HttpError(409, 'This email or mobile number is already registered.');
    }
    throw err;
  }

  return {
    success: true,
    message: 'Registration received. The organisers will check your payment and issue your ticket ID.',
    student: selfView(doc)
  };
}

/* ---------- public: check my registration ----------
   Needs the phone number AND the email used to register, so nobody can read
   another student's details. */
async function lookupRegistration(body) {
  const phone = normalisePhone(body.phone);
  const email = cleanString(body.email, 200).toLowerCase();
  const enrollment = cleanString(body.enrollment_number, 60);
  if (!phone) throw new HttpError(400, 'Enter the mobile number you registered with.');
  if (!email && !enrollment) throw new HttpError(400, 'Enter your email address or your enrolment number.');

  const query = { phone };
  if (email) query.email = email;
  else query.enrollment_number = enrollment;

  const student = await col('students').findOne(query);
  if (!student) throw new HttpError(404, 'No registration matches those details.');
  return { found: true, student: selfView(student) };
}

/* ---------- admin: approve / reject ----------
   The ticket ID is created only on approval, inside a transaction, so a
   student can never end up with two tickets. */
async function approveStudent(student, adminName) {
  if (student.status === 'approved' && student.ticket_id) {
    return { success: true, message: 'Already approved.', ticket_id: student.ticket_id };
  }
  const ticket = await nextTicketId(student.university_type);
  const result = await col('students').findOneAndUpdate(
    { _id: student._id, $or: [{ ticket_id: null }, { ticket_id: { $exists: false } }] },
    {
      $set: {
        ticket_id: ticket,
        status: 'approved',
        reject_reason: '',
        reviewed_at: nowIso(),
        reviewed_by: adminName || 'admin',
        updated_at: nowIso()
      }
    },
    { returnDocument: 'after' }
  );
  const updated = result && result.value ? result.value : result;
  if (!updated) {
    /* Another admin approved it a moment ago: report that ticket. */
    const fresh = await col('students').findOne({ _id: student._id });
    return { success: true, message: 'Already approved.', ticket_id: fresh ? fresh.ticket_id : null };
  }
  return { success: true, message: `Approved. Ticket ${updated.ticket_id} issued.`, ticket_id: updated.ticket_id };
}

async function rejectStudent(student, reason, adminName) {
  await col('students').updateOne({ _id: student._id }, {
    $set: {
      status: 'rejected',
      reject_reason: cleanString(reason, 500),
      reviewed_at: nowIso(),
      reviewed_by: adminName || 'admin',
      updated_at: nowIso()
    }
  });
  return { success: true, message: 'Registration rejected.' };
}

/* ---------- admin read models ---------- */
async function adminStudents(filter = {}) {
  const rows = await col('students').find(filter).sort({ created_at: -1 }).toArray();
  return rows.map(r => ({
    id: String(r._id),
    ticket_id: r.ticket_id || '',
    full_name: r.full_name,
    email: r.email,
    phone: r.phone,
    university_type: r.university_type,
    university_name: r.university_name || '',
    enrollment_number: r.enrollment_number || '',
    amount: r.amount,
    utr: r.utr || '',
    status: r.status,
    reject_reason: r.reject_reason || '',
    /* An authenticated route, not a public file path. */
    id_card_url: r.id_card_file ? `/api/admin/students/${r._id}/id-card` : '',
    checked_in_at: r.checked_in_at || null,
    reviewed_at: r.reviewed_at || null,
    reviewed_by: r.reviewed_by || '',
    source: r.source || 'website',
    notes: r.notes || '',
    created_at: r.created_at
  }));
}

function studentSheetRows(rows) {
  return [
    ['Ticket ID', 'Name', 'Phone', 'Email', 'College', 'Enrolment No.', 'Amount', 'UTR', 'Status', 'Checked In', 'Registered At'],
    ...rows.map(r => [
      r.ticket_id || '', r.full_name, r.phone, r.email, r.university_name,
      r.enrollment_number || '', r.amount, r.utr || '', r.status,
      r.checked_in_at ? 'Yes' : 'No', r.created_at
    ])
  ];
}

/* ---------- stall applications (unchanged feature) ---------- */
async function stallRegistrationData() {
  const [rows, stalls] = await Promise.all([
    col('stall_registrations').find({}).sort({ id: -1 }).toArray(),
    col('stalls').find({}, { projection: { _id: 0, id: 1, name: 1, stall_number: 1 } }).toArray()
  ]);
  const byId = new Map(stalls.map(s => [Number(s.id), s]));
  return rows.map(r => {
    const stall = r.stall_id ? byId.get(Number(r.stall_id)) : null;
    return { ...r, _id: undefined, stall_name: stall ? stall.name : '', stall_number: stall ? stall.stall_number : '' };
  });
}

function stallSheetRowsFrom(stalls, counts) {
  return [
    ['Stall No.', 'Name', 'Category', 'Location', 'Description', 'Contact', 'Published', 'Registrations', 'Created At'],
    ...stalls.map(s => [
      s.stall_number, s.name, s.category, s.location || '', s.description || '',
      s.contact_info || '', bool(s.is_published) ? 'Yes' : 'No', counts.get(Number(s.id)) || 0, s.created_at
    ])
  ];
}

async function stallSheetRows() {
  const stalls = await col('stalls').find({}).sort({ stall_number: 1, id: 1 }).toArray();
  const grouped = await col('stall_registrations').aggregate([
    { $group: { _id: '$stall_id', c: { $sum: 1 } } }
  ]).toArray();
  return stallSheetRowsFrom(stalls, new Map(grouped.map(g => [Number(g._id), g.c])));
}

async function stallRegistrationSheetRows() {
  const rows = [['Stall', 'Stall No.', 'Team / Business', 'Contact Person', 'Email', 'Phone', 'College', 'Description', 'Payment Ref', 'Proof', 'Status', 'Source', 'Registered At']];
  for (const r of await stallRegistrationData()) {
    rows.push([
      r.stall_name || 'Unassigned', r.stall_number || '', r.team_name || '', r.full_name,
      r.email || '', r.phone || '', r.college || '', r.description || '',
      r.payment_ref || '', r.payment_proof_url || '', r.status || '', r.source || '', r.created_at
    ]);
  }
  return rows;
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

  /* Wait for the first connection to MongoDB. If it failed, retry once per
     request rather than serving errors forever. */
  try {
    await dbReady;
  } catch {
    dbReady = initDb();
    try {
      await dbReady;
    } catch (err) {
      return sendJson(res, 503, { error: 'The database is unavailable. Please try again shortly.' });
    }
  }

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
      return sendJson(res, 200, await buildBundle());
    }

    if (pathname === '/api/homepage' && method === 'GET') {
      return sendJson(res, 200, await computeHomepage(await buildBundle()));
    }

    if (pathname === '/api/settings' && method === 'GET') {
      const bundle = await buildBundle();
      return sendJson(res, 200, bundle.settings);
    }

    if (pathname === '/api/events' && method === 'GET') {
      const bundle = await buildBundle();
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
      const event = (await buildBundle()).events.find(e => String(e.id) === key || e.slug === key);
      if (!event) throw new HttpError(404, 'Event not found.');
      return sendJson(res, 200, event);
    }

    if (pathname === '/api/stalls' && method === 'GET') {
      let stalls = (await buildBundle()).stalls;
      if (parsedUrl.query.category) stalls = stalls.filter(s => s.category === parsedUrl.query.category);
      return sendJson(res, 200, stalls);
    }

    const stallDetail = pathname.match(/^\/api\/stalls\/(\d+)$/);
    if (stallDetail && method === 'GET') {
      const stall = (await buildBundle()).stalls.find(s => Number(s.id) === Number(stallDetail[1]));
      if (!stall) throw new HttpError(404, 'Stall not found.');
      return sendJson(res, 200, stall);
    }

    if (pathname === '/api/announcements' && method === 'GET') {
      return sendJson(res, 200, (await buildBundle()).announcements);
    }

    if (pathname === '/api/schedule' && method === 'GET') {
      const schedule = (await buildBundle()).schedule;
      const grouped = { all: schedule };
      for (const item of schedule) {
        const day = item.day || 'Day 1';
        if (!grouped[day]) grouped[day] = [];
        grouped[day].push(item);
      }
      return sendJson(res, 200, grouped);
    }

    if (pathname === '/api/about' && method === 'GET') {
      const bundle = await buildBundle();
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
      const bundle = await buildBundle();
      const config = await paymentConfig();
      const settings = config.settings;
      return sendJson(res, 200, {
        short_name: bundle.settings.short_name,
        edition: bundle.settings.edition,
        fest_name: [bundle.settings.short_name, bundle.settings.edition].filter(Boolean).join(' '),
        college_name: bundle.settings.college_name,
        contact_email: bundle.settings.contact_email,
        contact_phone: bundle.settings.contact_phone,
        registration_open: settings.registration_open === undefined ? true : bool(settings.registration_open),
        instructions: settings.registration_instructions || '',
        /* fees and UPI details, all editable in the admin panel */
        fee_internal: config.fee_internal,
        fee_external: config.fee_external,
        currency_symbol: config.currency_symbol,
        upi_id: config.upi_id,
        upi_payee_name: config.upi_payee_name,
        upi_qr_url: config.upi_qr_url
      });
    }

    if (pathname === '/api/registration/submit' && method === 'POST') {
      rateLimit(req, 'register', REGISTRATION_RATE_LIMIT, 15 * 60 * 1000);
      return sendJson(res, 201, await submitRegistration(await readBody(req)));
    }

    if (pathname === '/api/registration/status' && method === 'POST') {
      rateLimit(req, 'pass-lookup', 60, 15 * 60 * 1000);
      return sendJson(res, 200, await lookupRegistration(await readBody(req)));
    }

    /* ---------- admin auth ---------- */
    if (pathname === '/api/admin/login' && method === 'POST') {
      rateLimit(req, 'login', 10, 15 * 60 * 1000);
      const body = await readBody(req);
      const username = cleanString(body.username, 80);
      const password = String(body.password || '');
      const admin = await col('admins').findOne({ username });
      if (!admin || !verifyPassword(password, admin.password_hash)) {
        throw new HttpError(401, 'Invalid admin credentials.');
      }
      resetRateLimit(req, 'login');
      await pruneSessions();
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(token, { username: admin.username, loginTime: Date.now() });
      await col('admin_sessions').insertOne({
        _id: token,
        username: admin.username,
        created_at: nowIso(),
        expires_at: new Date(Date.now() + SESSION_TTL_MS)
      });
      return sendJson(res, 200, {
        success: true,
        token,
        username: admin.username,
        default_password: password === DEFAULT_ADMIN_PASSWORD
      });
    }

    if (pathname === '/api/admin/logout' && method === 'POST') {
      const token = bearerToken(req);
      if (token) await dropSession(token);
      return sendJson(res, 200, { success: true });
    }

    if (pathname === '/api/admin/me' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      return sendJson(res, 200, {
        authenticated: true,
        role: 'admin',
        username: req.admin.username,
        default_password: await usingDefaultPassword(req.admin.username || 'admin')
      });
    }

    if (pathname === '/api/admin/password' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      rateLimit(req, 'password', 10, 15 * 60 * 1000);
      const body = await readBody(req);
      const username = req.admin.username || 'admin';
      const admin = await col('admins').findOne({ username });
      if (!admin || !verifyPassword(String(body.current_password || ''), admin.password_hash)) {
        throw new HttpError(400, 'Current password is incorrect.');
      }
      const next = String(body.new_password || '');
      if (next.length < 8) throw new HttpError(400, 'The new password must be at least 8 characters.');
      if (next === DEFAULT_ADMIN_PASSWORD) throw new HttpError(400, 'Choose a password other than the default one.');
      await col('admins').updateOne({ _id: admin._id }, { $set: { password_hash: hashPassword(next) } });
      /* Sign out every other session that used the old password. */
      const current = bearerToken(req);
      await col('admin_sessions').deleteMany({ username, _id: { $ne: current } });
      for (const [token, s] of sessions) if (token !== current && s.username === username) sessions.delete(token);
      return sendJson(res, 200, { success: true, message: 'Password updated. Other devices have been signed out.' });
    }

    /* ---------- admin dashboard ---------- */
    if (pathname === '/api/admin/stats' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      const count = (name, filter = {}) => col(name).countDocuments(filter);
      const config = await paymentConfig();
      const [
        totalEvents, publishedEvents, featuredEvents, totalStalls, publishedStalls,
        totalAnnouncements, activeAnnouncements, totalStudents, approved, pending, rejected,
        geuApproved, otherApproved, checkedIn, stallRegs, mediaFiles, teamMembers, sponsors, scheduleSlots
      ] = await Promise.all([
        count('events'), count('events', { is_published: 1 }), count('events', { is_published: 1, is_featured: 1 }),
        count('stalls'), count('stalls', { is_published: 1 }),
        count('announcements'), count('announcements', { is_active: 1 }),
        count('students'), count('students', { status: 'approved' }),
        count('students', { status: 'pending' }), count('students', { status: 'rejected' }),
        count('students', { status: 'approved', university_type: 'geu' }),
        count('students', { status: 'approved', university_type: 'other' }),
        count('students', { checked_in_at: { $ne: null } }),
        count('stall_registrations'), count('media'), count('team_members'), count('sponsors'), count('schedule')
      ]);
      return sendJson(res, 200, {
        total_events: totalEvents,
        published_events: publishedEvents,
        featured_events: featuredEvents,
        total_stalls: totalStalls,
        published_stalls: publishedStalls,
        total_announcements: totalAnnouncements,
        active_announcements: activeAnnouncements,
        total_registrations: totalStudents,
        approved_registrations: approved,
        pending_registrations: pending,
        rejected_registrations: rejected,
        geu_students: geuApproved,
        other_students: otherApproved,
        checked_in: checkedIn,
        /* Revenue counts approved students only. */
        revenue: geuApproved * config.fee_internal + otherApproved * config.fee_external,
        currency_symbol: config.currency_symbol,
        stall_registrations: stallRegs,
        media_files: mediaFiles,
        team_members: teamMembers,
        sponsors,
        schedule_slots: scheduleSlots
      });
    }

    /* ---------- admin settings ---------- */
    if (pathname === '/api/admin/settings' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      return sendJson(res, 200, await getSettings());
    }

    if (pathname === '/api/admin/settings' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const saved = await saveSettings(body);
      return sendJson(res, 200, { success: true, settings: saved });
    }

    /* ---------- admin events ---------- */
    if (pathname === '/api/admin/events' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      return sendJson(res, 200, (await buildBundle({ publishedOnly: false })).events);
    }

    if (pathname === '/api/admin/events' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const title = cleanString(body.title, 200);
      const category = cleanString(body.category, 80);
      if (!title || !category) throw new HttpError(400, 'Event title and category are required.');
      const slug = await uniqueSlug(body.slug || title, 'events');
      const startsAt = isoOrNull(body.starts_at);
      const endsAt = isoOrNull(body.ends_at);
      const id = await nextId('events');
      await col('events').insertOne({
        id,
        slug,
        title,
        category,
        glyph: cleanString(body.glyph, 20),
        short_description: cleanString(body.tagline, 500),
        full_description: String(body.description || ''),
        rules: strArr(body.rules),
        starts_at: startsAt,
        ends_at: endsAt,
        when_note: cleanString(body.when_note, 200),
        duration: cleanString(body.duration, 80),
        venue: cleanString(body.venue, 200),
        image_url: cleanString(body.image_url, 1000),
        registration_url: cleanString(body.registration_url, 1000),
        registration_open: bool(body.registration_open) ? 1 : 0,
        registration_deadline: isoOrNull(body.registration_deadline),
        fee: cleanString(body.entry_fee, 200),
        prize_pool: cleanString(body.prize, 200),
        team_size: cleanString(body.team_size, 120),
        event_type: cleanString(body.event_type, 10) === 'team' ? 'team' : 'solo',
        min_team_size: Math.max(1, int(body.min_team_size, 1)),
        max_team_size: Math.max(1, int(body.max_team_size, 1)),
        max_seats: body.max_seats === '' || body.max_seats == null ? null : int(body.max_seats),
        rounds: jsonArray(body.rounds),
        judging: jsonArray(body.judging),
        skills: strArr(body.skills),
        challenge: cleanString(body.challenge, 1000),
        contact_person: cleanString(body.contact_person, 200),
        contact_phone: cleanString(body.contact_phone, 80),
        is_featured: bool(body.is_featured) ? 1 : 0,
        is_published: body.is_published === false || body.is_published === 0 || body.is_published === '0' ? 0 : 1,
        sort_order: int(body.sort_order),
        created_at: nowIso(),
        updated_at: nowIso()
      });
      return sendJson(res, 201, { success: true, id, slug });
    }

    const adminEvent = pathname.match(/^\/api\/admin\/events\/(\d+)$/);
    if (adminEvent) {
      if (!await requireAdmin(req, res)) return;
      const id = Number(adminEvent[1]);
      const current = await col('events').findOne({ id });
      if (!current) throw new HttpError(404, 'Event not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        const title = body.title !== undefined ? cleanString(body.title, 200) : current.title;
        const slug = body.slug !== undefined ? await uniqueSlug(body.slug || title, 'events', id) : current.slug;
        const keep = (key, value) => (body[key] !== undefined ? value : current[key === 'tagline' ? 'short_description' : key]);
        await col('events').updateOne({ id }, {
          $set: {
            slug,
            title,
            category: body.category !== undefined ? cleanString(body.category, 80) : current.category,
            glyph: body.glyph !== undefined ? cleanString(body.glyph, 20) : current.glyph,
            short_description: body.tagline !== undefined ? cleanString(body.tagline, 500) : current.short_description,
            full_description: body.description !== undefined ? String(body.description || '') : current.full_description,
            rules: body.rules !== undefined ? strArr(body.rules) : current.rules,
            starts_at: body.starts_at !== undefined ? isoOrNull(body.starts_at) : current.starts_at,
            ends_at: body.ends_at !== undefined ? isoOrNull(body.ends_at) : current.ends_at,
            when_note: keep('when_note', cleanString(body.when_note, 200)),
            duration: keep('duration', cleanString(body.duration, 80)),
            venue: keep('venue', cleanString(body.venue, 200)),
            image_url: keep('image_url', cleanString(body.image_url, 1000)),
            registration_url: keep('registration_url', cleanString(body.registration_url, 1000)),
            registration_open: body.registration_open !== undefined ? (bool(body.registration_open) ? 1 : 0) : current.registration_open,
            registration_deadline: body.registration_deadline !== undefined ? isoOrNull(body.registration_deadline) : current.registration_deadline,
            fee: body.entry_fee !== undefined ? cleanString(body.entry_fee, 200) : current.fee,
            prize_pool: body.prize !== undefined ? cleanString(body.prize, 200) : current.prize_pool,
            team_size: keep('team_size', cleanString(body.team_size, 120)),
            event_type: body.event_type !== undefined ? (cleanString(body.event_type, 10) === 'team' ? 'team' : 'solo') : (current.event_type || 'solo'),
            min_team_size: body.min_team_size !== undefined ? Math.max(1, int(body.min_team_size, 1)) : (current.min_team_size || 1),
            max_team_size: body.max_team_size !== undefined ? Math.max(1, int(body.max_team_size, 1)) : (current.max_team_size || 1),
            max_seats: body.max_seats !== undefined ? (body.max_seats === '' || body.max_seats == null ? null : int(body.max_seats)) : (current.max_seats ?? null),
            rounds: body.rounds !== undefined ? jsonArray(body.rounds) : current.rounds,
            judging: body.judging !== undefined ? jsonArray(body.judging) : current.judging,
            skills: body.skills !== undefined ? strArr(body.skills) : current.skills,
            challenge: keep('challenge', cleanString(body.challenge, 1000)),
            contact_person: keep('contact_person', cleanString(body.contact_person, 200)),
            contact_phone: keep('contact_phone', cleanString(body.contact_phone, 80)),
            is_featured: body.is_featured !== undefined ? (bool(body.is_featured) ? 1 : 0) : current.is_featured,
            is_published: body.is_published !== undefined ? (bool(body.is_published) ? 1 : 0) : current.is_published,
            sort_order: body.sort_order !== undefined ? int(body.sort_order) : current.sort_order,
            updated_at: nowIso()
          }
        });
        return sendJson(res, 200, { success: true, message: 'Event updated.', slug });
      }
      if (method === 'DELETE') {
        await col('events').deleteOne({ id });
        await col('student_events').deleteMany({ event_id: id });
        await col('schedule').updateMany({ event_id: id }, { $set: { event_id: null } });
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin stalls ---------- */
    if (pathname === '/api/admin/stalls' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      return sendJson(res, 200, (await buildBundle({ publishedOnly: false })).stalls);
    }

    if (pathname === '/api/admin/stalls' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const name = cleanString(body.name, 200);
      const number = cleanString(body.stall_number, 40);
      if (!name || !number) throw new HttpError(400, 'Stall name and stall number are required.');
      const id = await nextId('stalls');
      await col('stalls').insertOne({
        id,
        name,
        category: cleanString(body.category, 80) || 'General',
        description: String(body.description || ''),
        stall_number: number,
        location: cleanString(body.location, 200),
        image_url: cleanString(body.image_url, 1000),
        contact_info: cleanString(body.contact, 300),
        glyph: cleanString(body.glyph, 20),
        sort_order: int(body.sort_order),
        is_published: body.is_published === false || body.is_published === 0 || body.is_published === '0' ? 0 : 1,
        created_at: nowIso(),
        updated_at: nowIso()
      });
      return sendJson(res, 201, { success: true, id });
    }

    const adminStall = pathname.match(/^\/api\/admin\/stalls\/(\d+)$/);
    if (adminStall) {
      if (!await requireAdmin(req, res)) return;
      const id = Number(adminStall[1]);
      const current = await col('stalls').findOne({ id });
      if (!current) throw new HttpError(404, 'Stall not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        await col('stalls').updateOne({ id }, {
          $set: {
            name: body.name !== undefined ? cleanString(body.name, 200) : current.name,
            category: body.category !== undefined ? cleanString(body.category, 80) : current.category,
            description: body.description !== undefined ? String(body.description || '') : current.description,
            stall_number: body.stall_number !== undefined ? cleanString(body.stall_number, 40) : current.stall_number,
            location: body.location !== undefined ? cleanString(body.location, 200) : current.location,
            image_url: body.image_url !== undefined ? cleanString(body.image_url, 1000) : current.image_url,
            contact_info: body.contact !== undefined ? cleanString(body.contact, 300) : current.contact_info,
            glyph: body.glyph !== undefined ? cleanString(body.glyph, 20) : current.glyph,
            sort_order: body.sort_order !== undefined ? int(body.sort_order) : current.sort_order,
            is_published: body.is_published !== undefined ? (bool(body.is_published) ? 1 : 0) : current.is_published,
            updated_at: nowIso()
          }
        });
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        await col('stalls').deleteOne({ id });
        await col('stall_registrations').updateMany({ stall_id: id }, { $set: { stall_id: null } });
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin announcements ---------- */
    if (pathname === '/api/admin/announcements' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      const rows = await col('announcements').find({}, { projection: { _id: 0 } }).sort({ pinned: -1, id: -1 }).toArray();
      return sendJson(res, 200, rows);
    }

    if (pathname === '/api/admin/announcements' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const title = cleanString(body.title, 200);
      const content = cleanString(body.content, 5000);
      if (!title || !content) throw new HttpError(400, 'Announcement title and content are required.');
      const id = await nextId('announcements');
      await col('announcements').insertOne({
        id,
        title,
        content,
        priority: cleanString(body.priority, 20) || 'normal',
        is_active: body.is_active === false || body.is_active === 0 ? 0 : 1,
        show_banner: bool(body.show_banner) ? 1 : 0,
        show_popup: bool(body.show_popup) ? 1 : 0,
        pinned: bool(body.pinned) ? 1 : 0,
        link_url: cleanString(body.link_url, 1000),
        link_label: cleanString(body.link_label, 120),
        starts_at: isoOrNull(body.starts_at),
        expires_at: isoOrNull(body.expires_at),
        created_at: nowIso(),
        updated_at: nowIso()
      });
      return sendJson(res, 201, { success: true, id });
    }

    const adminAnnouncement = pathname.match(/^\/api\/admin\/announcements\/(\d+)$/);
    if (adminAnnouncement) {
      if (!await requireAdmin(req, res)) return;
      const id = Number(adminAnnouncement[1]);
      const current = await col('announcements').findOne({ id });
      if (!current) throw new HttpError(404, 'Announcement not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        await col('announcements').updateOne({ id }, {
          $set: {
            title: body.title !== undefined ? cleanString(body.title, 200) : current.title,
            content: body.content !== undefined ? cleanString(body.content, 5000) : current.content,
            priority: body.priority !== undefined ? cleanString(body.priority, 20) : current.priority,
            is_active: body.is_active !== undefined ? (bool(body.is_active) ? 1 : 0) : current.is_active,
            show_banner: body.show_banner !== undefined ? (bool(body.show_banner) ? 1 : 0) : current.show_banner,
            show_popup: body.show_popup !== undefined ? (bool(body.show_popup) ? 1 : 0) : current.show_popup,
            pinned: body.pinned !== undefined ? (bool(body.pinned) ? 1 : 0) : current.pinned,
            link_url: body.link_url !== undefined ? cleanString(body.link_url, 1000) : current.link_url,
            link_label: body.link_label !== undefined ? cleanString(body.link_label, 120) : current.link_label,
            starts_at: body.starts_at !== undefined ? isoOrNull(body.starts_at) : current.starts_at,
            expires_at: body.expires_at !== undefined ? isoOrNull(body.expires_at) : current.expires_at,
            updated_at: nowIso()
          }
        });
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        await col('announcements').deleteOne({ id });
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin schedule ---------- */
    if (pathname === '/api/admin/schedule' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      const [rows, events] = await Promise.all([
        col('schedule').find({}, { projection: { _id: 0 } }).sort({ day: 1, starts_at: 1, id: 1 }).toArray(),
        col('events').find({}, { projection: { _id: 0, id: 1, title: 1 } }).toArray()
      ]);
      const byId = new Map(events.map(e => [Number(e.id), e.title]));
      return sendJson(res, 200, rows.map(r => ({ ...r, event_title: r.event_id ? byId.get(Number(r.event_id)) || null : null })));
    }

    if (pathname === '/api/admin/schedule' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const title = cleanString(body.title, 200);
      if (!title) throw new HttpError(400, 'Activity title is required.');
      const startsAt = isoOrNull(body.starts_at) || istStamp(body.date, body.start_time);
      const endsAt = isoOrNull(body.ends_at) || istStamp(body.date, body.end_time) || startsAt;
      if (!startsAt) throw new HttpError(400, 'Pick a date and start time.');
      const day = cleanString(body.day, 20) || await dayLabelFor(startsAt);
      const id = await nextId('schedule');
      await col('schedule').insertOne({
        id,
        day,
        title,
        category: cleanString(body.category, 60),
        event_id: body.event_id ? int(body.event_id) : null,
        starts_at: startsAt,
        ends_at: endsAt,
        start_time: displayTime(startsAt),
        end_time: displayTime(endsAt),
        venue: cleanString(body.venue, 200),
        description: cleanString(body.description, 2000),
        status: cleanString(body.status, 20) || autoStatus(startsAt, endsAt),
        is_published: body.is_published === false || body.is_published === 0 ? 0 : 1,
        sort_order: int(body.sort_order),
        created_at: nowIso(),
        updated_at: nowIso()
      });
      return sendJson(res, 201, { success: true, id });
    }

    const adminSchedule = pathname.match(/^\/api\/admin\/schedule\/(\d+)$/);
    if (adminSchedule) {
      if (!await requireAdmin(req, res)) return;
      const id = Number(adminSchedule[1]);
      const current = await col('schedule').findOne({ id });
      if (!current) throw new HttpError(404, 'Schedule slot not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        const startsAt = body.starts_at !== undefined ? isoOrNull(body.starts_at)
          : (body.date || body.start_time) ? (istStamp(body.date, body.start_time) || current.starts_at) : current.starts_at;
        const endsAt = body.ends_at !== undefined ? isoOrNull(body.ends_at)
          : (body.date || body.end_time) ? (istStamp(body.date, body.end_time) || current.ends_at) : current.ends_at;
        await col('schedule').updateOne({ id }, {
          $set: {
            day: body.day !== undefined ? cleanString(body.day, 20) : (body.date ? await dayLabelFor(body.date) : current.day),
            title: body.title !== undefined ? cleanString(body.title, 200) : current.title,
            category: body.category !== undefined ? cleanString(body.category, 60) : current.category,
            event_id: body.event_id !== undefined ? (body.event_id ? int(body.event_id) : null) : current.event_id,
            starts_at: startsAt,
            ends_at: endsAt,
            start_time: displayTime(startsAt),
            end_time: displayTime(endsAt),
            venue: body.venue !== undefined ? cleanString(body.venue, 200) : current.venue,
            description: body.description !== undefined ? cleanString(body.description, 2000) : current.description,
            status: body.status !== undefined ? cleanString(body.status, 20) : autoStatus(startsAt, endsAt),
            is_published: body.is_published !== undefined ? (bool(body.is_published) ? 1 : 0) : current.is_published,
            sort_order: body.sort_order !== undefined ? int(body.sort_order) : current.sort_order,
            updated_at: nowIso()
          }
        });
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        await col('schedule').deleteOne({ id });
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin categories ---------- */
    if (pathname === '/api/admin/categories' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      const rows = await col('categories').find({}, { projection: { _id: 0 } }).sort({ sort_order: 1, id: 1 }).toArray();
      return sendJson(res, 200, rows);
    }

    if (pathname === '/api/admin/categories' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const name = cleanString(body.name, 100);
      if (!name) throw new HttpError(400, 'Category name is required.');
      const slug = await uniqueSlug(body.slug || name, 'categories');
      const id = await nextId('categories');
      await col('categories').insertOne({ id, slug, name, glyph: cleanString(body.glyph, 10), sort_order: int(body.sort_order) });
      return sendJson(res, 201, { success: true, id, slug });
    }

    const adminCategory = pathname.match(/^\/api\/admin\/categories\/(\d+)$/);
    if (adminCategory) {
      if (!await requireAdmin(req, res)) return;
      const id = Number(adminCategory[1]);
      const current = await col('categories').findOne({ id });
      if (!current) throw new HttpError(404, 'Category not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        await col('categories').updateOne({ id }, {
          $set: {
            name: body.name !== undefined ? cleanString(body.name, 100) : current.name,
            glyph: body.glyph !== undefined ? cleanString(body.glyph, 10) : current.glyph,
            sort_order: body.sort_order !== undefined ? int(body.sort_order) : current.sort_order
          }
        });
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        const used = await col('events').countDocuments({ category: { $regex: `^${String(current.slug).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } });
        if (used > 0) throw new HttpError(409, `${used} event(s) use this category. Move them first.`);
        await col('categories').deleteOne({ id });
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- admin sponsors / team ---------- */
    if (pathname === '/api/admin/sponsors' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      const rows = await col('sponsors').find({}, { projection: { _id: 0 } }).sort({ tier_rank: 1, sort_order: 1, id: 1 }).toArray();
      return sendJson(res, 200, rows);
    }
    if (pathname === '/api/admin/sponsors' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const name = cleanString(body.name, 200);
      if (!name) throw new HttpError(400, 'Sponsor name is required.');
      const id = await nextId('sponsors');
      await col('sponsors').insertOne({
        id, name,
        tier: cleanString(body.tier, 80) || 'Partner',
        tier_rank: int(body.tier_rank, 9),
        logo_url: cleanString(body.logo_url, 1000),
        website_url: cleanString(body.website_url, 1000),
        sort_order: int(body.sort_order)
      });
      return sendJson(res, 201, { success: true, id });
    }
    const adminSponsor = pathname.match(/^\/api\/admin\/sponsors\/(\d+)$/);
    if (adminSponsor) {
      if (!await requireAdmin(req, res)) return;
      const id = Number(adminSponsor[1]);
      if (method === 'DELETE') {
        await col('sponsors').deleteOne({ id });
        return sendJson(res, 200, { success: true });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        await col('sponsors').updateOne({ id }, {
          $set: {
            name: cleanString(body.name, 200),
            tier: cleanString(body.tier, 80),
            tier_rank: int(body.tier_rank, 9),
            logo_url: cleanString(body.logo_url, 1000),
            website_url: cleanString(body.website_url, 1000),
            sort_order: int(body.sort_order)
          }
        });
        return sendJson(res, 200, { success: true });
      }
    }

    if (pathname === '/api/admin/team' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      const rows = await col('team_members').find({}, { projection: { _id: 0 } }).sort({ sort_order: 1, id: 1 }).toArray();
      return sendJson(res, 200, rows);
    }
    if (pathname === '/api/admin/team' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const name = cleanString(body.name, 200);
      if (!name) throw new HttpError(400, 'Team member name is required.');
      const id = await nextId('team_members');
      await col('team_members').insertOne({
        id, name,
        role: cleanString(body.role, 120),
        team_group: cleanString(body.team_group, 80) || 'Team',
        contact: cleanString(body.contact, 200),
        photo_url: cleanString(body.photo_url, 1000),
        sort_order: int(body.sort_order)
      });
      return sendJson(res, 201, { success: true, id });
    }
    const adminTeam = pathname.match(/^\/api\/admin\/team\/(\d+)$/);
    if (adminTeam) {
      if (!await requireAdmin(req, res)) return;
      const id = Number(adminTeam[1]);
      if (method === 'DELETE') {
        await col('team_members').deleteOne({ id });
        return sendJson(res, 200, { success: true });
      }
      if (method === 'PUT') {
        const body = await readBody(req);
        await col('team_members').updateOne({ id }, {
          $set: {
            name: cleanString(body.name, 200),
            role: cleanString(body.role, 120),
            team_group: cleanString(body.team_group, 80),
            contact: cleanString(body.contact, 200),
            photo_url: cleanString(body.photo_url, 1000),
            sort_order: int(body.sort_order)
          }
        });
        return sendJson(res, 200, { success: true });
      }
    }

    /* =====================================================================
       admin: fest registrations (students)
       ===================================================================== */

    /* The list the admin panel shows. ?status=pending narrows it. */
    if ((pathname === '/api/admin/students' || pathname === '/api/admin/registrations') && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      const filter = {};
      const wanted = cleanString(parsedUrl.query.status, 20).toLowerCase();
      if (STUDENT_STATES.has(wanted)) filter.status = wanted;
      const type = cleanString(parsedUrl.query.type, 20).toLowerCase();
      if (UNIVERSITY_TYPES.has(type)) filter.university_type = type;
      return sendJson(res, 200, await adminStudents(filter));
    }

    /* An ID card photo, served only to a logged-in admin. */
    const idCardRoute = pathname.match(/^\/api\/admin\/students\/([a-f0-9]{24})\/id-card$/i);
    if (idCardRoute && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      const student = await col('students').findOne({ _id: new ObjectId(idCardRoute[1]) }, { projection: { id_card_file: 1 } });
      if (!student || !student.id_card_file) throw new HttpError(404, 'No ID card on file.');
      const fileName = path.basename(String(student.id_card_file));
      const filePath = path.join(ID_CARD_DIR, fileName);
      if (!filePath.startsWith(ID_CARD_DIR + path.sep) || !fs.existsSync(filePath)) {
        throw new HttpError(404, 'The ID card image is missing from storage.');
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        /* Personal document: never cached by shared caches, never indexed. */
        'Cache-Control': 'private, no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        ...SECURITY_HEADERS
      });
      return fs.createReadStream(filePath).pipe(res);
    }

    /* Approve, reject or check in one student. */
    const studentAction = pathname.match(/^\/api\/admin\/students\/([a-f0-9]{24})\/(approve|reject|check-in|undo-check-in)$/i);
    if (studentAction && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const student = await col('students').findOne({ _id: new ObjectId(studentAction[1]) });
      if (!student) throw new HttpError(404, 'Registration not found.');
      const action = studentAction[2].toLowerCase();
      const adminName = req.admin.username || 'admin';

      if (action === 'approve') {
        return sendJson(res, 200, await approveStudent(student, adminName));
      }
      if (action === 'reject') {
        const body = await readBody(req);
        return sendJson(res, 200, await rejectStudent(student, body.reason, adminName));
      }
      if (action === 'check-in') {
        if (student.status !== 'approved') throw new HttpError(400, 'Only approved students can be checked in.');
        if (student.checked_in_at) {
          throw new HttpError(409, `Already checked in at ${student.checked_in_at}.`, { checked_in_at: student.checked_in_at });
        }
        const stamp = nowIso();
        const done = await col('students').updateOne(
          { _id: student._id, checked_in_at: null },
          { $set: { checked_in_at: stamp, updated_at: stamp } }
        );
        if (!done.modifiedCount) throw new HttpError(409, 'That ticket was just checked in on another device.');
        return sendJson(res, 200, { success: true, message: 'Checked in.', checked_in_at: stamp });
      }
      /* undo-check-in: for a mistaken scan at the gate */
      await col('students').updateOne({ _id: student._id }, { $set: { checked_in_at: null, updated_at: nowIso() } });
      return sendJson(res, 200, { success: true, message: 'Check-in undone.' });
    }

    /* Look a ticket up at the gate, by ticket ID. */
    if (pathname === '/api/admin/students/scan' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const ticket = cleanString(body.ticket_id, 40).toUpperCase();
      if (!ticket) throw new HttpError(400, 'Enter or scan a ticket ID.');
      const student = await col('students').findOne({ ticket_id: ticket });
      if (!student) throw new HttpError(404, 'No ticket matches that ID.');
      return sendJson(res, 200, {
        found: true,
        student: {
          id: String(student._id),
          ticket_id: student.ticket_id,
          full_name: student.full_name,
          university_type: student.university_type,
          university_name: student.university_name || '',
          status: student.status,
          checked_in_at: student.checked_in_at || null
        }
      });
    }

    /* Edit or delete one registration. */
    const adminStudent = pathname.match(/^\/api\/admin\/(?:students|registrations)\/([a-f0-9]{24})$/i);
    if (adminStudent) {
      if (!await requireAdmin(req, res)) return;
      const _id = new ObjectId(adminStudent[1]);
      const current = await col('students').findOne({ _id });
      if (!current) throw new HttpError(404, 'Registration not found.');

      if (method === 'PUT') {
        const body = await readBody(req);
        const pick = (key, max) => (body[key] !== undefined ? cleanString(body[key], max) : (current[key] || ''));
        const email = body.email !== undefined ? cleanString(body.email, 200).toLowerCase() : current.email;
        if (!EMAIL_RE.test(email)) throw new HttpError(400, 'A valid email is required.');
        let phone = current.phone;
        if (body.phone !== undefined) {
          phone = normalisePhone(body.phone);
          if (!phone) throw new HttpError(400, 'Enter a valid 10-digit mobile number.');
        }
        const fullName = pick('full_name', 120);
        if (!fullName) throw new HttpError(400, 'Student name is required.');
        const clash = await col('students').findOne({
          _id: { $ne: _id },
          $or: [{ email }, { phone }]
        }, { projection: { email: 1 } });
        if (clash) throw new HttpError(409, 'Another registration already uses that email or mobile number.');

        const update = {
          full_name: fullName,
          email,
          phone,
          university_type: body.university_type !== undefined ? universityType(body.university_type) : current.university_type,
          university_name: pick('university_name', 200),
          enrollment_number: pick('enrollment_number', 60),
          notes: pick('notes', 2000),
          updated_at: nowIso()
        };
        if (body.amount !== undefined) update.amount = Math.max(0, int(body.amount));
        if (body.utr !== undefined) {
          const utr = normaliseUtr(body.utr);
          if (!utr) throw new HttpError(400, 'Enter a valid UTR / transaction ID.');
          if (utr !== current.utr) {
            const used = await col('students').findOne({ utr, _id: { $ne: _id } }, { projection: { _id: 1 } });
            if (used) throw new HttpError(409, 'Another registration already uses that UTR.');
          }
          update.utr = utr;
        }
        /* Status is changed through approve / reject, not by editing a field,
           so a ticket is only ever issued by the approval path. */
        try {
          await col('students').updateOne({ _id }, { $set: update });
        } catch (err) {
          if (err && err.code === 11000) throw new HttpError(409, 'Another registration already uses those details.');
          throw err;
        }
        return sendJson(res, 200, { success: true });
      }

      if (method === 'DELETE') {
        if (current.id_card_file) {
          const filePath = path.join(ID_CARD_DIR, path.basename(String(current.id_card_file)));
          if (filePath.startsWith(ID_CARD_DIR + path.sep)) {
            try { fs.unlinkSync(filePath); } catch { /* already gone */ }
          }
        }
        await col('student_events').deleteMany({ student_ref: String(_id) });
        await col('students').deleteOne({ _id });
        return sendJson(res, 200, { success: true });
      }
    }

    if (pathname === '/api/admin/stall-registrations' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      return sendJson(res, 200, stallRegistrationData());
    }

    if (pathname === '/api/admin/stall-registrations' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      const fullName = cleanString(body.full_name, 200);
      if (!fullName) throw new HttpError(400, 'Contact person name is required.');
      const id = await nextId('stall_registrations');
      await col('stall_registrations').insertOne({
        id,
        stall_id: body.stall_id ? int(body.stall_id) : null,
        team_name: cleanString(body.team_name, 200),
        full_name: fullName,
        email: cleanString(body.email, 200).toLowerCase(),
        phone: cleanString(body.phone, 40),
        college: cleanString(body.college, 200),
        description: cleanString(body.description, 2000),
        payment_ref: cleanString(body.payment_ref, 120),
        payment_proof_url: cleanString(body.payment_proof_url, 1000),
        status: cleanString(body.status, 20) || 'pending',
        source: 'admin',
        created_at: nowIso(),
        updated_at: nowIso()
      });
      return sendJson(res, 201, { success: true, id });
    }

    const adminStallReg = pathname.match(/^\/api\/admin\/stall-registrations\/(\d+)$/);
    if (adminStallReg) {
      if (!await requireAdmin(req, res)) return;
      const id = Number(adminStallReg[1]);
      const current = await col('stall_registrations').findOne({ id });
      if (!current) throw new HttpError(404, 'Stall registration not found.');
      if (method === 'PUT') {
        const body = await readBody(req);
        await col('stall_registrations').updateOne({ id }, {
          $set: {
            stall_id: body.stall_id !== undefined ? (body.stall_id ? int(body.stall_id) : null) : current.stall_id,
            team_name: body.team_name !== undefined ? cleanString(body.team_name, 200) : current.team_name,
            full_name: body.full_name !== undefined ? cleanString(body.full_name, 200) : current.full_name,
            email: body.email !== undefined ? cleanString(body.email, 200).toLowerCase() : current.email,
            phone: body.phone !== undefined ? cleanString(body.phone, 40) : current.phone,
            college: body.college !== undefined ? cleanString(body.college, 200) : current.college,
            description: body.description !== undefined ? cleanString(body.description, 2000) : current.description,
            payment_ref: body.payment_ref !== undefined ? cleanString(body.payment_ref, 120) : current.payment_ref,
            payment_proof_url: body.payment_proof_url !== undefined ? cleanString(body.payment_proof_url, 1000) : current.payment_proof_url,
            status: body.status !== undefined ? cleanString(body.status, 20) : current.status,
            updated_at: nowIso()
          }
        });
        return sendJson(res, 200, { success: true });
      }
      if (method === 'DELETE') {
        await col('stall_registrations').deleteOne({ id });
        return sendJson(res, 200, { success: true });
      }
    }

    /* ---------- stall application import (CSV) ---------- */
    if (pathname === '/api/admin/import/stalls' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
      const body = await readBody(req);
      if (!body.csv) throw new HttpError(400, 'Upload a CSV first.');
      const rows = parseCsv(String(body.csv));
      if (rows.length < 2) throw new HttpError(400, 'The CSV is empty.');
      const map = headerMap(rows[0]);
      let imported = 0;
      let skipped = 0;
      const docs = [];
      for (const row of rows.slice(1)) {
        const get = key => (map[key] === undefined ? '' : row[map[key]] || '');
        const email = cleanString(get('email'), 200).toLowerCase();
        const name = cleanString(get('name'), 200);
        if (!email && !name) { skipped += 1; continue; }
        docs.push({
          id: await nextId('stall_registrations'),
          stall_id: null,
          team_name: cleanString(get('college'), 200),
          full_name: name || 'Stall applicant',
          email,
          phone: cleanString(get('phone'), 40),
          college: cleanString(get('college'), 200),
          description: cleanString(get('amount'), 500),
          payment_ref: cleanString(get('ref'), 120),
          payment_proof_url: cleanString(get('proof'), 1000),
          status: body.verify ? 'verified' : 'pending',
          source: 'csv-import',
          created_at: nowIso(),
          updated_at: nowIso()
        });
        imported += 1;
      }
      if (docs.length) await col('stall_registrations').insertMany(docs);
      return sendJson(res, 200, { success: true, imported, skipped });
    }

    /* ---------- media ---------- */
    if (pathname === '/api/admin/media' && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      return sendJson(res, 200, await col('media').find({}, { projection: { _id: 0 } }).sort({ id: -1 }).toArray());
    }

    if (pathname === '/api/admin/upload' && method === 'POST') {
      if (!await requireAdmin(req, res)) return;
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
      const id = await nextId('media');
      await col('media').insertOne({
        id, filename, url, mime, size: raw.length, alt: cleanString(body.alt, 200), created_at: nowIso()
      });
      return sendJson(res, 201, {
        success: true,
        media: { id, filename, url, mime, size: raw.length }
      });
    }

    const adminMedia = pathname.match(/^\/api\/admin\/media\/(\d+)$/);
    if (adminMedia && method === 'DELETE') {
      if (!await requireAdmin(req, res)) return;
      const row = await col('media').findOne({ id: Number(adminMedia[1]) });
      if (!row) throw new HttpError(404, 'File not found.');
      const fileName = path.basename(row.filename);
      const filePath = path.join(UPLOAD_DIR, fileName);
      if (filePath.startsWith(UPLOAD_DIR) && fs.existsSync(filePath)) fs.unlinkSync(filePath);
      await col('media').deleteOne({ id: row.id });
      return sendJson(res, 200, { success: true });
    }

    /* ---------- exports ----------
       Per-event rosters and the master workbook wait until the event list is
       final. These two cover the fest registrations themselves. */
    if (pathname.startsWith('/api/admin/export/') && method === 'GET') {
      if (!await requireAdmin(req, res)) return;
      const stamp = new Date().toISOString().slice(0, 10);

      if (pathname === '/api/admin/export/registrations.csv' || pathname === '/api/admin/export/students.csv') {
        const rows = await adminStudents();
        return sendCsv(res, `Daksham-Registrations-${stamp}.csv`, studentSheetRows(rows));
      }
      if (pathname === '/api/admin/export/registrations.xlsx' || pathname === '/api/admin/export/students.xlsx') {
        const rows = await adminStudents();
        /* One tab for this university, one for everybody else. */
        return sendXlsx(res, `Daksham-Registrations-${stamp}.xlsx`, [
          { name: 'GEU Students', rows: studentSheetRows(rows.filter(r => r.university_type === 'geu')) },
          { name: 'Other University Students', rows: studentSheetRows(rows.filter(r => r.university_type !== 'geu')) }
        ]);
      }
      if (pathname === '/api/admin/export/stalls.csv') {
        return sendCsv(res, `Daksham-Stalls-${stamp}.csv`, await stallSheetRows());
      }
      if (pathname === '/api/admin/export/stalls.xlsx') {
        return sendXlsx(res, `Daksham-Stalls-${stamp}.xlsx`, [{ name: 'Stalls', rows: await stallSheetRows() }]);
      }
      if (pathname === '/api/admin/export/stall-registrations.csv') {
        return sendCsv(res, `Daksham-Stall-Registrations-${stamp}.csv`, await stallRegistrationSheetRows());
      }
      if (pathname === '/api/admin/export/stall-registrations.xlsx') {
        return sendXlsx(res, `Daksham-Stall-Registrations-${stamp}.xlsx`, [{ name: 'Stall Registrations', rows: await stallRegistrationSheetRows() }]);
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
  server.listen(PORT, async () => {
    console.log('=======================================================');
    console.log(`Daksham API       : http://localhost:${PORT}`);
    console.log(`Admin panel       : http://localhost:${PORT}/admin`);
    console.log(`Public site       : ${PUBLIC_SITE_URL}`);
    try { await dbReady; } catch { /* already logged */ }
    if (await usingDefaultPassword().catch(() => false)) {
      console.log(`WARNING           : admin still uses the default password "${DEFAULT_ADMIN_PASSWORD}". Change it in Fest Settings.`);
    }
    console.log('=======================================================');
  });
}

module.exports = { server };
