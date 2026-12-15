# DAKSHAM fest backend

The API, database and admin panel behind the DAKSHAM fest website. It runs on
plain Node.js (22.5 or newer) and stores everything in MongoDB Atlas.

## Set it up

1. Copy `.env.example` to `.env` and paste your MongoDB Atlas connection
   string into `MONGODB_URI`. `.env` is never committed.
2. Install the one dependency:

```bash
cd backend
npm install
```

3. Run it:

```bash
npm start        # API and admin panel on http://localhost:5000
npm test         # end-to-end tests against a throwaway database
```

The first start creates the collections, the indexes and the five seeded
events on its own.

To run the public website as well, use `START.bat` in the project root:

- Public website: http://localhost:8000/
- Registration page: http://localhost:8000/register.html
- Admin panel: http://localhost:8000/admin

## How registration works

One fee covers the whole fest. A student registers once and can then join as
many events as they like.

1. The student fills in their name, email, mobile number and college, and
   uploads a photo of their college ID card.
2. The fee depends on the college: students of your own university pay the
   lower rate, students from anywhere else pay the visitor rate. Both are set
   in **Fest Settings**.
3. They pay by UPI — scanning the QR code you upload, or using the UPI ID
   shown as text — and enter the UTR / transaction ID from their payment app.
4. The registration arrives as **pending**.
5. An admin opens **Registrations**, views the ID card, checks the payment
   against the UTR, and either **approves** or **rejects** with a reason.
6. Approving issues a random ticket ID such as `GEU-7K3QX9` (`EXT-…` for
   visiting students). The student sees it, with a QR code, under **Check my
   registration** on the registration page.
7. At the gate, **Check-in** looks a ticket up and admits the student once.

Safeguards:

- Each email address, mobile number and UTR can be used only once, enforced
  by unique indexes in the database, so two simultaneous requests cannot slip
  through.
- A ticket ID is random, not sequential, so one ticket tells you nothing about
  any other.
- A ticket is only ever created by the approval step, and approving twice
  returns the same ticket.
- To see their own registration a student must give both the mobile number
  **and** the email they registered with.
- ID card photos are stored outside the public folder and served only to a
  logged-in admin, with `Cache-Control: no-store`.
- A hidden field catches bots, and each IP is limited to 300 sign-ups every
  15 minutes (campus Wi-Fi shares one IP).

## Setting up payment

In **Fest Settings → Registration & payment**:

| Setting | What it does |
| --- | --- |
| Fee · this university | What your own students pay |
| Fee · other colleges | What visiting students pay |
| Currency symbol | Shown next to every amount |
| UPI ID | Shown as text so a student can pay without scanning |
| UPI payee name | Shown under the UPI ID |
| UPI QR image | The QR students scan |

To set the QR code: open **Media**, upload the QR image your bank or payment
app gives you, copy its URL, then paste it into **UPI QR image**. Until you
do, the registration page tells students the QR is not set up and shows the
UPI ID instead. There is deliberately no placeholder QR, because a wrong one
would send students' money to the wrong account.

## Admin panel

Open `/admin`. On first start the account is `admin` / `admin123`, unless you
set `ADMIN_PASSWORD` before the first run.

**Change the password right away.** Until you do, the panel shows a warning.

- New passwords must be at least 8 characters.
- Changing the password signs out every other device.
- A login lasts 7 days.
- After 10 wrong passwords in 15 minutes, that IP cannot try again until the
  15 minutes are up.

## Exports

**Registrations** exports an Excel workbook with two tabs, *GEU Students* and
*Other University Students*, plus a CSV of the same data. Per-event rosters
are not built yet: they are waiting on the final event list.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | — | **Required.** Atlas connection string |
| `MONGODB_DB` | `daksham` | Database inside the cluster |
| `PORT` | `5000` | Port the server listens on |
| `DATA_DIR` | not set | Folder for uploaded images **and** ID card photos |
| `UPLOAD_DIR` | `backend/public/uploads` | Site images. Overrides `DATA_DIR` |
| `ID_CARD_DIR` | `backend/private/id-cards` | ID card photos. Overrides `DATA_DIR` |
| `ADMIN_PASSWORD` | `admin123` | First admin password, used at creation only |
| `PUBLIC_SITE_URL` | `http://localhost:8000` | Where `/` redirects to |
| `REGISTRATION_RATE_LIMIT` | `300` | Sign-ups per IP per 15 minutes |

## Deploying (Render)

The database lives in Atlas, so it survives restarts on its own. **Uploaded
images and ID card photos are still ordinary files**, and a host without a
persistent disk deletes them on every restart.

1. Root directory `backend`, build command `npm install`, start command
   `node server.js`.
2. Add a persistent disk mounted at `/var/data` and set `DATA_DIR=/var/data`.
3. Set `MONGODB_URI` (and `MONGODB_DB` if it is not `daksham`) in the Render
   environment, not in a committed file.
4. In Atlas, allow Render's outbound IPs under **Network Access**, or allow
   access from anywhere if you are using Atlas's shared tier.
5. Set `ADMIN_PASSWORD` before the first start, or change the password in the
   panel straight afterwards.

The public website (`frontend/`) deploys separately on Vercel. Its
`vercel.json` forwards `/api`, `/rest`, `/uploads` and `/admin` to this
backend.

## Files

- `server.js` — HTTP routing, authentication, registration, approval, exports.
- `src/mongo.js` — the MongoDB connection, numeric id counters, transactions.
- `src/db.js` — collections, indexes, settings, ticket IDs, start-up seeding.
- `src/bundle.js` — builds the JSON the public site reads.
- `src/seed.js` — starting content: fest settings and the five events.
- `src/xlsx.js`, `src/csv.js` — the spreadsheet exports.
- `public/admin.html` — the admin panel.
- `test/api.test.js` — the end-to-end tests.
