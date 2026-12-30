-- Bishop's blessing of a monthly schedule.
-- Run after 2026_service_catalog.sql, 2026_role_access.sql and 2026_audit_log.sql.
-- Any later insert/update/delete in a blessed month marks the blessing as
-- changed (invalidated_at); the bishop must bless that month again. The bishop
-- can bless the current/future months, and can re-bless a previously blessed
-- past month after it was changed. Existing active blessings whose month still
-- contains draft/choice entries are marked changed by this script. A security
-- definer RPC is used because schedule_blessings is not directly writable by
-- the bishop; the bishop itself may edit schedule entries. Idempotent.
begin;

create table if not exists public.schedule_blessings (
  year integer not null check (year between 1900 and 2099),
  month integer not null check (month between 1 and 12),
  blessed_at timestamptz not null default now(),
  blessed_by uuid,
  blessed_email text not null default '',
  services_count integer not null default 0,
  choice_count integer not null default 0,
  events_count integer not null default 0,
  empty_count integer not null default 0,
  invalidated_at timestamptz,
  invalidated_by uuid,
  invalidated_email text not null default '',
  primary key (year, month)
);
alter table public.schedule_blessings add column if not exists invalidated_at timestamptz;
alter table public.schedule_blessings add column if not exists invalidated_by uuid;
alter table public.schedule_blessings add column if not exists invalidated_email text not null default '';

alter table public.schedule_blessings enable row level security;

drop policy if exists "schedule_blessings read" on public.schedule_blessings;
create policy "schedule_blessings read" on public.schedule_blessings
  for select to authenticated using (true);

revoke all on public.schedule_blessings from anon;
revoke all on public.schedule_blessings from public;
grant select on public.schedule_blessings to authenticated;
grant all on public.schedule_blessings to service_role;

