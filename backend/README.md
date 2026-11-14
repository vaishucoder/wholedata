# 🎪 AURA Fest Portal - Dynamic Backend & Admin Command Center

A full-fledged, zero-dependency, production-ready backend designed specifically for college and university fest portals. Features automated dynamic homepage behavior, protected admin dashboard, dynamic Google Form registration management, and instant Excel / CSV reporting.

---

## 🚀 Quick Start (Running Locally)

The backend is built with native Node.js (Node 22+) utilizing built-in SQLite, so **zero external dependencies** are required!

```bash
cd backend
npm start
```

Use `START.bat` in the project root to launch both the backend (5000) and the public frontend (8000) together. Once started:
- 🌐 **Public Fest Site**: [http://localhost:8000/](http://localhost:8000/) (served with an API proxy)
- 🔒 **Admin Command Center**: [http://localhost:8000/admin](http://localhost:8000/admin)
- 📊 **Site Data API**: [http://localhost:5000/rest/v1/rpc/site_bundle](http://localhost:5000/rest/v1/rpc/site_bundle)

---

## 🔐 Admin Portal Credentials & Security
- **Username**: `admin`
- **Password**: `admin123`
- **Role-Based Security**: Public attendees have strictly **read-only** access to live fest data. Only verified admin sessions can create, update, or delete events, stalls, announcements, schedule, or fest settings.

---

## ⚡ 1. Dynamic Homepage Engine Rules

The `/api/homepage` endpoint evaluates conditions dynamically on every request without requiring any code changes:

| Homepage Section | Display Condition | Description |
| :--- | :--- | :--- |
| **Hero** | **Always** | Displays fest title, tagline, registration CTA, and branding. |
| **Announcement Banner** | **Active announcements exist** | Pops up at top with priority styling (Normal, High, Urgent). Dismissible. |
| **Countdown Timer** | **Until fest starts** | Calculates days, hours, mins, secs remaining until `start_date`. Auto-hides when fest starts. |
| **Next Activity** | **During the fest** | Activates between `start_date` and `end_date`, tracking ongoing or immediately next stage activities. |
| **Featured Events** | **When published & featured** | Displays high-profile competitions (Hackathon, RoboWars, Battle of Bands, etc.). |
| **Stall Preview** | **When stalls exist** | Displays food stalls, gaming arenas, merchandise, and student club booths. |
| **Schedule Preview** | **When timetable exists** | Provides Day 1, Day 2, and Day 3 timetable tabs. |
| **Sponsors** | **When configured** | Displays sponsor cards with tiers (Title, Gold, Energy Partner, etc.). |
| **Footer** | **Always** | Organizers contact, venue details, and social links. |

---

## 📝 2. Google Form & Excel Data Collection Workflow

### How it works:
1. **Dynamic Google Form Link**:
   - In the Admin Panel (`/admin` -> **Fest & Form Settings**), you can update the **Google Form URL** at any time. The public website immediately uses the new link.
2. **Student Google Form Submission**:
   - Create a Google Form asking for:
     - Student ID / Roll No. (e.g. `2026-CS-091`)
     - Full Name
     - Email Address & Phone Number
     - University Status (*Our University Student* vs *External University*)
     - Registration Fee Payment Screenshot / UPI Transaction ID
3. **Automatic Google Sheets / Excel Collection**:
   - In your Google Form, click the **"Responses"** tab -> Click **"Link to Sheets"**.
   - Google automatically creates a linked Google Sheet that updates in real-time as each student submits!
   - You can click **File -> Download -> Microsoft Excel (.xlsx)** whenever you want an offline Excel file.
4. **Portal Confirmation & Event Choice (3 to 5 Events)**:
   - On the website, the student enters their Student ID and confirms registration.
   - The portal presents the checkbox list of all fest events and enforces the rule: **Students choose between 3 and 5 events maximum**.
   - Upon submitting, the student receives an on-screen pass confirmation!
5. **Instant One-Click Excel / CSV Downloads from Admin Panel**:
   - `GET /api/admin/export/registrations.csv`: Complete student directory with IDs, universities, fee reference, and enrolled events list.
   - `GET /api/admin/export/events-participation.csv`: Separate breakdown per event showing exactly which students signed up for each specific competition.
   - `GET /api/admin/export/stalls.csv`: Complete inventory of all registered stalls, stall numbers, and contacts.

---

## 🗄️ 3. Connecting with Supabase (Cloud Database)

If you wish to host your database in the cloud on **Supabase**:
1. Go to [https://supabase.com](https://supabase.com) and create a free project.
2. In your Supabase Dashboard, open the **SQL Editor** from the left navigation.
3. Open the included `supabase-schema.sql` file in this repository, copy all the SQL, paste it into the Supabase editor, and click **Run**.
4. All tables (`events`, `stalls`, `announcements`, `schedule`, `fest_settings`, `registrations`, `student_events`) will be created with Row Level Security (RLS) policies enabled.
5. In your frontend or backend, install `@supabase/supabase-js` and initialize with:
   ```javascript
   import { createClient } from '@supabase/supabase-js';
   const supabase = createClient('YOUR_SUPABASE_PROJECT_URL', 'YOUR_SUPABASE_ANON_KEY');
   ```

---

## ☁️ 4. Deploying on Vercel

The project includes `vercel.json` configured for serverless deployment:
1. Install Vercel CLI (or connect via GitHub):
   ```bash
   npx vercel
   ```
2. Follow the terminal prompts:
   - Link to existing project? **No**
   - Project name: `fest-backend`
   - In which directory is your code located? `./`
3. Vercel will build and deploy your API with an HTTPS endpoint (e.g. `https://fest-backend.vercel.app`).
4. Update your frontend API base URL to point to your new Vercel backend URL.

---

## 🐙 5. Uploading to Git & GitHub

To upload this backend to GitHub:

```bash
cd "C:\Users\Vaishnavi Chandel\.gemini\antigravity\scratch\fest-backend"

# 1. Initialize git repository
git init

# 2. Add all files
git add .

# 3. Commit changes
git commit -m "feat: complete dynamic fest backend with admin panel and excel export"

# 4. Rename main branch
git branch -M main

# 5. Add your GitHub remote repository (replace with your repo URL)
git remote add origin https://github.com/YOUR_USERNAME/fest-backend.git

# 6. Push to GitHub
git push -u origin main
```
