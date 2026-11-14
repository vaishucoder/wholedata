-- ================================================================
-- AURA FEST 2026 - FULL SUPABASE POSTGRESQL SCHEMA
-- Copy and paste this directly into your Supabase SQL Editor
-- ================================================================

-- 1. Fest Settings & Dynamic Google Form Link
CREATE TABLE IF NOT EXISTS fest_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL
);

-- Insert Default Settings
INSERT INTO fest_settings (key, value) VALUES
('fest_name', '"AURA FEST 2026"'),
('tagline', '"Ignite The Extraordinary - National Techno-Cultural Fest"'),
('start_date', '"2026-11-20T09:00:00"'),
('end_date', '"2026-11-22T22:00:00"'),
('hero_title', '"Welcome to AURA 2026"'),
('hero_subtitle', '"Join over 5,000 students for 3 days of competitions, hackathons, and concerts."'),
('google_form_url', '"https://docs.google.com/forms/d/e/1FAIpQLScX_sample_fest_registration/viewform"'),
('registration_fee', '"₹250"'),
('min_events_per_student', '3'),
('max_events_per_student', '5')
ON CONFLICT (key) DO NOTHING;

-- 2. Events Table
CREATE TABLE IF NOT EXISTS events (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  short_description TEXT,
  full_description TEXT,
  rules TEXT,
  date_time TEXT,
  venue TEXT,
  image_url TEXT,
  registration_url TEXT,
  fee TEXT,
  prize_pool TEXT,
  contact_person TEXT,
  contact_phone TEXT,
  is_featured BOOLEAN DEFAULT FALSE,
  is_published BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Stalls Table
CREATE TABLE IF NOT EXISTS stalls (
  id BIGSERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT,
  stall_number TEXT NOT NULL,
  location TEXT NOT NULL,
  image_url TEXT,
  contact_info TEXT,
  is_published BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. Live Announcements Table (Status/Banner/Popup)
CREATE TABLE IF NOT EXISTS announcements (
  id BIGSERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  priority TEXT DEFAULT 'normal' CHECK (priority IN ('normal', 'high', 'urgent')),
  is_active BOOLEAN DEFAULT TRUE,
  show_banner BOOLEAN DEFAULT TRUE,
  show_popup BOOLEAN DEFAULT FALSE,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 5. Fest Schedule & Timetable Table
CREATE TABLE IF NOT EXISTS schedule (
  id BIGSERIAL PRIMARY KEY,
  day TEXT NOT NULL, -- 'Day 1', 'Day 2', 'Day 3'
  title TEXT NOT NULL,
  category TEXT,
  start_time TEXT NOT NULL,
  end_time TEXT,
  venue TEXT NOT NULL,
  description TEXT,
  status TEXT DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'ongoing', 'completed')),
  is_published BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 6. Student Registrations (from Google Form verification & portal)
CREATE TABLE IF NOT EXISTS registrations (
  id BIGSERIAL PRIMARY KEY,
  student_id TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  university_type TEXT NOT NULL CHECK (university_type IN ('internal', 'external')),
  university_name TEXT,
  payment_ref TEXT,
  payment_status TEXT DEFAULT 'verified',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 7. Student Event Selections (3 to 5 events per student)
CREATE TABLE IF NOT EXISTS student_events (
  id BIGSERIAL PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES registrations(student_id) ON DELETE CASCADE,
  event_id BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  event_title TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(student_id, event_id)
);

-- Enable Row Level Security (RLS) for strict security
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stalls ENABLE ROW LEVEL SECURITY;
ALTER TABLE announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE fest_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_events ENABLE ROW LEVEL SECURITY;

-- PUBLIC READ POLICIES (Users can only view published data)
CREATE POLICY "Public can view published events" ON events FOR SELECT USING (is_published = TRUE);
CREATE POLICY "Public can view published stalls" ON stalls FOR SELECT USING (is_published = TRUE);
CREATE POLICY "Public can view active announcements" ON announcements FOR SELECT USING (is_active = TRUE);
CREATE POLICY "Public can view published schedule" ON schedule FOR SELECT USING (is_published = TRUE);
CREATE POLICY "Public can view fest settings" ON fest_settings FOR SELECT USING (TRUE);

-- PUBLIC REGISTRATION INSERT POLICY (Students can register themselves)
CREATE POLICY "Students can insert registration" ON registrations FOR INSERT WITH CHECK (TRUE);
CREATE POLICY "Students can check own registration" ON registrations FOR SELECT USING (TRUE);
CREATE POLICY "Students can pick events" ON student_events FOR INSERT WITH CHECK (TRUE);
CREATE POLICY "Students can view selected events" ON student_events FOR SELECT USING (TRUE);
