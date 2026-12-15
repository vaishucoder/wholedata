'use strict';

/* MongoDB connection and collection helpers.

   The whole fest database lives in MongoDB Atlas. Credentials come from
   backend/.env (never committed). One client is shared by the whole process;
   the driver keeps its own connection pool, so nothing here reconnects per
   request. */

const path = require('node:path');
const fs = require('node:fs');
const { MongoClient } = require('mongodb');

/* Load backend/.env if present. Hosts such as Render set real environment
   variables instead, and those always win. */
const ENV_FILE = path.join(__dirname, '..', '.env');
if (fs.existsSync(ENV_FILE) && typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(ENV_FILE); }
  catch (err) { console.warn('[DB] Could not read .env:', err.message); }
}

const MONGODB_URI = process.env.MONGODB_URI || '';
const DB_NAME = process.env.MONGODB_DB || 'daksham';

if (!MONGODB_URI) {
  console.error('[DB] MONGODB_URI is not set. Put it in backend/.env or in the host environment.');
}

let client = null;
let database = null;
let connecting = null;

async function connect() {
  if (database) return database;
  if (connecting) return connecting;
  if (!MONGODB_URI) throw new Error('MONGODB_URI is not configured.');

  connecting = (async () => {
    client = new MongoClient(MONGODB_URI, {
      serverSelectionTimeoutMS: 20000,
      retryWrites: true
    });
    await client.connect();
    database = client.db(DB_NAME);
    return database;
  })();

  try {
    return await connecting;
  } catch (err) {
    connecting = null;
    client = null;
    throw err;
  }
}

function db() {
  if (!database) throw new Error('Database is not connected yet.');
  return database;
}

/** A collection handle. Always use this rather than db() directly. */
function col(name) {
  return db().collection(name);
}

async function close() {
  if (client) {
    const c = client;
    client = null;
    database = null;
    connecting = null;
    await c.close();
  }
}

/* ---------- auto-increment ids ----------
   The public site and the admin panel address events, stalls and the rest by
   a small numeric id, so keep that rather than exposing ObjectIds in URLs.
   findOneAndUpdate on a single counter document is atomic, so two concurrent
   inserts can never take the same id. */
async function nextId(name) {
  /* The field is `seq`, not `value`: older drivers wrap the result in
     { value: doc }, so a field of that name is ambiguous. */
  const res = await col('counters').findOneAndUpdate(
    { _id: `${name}_id` },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  const doc = res && res.seq === undefined && res.value ? res.value : res;
  const seq = Number(doc && doc.seq);
  if (!Number.isFinite(seq)) throw new Error(`Could not allocate an id for ${name}.`);
  return seq;
}

/** Make sure a counter is at least as high as the ids already stored. */
async function syncCounter(name, collection) {
  const top = await col(collection).find({}, { projection: { id: 1 } }).sort({ id: -1 }).limit(1).toArray();
  const highest = top.length ? Number(top[0].id) || 0 : 0;
  if (!highest) return;
  await col('counters').updateOne(
    { _id: `${name}_id` },
    { $max: { seq: highest } },
    { upsert: true }
  );
}

/* ---------- transactions ----------
   Atlas replica sets support multi-document transactions. A standalone mongod
   does not, so fall back to running the work without one: every call site is
   also protected by a unique index, which is what actually prevents duplicate
   tickets and UTRs. */
async function withTransaction(fn) {
  if (!client) await connect();
  let session;
  try {
    session = client.startSession();
  } catch {
    return fn(null);
  }
  try {
    let result;
    await session.withTransaction(async () => { result = await fn(session); });
    return result;
  } catch (err) {
    if (/Transaction numbers are only allowed|replica set|not supported/i.test(err.message || '')) {
      return fn(null);
    }
    throw err;
  } finally {
    await session.endSession().catch(() => {});
  }
}

module.exports = { connect, close, db, col, nextId, syncCounter, withTransaction, DB_NAME };
