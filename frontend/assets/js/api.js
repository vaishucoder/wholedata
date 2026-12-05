/* =====================================================================
   DATA LAYER
   One call (getBundle) returns everything the public site needs. The whole
   dataset is small (tens of rows), so one request beats six, and it caches
   across page navigations.

   Both sources return the SAME shape, so pages never know which one is live.
   ===================================================================== */
(function () {
  'use strict';
  const CFG = window.FEST_CONFIG || {};
  const TZ = CFG.timezone || 'Asia/Kolkata';
  const CACHE_KEY = 'fest-bundle-v2';
  const TTL = (CFG.cacheSeconds ?? 60) * 1000;
  let memo = null;

  const LIVE = CFG.source === 'live' || CFG.source === 'supabase';

  /* ---------- sources ---------- */
  async function fromBackend(attempt = 1) {
    const base = String(CFG.apiBase ?? CFG.supabaseUrl ?? '').replace(/\/$/, '');
    const ctrl = new AbortController();
    // Free hosting sleeps when idle and can take a minute to wake, so be patient.
    const timer = setTimeout(() => ctrl.abort(), attempt === 1 ? 30000 : 60000);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (CFG.supabaseAnonKey) headers.apikey = CFG.supabaseAnonKey;
      const res = await fetch(`${base}/rest/v1/rpc/site_bundle`, {
        method: 'POST', headers, body: '{}', signal: ctrl.signal
      });
      if (!res.ok) throw new Error(`site_bundle failed: HTTP ${res.status}`);
      return await res.json();
    } finally { clearTimeout(timer); }
  }

  async function fromBackendWithRetry() {
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try { return await fromBackend(attempt); }
      catch (err) {
        lastErr = err;
        if (attempt < 3) await new Promise(r => setTimeout(r, 1500));
      }
    }
    throw lastErr;
  }

  /* data/seed.js is only needed in local design mode, so it is loaded on demand
     instead of being shipped with every page. */
  function loadSeed() {
    if (window.FEST_SEED) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = 'data/seed.js';
      tag.onload = resolve;
      tag.onerror = () => reject(new Error('data/seed.js could not be loaded'));
      document.head.appendChild(tag);
    });
  }

  /* Local mode mirrors what the server does: only published rows. */
  async function fromSeed() {
    await loadSeed();
    const s = window.FEST_SEED;
    if (!s) throw new Error('data/seed.js is not loaded');
    const pub = rows => (rows || []).filter(r => !r.status || r.status === 'published');
    return JSON.parse(JSON.stringify({
      settings: s.settings, categories: s.categories,
      events: pub(s.events), stalls: pub(s.stalls), announcements: pub(s.announcements),
      schedule: pub(s.schedule), sponsors: pub(s.sponsors), team: pub(s.team)
    }));
  }

  /* ---------- normalise: derive fields once so pages stay simple ---------- */
  const keyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayKey = t => keyFmt.format(new Date(t)); // YYYY-MM-DD in IST
  const keyToUTC = k => { const [y, m, d] = k.split('-').map(Number); return Date.UTC(y, m - 1, d); };

  function normalise(raw) {
    const b = {
      settings: raw.settings || {}, categories: raw.categories || [], events: raw.events || [],
      stalls: raw.stalls || [], announcements: raw.announcements || [], schedule: raw.schedule || [],
      sponsors: raw.sponsors || [], team: raw.team || []
    };
    const s = b.settings;
    const startKey = s.starts_at ? dayKey(s.starts_at) : null;
    const dayOf = iso => startKey ? Math.round((keyToUTC(dayKey(iso)) - keyToUTC(startKey)) / 864e5) + 1 : 1;

    // Fest days: [{n, key, iso}] from start date to end date inclusive
    b.days = [];
    if (s.starts_at && s.ends_at) {
      const last = dayOf(s.ends_at);
      for (let n = 1; n <= Math.max(1, last); n++) {
        const t = keyToUTC(startKey) + (n - 1) * 864e5 + 6.5 * 36e5; // noon-ish IST, safe for formatting
        b.days.push({ n, key: dayKey(t), iso: new Date(t).toISOString() });
      }
    }

    const cats = new Map(b.categories.map(c => [c.slug, c]));
    const ts = x => Date.parse(x) || 0;
    b.events.forEach(e => {
      // Times are optional: an event can be published before its slot is fixed ("To be announced").
      e.timed = !!(e.starts_at && e.ends_at && !isNaN(Date.parse(e.starts_at)));
      e.day = e.timed ? dayOf(e.starts_at) : null;
      e.cat = cats.get(e.category) || { slug: e.category || 'other', name: e.category || 'Other', glyph: '' };
      e.rules = e.rules || []; e.coordinators = e.coordinators || [];
      e.rounds = e.rounds || []; e.judging = e.judging || []; e.skills = e.skills || [];
    });
    b.events.sort((a, z) => (a.sort_order ?? 0) - (z.sort_order ?? 0) || ts(a.starts_at) - ts(z.starts_at));
    b.events.forEach((e, i) => { e.variant = i % 4; e.no = i + 1; });

    const bySlug = new Map(b.events.map(e => [e.slug, e]));
    b.schedule.forEach(x => { x.day = dayOf(x.starts_at); x.event = x.event_slug ? bySlug.get(x.event_slug) || null : null; });
    b.schedule.sort((a, z) => ts(a.starts_at) - ts(z.starts_at));

    b.stalls.sort((a, z) => (a.sort_order ?? 0) - (z.sort_order ?? 0));
    b.stalls.forEach((x, i) => { x.variant = (i + 1) % 4; });
    b.sponsors.sort((a, z) => (a.tier_rank ?? 9) - (z.tier_rank ?? 9) || (a.sort_order ?? 0) - (z.sort_order ?? 0));
    b.team.sort((a, z) => (a.sort_order ?? 0) - (z.sort_order ?? 0));
    return b;
  }

  /* ---------- cache ---------- */
  function readCache() {
    try {
      const c = JSON.parse(sessionStorage.getItem(CACHE_KEY) || 'null');
      if (c && c.source === CFG.source) return c;
    } catch (e) { /* storage blocked: ignore */ }
    return null;
  }
  function writeCache(data) {
    try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), source: CFG.source, data })); } catch (e) { /* ignore */ }
  }

  async function getBundle() {
    if (memo) return memo;
    memo = (async () => {
      if (!LIVE) return normalise(await fromSeed());
      const cached = readCache();
      if (cached && Date.now() - cached.at < TTL) return normalise(cached.data);
      try {
        const data = await fromBackendWithRetry();
        writeCache(data);
        return normalise(data);
      } catch (err) {
        if (cached) { console.warn('Using cached fest data:', err.message); return normalise(cached.data); }
        throw new Error('The fest server did not answer. It may still be waking up — try again in a minute.');
      }
    })();
    try { return await memo; } catch (e) { memo = null; throw e; }
  }

  window.FestAPI = { getBundle, dayKey };
})();
