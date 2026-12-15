'use strict';

const { col, getSettings } = require('./db.js');

/* Builds the exact JSON shape the public site's data layer expects
   (the same shape as data/seed.js), from the live MongoDB collections. */

const IST = '+05:30';

function toIso(value) {
  if (value === null || value === undefined || value === '') return null;
  const str = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return `${str}T00:00:00${IST}`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(str)) return `${str}:00${IST}`;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(str)) return `${str}${IST}`;
  return str;
}

function parseArray(value, fallback = []) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === '') return fallback;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
  } catch { /* not JSON: fall through */ }
  return String(value).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

function parseTextList(value, fallback = []) {
  if (Array.isArray(value)) return value;
  if (value === null || value === undefined || value === '') return fallback;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed;
  } catch { /* plain text */ }
  return String(value)
    .split(/\r?\n|(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map(s => s.trim().replace(/^[-•]\s*/, ''))
    .filter(Boolean);
}

/* SQLite datetime('now') is UTC without a zone marker; treat it as UTC,
   not as an IST wall clock. */
function dbTimestamp(value) {
  const str = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(str)) return `${str.replace(' ', 'T')}Z`;
  return toIso(str);
}

function bool(value) {  return value === true || value === 1 || value === '1' || value === 'true';
}

function int(value, fallback = 0) {
  const n = parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function settingsObject(raw) {
  const titleLines = parseArray(raw.title_lines, [raw.short_name || 'FEST', '']);
  return {
    title_lines: titleLines.length ? titleLines : [raw.short_name || 'FEST', ''],
    short_name: raw.short_name || 'FEST',
    edition: raw.edition || '',
    tagline: raw.tagline || '',
    intro: raw.intro || raw.about_text || '',
    core_message: raw.core_message || '',
    starts_at: toIso(raw.start_date || raw.starts_at),
    ends_at: toIso(raw.end_date || raw.ends_at),
    venue: raw.venue || '',
    entry_note: raw.entry_note || '',
    poster_stamp: raw.poster_stamp || '',
    prize_pool: raw.prize_pool || '',
    college_name: raw.college_name || '',
    org_name: raw.org_name || '',
    about_panels: parseArray(raw.about_panels),
    marquee: parseArray(raw.marquee),
    faq: parseArray(raw.faq),
    contact_email: raw.contact_email || '',
    contact_phone: raw.contact_phone || '',
    address: raw.contact_address || raw.address || '',
    map_url: raw.map_url || '',
    socials: parseArray(raw.socials).map(s => ({ label: s.label || s.name || 'Link', url: s.url || '' })).filter(s => s.url),
    registration_url: 'register.html',
    /* One fest fee covers every event. Both rates are shown on the site so a
       visitor knows the cost before opening the form. */
    fee_internal: int(raw.fee_internal, 50),
    fee_external: int(raw.fee_external, 150),
    currency_symbol: raw.currency_symbol || '\u20b9',
    registration_open: bool(raw.registration_open !== undefined ? raw.registration_open : true),
    registration_instructions: raw.registration_instructions || ''
  };
}

function eventRow(row, settings) {
  const coordinators = [];
  if (row.contact_person || row.contact_phone) {
    coordinators.push({ name: row.contact_person || 'Coordinator', phone: row.contact_phone || '' });
  }
  /* Students register on the fest website itself. An event can still point to
     its own external link (for example a partner's page) through registration_url. */
  const registrationUrl = row.registration_url || `register.html?event=${encodeURIComponent(row.id)}`;
  return {
    id: row.id,
    slug: row.slug || slugify(row.title, row.id),
    title: row.title,
    category: String(row.category || '').toLowerCase(),
    category_name: row.category || '',
    tagline: row.short_description || '',
    description: row.full_description || row.short_description || '',
    rules: parseTextList(row.rules),
    glyph: row.glyph || '',
    status: bool(row.is_published) ? 'published' : 'draft',
    is_published: bool(row.is_published),
    is_featured: bool(row.is_featured),
    sort_order: int(row.sort_order),
    when_note: row.when_note || row.date_time || '',
    duration: row.duration || '',
    rounds: parseArray(row.rounds),
    judging: parseArray(row.judging),
    skills: parseArray(row.skills),
    challenge: row.challenge || '',
    starts_at: toIso(row.starts_at),
    ends_at: toIso(row.ends_at),
    venue: row.venue || '',
    team_size: row.team_size || '',
    entry_fee: row.fee || '',
    prize: row.prize_pool || '',
    registration_url: registrationUrl,
    registration_url_raw: row.registration_url || '',
    registration_open: bool(row.registration_open) && settings.registration_open !== false,
    registration_open_raw: bool(row.registration_open),
    registration_deadline: toIso(row.registration_deadline),
    image_url: row.image_url || '',
    coordinators
  };
}

function slugify(title, id) {
  const base = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  return base || `event-${id || 'x'}`;
}

/* Legacy schedule rows only had a day label and free-text times. */
function legacySlot(startsAtRaw, day, timeText) {
  if (!startsAtRaw || !timeText) return null;
  const m = String(timeText).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!m) return null;
  let hours = parseInt(m[1], 10);
  const minutes = parseInt(m[2] || '0', 10);
  const meridiem = (m[3] || '').toUpperCase();
  if (meridiem === 'PM' && hours < 12) hours += 12;
  if (meridiem === 'AM' && hours === 12) hours = 0;
  const dayNumber = int(String(day || 'Day 1').replace(/\D+/g, ''), 1) - 1;
  const base = new Date(startsAtRaw);
  if (isNaN(base)) return null;
  const date = new Date(base.getTime() + dayNumber * 864e5);
  const yyyy = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(date);
  const mm = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', month: '2-digit' }).format(date);
  const dd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', day: '2-digit' }).format(date);
  return `${yyyy}-${mm}-${dd}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00${IST}`;
}

