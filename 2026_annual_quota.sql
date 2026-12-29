-- Migration for an existing project: annual quotas + statistics for the
-- "conducted/planned" rule (all non-cancelled entries of the year).
-- Run once in Supabase SQL Editor. Idempotent.

begin;

alter table public.churches
  add column if not exists annual_quota integer null;
alter table public.churches
  add column if not exists default_wine integer not null default 1 check (default_wine between 0 and 10);
alter table public.churches
  add column if not exists state text not null default 'active' check (state in ('active','construction','closed'));

update public.churches set annual_quota = 3 where annual_quota is null;
update public.churches set default_wine = 1 where default_wine is null;
update public.churches set state = 'active' where state is null;
-- Все существующие записи получают 1 бутылку вина (архив ранее был с 0).
update public.schedule_entries set wine = 1 where wine = 0;
alter table public.churches alter column annual_quota set default 3;

comment on column public.churches.annual_quota is
  'Ориентировочный годовой лимит служб; NULL = без лимита';
comment on column public.churches.default_wine is
  'Количество бутылок вина по умолчанию для новых записей';
comment on column public.churches.state is
  'Состояние храма: active=Действует, construction=Стройка/Ремонт, closed=Закрыт';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'churches_annual_quota_nonnegative'
      and conrelid = 'public.churches'::regclass
  ) then
    alter table public.churches
      add constraint churches_annual_quota_nonnegative
      check (annual_quota is null or annual_quota >= 0);
  end if;
end $$;

create or replace view public.church_service_days as
select church_id, date, count(*) as service_count
from public.schedule_entries
where status <> 'cancelled' and church_id is not null and service_type <> ''
  and service_type not in ('Шахматный турнир (внебогослужебное)',
    'Вечер колядок','День церковного певчего','Архиерейская ёлка','Общеепарх')
group by church_id,date;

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

grant select on public.church_service_days to authenticated, service_role;
grant execute on function public.church_stats(integer, date) to authenticated, service_role;

commit;
