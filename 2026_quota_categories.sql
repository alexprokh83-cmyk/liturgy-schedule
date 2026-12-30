-- Quota categories (1..5) and restorable quota snapshots.
-- Run after 2026_annual_quota.sql, 2026_service_catalog.sql and
-- 2026_church_dictionaries.sql. Idempotent.
begin;

create table if not exists public.quota_category_catalog (
  category integer primary key check (category between 1 and 5),
  quota integer not null check (quota >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.quota_category_catalog enable row level security;

drop policy if exists "quota_category_catalog read" on public.quota_category_catalog;
drop policy if exists "quota_category_catalog write non-bishop" on public.quota_category_catalog;
create policy "quota_category_catalog read" on public.quota_category_catalog
  for select to authenticated using (true);
create policy "quota_category_catalog write non-bishop" on public.quota_category_catalog
  for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net')
  with check (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net');

revoke all on public.quota_category_catalog from anon;
revoke all on public.quota_category_catalog from public;
grant select, insert, update, delete on public.quota_category_catalog to authenticated;
grant all on public.quota_category_catalog to service_role;

insert into public.quota_category_catalog (category,quota,active) values
  (1,15,true),
  (2,10,true),
  (3,3,true),
  (4,1,true),
  (5,0,true)
on conflict (category) do nothing;

alter table public.churches add column if not exists quota_category integer;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'churches_quota_category_check'
      and conrelid = 'public.churches'::regclass
  ) then
    alter table public.churches
      add constraint churches_quota_category_check
      check (quota_category is null or quota_category between 1 and 5);
  end if;
end $$;

-- First run: derive categories from the quota values that already exist.
-- Custom quotas that do not match 15/10/3/1/0 stay without a category.
update public.churches
set quota_category = case annual_quota
  when 15 then 1
  when 10 then 2
  when 3 then 3
  when 1 then 4
  when 0 then 5
  else null
end
where quota_category is null;

-- Keep the server-side quota helper aligned with the UI: only confirmed services.
create or replace view public.church_service_days as
select church_id, date, count(*) as service_count
from public.schedule_entries
where status = 'confirmed'
  and church_id is not null
  and service_type <> ''
  and service_type not in ('Шахматный турнир (внебогослужебное)',
    'Вечер колядок','День церковного певчего','Архиерейская ёлка','Общеепарх')
  and service_type not in (select name from public.service_catalog where kind = 'event')
group by church_id, date;
alter view public.church_service_days set (security_invoker = true);

create table if not exists public.quota_snapshots (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  created_by uuid,
  created_email text not null default '',
  label text not null default '',
  data jsonb not null
);

alter table public.quota_snapshots enable row level security;

drop policy if exists "quota_snapshots admin read" on public.quota_snapshots;
drop policy if exists "quota_snapshots admin write" on public.quota_snapshots;
create policy "quota_snapshots admin read" on public.quota_snapshots
  for select to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net');
create policy "quota_snapshots admin write" on public.quota_snapshots
  for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net')
  with check (lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net');

revoke all on public.quota_snapshots from anon;
revoke all on public.quota_snapshots from public;
grant select, insert, update, delete on public.quota_snapshots to authenticated;
grant usage, select on sequence public.quota_snapshots_id_seq to authenticated;
grant all on public.quota_snapshots to service_role;
grant all on sequence public.quota_snapshots_id_seq to service_role;

commit;
