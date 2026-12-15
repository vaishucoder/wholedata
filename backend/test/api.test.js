'use strict';

/* End-to-end API tests.

   Each run starts the real server on a spare port against a throwaway
   MongoDB database (MONGODB_DB=daksham_test_<random>), which is dropped
   afterwards, so your live data is never touched.

   Needs MONGODB_URI in backend/.env or the environment.
   Run with:  npm test   (from the backend folder) */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { MongoClient } = require('mongodb');

let child;
let base;
let dataDir;
let token;
let dbName;

/* A 1x1 PNG, used wherever a test needs a real image. */
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const ID_CARD = 'data:image/png;base64,' + PNG_BASE64;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    srv.on('error', reject);
  });
}

async function call(method, url, body, headers = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = null;
  const type = res.headers.get('content-type') || '';
  if (type.includes('json')) data = await res.json();
  else data = Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}

const auth = () => ({ Authorization: 'Bearer ' + token });

/* Pulls one file out of a zip (an .xlsx) without any dependency. */
function readZipEntry(buffer, wanted) {
  const zlib = require('node:zlib');
  let at = 0;
  while (at + 30 <= buffer.length) {
    if (buffer.readUInt32LE(at) !== 0x04034b50) break;
    const method = buffer.readUInt16LE(at + 8);
    const compressedSize = buffer.readUInt32LE(at + 18);
    const nameLength = buffer.readUInt16LE(at + 26);
    const extraLength = buffer.readUInt16LE(at + 28);
    const name = buffer.slice(at + 30, at + 30 + nameLength).toString('utf8');
    const start = at + 30 + nameLength + extraLength;
    const body = buffer.slice(start, start + compressedSize);
    if (name === wanted) {
      return (method === 0 ? body : zlib.inflateRawSync(body)).toString('utf8');
    }
    at = start + compressedSize;
  }
  return null;
}


/* A fresh student, so repeated runs never clash on the unique indexes. */
let seq = 0;
function newStudent(extra = {}) {
  seq += 1;
  const tag = crypto.randomBytes(3).toString('hex') + seq;
  return {
    full_name: 'Test Student ' + seq,
    email: 'test' + tag + '@example.com',
    phone: '9' + String(100000000 + (Date.now() % 100000000) + seq).slice(0, 9),
    university_type: 'geu',
    enrollment_number: 'GEU' + tag,
    utr: String(Date.now()).slice(-8) + tag.toUpperCase().slice(0, 4),
    id_card: ID_CARD,
    consent: true,
    ...extra
  };
}