async function buildCategories() {
  return col('categories')
    .find({}, { projection: { _id: 0, slug: 1, name: 1, glyph: 1, sort_order: 1 } })
    .sort({ sort_order: 1, id: 1 })
    .toArray();
}

async function buildEvents(settings, { publishedOnly = true } = {}) {
  const rows = await col('events')
    .find(publishedOnly ? { is_published: 1 } : {})
    .sort({ sort_order: 1, id: 1 })
    .toArray();
  return rows.map(r => eventRow(r, settings));
}

async function buildStalls({ publishedOnly = true } = {}) {
  const rows = await col('stalls')
    .find(publishedOnly ? { is_published: 1 } : {})
    .sort({ sort_order: 1, stall_number: 1, id: 1 })
    .toArray();
  return rows.map((s, i) => ({
    id: s.id,
    name: s.name,
    stall_number: s.stall_number,
    category: s.category || 'General',
    description: s.description || '',
    location: s.location || '',
    image_url: s.image_url || '',
    contact: s.contact_info || '',
    glyph: s.glyph || '',
    sort_order: int(s.sort_order, i),
    status: bool(s.is_published) ? 'published' : 'draft'
  }));
}

async function buildAnnouncements({ activeOnly = false } = {}) {
  const rows = await col('announcements')
    .find(activeOnly ? { is_active: 1 } : {})
    .sort({ pinned: -1, id: -1 })
    .toArray();
  return rows.map(a => ({
    id: a.id,
    title: a.title,
    body: a.content || '',
    priority: a.priority || 'normal',
    pinned: bool(a.pinned),
    status: bool(a.is_active) ? 'published' : 'archived',
    show_banner: bool(a.show_banner),
    show_popup: bool(a.show_popup),
    link_url: a.link_url || '',
    link_label: a.link_label || '',
    starts_at: dbTimestamp(a.starts_at || a.created_at),
    ends_at: toIso(a.expires_at)
  }));
}

async function buildSchedule(settings, rows) {
  const events = await col('events').find({}, { projection: { _id: 0, id: 1, slug: 1, title: 1 } }).toArray();
  const byId = new Map(events.map(e => [e.id, e]));
  return rows.map(s => {
    const event = s.event_id ? byId.get(s.event_id) : null;
    let startsAt = toIso(s.starts_at);
    let endsAt = toIso(s.ends_at);
    if (!startsAt) startsAt = legacySlot(settings.starts_at, s.day, s.start_time);
    if (!endsAt) endsAt = legacySlot(settings.starts_at, s.day, s.end_time) || startsAt;
    return {
      id: s.id,
      title: s.title,
      description: s.description || '',
      day: s.day,
      starts_at: startsAt,
      ends_at: endsAt,
      start_time: s.start_time || '',
      end_time: s.end_time || '',
      venue: s.venue || '',
      event_slug: event ? event.slug : '',
      event_title: event ? event.title : '',
      status: s.status || 'upcoming',
      is_published: bool(s.is_published)
    };
  }).filter(s => s.starts_at);
}

async function buildSponsors() {
  const rows = await col('sponsors').find({}).sort({ tier_rank: 1, sort_order: 1, id: 1 }).toArray();
  return rows
    .map(s => ({
      name: s.name,
      tier: s.tier || 'Partner',
      tier_rank: int(s.tier_rank, 9),
      logo_url: s.logo_url || '',
      website_url: s.website_url || '',
      sort_order: int(s.sort_order)
    }));
}

async function buildTeam() {
  const rows = await col('team_members').find({}).sort({ sort_order: 1, id: 1 }).toArray();
  return rows
    .map(m => ({
      name: m.name,
      role: m.role || '',
      team_group: m.team_group || 'Team',
      contact: m.contact || '',
      photo_url: m.photo_url || '',
      sort_order: int(m.sort_order)
    }));
}

