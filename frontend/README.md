# Fest Portal: public website (Daksham 3.AI)

The public site for the fest. Static HTML, CSS and JS with no build step, talking to the local backend through `serve.js`, which proxies `/api`, `/rest`, `/uploads` and `/admin` to port 5000. Every section is driven by the admin panel — no code changes needed to update content.

## Run locally

Use `START.bat` in the project root: it starts the backend on 5000 and this site on 8000, then opens both.

- Public site: http://localhost:8000/
- Admin panel: http://localhost:8000/admin (default `admin / admin123`)
- Or start this folder alone with `node serve.js` (backend must already be running).

`config.js` uses `source: 'live'` with `apiBase: ''` (same origin). Opening the HTML files directly will not reach the API.

## Pages
| Page | File | What it does |
|---|---|---|
| Home | `index.html` | Dynamic sections, each shown only when its data exists (`pages/home.js`) |
| Events | `events.html` | Grid, category and featured filters, search; filters kept in the URL (`?cat=technical`) |
| Event detail | `event.html?e=<slug>` | About, rounds, rules, judging, schedule slots, coordinators, pass CTA, calendar, share |
| Register | `register.html` | Two steps: pay via the Google Form, then confirm the pass and pick 3–5 events |
| Stalls | `stalls.html` | Cards with number, image, description, location; filter by type |
| Updates | `announcements.html` | Live announcements by priority, then "Earlier" |
| Schedule | `schedule.html` | Day tabs (opens on today), live / up next / done indicators |
| About & Contact | `about.html` | Intro, core message, team, contact, socials, FAQ |
| Not found | `404.html` | Served by `serve.js` for unknown paths |

## Test the time-based behaviour
Add `?now=` to any URL to see the site at a given moment:
- Before the fest (countdown): `index.html?now=2026-11-20T12:00:00%2B05:30`
- During the fest (live now / up next): `index.html?now=2026-12-12T20:30:00%2B05:30`
- After the fest (wrap-up): `index.html?now=2026-12-14T09:00:00%2B05:30`

## Structure
```
assets/css/hyakki.css     design system (tokens + all components)
assets/js/config.js       data source switch and brand
assets/js/api.js          data layer: one bundle call to the backend, no hidden fallback
assets/js/core.js         helpers, IST time logic, nav/footer, components
assets/js/pages/*.js      one file per page
serve.js                  static server + API proxy (port 8000)
```

`data/`, `docs/`, `backend/` and `theme/` in this folder are older planning/reference material, not used at runtime.

## Known limitations
- **SEO:** content is rendered by JavaScript, so link previews show the generic page title.
- **Images:** event and stall art is code-drawn until an image is uploaded in the admin Media page.

## Before launch
- [ ] Set the Google Form URL and registration switch in Admin → Settings
- [ ] Replace placeholder events, stalls, team and sponsors through the admin panel
- [ ] Test the Google Form → CSV import with a real transaction ID
- [ ] Test on a real phone over mobile data
- [ ] Change the default admin password
