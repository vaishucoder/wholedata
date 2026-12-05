'use strict';

const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const seed = require('./seed.js');

/* DATA_DIR keeps the database and uploaded images together, so a host with a
   persistent disk (Render, Railway, a VPS) can mount one folder and keep
   everything across restarts and redeploys. */
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : '';
if (DATA_DIR) fs.mkdirSync(DATA_DIR, { recursive: true });

const dbPath = process.env.DB_PATH || (DATA_DIR ? path.join(DATA_DIR, 'fest.db') : path.join(__dirname, '..', 'fest.db'));
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const UPLOAD_DIR = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : (DATA_DIR ? path.join(DATA_DIR, 'uploads') : path.join(__dirname, '..', 'public', 'uploads'));
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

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

/* ---------- settings ---------- */
function getSettings() {
  const rows = db.prepare('SELECT key, value FROM fest_settings').all();
  const out = {};
  for (const row of rows) {
    try { out[row.key] = JSON.parse(row.value); }
    catch { out[row.key] = row.value; }
  }
  return out;
}

function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM fest_settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}

function setSetting(key, value) {
  db.prepare('INSERT OR REPLACE INTO fest_settings (key, value) VALUES (?, ?)')
    .run(key, JSON.stringify(value));
}

function saveSettings(values) {
  const stmt = db.prepare('INSERT OR REPLACE INTO fest_settings (key, value) VALUES (?, ?)');
  for (const [key, value] of Object.entries(values || {})) {
    if (value === undefined) continue;
    stmt.run(key, JSON.stringify(value));
  }
  return getSettings();
}

/* ---------- schema ---------- */
function columns(table) {
  try { return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name)); }
  catch { return new Set(); }
}

