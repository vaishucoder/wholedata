# Backend, integration and admin plan

## 1. Recommendation: Supabase (managed Postgres + Auth + Storage)

| Need | How Supabase covers it |
|---|---|
| Relational data (events ↔ categories ↔ schedule) | Real PostgreSQL with foreign keys and CHECK constraints |
| Public read, admin-only write | Row Level Security, enforced in the database, not in UI code |
| Admin login | Supabase Auth (email magic link or Google sign-in) |
| Images (events, stalls, sponsor logos, team photos) | Storage bucket `media`, public-read, admin-write |
| No server to maintain | Frontend talks to Supabase's REST API directly |
| Cost | Free tier is enough for a college fest |

### Alternatives considered

| Option | Why not (for this project) |
|---|---|
| Custom Node/Express + Postgres | You'd have to host, secure, patch and monitor a server for a site that lives for about 3 months. More moving parts and no real benefit at this scale. |
| Firebase | Works, but the data is relational (schedule → event → category). Firestore makes those joins and "only published" rules clumsier. |
| Google Sheets as a CMS | Cheap, but there are no per-user permissions, rate limits hit on fest day, and one bad edit breaks the site. Fine for a prototype only. |
| Headless CMS (Sanity, Strapi) | A good editor UI, but a second system to learn. It still needs a separate solution for registration and media rules. |

**When to move to a custom backend:** if registration moves in-house (payments, QR check-in, seat limits). See section 6.

## 2. Architecture

```
 Visitor's browser                         Supabase
 ─────────────────                         ────────────────────────────
 index.html, events.html …                  PostgreSQL
   │                                         ├─ tables (events, stalls, …)  ← RLS: admins only
   │  POST /rest/v1/rpc/site_bundle          ├─ site_bundle()  ← anon may call; returns PUBLISHED rows only
   └───────────────(anon key)──────────────► │
        ◄── one JSON with everything ───────  Storage: media bucket (public read)
   cached 60s in sessionStorage
                                            Auth  ← admins sign in here
 Admin panel (/admin) ──i───(user JWT)─────► tables directly (RLS checks is_admin())
   coordinators: quick edits                  (see section 5 for who edits what)
 Supabase Table Editor ─(dashboard login)─► tables directly
   owners only: long-form content, settings
 data/seed.js ──(one-time mport, to build)─► tables   then seed.js is for offline design work only
 Google Forms ◄── "Register" button redirects (per event)
```

**Why one `site_bundle()` call instead of one request per table:** the whole public dataset is tens of rows (under ~100 KB). One request per page view, cached across page navigations, means the home page makes 1 request instead of 7. On fest day, with a few thousand students on campus Wi-Fi, that keeps you well inside free-tier limits. If the API is unreachable, the site serves the last cached copy instead of an error page.

**Why the anon key is safe in the frontend:** it's designed to be public. By itself it can't read any table; RLS has no public policies. It can only call `site_bundle()`, which only returns `status = 'published'` rows and strips internal columns. The **service_role** key bypasses RLS and must never be placed in frontend code, a Git repo, or a WhatsApp group.

## 3. Data model

See `backend/schema.sql`.

| Table | Purpose | Key fields |
|---|---|---|
| `fest_settings` | Singleton (id = 1): name, dates, tagline, core message, about panels, FAQ, contact, socials | `starts_at`, `ends_at` drive the countdown and live states |
| `categories` | Event categories for filtering | `slug`, `name`, `glyph`, `sort_order` |
| `events` | Every competition or show | `slug`, `status`, `is_featured`, `registration_url` (must be https), `registration_deadline`, `registration_open` |
| `schedule_items` | Timetable slots, optionally linked to an event | `starts_at`, `ends_at`, `venue`, `event_id` |
| `stalls` | Food, merch, games, club stalls | `stall_number`, `category`, `location` |
| `announcements` | Banner and updates | `priority` (normal / high / urgent), `pinned`, `starts_at`/`ends_at` visibility window |
| `sponsors` | Sponsor wall | `tier`, `tier_rank` |
| `team_members` | Organising team on About | `team_group`, `role` |
| `media` | Index of uploaded files | `path`, `public_url`, `alt` |
| `admin_users` | Who can use the admin panel | `role`: `owner` or `editor` |
| `audit_log` | Every insert, update and delete on content tables | `actor`, `diff`, `at` (written by trigger) |

