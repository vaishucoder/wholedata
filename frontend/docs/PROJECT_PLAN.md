# Project plan

## What we're building
- **Public site:** where students see events, the schedule, stalls and announcements. It's already built, but it shows fake data right now.
- **Admin panel:** where the team logs in to add and edit events, stalls, announcements, sponsors, team members and images. It still needs to be built.
- **Database (Supabase):** both sites read from and write to it. When an admin saves something, it shows on the public site within about a minute.
- **Payments:** will come later. For now, the "Register" button opens each event's Google Form.

## Rules everyone follows
- Real content is changed only through the admin panel or the database, never by editing `data/seed.js`.
- New items start as **drafts**. Visitors see them only after someone clicks **Publish**.
- There are two kinds of admin:
  - **Owner** (1–2 people): can do everything.
  - **Editor** (coordinators): can add and edit content, but can't delete it or change fest settings.
- The database blocks anything a user isn't allowed to do. Hiding a button isn't enough.
- Never put the Supabase `service_role` key in code, in Git or in chat. Only the `anon` key goes in the frontend.
- Every change goes through a pull request and is checked by someone else before merging.

## Backend tasks
1. Create the Supabase project and run `backend/schema.sql` in it.
2. Change the permissions so editors can't delete content and only owners can change fest settings.
3. Write tests that prove the permissions work. For example: a visitor can't see drafts, and an editor can't delete.
4. Write a script that copies the data from `data/seed.js` into the database.
5. Collect the real event details from the organisers (starting with the files in `Events/`) and load them into the database.
6. Set up admin login and add the first owner account.
7. Set up image uploads: only JPEG, PNG or WebP, and 5 MB at most.
8. Create the final (live) database and load the real content into it.

## Frontend tasks: public site
1. Connect the site to the database by switching `assets/js/config.js` to Supabase.
2. Check every page with real data, including what each page shows when it has nothing to list.
3. Show uploaded images, and fall back to the drawn artwork if an image fails to load.
4. Test the site on a real phone over mobile data, and fix anything slow or hard to use.

## Frontend tasks: admin panel
1. Set up the admin panel as a separate app in the `admin/` folder.
2. Build the login page. Anyone who isn't an admin sees a "No access" message.
3. Build the main layout: a side menu and Save, Publish and Archive buttons.
4. Build these screens:
   - **Announcements:** post an update, set its priority, pin it.
   - **Events:** add or edit an event with all its details (rules, rounds, judging, coordinators, registration link).
   - **Stalls:** add or edit stalls, and import many at once from a CSV file.
   - **Schedule:** add time slots, with a warning when two slots use the same venue at the same time.
   - **Images:** upload, pick and delete images.
   - **Sponsors** and **Team**.
   - **Fest settings:** name, dates, FAQ, contacts. Owners only.
   - **Admins:** add or remove admins. Owners only.
   - **Dashboard:** recent changes and who made them.
5. Add a **Preview** button so an admin can see a draft before publishing it.

## Before launch (whole team)
1. Have 2–3 real coordinators try the admin panel without help: add an event, add a stall, post an announcement. Fix whatever confuses them.
2. Write a short guide for fest day: who to call, and how to post an urgent update.
3. Go live: point the site at the live database and connect the domain.

## Later: payments
Not started yet. When it is, remember:
- The fee is calculated by the server, never taken from the browser.
- A payment counts only when the payment company confirms it.

More technical detail is in [BACKEND.md](BACKEND.md).