function ensureColumn(table, name, definition) {
  if (!columns(table).has(name)) {
    try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`); }
    catch (err) { console.warn(`[DB] Could not add ${table}.${name}: ${err.message}`); }
  }
}

function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS admin_sessions (
      token TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS fest_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      glyph TEXT DEFAULT '',
      sort_order INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      glyph TEXT,
      short_description TEXT,
      full_description TEXT,
      rules TEXT,
      date_time TEXT,
      starts_at TEXT,
      ends_at TEXT,
      when_note TEXT,
      duration TEXT,
      venue TEXT,
      image_url TEXT,
      registration_url TEXT,
      registration_open INTEGER DEFAULT 1,
      registration_deadline TEXT,
      fee TEXT,
      prize_pool TEXT,
      team_size TEXT,
      rounds TEXT,
      judging TEXT,
      skills TEXT,
      challenge TEXT,
      contact_person TEXT,
      contact_phone TEXT,
      is_featured INTEGER DEFAULT 0,
      is_published INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS stalls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'General',
      description TEXT,
      stall_number TEXT NOT NULL,
      location TEXT,
      image_url TEXT,
      contact_info TEXT,
      glyph TEXT,
      sort_order INTEGER DEFAULT 0,
      is_published INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      priority TEXT DEFAULT 'normal',
      is_active INTEGER DEFAULT 1,
      show_banner INTEGER DEFAULT 1,
      show_popup INTEGER DEFAULT 0,
      pinned INTEGER DEFAULT 0,
      link_url TEXT,
      link_label TEXT,
      starts_at TEXT,
      expires_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS schedule (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      day TEXT NOT NULL,
      title TEXT NOT NULL,
      category TEXT,
      event_id INTEGER,
      starts_at TEXT,
      ends_at TEXT,
      start_time TEXT,
      end_time TEXT,
      venue TEXT,
      description TEXT,
      status TEXT DEFAULT 'upcoming',
      is_published INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sponsors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      tier TEXT DEFAULT 'Partner',
      tier_rank INTEGER DEFAULT 9,
      logo_url TEXT,
      website_url TEXT,
      sort_order INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS team_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      role TEXT DEFAULT '',
      team_group TEXT DEFAULT 'Team',
      contact TEXT,
      photo_url TEXT,
      sort_order INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS media (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      url TEXT NOT NULL,
      mime TEXT,
      size INTEGER DEFAULT 0,
      alt TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL,
      phone TEXT,
      university_type TEXT NOT NULL,
      university_name TEXT,
      payment_ref TEXT,
      payment_proof_url TEXT,
      payment_status TEXT DEFAULT 'pending',
      source TEXT DEFAULT 'portal',
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT
    );

    CREATE TABLE IF NOT EXISTS student_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      student_id TEXT NOT NULL,
      event_id INTEGER NOT NULL,
      event_title TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(student_id, event_id)
    );

    CREATE TABLE IF NOT EXISTS stall_registrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      stall_id INTEGER,
      team_name TEXT,
      full_name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      college TEXT,
      description TEXT,
      payment_ref TEXT,
      payment_proof_url TEXT,
      status TEXT DEFAULT 'pending',
      source TEXT DEFAULT 'portal',
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT
    );

  `);

  /* upgrade older databases in place */
  const upgrades = [
    ['events', 'slug', 'TEXT'],
    ['events', 'glyph', 'TEXT'],
    ['events', 'starts_at', 'TEXT'],
    ['events', 'ends_at', 'TEXT'],
    ['events', 'when_note', 'TEXT'],
    ['events', 'duration', 'TEXT'],
    ['events', 'registration_open', 'INTEGER DEFAULT 1'],
    ['events', 'registration_deadline', 'TEXT'],
    ['events', 'team_size', 'TEXT'],
    ['events', 'rounds', 'TEXT'],
    ['events', 'judging', 'TEXT'],
    ['events', 'skills', 'TEXT'],
    ['events', 'challenge', 'TEXT'],
    ['events', 'sort_order', 'INTEGER DEFAULT 0'],
    ['events', 'updated_at', 'TEXT'],
    ['stalls', 'glyph', 'TEXT'],
    ['stalls', 'sort_order', 'INTEGER DEFAULT 0'],
    ['stalls', 'updated_at', 'TEXT'],
    ['announcements', 'pinned', 'INTEGER DEFAULT 0'],
    ['announcements', 'link_url', 'TEXT'],
    ['announcements', 'link_label', 'TEXT'],
    ['announcements', 'starts_at', 'TEXT'],
    ['announcements', 'updated_at', 'TEXT'],
    ['schedule', 'event_id', 'INTEGER'],
    ['schedule', 'starts_at', 'TEXT'],
    ['schedule', 'ends_at', 'TEXT'],
    ['schedule', 'sort_order', 'INTEGER DEFAULT 0'],
    ['schedule', 'updated_at', 'TEXT'],
    ['registrations', 'payment_proof_url', 'TEXT'],
    ['registrations', 'source', "TEXT DEFAULT 'portal'"],
    ['registrations', 'notes', 'TEXT'],
    ['registrations', 'updated_at', 'TEXT'],
    ['registrations', 'gender', 'TEXT'],
    ['registrations', 'course', 'TEXT'],
    ['registrations', 'year_of_study', 'TEXT'],
    ['registrations', 'roll_number', 'TEXT'],
    ['registrations', 'city', 'TEXT']
  ];
  for (const [table, name, definition] of upgrades) ensureColumn(table, name, definition);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_events_published ON events(is_published, sort_order);
    CREATE INDEX IF NOT EXISTS idx_stalls_published ON stalls(is_published, sort_order);
    CREATE INDEX IF NOT EXISTS idx_schedule_published ON schedule(is_published, starts_at);
    CREATE INDEX IF NOT EXISTS idx_reg_email ON registrations(email);
    CREATE INDEX IF NOT EXISTS idx_reg_payment ON registrations(payment_ref);
    CREATE INDEX IF NOT EXISTS idx_student_events ON student_events(student_id);
    CREATE INDEX IF NOT EXISTS idx_student_events_event ON student_events(event_id);
    CREATE INDEX IF NOT EXISTS idx_reg_phone ON registrations(phone);
  `);

  /* The first folder shipped with an unrelated AURA demo database.
     Detect it (events without slugs) and rebuild content as Daksham. */
  const eventCount = db.prepare('SELECT COUNT(*) AS c FROM events').get().c;
  if (eventCount > 0) {
    const legacy = db.prepare("SELECT COUNT(*) AS c FROM events WHERE slug IS NULL OR slug = ''").get().c;
    if (legacy === eventCount) {
      console.log('[DB] Legacy demo content found. Archiving and resetting to Daksham data...');
      const backup = path.join(__dirname, '..', 'fest.legacy-backup.db');
      try {
        if (!fs.existsSync(backup)) fs.copyFileSync(dbPath, backup);
      } catch (err) {
        console.warn(`[DB] Could not create legacy backup: ${err.message}`);
      }
      db.exec(`
        DELETE FROM student_events;
        DELETE FROM stall_registrations;
        DELETE FROM registrations;
        DELETE FROM schedule;
        DELETE FROM announcements;
        DELETE FROM stalls;
        DELETE FROM events;
        DELETE FROM sponsors;
        DELETE FROM team_members;
        DELETE FROM categories;
        DELETE FROM fest_settings;
        DELETE FROM sqlite_sequence
          WHERE name IN ('events','stalls','announcements','schedule','categories','sponsors','team_members','registrations','student_events','stall_registrations');
      `);
      console.log('[DB] Reset complete. Seeding the Daksham 3.AI programme.');
    }
  }

  /* default admin */
  const admin = db.prepare("SELECT id FROM admins WHERE username = 'admin'").get();
  if (!admin) {
    const fromEnv = String(process.env.ADMIN_PASSWORD || '');
    db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)')
      .run('admin', hashPassword(fromEnv || DEFAULT_ADMIN_PASSWORD));
    console.log(fromEnv
      ? '[DB] Created admin account "admin" with the password from ADMIN_PASSWORD.'
      : `[DB] Created admin account -> admin / ${DEFAULT_ADMIN_PASSWORD}. Change it in Fest Settings before going live.`);
  }

  /* Registration now happens on the website itself. Drop the Google Form
     settings and rewrite text that still tells students to use a form. */
  db.prepare("DELETE FROM fest_settings WHERE key IN ('google_form_url', 'require_form_record', 'webhook_token')").run();
  const current = getSettings();
  if (/google form/i.test(String(current.registration_instructions || ''))) {
    setSetting('registration_instructions', seed.settings.registration_instructions);
  }
  if (Array.isArray(current.faq)) {
    const fixed = current.faq.map(item => (
      item && /google form/i.test(String(item.a || '')) && /register/i.test(String(item.q || ''))
        ? { ...item, a: seed.settings.faq.find(f => /register/i.test(f.q)).a }
        : item
    ));
    if (JSON.stringify(fixed) !== JSON.stringify(current.faq)) setSetting('faq', fixed);
  }

  /* settings: merge defaults without overwriting existing choices */
  for (const [key, value] of Object.entries(seed.settings)) {
    if (!(key in current)) setSetting(key, value);
  }

  /* categories */
  if (db.prepare('SELECT COUNT(*) AS c FROM categories').get().c === 0) {
    const insert = db.prepare('INSERT INTO categories (slug, name, glyph, sort_order) VALUES (?, ?, ?, ?)');
    for (const c of seed.categories) insert.run(c.slug, c.name, c.glyph, c.sort_order);
  }

  /* events: real content only when the table is empty */
  if (db.prepare('SELECT COUNT(*) AS c FROM events').get().c === 0) {
    insertSeedEvents();
  }

  console.log('[DB] Database ready.');
}

function insertSeedEvents() {
  const insert = db.prepare(`
    INSERT INTO events (
      slug, title, category, glyph, short_description, full_description, rules,
      starts_at, ends_at, when_note, duration, venue, image_url, registration_url,
      registration_open, registration_deadline, fee, prize_pool, team_size,
      rounds, judging, skills, challenge, contact_person, contact_phone,
      is_featured, is_published, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const e of seed.events) {
    insert.run(
      e.slug, e.title, e.category, e.glyph || '', e.tagline || '', e.description || '',
      JSON.stringify(e.rules || []),
      e.starts_at || null, e.ends_at || null, e.when_note || '', e.duration || '',
      e.venue || '', e.image_url || '', e.registration_url || '',
      e.registration_open ? 1 : 0, e.registration_deadline || null,
      e.entry_fee || '', e.prize || '', e.team_size || '',
      JSON.stringify(e.rounds || []), JSON.stringify(e.judging || []),
      JSON.stringify(e.skills || []), e.challenge || '',
      (e.coordinators || [])[0]?.name || '', (e.coordinators || [])[0]?.phone || '',
      e.is_featured ? 1 : 0, e.is_published === 0 ? 0 : 1, e.sort_order || 0
    );
  }
  console.log(`[DB] Seeded ${seed.events.length} Daksham events.`);
}

/* ---------- small helpers ---------- */
function nowIso() {
  return new Date().toISOString();
}

function nextStudentId() {
  let n = db.prepare('SELECT COUNT(*) AS c FROM registrations').get().c + 1;
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const id = `DAKSHAM-${String(n).padStart(4, '0')}`;
    if (!db.prepare('SELECT 1 FROM registrations WHERE student_id = ?').get(id)) return id;
    n += 1;
  }
  return `DAKSHAM-${Date.now()}`;
}

/* Runs fn inside one SQLite transaction so a half-written registration can
   never be left behind. */
function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

module.exports = {
  db,
  dbPath,
  UPLOAD_DIR,
  DEFAULT_ADMIN_PASSWORD,
  transaction,
  initDb,
  hashPassword,
  verifyPassword,
  getSettings,
  getSetting,
  setSetting,
  saveSettings,
  nextStudentId,
  nowIso
};
