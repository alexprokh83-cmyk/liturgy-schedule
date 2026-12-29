-- Migration for an existing project: service/event catalog and per-entry characteristics.
-- Run in Supabase SQL Editor after the main schema. Idempotent.

begin;

create table if not exists public.service_catalog (
  id text primary key,
  name text not null,
  kind text not null default 'service' check (kind in ('service','event','characteristic')),
  default_time text,
  sort_order integer not null default 100,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (kind, name)
);

alter table public.service_catalog add column if not exists default_time text;

alter table public.service_catalog enable row level security;

drop policy if exists "authenticated full access" on public.service_catalog;
create policy "authenticated full access" on public.service_catalog
  for all to authenticated using (true) with check (true);

revoke all on public.service_catalog from anon;
revoke all on public.service_catalog from public;
grant select, insert, update, delete on public.service_catalog to authenticated;
grant all on public.service_catalog to service_role;

alter table public.schedule_entries add column if not exists characteristics jsonb default '[]'::jsonb;

insert into public.service_catalog (id,name,kind,default_time,sort_order,active) values
  ('svc-liturgy','Лит','service','09:00',10,true),
  ('svc-vigil','В.бд.','service','16:00',20,true),
  ('svc-great-vespers','Великая вечерня','service','16:00',30,true),
  ('evt-event','Событие','event','09:00',40,true),
  ('svc-moleben','Молебен','service','09:00',50,true),
  ('svc-presanctified','Литургия Преждеосвященных Даров','service','09:00',60,true),
  ('svc-memorial','Заупокойная лития','service','09:00',70,true),
  ('svc-great-canon','Великий канон','service','16:00',80,true),
  ('svc-triumph','Чин Торжества Православия','service','16:00',90,true),
  ('svc-shroud','Чин Погребения Плащаницы','service','16:00',100,true),
  ('svc-unknown','Не указан','service','09:00',110,true),
  ('char-blagochinnye','Благочинные','characteristic','',200,true),
  ('char-common','Общеепархиальное и Общегородское','characteristic','',210,true)
on conflict do nothing;

-- Existing catalogs created before default_time was added.
update public.service_catalog set default_time = case id
  when 'svc-liturgy' then '09:00'
  when 'svc-vigil' then '16:00'
  when 'svc-great-vespers' then '16:00'
  when 'evt-event' then '09:00'
  when 'svc-moleben' then '09:00'
  when 'svc-presanctified' then '09:00'
  when 'svc-memorial' then '09:00'
  when 'svc-great-canon' then '16:00'
  when 'svc-triumph' then '16:00'
  when 'svc-shroud' then '16:00'
  when 'svc-unknown' then '09:00'
  else default_time end
where id in ('svc-liturgy','svc-vigil','svc-great-vespers','evt-event','svc-moleben','svc-presanctified','svc-memorial','svc-great-canon','svc-triumph','svc-shroud','svc-unknown')
  and coalesce(default_time,'') = '';

-- Custom event types from the catalog must not count as church services in the SQL view/RPC.
create or replace view public.church_service_days as
select church_id, date, count(*) as service_count
from public.schedule_entries
where status <> 'cancelled' and church_id is not null and service_type <> ''
  and service_type not in ('Шахматный турнир (внебогослужебное)',
    'Вечер колядок','День церковного певчего','Архиерейская ёлка','Общеепарх')
  and service_type not in (select name from public.service_catalog where kind = 'event')
group by church_id,date;
alter view public.church_service_days set (security_invoker = true);

-- One "Молебен": the old combined type becomes a service plus a characteristic.
update public.schedule_entries
set service_type = 'Молебен',
    characteristics = case
      when characteristics is null then '["Общеепархиальное и Общегородское"]'::jsonb
      when characteristics ? 'Общеепархиальное и Общегородское' then characteristics
      else characteristics || '["Общеепархиальное и Общегородское"]'::jsonb
    end
where service_type = 'Общегородской молебен';

commit;
