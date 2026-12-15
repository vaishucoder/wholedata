# DAKSHAM fest website

The public fest website, student registration and admin panel for DAKSHAM 3.AI.

- `frontend/` is the public website. Static HTML, CSS and JS, deployed on Vercel.
- `backend/` is the API, the admin panel and the MongoDB layer, deployed on
  Render. See [backend/README.md](backend/README.md).

Data lives in MongoDB Atlas. Students register and pay the fest fee by UPI on
the website; an organiser checks the payment and approves, which issues the
student's ticket.

## Quick start (Windows)

1. Copy `backend/.env.example` to `backend/.env` and paste your MongoDB Atlas
   connection string into it.
2. Run `npm install` inside `backend`.
3. Double-click `START.bat`. It starts:

- Website: http://localhost:8000/
- Registration: http://localhost:8000/register.html
- Admin panel: http://localhost:8000/admin

The first admin login is `admin` / `admin123`. Change it in Fest Settings.

Requires Node.js 22.5 or newer.

## Before going live

- Set the UPI ID and upload the UPI QR image in **Fest Settings**, or students
  cannot pay.
- Set the two fees and your college name in the same place.
- Change the admin password.
- Give the backend a persistent disk for ID card photos (see the backend
  README).

## Tests

```bash
cd backend
npm test
```

The tests run against a throwaway database in your Atlas cluster and drop it
afterwards, so your real data is never touched.
