# DAKSHAM fest backend

The API, database and admin panel behind the DAKSHAM fest website. It runs on plain Node.js (22.5 or newer) and uses Node's built-in SQLite, so there is nothing to install.

## Run it locally

```bash
cd backend
npm start        # API and admin panel on http://localhost:5000
npm test         # end-to-end API tests on a throwaway database
```

To run the public website as well, use `START.bat` in the project root. It starts the backend on port 5000 and the website on port 8000:

- Public website: http://localhost:8000/
- Registration page: http://localhost:8000/register.html
- Admin panel: http://localhost:8000/admin

## Student registration

Students register on the website's own registration page (`register.html`). There is no Google Form.

1. The student fills in their name, email, mobile number, gender (optional), city (optional), college, course, year of study and roll number (optional).
2. They choose between 3 and 5 events. Admins can change this range in Fest Settings.
3. They get a pass ID such as `DAKSHAM-0007` straight away. Its payment status starts as **pending**.
4. They pay the entry fee at the registration desk. An admin then marks the pass **verified** in Admin → Registrations.

Safeguards:

- Each email address and each mobile number can register only once.
- To look up a pass, a student needs both the pass ID and the email they registered with. A pass ID alone is not enough.
- A hidden field catches bots, and each IP address is limited to 60 sign-ups every 15 minutes. The limit is high because students on campus Wi-Fi share one IP.
- Admins can turn registration off at any time in Fest Settings.

## Admin panel

Open `/admin`. On first start the account is `admin` / `admin123`, unless you set the `ADMIN_PASSWORD` environment variable before the first run.

**Change the password right away.** Until you do, the panel shows a warning. Other security rules:

- New passwords must be at least 8 characters.
- Changing the password signs out every other device.
- A login lasts 7 days.
- After 10 wrong passwords in 15 minutes, that IP address is blocked from logging in for the rest of the 15 minutes.

From the panel you can manage events, stalls, announcements, the schedule, sponsors, the team, images and fest settings. You can also verify student payments and download Excel or CSV exports: all students, one roster per event, stalls and the full master workbook.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5000` | Port the server listens on |
| `DATA_DIR` | not set | Folder for the database **and** uploaded images. Point it at a persistent disk in production. |
| `DB_PATH` | `backend/fest.db` | Database file. Overrides `DATA_DIR`. |
| `UPLOAD_DIR` | `backend/public/uploads` | Folder for uploaded images. Overrides `DATA_DIR`. |
| `ADMIN_PASSWORD` | `admin123` | Password for the first admin account. Only used when the account is first created. |
| `PUBLIC_SITE_URL` | `http://localhost:8000` | Where `/` on the backend redirects to |

## Deploying (Render)

The database and uploaded images are ordinary files. **On a host without a persistent disk they are deleted on every restart or redeploy, and every registration is lost with them.** On Render:

1. Add a persistent disk to the service, mounted at `/var/data`.
2. Set the environment variable `DATA_DIR=/var/data`.
3. Set `ADMIN_PASSWORD` to a strong password if the disk is empty and the admin account will be created fresh.
4. Build command: none. Start command: `node server.js`. Root directory: `backend`.

The public website (`frontend/`) is deployed separately on Vercel. Its `vercel.json` forwards `/api`, `/rest`, `/uploads` and `/admin` to the Render backend.

Vercel serverless (`backend/vercel.json`) **cannot** keep the SQLite file between requests. Use it only for demos.

## Files

- `server.js` handles HTTP routing, authentication, registration and exports.
- `src/db.js` holds the database schema and upgrades for older databases.
- `src/bundle.js` builds the data the public site reads.
- `src/seed.js` holds the starting content: fest settings and the five events.
- `src/xlsx.js` and `src/csv.js` write the spreadsheet exports.
- `public/admin.html` is the admin panel.
- `test/api.test.js` contains the API tests.
