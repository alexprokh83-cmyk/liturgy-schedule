-- Run once in Supabase SQL Editor for the existing project.
-- Idempotent: recreates the statistics view/function and fixes grants + RLS
-- so that only signed-in users (role authenticated) can read/write data.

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

revoke all on public.churches, public.rules, public.schedule_entries from anon;
revoke all on public.churches, public.rules, public.schedule_entries from public;
revoke all on public.church_service_days from anon;
revoke all on public.church_service_days from public;
revoke all on function public.church_stats(integer, date) from public, anon;