async function buildBundle({ publishedOnly = true } = {}) {
  const raw = await getSettings();
  const settings = settingsObject(raw);
  const scheduleRows = await col('schedule')
    .find(publishedOnly ? { is_published: 1 } : {})
    .sort({ day: 1, starts_at: 1, id: 1 })
    .toArray();

  const [categories, events, stalls, announcements, schedule, sponsors, team] = await Promise.all([
    buildCategories(),
    buildEvents(settings, { publishedOnly }),
    buildStalls({ publishedOnly }),
    buildAnnouncements({ activeOnly: publishedOnly }),
    buildSchedule(settings, scheduleRows),
    buildSponsors(),
    buildTeam()
  ]);

  return { settings, categories, events, stalls, announcements, schedule, sponsors, team };
}

/* Dynamic homepage rules from the project brief. */
async function computeHomepage(bundle) {
  const raw = await getSettings();
  const settings = bundle.settings;
  const now = Date.now();
  const start = settings.starts_at ? Date.parse(settings.starts_at) : NaN;
  const end = settings.ends_at ? Date.parse(settings.ends_at) : NaN;
  const hasDates = !isNaN(start) && !isNaN(end);
  const isPre = hasDates ? now < start : true;
  const isDuring = hasDates ? now >= start && now <= end : false;
  const isPost = hasDates ? now > end : false;

  const activeAnnouncements = bundle.announcements.filter(a => {
    if (a.status !== 'published') return false;
    if (a.starts_at && Date.parse(a.starts_at) > now) return false;
    if (a.ends_at && Date.parse(a.ends_at) <= now) return false;
    return true;
  });

  let countdown;
  if (isPre && hasDates) {
    const diff = start - now;
    countdown = {
      enabled: true,
      target_date: settings.starts_at,
      status: 'pre-fest',
      time_left: {
        days: Math.floor(diff / 864e5),
        hours: Math.floor((diff % 864e5) / 36e5),
        minutes: Math.floor((diff % 36e5) / 6e4),
        seconds: Math.floor((diff % 6e4) / 1000)
      }
    };
  } else {
    countdown = {
      enabled: false,
      status: isDuring ? 'ongoing' : 'post-fest',
      reason: isDuring ? 'Fest is currently ongoing' : 'Fest has concluded'
    };
  }

  const upcoming = bundle.schedule
    .filter(s => s.ends_at && Date.parse(s.ends_at) > now)
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  const live = bundle.schedule
    .filter(s => Date.parse(s.starts_at) <= now && Date.parse(s.ends_at) >= now);

  const nextActivity = isDuring
    ? {
      enabled: true,
      current_status: live.length ? 'Live now' : 'Fest in session',
      live: live.slice(0, 3),
      activity: live[0] || upcoming[0] || null
    }
    : { enabled: false, reason: isPre ? 'Fest has not started yet' : 'Fest has concluded' };

  const featured = bundle.events.filter(e => e.is_featured);
  let sponsors = bundle.sponsors;
  if (!Array.isArray(sponsors)) sponsors = parseArray(raw.sponsors);

  return {
    fest_status: isPre ? 'pre-fest' : isDuring ? 'ongoing' : 'post-fest',
    generated_at: new Date().toISOString(),
    sections: {
      hero: {
        enabled: true,
        title: (settings.title_lines || []).join(' '),
        subtitle: settings.tagline,
        fest_name: [settings.short_name, settings.edition].filter(Boolean).join(' '),
        tagline: settings.tagline,
        registration_url: settings.registration_url,
        starts_at: settings.starts_at,
        ends_at: settings.ends_at
      },
      announcement_banner: {
        enabled: activeAnnouncements.length > 0,
        items: activeAnnouncements,
        has_popup: activeAnnouncements.some(a => a.show_popup)
      },
      countdown,
      next_activity: nextActivity,
      featured_events: {
        enabled: featured.length > 0,
        items: featured,
        count: featured.length
      },
      stall_preview: {
        enabled: bundle.stalls.length > 0,
        items: bundle.stalls.slice(0, 6),
        count: bundle.stalls.length
      },
      schedule_preview: {
        enabled: upcoming.length > 0,
        items: upcoming.slice(0, 5),
        count: upcoming.length
      },
      sponsors: {
        enabled: sponsors.length > 0,
        items: sponsors
      },
      footer: {
        enabled: true,
        fest_name: [settings.short_name, settings.edition].filter(Boolean).join(' '),
        contact_email: settings.contact_email,
        contact_phone: settings.contact_phone,
        contact_address: settings.address,
        social_links: settings.socials
      }
    }
  };
}

module.exports = {
  buildBundle,
  computeHomepage,
  settingsObject,
  toIso,
  parseArray,
  parseTextList,
  bool,
  int,
  slugify
};
