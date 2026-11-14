-- =====================================================================
-- FEST PORTAL: Supabase (PostgreSQL) schema
-- Run once in Supabase → SQL Editor. Safe to read top to bottom:
--   1. tables      2. admin roles     3. Row Level Security
--   4. triggers (updated_at + audit)  5. site_bundle() for the public site
--   6. storage bucket for media
--
-- Security model in one line: the public (anon key) can only call
-- site_bundle(), which returns PUBLISHED rows. Only signed-in users listed in
-- admin_users can write. The service_role key never leaves the server.
-- =====================================================================

-- gen_random_uuid() is built into Postgres 13+ (Supabase runs 15+), no extension needed.

-- ---------- 1. TABLES ----------
do $$ begin
  create type publish_status as enum ('draft', 'published', 'archived');
exception when duplicate_object then null; end $$;

do $$ begin
  create type admin_role as enum ('owner', 'editor');
exception when duplicate_object then null; end $$;

-- Singleton row (id = 1): everything about the fest as a whole.
create table if not exists fest_settings (
  id            smallint primary key default 1 check (id = 1),
  title_lines   text[]      not null default array['FEST', ''],
  short_name    text        not null default 'FEST',
  edition       text        not null default '',
  tagline       text        not null default '',
  intro         text        not null default '',
  core_message  text        not null default '',
  starts_at     timestamptz not null,
  ends_at       timestamptz not null,
  venue         text        not null default '',
  entry_note    text        not null default '',
  poster_stamp  text        not null default '',
  prize_pool    text        not null default '',
  college_name  text        not null default '',
  org_name      text        not null default '',
  about_panels  jsonb       not null default '[]',   -- [{label, glyph, title, text} | {label, glyph, quote}]
  marquee       text[]      not null default '{}',
  faq           jsonb       not null default '[]',   -- [{q, a}]
  contact_email text        not null default '',
  contact_phone text        not null default '',
  address       text        not null default '',
  map_url       text        not null default '',
  socials       jsonb       not null default '[]',   -- [{label, url}]
  updated_at    timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table if not exists categories (
  id         uuid primary key default gen_random_uuid(),
  slug       text unique not null check (slug ~ '^[a-z0-9-]+$'),
  name       text not null,
  glyph      text not null default '',
  sort_order int  not null default 0
);

create table if not exists events (
  id                    uuid primary key default gen_random_uuid(),
  slug                  text unique not null check (slug ~ '^[a-z0-9-]+$'),
  title                 text not null,
  category_id           uuid references categories(id) on delete set null,
  tagline               text not null default '',
  description           text not null default '',        -- plain text, blank line = new paragraph
  rules                 text[] not null default '{}',
  glyph                 text not null default '',
  image_url             text not null default '',
  starts_at             timestamptz,                      -- null = time not fixed yet ("To be announced")
  ends_at               timestamptz,
  when_note             text not null default '',         -- free-text timing shown while times are not fixed
  duration              text not null default '',
  rounds                jsonb not null default '[]',      -- [{title, time?, points: []}]
  judging               jsonb not null default '[]',      -- [{label, weight?, detail?}]
  skills                text[] not null default '{}',
  challenge             text not null default '',         -- closing pull-quote line
  venue                 text not null default '',
  team_size             text not null default '',
  entry_fee             text not null default '',
  prize                 text not null default '',
  registration_url      text not null default '' check (registration_url = '' or registration_url ~ '^https://'),
  registration_deadline timestamptz,
  registration_open     boolean not null default true,
  is_featured           boolean not null default false,
  coordinators          jsonb not null default '[]',      -- [{name, phone}]
  sort_order            int not null default 0,
  status                publish_status not null default 'draft',
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (ends_at > starts_at)   -- passes when either time is null
);

-- Upgrade path for databases created from an earlier version of this file
-- (create table if not exists does not add new columns). Safe to re-run.
alter table events alter column starts_at drop not null;
alter table events alter column ends_at   drop not null;
alter table events add column if not exists when_note text   not null default '';
alter table events add column if not exists duration  text   not null default '';
alter table events add column if not exists rounds    jsonb  not null default '[]';
alter table events add column if not exists judging   jsonb  not null default '[]';
alter table events add column if not exists skills    text[] not null default '{}';
alter table events add column if not exists challenge text   not null default '';

create table if not exists stalls (
  id           uuid primary key default gen_random_uuid(),
  stall_number text not null default '',
  name         text not null,
  category     text not null default 'food' check (category in ('food', 'merch', 'games', 'clubs')),
  description  text not null default '',
  location     text not null default '',
  glyph        text not null default '',
  image_url    text not null default '',
  sort_order   int  not null default 0,
  status       publish_status not null default 'draft',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists announcements (
  id         uuid primary key default gen_random_uuid(),
  title      text not null,
  body       text not null default '',
  priority   text not null default 'normal' check (priority in ('normal', 'high', 'urgent')),
  pinned     boolean not null default false,
  link_url   text not null default '',
  link_label text not null default '',
  starts_at  timestamptz not null default now(),   -- visible from
  ends_at    timestamptz,                          -- visible until (null = no expiry)
  status     publish_status not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at is null or ends_at > starts_at)
);

create table if not exists schedule_items (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  description text not null default '',
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  venue       text not null default '',
  event_id    uuid references events(id) on delete set null,   -- optional link to an event page
  status      publish_status not null default 'published',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table if not exists sponsors (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  tier        text not null default 'Partners',
  tier_rank   smallint not null default 3,    -- 1 = top tier
  logo_url    text not null default '',
  website_url text not null default '',
  sort_order  int  not null default 0,
  status      publish_status not null default 'draft',
  updated_at  timestamptz not null default now()
);

create table if not exists team_members (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  role       text not null default '',
  team_group text not null default 'Team',
  photo_url  text not null default '',
  sort_order int  not null default 0,
  status     publish_status not null default 'published',
  updated_at timestamptz not null default now()
);

-- Media library: one row per file uploaded to the 'media' storage bucket.
create table if not exists media (
  id          uuid primary key default gen_random_uuid(),
  path        text unique not null,           -- path inside the bucket
  public_url  text not null,
  alt         text not null default '',
  mime_type   text not null default '',
  size_bytes  int,
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now()
);

create index if not exists events_status_idx        on events (status, sort_order);
create index if not exists schedule_starts_idx      on schedule_items (starts_at);
create index if not exists announcements_window_idx on announcements (status, starts_at, ends_at);

-- ---------- 2. ADMIN ROLES ----------
-- Supabase Auth handles login. This table decides who is an admin.
-- Add the first owner by hand after they sign up once:
--   insert into admin_users (user_id, role) values ('<auth user uuid>', 'owner');
create table if not exists admin_users (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  role       admin_role not null default 'editor',
  created_at timestamptz not null default now()
);

create or replace function is_admin(min_role admin_role default 'editor')
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from admin_users
    where user_id = auth.uid()
      and (min_role = 'editor' or role = 'owner')
  );
$$;

create table if not exists audit_log (
  id         bigint generated always as identity primary key,
  table_name text not null,
  row_id     text,
  action     text not null,
  actor      uuid default auth.uid(),
  diff       jsonb,
  at         timestamptz not null default now()
);

-- ---------- 3. ROW LEVEL SECURITY ----------
-- Every table: RLS on, NO public policies. The public reads through site_bundle() only.
-- Editors can write content; only owners can change settings and admin membership.
do $$
declare t text;
begin
  foreach t in array array['categories','events','stalls','announcements','schedule_items','sponsors','team_members','media'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists admin_all on %I', t);
    execute format('create policy admin_all on %I for all to authenticated using (is_admin()) with check (is_admin())', t);
  end loop;
end $$;

alter table fest_settings enable row level security;
drop policy if exists admin_read on fest_settings;
drop policy if exists owner_write on fest_settings;
create policy admin_read  on fest_settings for select to authenticated using (is_admin());
create policy owner_write on fest_settings for all    to authenticated using (is_admin('owner')) with check (is_admin('owner'));

alter table admin_users enable row level security;
drop policy if exists self_read on admin_users;
drop policy if exists owner_manage on admin_users;
create policy self_read    on admin_users for select to authenticated using (user_id = auth.uid() or is_admin('owner'));
create policy owner_manage on admin_users for all    to authenticated using (is_admin('owner')) with check (is_admin('owner'));

alter table audit_log enable row level security;
drop policy if exists admin_read on audit_log;
create policy admin_read on audit_log for select to authenticated using (is_admin());

-- ---------- 4. TRIGGERS ----------
create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;

create or replace function write_audit() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log (table_name, row_id, action, diff)
  values (tg_table_name,
          coalesce((case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end) ->> 'id', ''),
          lower(tg_op),
          case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end);
  return coalesce(new, old);
end $$;

do $$
declare t text;
begin
  foreach t in array array['fest_settings','events','stalls','announcements','schedule_items','sponsors','team_members'] loop
    execute format('drop trigger if exists touch on %I', t);
    execute format('create trigger touch before update on %I for each row execute function touch_updated_at()', t);
    execute format('drop trigger if exists audit on %I', t);
    execute format('create trigger audit after insert or update or delete on %I for each row execute function write_audit()', t);
  end loop;
end $$;

-- ---------- 5. PUBLIC READ: one call returns the whole public site ----------
-- Field names match data/seed.js exactly, so the frontend needs no mapping.
create or replace function site_bundle()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'settings', (select to_jsonb(s) - 'id' - 'updated_at' from fest_settings s where s.id = 1),

    'categories', coalesce((select jsonb_agg(jsonb_build_object('slug', c.slug, 'name', c.name, 'glyph', c.glyph, 'sort_order', c.sort_order) order by c.sort_order)
                            from categories c), '[]'::jsonb),

    'events', coalesce((select jsonb_agg((to_jsonb(e) - 'id' - 'category_id' - 'created_at' - 'updated_at' - 'status')
                                         || jsonb_build_object('category', c.slug) order by e.sort_order, e.starts_at)
                        from events e left join categories c on c.id = e.category_id
                        where e.status = 'published'), '[]'::jsonb),

    'stalls', coalesce((select jsonb_agg(to_jsonb(x) - 'id' - 'created_at' - 'updated_at' - 'status' order by x.sort_order)
                        from stalls x where x.status = 'published'), '[]'::jsonb),

    -- Active ones plus the last 14 days of expired ones (shown under "Earlier").
    'announcements', coalesce((select jsonb_agg(to_jsonb(a) - 'created_at' - 'updated_at' - 'status' order by a.starts_at desc)
                               from announcements a
                               where a.status = 'published' and a.starts_at <= now()
                                 and (a.ends_at is null or a.ends_at > now() - interval '14 days')), '[]'::jsonb),

    'schedule', coalesce((select jsonb_agg((to_jsonb(x) - 'id' - 'event_id' - 'created_at' - 'updated_at' - 'status')
                                           || jsonb_build_object('event_slug', ev.slug) order by x.starts_at)
                          from schedule_items x
                          left join events ev on ev.id = x.event_id and ev.status = 'published'
                          where x.status = 'published'), '[]'::jsonb),

    'sponsors', coalesce((select jsonb_agg(to_jsonb(x) - 'id' - 'updated_at' - 'status' order by x.tier_rank, x.sort_order)
                          from sponsors x where x.status = 'published'), '[]'::jsonb),

    'team', coalesce((select jsonb_agg(to_jsonb(x) - 'id' - 'updated_at' - 'status' order by x.sort_order)
                      from team_members x where x.status = 'published'), '[]'::jsonb)
  );
$$;

revoke all on function site_bundle() from public;
grant execute on function site_bundle() to anon, authenticated;

-- ---------- 6. MEDIA STORAGE ----------
-- Public-read bucket for event/stall images, sponsor logos and team photos.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('media', 'media', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])  -- no SVG: it can carry scripts
on conflict (id) do nothing;

drop policy if exists media_admin_write  on storage.objects;
drop policy if exists media_admin_update on storage.objects;
drop policy if exists media_admin_delete on storage.objects;
create policy media_admin_write  on storage.objects for insert to authenticated with check (bucket_id = 'media' and is_admin());
create policy media_admin_update on storage.objects for update to authenticated using (bucket_id = 'media' and is_admin());
create policy media_admin_delete on storage.objects for delete to authenticated using (bucket_id = 'media' and is_admin());