before(async () => {
  if (fs.existsSync(path.join(__dirname, '..', '.env')) && typeof process.loadEnvFile === 'function') {
    try { process.loadEnvFile(path.join(__dirname, '..', '.env')); } catch { /* use real env vars */ }
  }
  assert.ok(process.env.MONGODB_URI, 'MONGODB_URI must be set (backend/.env) to run these tests');

  dbName = 'daksham_test_' + crypto.randomBytes(5).toString('hex');
  const port = await freePort();
  base = 'http://127.0.0.1:' + port;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daksham-test-'));

  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, MONGODB_DB: dbName, PUBLIC_SITE_URL: 'http://localhost:8000' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', d => process.stderr.write('[server] ' + d));

  /* wait for the server to answer, allowing time for the Atlas handshake */
  const deadline = Date.now() + 60000;
  for (;;) {
    try {
      const res = await fetch(base + '/api/health');
      if (res.ok) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('server did not start in time');
    await new Promise(r => setTimeout(r, 400));
  }

  const login = await call('POST', '/api/admin/login', { username: 'admin', password: 'admin123' });
  assert.equal(login.status, 200);
  token = login.data.token;
});

after(async () => {
  if (child) child.kill();
  if (process.env.MONGODB_URI && dbName) {
    const client = new MongoClient(process.env.MONGODB_URI);
    try {
      await client.connect();
      await client.db(dbName).dropDatabase();
    } finally {
      await client.close();
    }
  }
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ---------------------------------------------------------------- public */

test('health check answers', async () => {
  const res = await call('GET', '/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.data.status, 'healthy');
});

test('site bundle has the seeded events and settings', async () => {
  const res = await call('POST', '/rest/v1/rpc/site_bundle', {});
  assert.equal(res.status, 200);
  assert.ok(res.data.events.length >= 5);
  assert.ok(res.data.settings.short_name);
  assert.equal(typeof res.data.settings.fee_internal, 'number');
});

test('registration config exposes the fees and UPI details, not secrets', async () => {
  const res = await call('GET', '/api/registration/config');
  assert.equal(res.status, 200);
  assert.equal(res.data.fee_internal, 50);
  assert.equal(res.data.fee_external, 150);
  assert.ok('upi_id' in res.data);
  assert.ok('upi_qr_url' in res.data);
  assert.ok(!('min_events' in res.data), 'the per-event limits are gone');
});

/* ---------------------------------------------------------- registration */

test('a student of this university registers and pays the internal fee', async () => {
  const res = await call('POST', '/api/registration/submit', newStudent());
  assert.equal(res.status, 201);
  assert.equal(res.data.student.amount, 50);
  assert.equal(res.data.student.status, 'pending');
  assert.equal(res.data.student.ticket_id, null, 'no ticket before approval');
});

test('a student from another college pays the visitor fee', async () => {
  const res = await call('POST', '/api/registration/submit',
    newStudent({ university_type: 'other', university_name: 'Doon College' }));
  assert.equal(res.status, 201);
  assert.equal(res.data.student.amount, 150);
  assert.equal(res.data.student.university_name, 'Doon College');
});

test('registration rejects missing or invalid details', async () => {
  const cases = [
    [{ full_name: '' }, 'name'],
    [{ email: 'not-an-email' }, 'email'],
    [{ phone: '12345' }, 'phone'],
    [{ utr: 'ab' }, 'utr'],
    [{ consent: false }, 'consent'],
    [{ id_card: '' }, 'id card'],
    [{ university_type: 'other', university_name: '' }, 'college name']
  ];
  for (const [patch, label] of cases) {
    const res = await call('POST', '/api/registration/submit', newStudent(patch));
    assert.equal(res.status >= 400 && res.status < 500, true, `${label} should be refused`);
  }
});

test('an ID card that is not really an image is refused', async () => {
  const res = await call('POST', '/api/registration/submit',
    newStudent({ id_card: 'data:image/png;base64,' + Buffer.from('this is not a png').toString('base64') }));
  assert.equal(res.status, 400);
});

test('the honeypot field blocks bots', async () => {
  const res = await call('POST', '/api/registration/submit', newStudent({ website: 'http://spam.example' }));
  assert.equal(res.status, 400);
});

test('the same email, phone or UTR cannot be used twice', async () => {
  const first = newStudent();
  assert.equal((await call('POST', '/api/registration/submit', first)).status, 201);

  const sameEmail = await call('POST', '/api/registration/submit', newStudent({ email: first.email }));
  assert.equal(sameEmail.status, 409);
  assert.match(sameEmail.data.error, /already registered/i);

  const samePhone = await call('POST', '/api/registration/submit', newStudent({ phone: first.phone }));
  assert.equal(samePhone.status, 409);

  const sameUtr = await call('POST', '/api/registration/submit', newStudent({ utr: first.utr }));
  assert.equal(sameUtr.status, 409);
  assert.match(sameUtr.data.error, /UTR/i);
});

/* --------------------------------------------------------- status lookup */

test('checking a registration needs the phone AND the email', async () => {
  const student = newStudent();
  await call('POST', '/api/registration/submit', student);

  const right = await call('POST', '/api/registration/status', { phone: student.phone, email: student.email });
  assert.equal(right.status, 200);
  assert.equal(right.data.student.full_name, student.full_name);

  const wrongEmail = await call('POST', '/api/registration/status', { phone: student.phone, email: 'someone@else.com' });
  assert.equal(wrongEmail.status, 404);

  const phoneOnly = await call('POST', '/api/registration/status', { phone: student.phone });
  assert.equal(phoneOnly.status, 400);
});

test('a status lookup never leaks the stored ID card path', async () => {
  const student = newStudent();
  await call('POST', '/api/registration/submit', student);
  const res = await call('POST', '/api/registration/status', { phone: student.phone, email: student.email });
  const body = JSON.stringify(res.data);
  assert.ok(!body.includes('id_card_file'));
  assert.ok(!body.includes('.png'));
});

/* ----------------------------------------------------------------- admin */

test('admin routes refuse anonymous callers', async () => {
  for (const url of ['/api/admin/students', '/api/admin/stats', '/api/admin/export/registrations.xlsx']) {
    const res = await call('GET', url);
    assert.equal(res.status, 401, url + ' must require a login');
  }
});

test('a bad admin password is refused', async () => {
  const res = await call('POST', '/api/admin/login', { username: 'admin', password: 'wrong-password' });
  assert.equal(res.status, 401);
});

test('approval issues one random, non-sequential ticket', async () => {
  const student = newStudent();
  await call('POST', '/api/registration/submit', student);
  const list = await call('GET', '/api/admin/students?status=pending', undefined, auth());
  const row = list.data.find(r => r.email === student.email);
  assert.ok(row, 'the new registration should be listed as pending');

  const approved = await call('POST', `/api/admin/students/${row.id}/approve`, {}, auth());
  assert.equal(approved.status, 200);
  assert.match(approved.data.ticket_id, /^GEU-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);

  /* approving again must not mint a second ticket */
  const again = await call('POST', `/api/admin/students/${row.id}/approve`, {}, auth());
  assert.equal(again.data.ticket_id, approved.data.ticket_id);

  const seen = await call('POST', '/api/registration/status', { phone: student.phone, email: student.email });
  assert.equal(seen.data.student.ticket_id, approved.data.ticket_id);
  assert.equal(seen.data.student.status, 'approved');
});

test('tickets differ between students and carry the right prefix', async () => {
  const tickets = new Set();
  for (let i = 0; i < 3; i += 1) {
    const student = newStudent(i === 2 ? { university_type: 'other', university_name: 'Doon College' } : {});
    await call('POST', '/api/registration/submit', student);
    const list = await call('GET', '/api/admin/students', undefined, auth());
    const row = list.data.find(r => r.email === student.email);
    const res = await call('POST', `/api/admin/students/${row.id}/approve`, {}, auth());
    assert.match(res.data.ticket_id, i === 2 ? /^EXT-/ : /^GEU-/);
    tickets.add(res.data.ticket_id);
  }
  assert.equal(tickets.size, 3, 'every ticket must be unique');
});

test('rejection records the reason and issues no ticket', async () => {
  const student = newStudent();
  await call('POST', '/api/registration/submit', student);
  const list = await call('GET', '/api/admin/students', undefined, auth());
  const row = list.data.find(r => r.email === student.email);

  const res = await call('POST', `/api/admin/students/${row.id}/reject`, { reason: 'Payment not received' }, auth());
  assert.equal(res.status, 200);

  const seen = await call('POST', '/api/registration/status', { phone: student.phone, email: student.email });
  assert.equal(seen.data.student.status, 'rejected');
  assert.equal(seen.data.student.reject_reason, 'Payment not received');
  assert.equal(seen.data.student.ticket_id, null);
});

test('an ID card is served only to a logged-in admin', async () => {
  const student = newStudent();
  await call('POST', '/api/registration/submit', student);
  const list = await call('GET', '/api/admin/students', undefined, auth());
  const row = list.data.find(r => r.email === student.email);
  assert.ok(row.id_card_url.startsWith('/api/admin/students/'));

  const anonymous = await call('GET', row.id_card_url);
  assert.equal(anonymous.status, 401);

  const asAdmin = await fetch(base + row.id_card_url, { headers: auth() });
  assert.equal(asAdmin.status, 200);
  assert.equal(asAdmin.headers.get('content-type'), 'image/png');
  assert.match(asAdmin.headers.get('cache-control') || '', /no-store/);
});

/* -------------------------------------------------------------- check-in */

test('check-in works once and only for approved students', async () => {
  const student = newStudent();
  await call('POST', '/api/registration/submit', student);
  let list = await call('GET', '/api/admin/students', undefined, auth());
  let row = list.data.find(r => r.email === student.email);

  const tooEarly = await call('POST', `/api/admin/students/${row.id}/check-in`, {}, auth());
  assert.equal(tooEarly.status, 400, 'a pending student cannot be checked in');

  const approved = await call('POST', `/api/admin/students/${row.id}/approve`, {}, auth());
  const ticket = approved.data.ticket_id;

  const scan = await call('POST', '/api/admin/students/scan', { ticket_id: ticket }, auth());
  assert.equal(scan.status, 200);
  assert.equal(scan.data.student.full_name, student.full_name);
  assert.ok(!scan.data.student.phone, 'the gate view shows no personal contact details');

  const first = await call('POST', `/api/admin/students/${row.id}/check-in`, {}, auth());
  assert.equal(first.status, 200);
  const second = await call('POST', `/api/admin/students/${row.id}/check-in`, {}, auth());
  assert.equal(second.status, 409, 'the same ticket cannot be checked in twice');
});

test('an unknown ticket is not found', async () => {
  const res = await call('POST', '/api/admin/students/scan', { ticket_id: 'GEU-ZZZZZZ' }, auth());
  assert.equal(res.status, 404);
});

/* --------------------------------------------------- admin edits & stats */

test('an admin edit cannot duplicate another student\'s email', async () => {
  const a = newStudent();
  const b = newStudent();
  await call('POST', '/api/registration/submit', a);
  await call('POST', '/api/registration/submit', b);
  const list = await call('GET', '/api/admin/students', undefined, auth());
  const rowB = list.data.find(r => r.email === b.email);

  const clash = await call('PUT', `/api/admin/students/${rowB.id}`, { email: a.email }, auth());
  assert.equal(clash.status, 409);
});

test('stats count students and revenue from approved students only', async () => {
  const res = await call('GET', '/api/admin/stats', undefined, auth());
  assert.equal(res.status, 200);
  assert.equal(typeof res.data.revenue, 'number');
  const expected = res.data.geu_students * 50 + res.data.other_students * 150;
  assert.equal(res.data.revenue, expected);
  assert.ok(res.data.total_registrations >= res.data.approved_registrations);
});

test('fees come from settings, so changing them changes the quoted price', async () => {
  const saved = await call('POST', '/api/admin/settings', { fee_internal: '75', fee_external: '200' }, auth());
  assert.equal(saved.status, 200);

  const config = await call('GET', '/api/registration/config');
  assert.equal(config.data.fee_internal, 75);
  assert.equal(config.data.fee_external, 200);

  const student = newStudent();
  const res = await call('POST', '/api/registration/submit', student);
  assert.equal(res.data.student.amount, 75);

  await call('POST', '/api/admin/settings', { fee_internal: '50', fee_external: '150' }, auth());
});

test('registration can be switched off', async () => {
  await call('POST', '/api/admin/settings', { registration_open: '0' }, auth());
  const res = await call('POST', '/api/registration/submit', newStudent());
  assert.equal(res.status, 403);
  await call('POST', '/api/admin/settings', { registration_open: '1' }, auth());
});

/* --------------------------------------------------------------- exports */

test('the Excel export has a tab per student type', async () => {
  const res = await call('GET', '/api/admin/export/registrations.xlsx', undefined, auth());
  assert.equal(res.status, 200);
  assert.ok(res.data.length > 500);
  assert.equal(res.data.slice(0, 2).toString('ascii'), 'PK', 'should be a zip-based xlsx');
  /* An .xlsx is a zip, so read the sheet names out of xl/workbook.xml. */
  const workbook = readZipEntry(res.data, 'xl/workbook.xml');
  assert.ok(workbook, 'the workbook part should be present');
  assert.ok(workbook.includes('GEU Students'), 'a tab for this university');
  assert.ok(workbook.includes('Other University Students'), 'a tab for other colleges');
});

test('the CSV export downloads', async () => {
  const res = await call('GET', '/api/admin/export/registrations.csv', undefined, auth());
  assert.equal(res.status, 200);
  assert.match(res.data.toString('utf8'), /Ticket ID/);
});

/* -------------------------------------------------------------- hardening */

test('a malformed URL gets a clean error, not a crash', async () => {
  const res = await fetch(base + '/%E0%A4%A');
  assert.equal(res.status, 400);
  const still = await call('GET', '/api/health');
  assert.equal(still.status, 200, 'the server keeps running');
});

test('the admin page is not indexable or framable', async () => {
  const res = await fetch(base + '/admin');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(res.headers.get('x-robots-tag') || '', /noindex/);
});

test('an unknown route returns 404 JSON', async () => {
  const res = await call('GET', '/api/does-not-exist');
  assert.equal(res.status, 404);
  assert.ok(res.data.error);
});

/* ------------------------------------------------------------- QR tickets */

test('the ticket QR encoder produces codes a scanner can read', async () => {
  const QR = require('../../frontend/assets/js/qr.js');
  let jsQR;
  try {
    const mod = require('jsqr');
    jsQR = mod.default || mod;
  } catch {
    return; /* decoder not installed: skip rather than fail */
  }

  for (const text of ['GEU-7K3QX9', 'EXT-4M8ZP2', 'GEU-2ABCDE']) {
    const modules = QR.encode(text);
    const n = modules.length;
    const quiet = 4;
    const scale = 4;
    const px = (n + quiet * 2) * scale;
    const data = new Uint8ClampedArray(px * px * 4).fill(255);
    for (let r = 0; r < n; r += 1) {
      for (let c = 0; c < n; c += 1) {
        if (!modules[r][c]) continue;
        for (let y = 0; y < scale; y += 1) {
          for (let x = 0; x < scale; x += 1) {
            const i = (((r + quiet) * scale + y) * px + ((c + quiet) * scale + x)) * 4;
            data[i] = 0; data[i + 1] = 0; data[i + 2] = 0;
          }
        }
      }
    }
    const decoded = jsQR(data, px, px);
    assert.ok(decoded, 'the QR for ' + text + ' should be readable');
    assert.equal(decoded.data, text);
  }
});
