'use strict';

/* The fest database, stored in MongoDB Atlas.

   Collections mirror what the site needs:
     admins, admin_sessions, fest_settings, categories, events, stalls,
     announcements, schedule, sponsors, team_members, media,
     students, student_events, stall_registrations, counters

   Events, stalls and the rest keep a small numeric `id` field (from the
   `counters` collection) because the public site and the admin panel address
   them by that id in URLs. Students are addressed by their ticket ID. */

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const seed = require('./seed.js');
const { connect, close, col, nextId, syncCounter, withTransaction } = require('./mongo.js');

/* Uploaded images are still ordinary files on disk. DATA_DIR lets a host with
   a persistent disk keep them across restarts. */
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : '';
if (DATA_DIR) fs.mkdirSync(DATA_DIR, { recursive: true });

const UPLOAD_DIR = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : (DATA_DIR ? path.join(DATA_DIR, 'uploads') : path.join(__dirname, '..', 'public', 'uploads'));
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

/* ID card photos are personal documents: they are NOT served from the public
   /uploads path. Admins fetch them through an authenticated route. */
const ID_CARD_DIR = process.env.ID_CARD_DIR
  ? path.resolve(process.env.ID_CARD_DIR)
  : (DATA_DIR ? path.join(DATA_DIR, 'id-cards') : path.join(__dirname, '..', 'private', 'id-cards'));
fs.mkdirSync(ID_CARD_DIR, { recursive: true });

const DEFAULT_ADMIN_PASSWORD = 'admin123';