Every content table has `status`: **draft → published → archived**. The public site only ever sees `published`. This is how the home page meets the spec's display conditions ("featured events: when published featured events exist", and so on). The frontend checks what the bundle contains and hides empty sections.

### Event fields added for Daksham 3.AI

The event pages show the structure of each challenge from the organisers' brief (`theme/events`). These columns hold it:

| Column | Type | Shown as |
|---|---|---|
| `starts_at`, `ends_at` | `timestamptz`, now **optional** | Null means the time isn't fixed: the site shows "To be announced" and hides the calendar button |
| `when_note` | text | Free-text timing while exact times are unknown, e.g. "Day 1 → Day 2, 11:59 PM" |
| `duration` | text | "Duration" row on the event pass, e.g. "2 h 55 min" |
| `rounds` | jsonb `[{title, time?, points: []}]` | "How it works" timeline |
| `judging` | jsonb `[{label, weight?, detail?}]` | "Judging": weight bars when `weight` is set, otherwise a list |
| `skills` | `text[]` | "Skills you'll use" tags |
| `challenge` | text | The closing pull quote ("The challenge") |

`schema.sql` includes `alter table … add column if not exists` lines, so a database created from the earlier version upgrades in place.

## 4. Connecting the frontend (about 15 minutes)

1. Create a project at supabase.com and choose the **Mumbai (ap-south-1)** region for lowest latency.
2. SQL Editor → paste `backend/schema.sql` → Run. It is idempotent, so running it again after edits is safe.
3. Load the content: run the seed import (section 5, step 1), or enter it by hand in the Table Editor.
4. Project Settings → API: copy the **Project URL** and the **anon public** key.
5. In `assets/js/config.js`:
   ```js
   source: 'supabase',
   supabaseUrl: 'https://xxxx.supabase.co',
   supabaseAnonKey: 'eyJ…',
   ```
