-- Migration for an existing project: Orthodox calendar reference.
-- Run once in Supabase SQL Editor. Idempotent.

begin;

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
create policy "authenticated full access" on public.calendar_reference
  for all to authenticated using (true) with check (true);

revoke all on public.calendar_reference from anon;
revoke all on public.calendar_reference from public;
grant select, insert, update, delete on public.calendar_reference to authenticated;
grant usage, select on sequence public.calendar_reference_id_seq to authenticated;
grant all on public.calendar_reference to service_role;
grant usage, select on sequence public.calendar_reference_id_seq to service_role;

commit;
