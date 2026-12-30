-- Dictionaries for church cards: deaneries (благочиния) and object types.
-- The historical default_quota column is retained for compatibility; quota
-- categories and their values live in 2026_quota_categories.sql.
-- Run in Supabase SQL Editor. Idempotent.
begin;

create table if not exists public.district_catalog (
  name text primary key,
  sort_order integer not null default 100,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.church_kind_catalog (
  name text primary key,
  sort_order integer not null default 100,
  active boolean not null default true,
  default_quota integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.church_kind_catalog add column if not exists default_quota integer;

alter table public.district_catalog enable row level security;
alter table public.church_kind_catalog enable row level security;

drop policy if exists "district_catalog read" on public.district_catalog;
drop policy if exists "district_catalog write non-bishop" on public.district_catalog;
create policy "district_catalog read" on public.district_catalog
  for select to authenticated using (true);
create policy "district_catalog write non-bishop" on public.district_catalog
  for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net')
  with check (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net');

drop policy if exists "church_kind_catalog read" on public.church_kind_catalog;
drop policy if exists "church_kind_catalog write non-bishop" on public.church_kind_catalog;
create policy "church_kind_catalog read" on public.church_kind_catalog
  for select to authenticated using (true);
create policy "church_kind_catalog write non-bishop" on public.church_kind_catalog
  for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net')
  with check (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net');

revoke all on public.district_catalog from anon;
revoke all on public.district_catalog from public;
grant select, insert, update, delete on public.district_catalog to authenticated;
grant all on public.district_catalog to service_role;

revoke all on public.church_kind_catalog from anon;
revoke all on public.church_kind_catalog from public;
grant select, insert, update, delete on public.church_kind_catalog to authenticated;
grant all on public.church_kind_catalog to service_role;

insert into public.district_catalog (name,sort_order,active) values
  ('Андреевское',10,true),
  ('Покровское',20,true),
  ('Никольское',30,true),
  ('Больничное',40,true),
  ('Воскресенское',50,true),
  ('Монастырское',60,true),
  ('Вольнянское',70,true),
  ('Новониколаевское',80,true),
  ('ЗП Районное',90,true)
on conflict (name) do nothing;

insert into public.church_kind_catalog (name,sort_order,active) values
  ('Храм',10,true),
  ('Собор',20,true),
  ('Монастырь',30,true),
  ('Памятное место',40,true),
  ('Часовня',50,true),
  ('Тюремный храм',60,true),
  ('Домовый храм / резиденция',70,true),
  ('Община (без здания)',80,true),
  ('Храм (строящийся)',90,true),
  ('Памятный знак',100,true)
on conflict (name) do nothing;

commit;
