# DAKSHAM fest website

The public fest website, student registration and admin panel for DAKSHAM 3.AI.

- `frontend/` is the public website. It is static HTML, CSS and JS, deployed on Vercel.
- `backend/` is the API, the SQLite database and the admin panel, deployed on Render. See [backend/README.md](backend/README.md).

## Quick start (Windows)

Double-click `START.bat`. It starts:

- Website: http://localhost:8000/
- Registration: http://localhost:8000/register.html
- Admin panel: http://localhost:8000/admin

The first admin login is `admin` / `admin123`. Change it in Fest Settings.

Requires Node.js 22.5 or newer. There are no packages to install.

## Tests

```bash
cd backend
npm test
```
