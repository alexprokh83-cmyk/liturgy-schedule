-- Run in the Supabase SQL Editor on the new project.
create table if not exists public.churches (
  id text primary key,
  name text not null,
  address text not null default '',
  kind text not null default '',
  notes text not null default '',
  district text not null default '',
  annual_quota integer null default 3 check (annual_quota is null or annual_quota >= 0),
  default_wine integer not null default 1 check (default_wine between 0 and 10),
  state text not null default 'active' check (state in ('active','construction','closed'))
);
create table if not exists public.rules (
  id text primary key,
  binding text not null,
  key text not null,
  feast text not null,
  level text not null default '',
  service_type text not null,
  time text not null default '09:00',
  vigil boolean not null default false,
  church_id text references public.churches(id),
  obligation text not null,
  notes text not null default '',
  easter_offset integer,
  reviewed boolean not null default false
);
create table if not exists public.schedule_entries (
  id text primary key,
  date date not null,
  time text not null default '09:00',
  church_id text references public.churches(id),
  service_type text not null,
  color text not null default '',
  wine integer not null default 0 check (wine between 0 and 10),
  reading text not null default '',
  notes text not null default '',
  status text not null default 'draft'
    check (status in ('draft','choice','confirmed','cancelled')),
  feast text not null default '',
  candidates text[] not null default '{}',
  source text not null default 'manual',
  rule_id text references public.rules(id),
  parent_id text
);
create index if not exists schedule_church_date on public.schedule_entries(church_id,date);
create index if not exists schedule_date on public.schedule_entries(date);

-- The counter counts all non-cancelled (conducted + planned) services of the
-- requested calendar year. Cancelled rows never inflate it. Explicit
-- non-liturgical events are skipped; empty/"Не указан" types count as services.
create or replace view public.church_service_days as
select church_id, date, count(*) as service_count
from public.schedule_entries
where status <> 'cancelled' and church_id is not null and service_type <> ''
  and service_type not in ('Шахматный турнир (внебогослужебное)',
    'Вечер колядок','День церковного певчего','Архиерейская ёлка','Общеепарх')
group by church_id,date;

-- A view has no RLS of its own. Run it with the caller's rights so RLS on
-- schedule_entries protects it as well.
alter view public.church_service_days set (security_invoker = true);

create or replace function public.church_stats(p_year integer, p_as_of date)
returns table(church_id text, church_name text, address text,
              service_count bigint, last_service_date date)
language sql stable
set search_path = public, pg_temp
as $$
  select c.id,c.name,c.address,
    coalesce(sum(d.service_count) filter (
      where d.date >= make_date(p_year,1,1) and d.date < make_date(p_year+1,1,1)),0)::bigint,
    max(d.date) filter (where d.date <= p_as_of)
  from public.churches c left join public.church_service_days d on d.church_id=c.id
  group by c.id,c.name,c.address
  order by 4,5 asc nulls first,c.name
$$;

-- ---------- Access control ----------
-- IMPORTANT: also disable public sign-up in Authentication -> Providers -> Email.
-- Every authenticated user gets full CRUD through the policies below.
alter table public.churches enable row level security;
alter table public.rules enable row level security;
alter table public.schedule_entries enable row level security;

drop policy if exists "authenticated full access" on public.churches;
create policy "authenticated full access" on public.churches
  for all to authenticated using (true) with check (true);

drop policy if exists "authenticated full access" on public.rules;
create policy "authenticated full access" on public.rules
  for all to authenticated using (true) with check (true);

drop policy if exists "authenticated full access" on public.schedule_entries;
create policy "authenticated full access" on public.schedule_entries
  for all to authenticated using (true) with check (true);

grant usage on schema public to authenticated;
grant select, insert, update, delete on public.churches, public.rules, public.schedule_entries to authenticated;
grant select on public.church_service_days to authenticated;
grant execute on function public.church_stats(integer, date) to authenticated;

-- Server-side administration (service_role key is never shipped to the browser).
grant usage on schema public to service_role;
grant all on public.churches, public.rules, public.schedule_entries to service_role;
grant select on public.church_service_days to service_role;
grant execute on function public.church_stats(integer, date) to service_role;

-- Anonymous visitors must not read the working data or the statistics view.
revoke all on public.churches, public.rules, public.schedule_entries from anon;
revoke all on public.churches, public.rules, public.schedule_entries from public;
revoke all on public.church_service_days from anon;
revoke all on public.church_service_days from public;
revoke all on function public.church_stats(integer, date) from public, anon;

-- ---------- Calendar reference ----------
create table if not exists public.calendar_reference (
  id bigserial primary key,
  ref_date date not null,
  calendar_style text not null default 'julian_ru',
  title text,
  fasting text,
  readings text,
  source_url text default 'https://www.holytrinityorthodox.com/htc/ru/pravoslavnyi-kalendar/',
  imported_at timestamptz not null default now(),
  unique (ref_date, calendar_style)
);
create index if not exists calendar_reference_date_idx on public.calendar_reference(ref_date);
create index if not exists calendar_reference_style_idx on public.calendar_reference(calendar_style);

alter table public.calendar_reference enable row level security;
drop policy if exists "authenticated full access" on public.calendar_reference;
create policy "authenticated full access" on public.calendar_reference for all to authenticated using (true) with check (true);
revoke all on public.calendar_reference from anon;
revoke all on public.calendar_reference from public;
grant select, insert, update, delete on public.calendar_reference to authenticated;
grant usage, select on sequence public.calendar_reference_id_seq to authenticated;
grant all on public.calendar_reference to service_role;
grant usage, select on sequence public.calendar_reference_id_seq to service_role;

-- ---------- Audit log ----------
create table if not exists public.audit_log (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  user_id uuid default auth.uid(),
  user_email text not null,
  section text not null,
  action text not null,
  entity_id text,
  entity_name text not null default '',
  detail text not null default '',
  changes jsonb not null default '{}'::jsonb
);
create index if not exists audit_log_created_at_idx on public.audit_log(created_at desc);
create index if not exists audit_log_user_idx on public.audit_log(user_email);
create index if not exists audit_log_section_idx on public.audit_log(section);

alter table public.audit_log enable row level security;
drop policy if exists "audit read" on public.audit_log;
create policy "audit read" on public.audit_log for select to authenticated using (true);
drop policy if exists "audit insert own" on public.audit_log;
create policy "audit insert own" on public.audit_log for insert to authenticated with check (
  lower(user_email) = lower(auth.jwt() ->> 'email')
  and (user_id is null or user_id = auth.uid())
);
revoke all on public.audit_log from anon;
revoke all on public.audit_log from public;
revoke update, delete on public.audit_log from authenticated;
grant select, insert on public.audit_log to authenticated;
grant usage, select on sequence public.audit_log_id_seq to authenticated;
grant all on public.audit_log to service_role;
grant usage, select on sequence public.audit_log_id_seq to service_role;