/* ---------- passwords ---------- */
function hashPassword(password) {
  const iterations = 120000;
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(String(password), salt, iterations, 64, 'sha512').toString('hex');
  return `${iterations}:${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored) return false;
  const parts = String(stored).split(':');
  let iterations = 1000;
  let salt;
  let original;
  if (parts.length === 3) {
    iterations = parseInt(parts[0], 10) || 1000;
    [, salt, original] = parts;
  } else if (parts.length === 2) {
    [salt, original] = parts;
  } else {
    return false;
  }
  const hash = crypto.pbkdf2Sync(String(password), salt, iterations, 64, 'sha512').toString('hex');
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(original, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/* ---------- settings ----------
   One document per key, so a single setting can be written without touching
   the others. Values are stored as-is (Mongo holds arrays and objects). */
async function getSettings() {
  const rows = await col('fest_settings').find({}).toArray();
  const out = {};
  for (const row of rows) out[row._id] = row.value;
  return out;
}

async function getSetting(key, fallback = null) {
  const row = await col('fest_settings').findOne({ _id: key });
  return row ? row.value : fallback;
}

async function setSetting(key, value) {
  await col('fest_settings').updateOne({ _id: key }, { $set: { value } }, { upsert: true });
}

async function saveSettings(values) {
  const ops = [];
  for (const [key, value] of Object.entries(values || {})) {
    if (value === undefined) continue;
    ops.push({ updateOne: { filter: { _id: key }, update: { $set: { value } }, upsert: true } });
  }
  if (ops.length) await col('fest_settings').bulkWrite(ops);
  return getSettings();
}

/* ---------- indexes ----------
   The unique indexes are what actually guarantee no duplicate ticket IDs,
   UTRs, phone numbers or event sign-ups, even if two requests race. */
async function ensureIndexes() {
  const specs = [
    ['admins', { username: 1 }, { unique: true }],
    ['admin_sessions', { created_at: 1 }, {}],
    ['categories', { slug: 1 }, { unique: true }],
    ['categories', { id: 1 }, { unique: true }],
    ['events', { id: 1 }, { unique: true }],
    ['events', { is_published: 1, sort_order: 1 }, {}],
    ['stalls', { id: 1 }, { unique: true }],
    ['stalls', { is_published: 1, sort_order: 1 }, {}],
    ['announcements', { id: 1 }, { unique: true }],
    ['schedule', { id: 1 }, { unique: true }],
    ['schedule', { is_published: 1, starts_at: 1 }, {}],
    ['sponsors', { id: 1 }, { unique: true }],
    ['team_members', { id: 1 }, { unique: true }],
    ['media', { id: 1 }, { unique: true }],
    ['stall_registrations', { id: 1 }, { unique: true }],

    /* students: the heart of the registration system */
    ['students', { ticket_id: 1 }, { unique: true, partialFilterExpression: { ticket_id: { $type: 'string' } } }],
    ['students', { utr: 1 }, { unique: true, partialFilterExpression: { utr: { $type: 'string' } } }],
    ['students', { phone: 1 }, { unique: true }],
    ['students', { email: 1 }, { unique: true }],
    ['students', { status: 1, created_at: -1 }, {}],
    ['students', { university_type: 1 }, {}],

    /* one student can join an event only once */
    ['student_events', { student_ref: 1, event_id: 1 }, { unique: true }],
    ['student_events', { event_id: 1 }, {}]
  ];

  for (const [name, keys, options] of specs) {
    try {
      await col(name).createIndex(keys, options);
    } catch (err) {
      /* An index that already exists with different options is not fatal. */
      console.warn(`[DB] index ${name} ${JSON.stringify(keys)}: ${err.message}`);
    }
  }
}

/* ---------- start-up ---------- */
async function initDb() {
  await connect();
  await ensureIndexes();

  /* Sessions expire on their own, mirroring the 7-day login lifetime. */
  try {
    await col('admin_sessions').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 });
  } catch { /* index already present */ }

  /* default admin */
  const admin = await col('admins').findOne({ username: 'admin' });
  if (!admin) {
    const fromEnv = String(process.env.ADMIN_PASSWORD || '');
    await col('admins').insertOne({
      username: 'admin',
      password_hash: hashPassword(fromEnv || DEFAULT_ADMIN_PASSWORD),
      created_at: nowIso()
    });
    console.log(fromEnv
      ? '[DB] Created admin account "admin" with the password from ADMIN_PASSWORD.'
      : `[DB] Created admin account -> admin / ${DEFAULT_ADMIN_PASSWORD}. Change it in Fest Settings before going live.`);
  }

  /* settings: add any default the database does not have yet, without
     overwriting choices the organisers have already made. */
  const current = await getSettings();
  const missing = {};
  for (const [key, value] of Object.entries(seed.settings)) {
    if (!(key in current)) missing[key] = value;
  }
  if (Object.keys(missing).length) await saveSettings(missing);

  /* categories */
  if (await col('categories').countDocuments({}, { limit: 1 }) === 0) {
    const docs = [];
    for (const c of seed.categories) {
      docs.push({ id: await nextId('categories'), slug: c.slug, name: c.name, glyph: c.glyph || '', sort_order: c.sort_order || 0 });
    }
    if (docs.length) await col('categories').insertMany(docs);
  }

  /* events: seed real content only into an empty collection */
  if (await col('events').countDocuments({}, { limit: 1 }) === 0) {
    await insertSeedEvents();
  }

  /* Keep counters ahead of any ids already stored. */
  for (const name of ['categories', 'events', 'stalls', 'announcements', 'schedule', 'sponsors', 'team_members', 'media', 'stall_registrations']) {
    await syncCounter(name, name);
  }

  console.log('[DB] MongoDB ready.');
}

async function insertSeedEvents() {
  const docs = [];
  for (const e of seed.events) {
    docs.push({
      id: await nextId('events'),
      slug: e.slug,
      title: e.title,
      category: e.category,
      glyph: e.glyph || '',
      short_description: e.tagline || '',
      full_description: e.description || '',
      rules: e.rules || [],
      date_time: e.date_time || '',
      starts_at: e.starts_at || null,
      ends_at: e.ends_at || null,
      when_note: e.when_note || '',
      duration: e.duration || '',
      venue: e.venue || '',
      image_url: e.image_url || '',
      registration_url: e.registration_url || '',
      registration_open: e.registration_open ? 1 : 0,
      registration_deadline: e.registration_deadline || null,
      fee: e.entry_fee || '',
      prize_pool: e.prize || '',
      team_size: e.team_size || '',
      /* solo/team handling for event sign-ups */
      event_type: e.event_type || 'solo',
      min_team_size: Number(e.min_team_size) || 1,
      max_team_size: Number(e.max_team_size) || 1,
      max_seats: e.max_seats == null ? null : Number(e.max_seats),
      rounds: e.rounds || [],
      judging: e.judging || [],
      skills: e.skills || [],
      challenge: e.challenge || '',
      contact_person: (e.coordinators || [])[0]?.name || '',
      contact_phone: (e.coordinators || [])[0]?.phone || '',
      is_featured: e.is_featured ? 1 : 0,
      is_published: e.is_published === 0 ? 0 : 1,
      sort_order: e.sort_order || 0,
      created_at: nowIso(),
      updated_at: null
    });
  }
  if (docs.length) await col('events').insertMany(docs);
  console.log(`[DB] Seeded ${docs.length} Daksham events.`);
}

/* ---------- small helpers ---------- */
function nowIso() {
  return new Date().toISOString();
}

/* Ticket IDs are deliberately random and non-sequential, so one ticket never
   reveals how many students registered or what the next ticket will be.
   Ambiguous characters (0/O, 1/I) are left out so a ticket can be read aloud
   or typed from a photo without mistakes. */
const TICKET_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function ticketPrefix(universityType) {
  return universityType === 'geu' ? 'GEU' : 'EXT';
}

function randomTicket(universityType) {
  const bytes = crypto.randomBytes(6);
  let body = '';
  for (let i = 0; i < 6; i += 1) body += TICKET_ALPHABET[bytes[i] % TICKET_ALPHABET.length];
  return `${ticketPrefix(universityType)}-${body}`;
}

/* Generates a ticket that is not already taken. The unique index on
   students.ticket_id is the real guarantee; this loop just avoids the error. */
async function nextTicketId(universityType) {
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const candidate = randomTicket(universityType);
    const clash = await col('students').findOne({ ticket_id: candidate }, { projection: { _id: 1 } });
    if (!clash) return candidate;
  }
  throw new Error('Could not generate a free ticket ID.');
}

module.exports = {
  col,
  connect,
  close,
  withTransaction,
  nextId,
  UPLOAD_DIR,
  ID_CARD_DIR,
  DEFAULT_ADMIN_PASSWORD,
  initDb,
  ensureIndexes,
  hashPassword,
  verifyPassword,
  getSettings,
  getSetting,
  setSetting,
  saveSettings,
  nextTicketId,
  ticketPrefix,
  nowIso
};