create or replace function public.bless_schedule_month(
  p_year integer,
  p_month integer,
  p_apply boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email',''));
  v_start date;
  v_end date;
  v_services integer := 0;
  v_choices integer := 0;
  v_events integer := 0;
  v_empty integer := 0;
  v_blessed_at timestamptz;
  v_existing timestamptz;
  v_entity text;
begin
  if v_email <> 'arhierey.zp@ukr.net' then
    raise exception 'Благословить график может только архиерей.' using errcode = '42501';
  end if;
  if p_year is null or p_month is null or p_year < 1900 or p_year > 2099 or p_month < 1 or p_month > 12 then
    raise exception 'Некорректный месяц или год.';
  end if;
  if make_date(p_year, p_month, 1) < date_trunc('month', now())::date then
    select blessed_at into v_existing
    from public.schedule_blessings
    where year = p_year and month = p_month;
    if v_existing is null then
      raise exception 'Прошлый месяц не был благословлён. Первоначальное благословение прошлого месяца недоступно; переблагословить можно только ранее благословлённый месяц после изменений.' using errcode = '42501';
    end if;
  end if;

  v_start := make_date(p_year, p_month, 1);
  v_end := (v_start + interval '1 month')::date;

  with month_rows as (
    select e.*,
      (coalesce(btrim(e.service_type),'') = ''
       and e.church_id is null
       and coalesce(btrim(e.feast),'') = ''
       and coalesce(btrim(e.reading),'') = ''
       and coalesce(btrim(e.notes),'') = ''
       and coalesce(array_length(e.candidates,1),0) = 0) as is_empty,
      (coalesce(btrim(e.service_type),'') <> ''
       and (
         e.service_type in (
           'Событие',
           'Шахматный турнир (внебогослужебное)',
           'Вечер колядок',
           'День церковного певчего',
           'Архиерейская ёлка',
           'Общеепарх'
         )
         or exists (
           select 1 from public.service_catalog sc
           where sc.kind = 'event' and sc.name = e.service_type
         )
       )) as is_event
    from public.schedule_entries e
    where e.date >= v_start and e.date < v_end
  )
  select
    count(*) filter (where is_empty),
    count(*) filter (where not is_empty and not is_event and status in ('draft','choice')),
    count(*) filter (where not is_empty and not is_event and status = 'choice'),
    count(*) filter (where not is_empty and is_event and status in ('draft','choice'))
  into v_empty, v_services, v_choices, v_events
  from month_rows;

  select blessed_at into v_existing
  from public.schedule_blessings
  where year = p_year and month = p_month;

  v_entity := p_year::text || '-' || lpad(p_month::text, 2, '0');

  if p_apply then
    delete from public.schedule_entries e
    where e.date >= v_start and e.date < v_end
      and coalesce(btrim(e.service_type),'') = ''
      and e.church_id is null
      and coalesce(btrim(e.feast),'') = ''
      and coalesce(btrim(e.reading),'') = ''
      and coalesce(btrim(e.notes),'') = ''
      and coalesce(array_length(e.candidates,1),0) = 0;

    update public.schedule_entries
      set status = 'confirmed'
      where date >= v_start and date < v_end
        and status in ('draft','choice');

    v_blessed_at := now();

    insert into public.schedule_blessings
      (year, month, blessed_at, blessed_by, blessed_email, services_count, choice_count, events_count, empty_count,
       invalidated_at, invalidated_by, invalidated_email)
    values
      (p_year, p_month, v_blessed_at, auth.uid(), v_email, v_services, v_choices, v_events, v_empty, null, null, '')
    on conflict (year, month) do update set
      blessed_at = excluded.blessed_at,
      blessed_by = excluded.blessed_by,
      blessed_email = excluded.blessed_email,
      services_count = excluded.services_count,
      choice_count = excluded.choice_count,
      events_count = excluded.events_count,
      empty_count = excluded.empty_count,
      invalidated_at = null,
      invalidated_by = null,
      invalidated_email = '';

    if to_regclass('public.audit_log') is not null then
      insert into public.audit_log (user_id, user_email, section, action, entity_id, entity_name, detail, changes)
      values (
        auth.uid(), v_email, 'График', 'благословлено', v_entity, v_entity,
        'Подтверждено служб: ' || v_services ||
        '; из них выбор храма: ' || v_choices ||
        '; мероприятий: ' || v_events ||
        '; удалено пустых строк: ' || v_empty,
        jsonb_build_object(
          'services', v_services,
          'choice', v_choices,
          'events', v_events,
          'empty', v_empty
        )
      );
    end if;
  end if;

  return jsonb_build_object(
    'year', p_year,
    'month', p_month,
    'services', v_services,
    'choice', v_choices,
    'events', v_events,
    'empty', v_empty,
    'applied', p_apply,
    'blessed_at', case when p_apply then v_blessed_at else v_existing end
  );
end;
$$;

create or replace function public.mark_blessing_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email',''));
begin
  -- The bishop can edit schedule entries too. During bless_schedule_month the
  -- RPC re-inserts the blessing row after these triggers, clearing invalidation.
  if tg_op in ('UPDATE','DELETE') and old.date is not null then
    update public.schedule_blessings
      set invalidated_at = now(), invalidated_by = auth.uid(), invalidated_email = v_email
      where year = extract(year from old.date)::int
        and month = extract(month from old.date)::int;
  end if;
  if tg_op in ('INSERT','UPDATE') and new.date is not null then
    update public.schedule_blessings
      set invalidated_at = now(), invalidated_by = auth.uid(), invalidated_email = v_email
      where year = extract(year from new.date)::int
        and month = extract(month from new.date)::int;
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists schedule_entries_blessing_guard on public.schedule_entries;
create trigger schedule_entries_blessing_guard
after insert or update or delete on public.schedule_entries
for each row execute function public.mark_blessing_changed();

-- Repair old data: an active blessing whose month still contains draft/choice
-- entries cannot represent the final confirmed list. Such rows are marked as
-- changed and must be re-blessed.
update public.schedule_blessings b
set invalidated_at = now(), invalidated_by = null, invalidated_email = 'system: unconfirmed entries'
where b.invalidated_at is null
  and exists (
    select 1 from public.schedule_entries e
    where e.date >= make_date(b.year, b.month, 1)
      and e.date < (make_date(b.year, b.month, 1) + interval '1 month')::date
      and e.status in ('draft','choice')
  );

revoke all on function public.bless_schedule_month(integer, integer, boolean) from public;
revoke all on function public.bless_schedule_month(integer, integer, boolean) from anon;
grant execute on function public.bless_schedule_month(integer, integer, boolean) to authenticated;
grant execute on function public.bless_schedule_month(integer, integer, boolean) to service_role;

commit;
