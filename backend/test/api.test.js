'use strict';

/* End-to-end API tests. Each run starts the real server on a spare port
   with a throwaway database, so it never touches fest.db.
   Run with:  npm test   (from the backend folder) */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

let child;
let base;
let dataDir;
let token;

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

const auth = () => ({ Authorization: `Bearer ${token}` });

function student(overrides = {}) {
  return {
    full_name: 'Asha Verma',
    email: 'asha@example.com',
    phone: '+91 98765 43210',
    gender: 'female',
    city: 'Dehradun',
    university_type: 'external',
    university_name: 'Test College',
    course: 'B.Tech CSE',
    year_of_study: '2nd year',
    roll_number: 'R-17',
    consent: true,
    selected_event_ids: [1, 2, 3],
    ...overrides
  };
}

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'daksham-test-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, DB_PATH: '', UPLOAD_DIR: '', ADMIN_PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 100; i += 1) {
    try { const r = await fetch(base + '/api/health'); if (r.ok) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('Server did not start:\n' + log);
});

after(() => {
  if (child) child.kill();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* Windows may hold the file briefly */ }
});

test('health check answers', async () => {
  const r = await call('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.status, 'healthy');
});

test('a malformed URL returns 400 and does not crash the server', async () => {
  const r = await fetch(base + '/api/%E0%A4%A');
  assert.equal(r.status, 400);
  assert.equal((await call('GET', '/api/health')).status, 200);
});

test('public bundle links events to the website registration page', async () => {
  const r = await call('POST', '/rest/v1/rpc/site_bundle', {});
  assert.equal(r.status, 200);
  assert.ok(r.data.events.length >= 3);
  const e = r.data.events[0];
  assert.equal(e.registration_url, `register.html?event=${e.id}`);
  assert.equal(e.registration_open, true);
  assert.equal(r.data.settings.google_form_url, undefined);
});

test('large JSON responses are gzip-compressed when the client asks', async () => {
  const r = await fetch(base + '/rest/v1/rpc/site_bundle', { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(r.headers.get('content-encoding'), 'gzip');
  assert.ok((await r.json()).events);
});

test('registration config has no Google Form fields', async () => {
  const r = await call('GET', '/api/registration/config');
  assert.equal(r.status, 200);
  assert.equal(r.data.google_form_url, undefined);
  assert.equal(r.data.min_events, 3);
  assert.equal(r.data.max_events, 5);
  assert.ok(r.data.available_events.length >= 3);
});

test('registration rejects bad input', async () => {
  const cases = [
    [{ full_name: '' }, /full name/i],
    [{ email: 'not-an-email' }, /email/i],
    [{ phone: '12345' }, /mobile/i],
    [{ course: '' }, /course/i],
    [{ year_of_study: '' }, /year/i],
    [{ consent: false }, /rules/i],
    [{ selected_event_ids: [1, 2] }, /between 3 and 5/i],
    [{ selected_event_ids: [1, 2, 999] }, /no longer available/i],
    [{ gender: 'robot' }, /gender/i]
  ];
  for (const [patch, message] of cases) {
    const r = await call('POST', '/api/registration/submit', student(patch));
    assert.equal(r.status, 400, JSON.stringify(patch));
    assert.match(r.data.error, message);
  }
});

test('the hidden bot field blocks a submission', async () => {
  const r = await call('POST', '/api/registration/submit', student({ website: 'http://spam' }));
  assert.equal(r.status, 400);
});

let passId;
test('a student can register on the website without a payment reference', async () => {
  const r = await call('POST', '/api/registration/submit', student());
  assert.equal(r.status, 201, JSON.stringify(r.data));
  passId = r.data.student.student_id;
  assert.match(passId, /^DAKSHAM-\d{4}$/);
  assert.equal(r.data.student.payment_status, 'pending');
  assert.equal(r.data.student.enrolled_events.length, 3);
  assert.equal(r.data.student.phone, '9876543210', 'phone is stored as 10 digits');
});

test('the same email or phone cannot register twice', async () => {
  const sameEmail = await call('POST', '/api/registration/submit', student({ phone: '9123456780' }));
  assert.equal(sameEmail.status, 409);
  assert.doesNotMatch(sameEmail.data.error, /DAKSHAM-/, 'must not leak the pass ID');
  const samePhone = await call('POST', '/api/registration/submit', student({ email: 'other@example.com', phone: '09876543210' }));
  assert.equal(samePhone.status, 409);
});

test('a pass can only be looked up with the matching pass ID and email', async () => {
  const old = await call('GET', `/api/registration/status/${passId}`);
  assert.equal(old.status, 404, 'the old open lookup by ID is gone');
  const wrong = await call('POST', '/api/registration/status', { pass_id: passId, email: 'someone@else.com' });
  assert.equal(wrong.status, 404);
  const ok = await call('POST', '/api/registration/status', { pass_id: passId.toLowerCase(), email: 'ASHA@example.com' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.student.full_name, 'Asha Verma');
  assert.equal(ok.data.student.phone, undefined, 'lookup does not expose the phone number');
  assert.equal(ok.data.student.email, undefined, 'lookup does not expose the email');
});

test('Google Form webhook and import routes are gone', async () => {
  assert.equal((await call('POST', '/api/webhooks/google-form', {})).status, 404);
  assert.equal((await call('GET', '/api/registration/lookup?email=a@b.co&ref=x')).status, 404);
});

test('admin routes need a valid login', async () => {
  assert.equal((await call('GET', '/api/admin/registrations')).status, 401);
  assert.equal((await call('GET', '/api/admin/registrations', undefined, { Authorization: 'Bearer nope' })).status, 401);
  const bad = await call('POST', '/api/admin/login', { username: 'admin', password: 'wrong' });
  assert.equal(bad.status, 401);
});

test('admin login reports the default password', async () => {
  const r = await call('POST', '/api/admin/login', { username: 'admin', password: 'admin123' });
  assert.equal(r.status, 200);
  assert.equal(r.data.default_password, true);
  token = r.data.token;
  const me = await call('GET', '/api/admin/me', undefined, auth());
  assert.equal(me.data.default_password, true);
});

test('admin sees the new student fields and can verify payment', async () => {
  const list = await call('GET', '/api/admin/registrations', undefined, auth());
  assert.equal(list.status, 200);
  const reg = list.data.find(r => r.student_id === passId);
  assert.equal(reg.course, 'B.Tech CSE');
  assert.equal(reg.year_of_study, '2nd year');
  assert.equal(reg.city, 'Dehradun');
  assert.equal(reg.source, 'website');

  const bogus = await call('PUT', `/api/admin/registrations/${reg.id}`, { payment_status: 'hacked' }, auth());
  assert.equal(bogus.status, 200);
  let again = (await call('GET', '/api/admin/registrations', undefined, auth())).data.find(r => r.id === reg.id);
  assert.equal(again.payment_status, 'pending', 'unknown payment states are ignored');

  await call('PUT', `/api/admin/registrations/${reg.id}`, { payment_status: 'verified' }, auth());
  again = (await call('GET', '/api/admin/registrations', undefined, auth())).data.find(r => r.id === reg.id);
  assert.equal(again.payment_status, 'verified');
});

test('admin cannot give two students the same email', async () => {
  const created = await call('POST', '/api/admin/registrations', { full_name: 'Walk In', email: 'walkin@example.com', selected_event_ids: [1] }, auth());
  assert.equal(created.status, 201);
  const clash = await call('PUT', `/api/admin/registrations/${created.data.id}`, { email: 'asha@example.com' }, auth());
  assert.equal(clash.status, 409);
});

test('exports need the Authorization header, not a URL token', async () => {
  const viaQuery = await call('GET', `/api/admin/export/registrations.csv?token=${token}`);
  assert.equal(viaQuery.status, 401);
  const csv = await call('GET', '/api/admin/export/registrations.csv', undefined, auth());
  assert.equal(csv.status, 200);
  const text = csv.data.toString('utf8');
  assert.match(text, /Course/);
  assert.match(text, /Asha Verma/);
  const xlsx = await call('GET', '/api/admin/export/all.xlsx', undefined, auth());
  assert.equal(xlsx.status, 200);
  assert.equal(xlsx.data.slice(0, 2).toString(), 'PK', 'xlsx is a zip file');
});

test('uploads must really be images', async () => {
  const fake = Buffer.from('<script>alert(1)</script> padding padding').toString('base64');
  const r = await call('POST', '/api/admin/upload', { data: `data:image/png;base64,${fake}` }, auth());
  assert.equal(r.status, 400);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4830000000049454e44ae426082', 'hex');
  const ok = await call('POST', '/api/admin/upload', { data: `data:image/png;base64,${png.toString('base64')}` }, auth());
  assert.equal(ok.status, 201);
  const img = await fetch(base + ok.data.media.url);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
});

test('admin edits show on the public site straight away', async () => {
  const before = await call('GET', '/api/events');
  const first = before.data[0];
  await call('PUT', `/api/admin/events/${first.id}`, { is_published: false }, auth());
  const afterHide = await call('GET', '/api/events');
  assert.ok(!afterHide.data.some(e => e.id === first.id), 'cached bundle was refreshed');
  await call('PUT', `/api/admin/events/${first.id}`, { is_published: true }, auth());
});

test('closing registration blocks new sign-ups', async () => {
  await call('POST', '/api/admin/settings', { registration_open: '0' }, auth());
  const r = await call('POST', '/api/registration/submit', student({ email: 'late@example.com', phone: '9000000001' }));
  assert.equal(r.status, 403);
  await call('POST', '/api/admin/settings', { registration_open: '1' }, auth());
});

test('password change enforces length and signs out other sessions', async () => {
  const second = (await call('POST', '/api/admin/login', { username: 'admin', password: 'admin123' })).data.token;
  const short = await call('POST', '/api/admin/password', { current_password: 'admin123', new_password: 'short' }, auth());
  assert.equal(short.status, 400);
  const ok = await call('POST', '/api/admin/password', { current_password: 'admin123', new_password: 'a-much-better-pass' }, auth());
  assert.equal(ok.status, 200);
  assert.equal((await call('GET', '/api/admin/me', undefined, auth())).status, 200, 'current session stays');
  assert.equal((await call('GET', '/api/admin/me', undefined, { Authorization: `Bearer ${second}` })).status, 401, 'other session ends');
  const me = await call('GET', '/api/admin/me', undefined, auth());
  assert.equal(me.data.default_password, false);
});

test('repeated wrong passwords are rate limited', async () => {
  let last;
  for (let i = 0; i < 11; i += 1) {
    last = await call('POST', '/api/admin/login', { username: 'admin', password: 'guess' + i });
  }
  assert.equal(last.status, 429);
});