6. Remove `<script defer src="data/seed.js">` from the HTML pages (optional; it's ignored in supabase mode).
7. Deploy to Vercel. `vercel.json` already allows `connect-src https://*.supabase.co` in the CSP.

No page code changes. `api.js` is the only file that knows where data comes from, and both sources return the same shape.

**How quickly edits appear:** within `cacheSeconds` (60 s) for visitors who already have the site open, and immediately for new visitors. For fest day, lower it to 20–30 s so urgent announcements spread faster.

## 5. Content management: the hybrid model

**Decision:** content lives in the database. Details that change often are edited through a **small admin panel**. Long-form content that rarely changes is edited by owners in **Supabase's Table Editor**. We are not staying static, and not building a full admin panel up front.

### Why hybrid

| | Static (edit `seed.js`) | Full admin panel | **Hybrid (chosen)** |
|---|---|---|---|
| Who can update | Only someone who can edit code and deploy | Any coordinator, after login | Coordinators edit what changes often; owners handle the rest |
| Speed of a change | Minutes to hours (edit, commit, deploy) | Seconds | Seconds for the changes that are urgent |
| Build effort | None | High: forms for everything, including nested rounds and judging | Small: a few simple forms |
| Fest-day risk | High: the one person who can deploy is a bottleneck | Low, if the panel is solid | Low |
| Security surface | Very low (nothing to log into) | Login, roles and access rules must be right | Same as full, with less code to get wrong |
| Change history | Git | `audit_log` | `audit_log` |

- **Not static:** event times, venues, registration links and coordinators are still "To be announced" and will arrive over the coming weeks. On fest day, venues change and registrations close early. If every change needs a code edit and redeploy, the one person who can deploy becomes the single point of failure exactly when they're busiest.
- **Not a full panel yet:** `rounds` and `judging` are nested JSON. Good editing forms for them are the most expensive part of an admin panel, yet that content barely changes once written.

### Who edits what, and where

| Content | How often it changes | Edited by | Where |
|---|---|---|---|
| Announcements | Often, including on fest day | Coordinators | **Admin panel** |
| Event time, venue, `when_note`, registration link, open/closed, deadline | Several times before the fest | Event coordinators | **Admin panel** |
| Schedule slots | Before and during the fest | Coordinators | **Admin panel** |
| Event coordinators (names, phones) | A few times | Event coordinators | **Admin panel** |
| Event description, `rounds`, `rules`, `judging`, `skills`, `challenge` | Rarely, once finalised | Owners | Table Editor (or a re-import) |
| Categories, sponsors, team, stalls | Rarely | Owners | Table Editor (admin screens later if needed) |
| Fest settings (dates, name, FAQ, contact) | Rarely | Owners only | Table Editor |

**Table Editor caveats:** it shows raw tables and bypasses the admin panel's checks, so only owners get dashboard access. JSON columns (`rounds`, `judging`) must stay valid JSON in the shapes listed in section 3. Copy an existing row's value and edit it rather than typing from scratch.

### Single source of truth

Once the site runs on `source: 'supabase'`, **the database is the only place real content is edited.** `data/seed.js` stays only for offline design work and as a starting snapshot. Editing both is how the two copies drift apart and someone "fixes" the wrong one. If the seed needs updating for development, export from the database; don't hand-edit both.

### Build order

| Step | What | Done when |
|---|---|---|
| 1 | **Seed import script** (to build): converts `data/seed.js` into SQL `insert … on conflict (slug) do update` statements, so the five events are loaded without retyping | Running it twice gives the same database |
| 2 | **Switch the site to Supabase** (section 4) and test with the five events | Every page renders from `site_bundle()`; drafts don't appear |
| 3 | **Owners use the Table Editor** until the panel exists | The site is already editable live without code changes |
| 4 | **Admin panel, phase 1** (section 7): login, Announcements, Event quick-edit, Schedule | A coordinator with no code access can change a venue and post an announcement in under a minute |
| 5 | **Phase 2 screens** only when a real need appears (e.g. Stalls when 40 stalls are allotted) | Each screen replaces a Table Editor task someone does repeatedly |

Steps 1–2 come first because they make the site live-editable with almost no new code. Everything after that is about who can make the edits safely.

### When to revisit this decision
- **Go back to static** only if one technical person makes every change, the details are final, and the site is essentially a brochure.
- **Build the full panel** if many non-technical people must edit long-form content every year, for example to hand the site to next year's team. Then the nested editing forms are worth their cost.

## 6. Registration: Google Forms (as specified) and its limits

Each event stores its own `registration_url`. The Register button opens it in a new tab. The site works out the button state:

| State | Condition |
|---|---|
| Opens soon | no `registration_url` yet |
| Open | URL set, `registration_open = true`, before the deadline |
| Closes in X hours | less than 72 h to the deadline (gold highlight) |
| Closed | `registration_open = false`, or the deadline has passed (defaults to the event start) |

**Trade-offs you're accepting with Google Forms:**
- Registrations live in Google Sheets, not your database, so you can't show "43/50 teams" on the site or dedupe across events.
- Closing a form in Google doesn't update the site. Also flip `registration_open` in the admin panel.
- There's no payment collection for paid events. Teams pay at the desk or through a UPI link in the form.

**If you outgrow it (phase 2):** add a `registrations` table with an RLS policy that allows **insert only** for anon (no read), plus Cloudflare Turnstile to stop bots, a unique `(event_id, email)` constraint to block duplicates, and a Supabase Edge Function to send a confirmation email with a QR pass. The event pass card on each event page is a ready-made UI for this.

## 7. Admin panel: how it is built and used

**Build:** a separate `/admin` folder in the same project using `supabase-js` (Auth + table CRUD), with the same site CSS. Every admin action is a direct table write that RLS checks, so there's no extra API to build. If you prefer a framework, the admin is the one place a small React/Vite app is justified (forms, tables, uploads).

### Roles
- **Owner** (convenor, 1–2 people): everything, plus fest settings, adding or removing admins, and Table Editor access.
- **Editor** (event coordinators, media team): events, stalls, schedule, announcements, sponsors, team, media. Can't change fest-wide settings or admin membership. This is enforced in the database, not just hidden in the UI.

Restrict sign-in to your college email domain in the Supabase Auth settings. Add the first owner with one SQL line (see the top of section 2 in `schema.sql`).

### Screens

| Screen | Phase | What it does | Notes |
|---|---|---|---|
| **Login** | 1 | College-domain email sign-in | One account per person; never shared |
| **Announcement Management** | 1 | Title, body, priority, pin, link, visible from/until | Scheduling `starts_at` lets you prepare announcements in advance. Urgent ones take over the home banner |
| **Event quick-edit** | 1 | Time, venue, `when_note`, registration URL, deadline, open/closed, coordinators, publish/archive | Deliberately excludes rounds, judging and other long-form fields (owners edit those, section 5) |
| **Schedule Management** | 1 | Slots per day, link to an event, venue | Warn about venue clashes (same venue, overlapping times) before saving |
| **Dashboard** | 2 | Counts (published/draft per type), live announcements, today's schedule, recent `audit_log` activity | "Who changed the venue at 2 AM?" is answered here |
| **Event Management (full)** | 2 | Create events and edit every field, including `rounds`, `judging`, `skills` | Only if long-form content must be edited by non-owners. A slug can't change once published (it breaks shared links) |
| **Stall Management** | 2 | CRUD, stall number, location, image upload | Bulk import from CSV is useful when 40 stalls are allotted at once |
| **Media Management** | 2 | Upload to the `media` bucket (JPEG/PNG/WebP, 5 MB max), alt text, copy URL, delete unused | Resize to around 1200 px before upload. SVG is blocked because it can contain scripts |
| **Fest Settings** | 2 (owner) | Name, dates, tagline, core message, about panels, FAQ, contact, socials, marquee | Until then, owners use the Table Editor. Changing `starts_at` moves the countdown everywhere |

### Rules for day-to-day use
- **One owner per item.** Each event coordinator updates their own event; one named person owns announcements. If everyone edits everything, edits conflict and nobody owns the mistake.
- **Draft, check, publish.** Prepare changes as `draft`, check them, then publish. Visitors never see drafts.
- **Real accounts only.** The `audit_log` is only useful if every change belongs to a real person.
- **Keys.** The anon key in `config.js` is public by design. The `service_role` key never goes into frontend code, Git or chat groups.
- **Fest day.** Lower `cacheSeconds` to 20–30 s, and keep at least one owner reachable during event hours.

### Fest-day runbook
1. Venue change: edit the schedule slot, then post a `high` announcement linking to it.
2. Event cancelled: set the event to `archived` (it disappears) and post an `urgent` announcement.
3. Registration closed early: set `registration_open` off.
4. Mistake published: revert using the `audit_log` diff.

## 8. What was verified

The original `backend/schema.sql` was run on real PostgreSQL (PGlite) with Supabase's `auth` and `storage` schemas stubbed. These checks passed:
- the schema runs, and runs again without errors (idempotent)
- the full seed loads, with all CHECK constraints satisfied
- `site_bundle()` hides drafts, strips internal columns, and matches the `seed.js` shape field for field
- anon can't select from tables directly
- a signed-in non-admin can't edit; an editor can edit events but not fest settings
- the audit log records edits
- the frontend renders correctly from real database output (UTC timestamps are shown in IST)

**Not verified yet:**
- **The Daksham 3.AI schema changes** (optional event times, the six new event columns and the upgrade `alter` statements). They were written after the checks above and haven't been run against PostgreSQL. Rerun the checks above with the new seed before going live.
- The seed import script (section 5, step 1). It doesn't exist yet.
- Anything needing a real Supabase project: the Auth email flow, Storage uploads, and the exact behaviour of Supabase's own `auth.uid()` (stubbed here).
