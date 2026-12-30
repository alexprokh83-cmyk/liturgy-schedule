-- Blessing validation and cleanup.
-- Run after 2026_service_catalog.sql, 2026_role_access.sql, 2026_audit_log.sql
-- and 2026_blessing.sql. Idempotent.
--
-- On blessing the bishop must not confirm rows that are not ready:
--   * a service without a church and with 2+ candidates (or status "На выбор")
--     must first get an assigned church;
--   * a Liturgy must have wine > 0;
--   * a service/event with "Цвет облачения обязателен" = true must have a color.
-- Empty service rows without a church are deleted when the blessing is applied.
-- Such rows are not counted as services and are not confirmed.

begin;

alter table public.service_catalog
  add column if not exists color_required boolean not null default true;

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
  v_blockers jsonb := '[]'::jsonb;
  v_blocker_text text := '';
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

  with base as (
    select e.*,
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
           where sc.kind = 'event' and btrim(sc.name) = btrim(e.service_type)
         )
       )) as is_event
    from public.schedule_entries e
    where e.date >= v_start and e.date < v_end
  ),
  flags as (
    select b.*,
      (not b.is_event
       and b.church_id is null
       and b.status in ('draft','choice')
       and (b.status = 'choice' or coalesce(array_length(b.candidates,1),0) >= 2)) as is_choice_needed,
      coalesce(
        (select sc.color_required
         from public.service_catalog sc
         where btrim(sc.name) = btrim(b.service_type)
           and sc.kind = case when b.is_event then 'event' else 'service' end
         order by sc.active desc, sc.sort_order
         limit 1),
        not b.is_event
      ) as color_required
    from base b
  ),
  month_rows as (
    select f.*,
      (not f.is_event and f.church_id is null and not f.is_choice_needed) as is_empty
    from flags f
  ),
  blockers as (
    select r.id, r.date, r.service_type, r.candidates, 'church'::text as reason
    from month_rows r
    where r.status in ('draft','choice') and r.is_choice_needed
    union all
    select r.id, r.date, r.service_type, r.candidates, 'wine'::text
    from month_rows r
    where r.status in ('draft','choice') and not r.is_empty and not r.is_event
      and btrim(coalesce(r.service_type,'')) in ('Лит','Литургия','Литургия Преждеосвященных Даров')
      and coalesce(r.wine,0) <= 0
    union all
    select r.id, r.date, r.service_type, r.candidates, 'color'::text
    from month_rows r
    where r.status in ('draft','choice') and not r.is_empty and r.color_required
      and btrim(coalesce(r.color,'')) = ''
  )
  select
    (select count(*) from month_rows where is_empty),
    (select count(*) from month_rows where not is_empty and not is_event and status in ('draft','choice')),
    (select count(*) from month_rows where not is_empty and not is_event and status = 'choice'),
    (select count(*) from month_rows where not is_empty and is_event and status in ('draft','choice')),
    coalesce(
      (select jsonb_agg(jsonb_build_object(
        'id', b.id,
        'date', to_char(b.date,'DD.MM.YYYY'),
        'service_type', b.service_type,
        'reason', b.reason,
        'candidates', coalesce(array_length(b.candidates,1),0)
      ) order by b.date, b.reason, b.service_type)
       from blockers b),
      '[]'::jsonb
    )
  into v_empty, v_services, v_choices, v_events, v_blockers;

  select blessed_at into v_existing
  from public.schedule_blessings
  where year = p_year and month = p_month;

  v_entity := p_year::text || '-' || lpad(p_month::text, 2, '0');

  if p_apply and jsonb_array_length(v_blockers) > 0 then
    select string_agg(
      format('%s — %s',
        b->>'date',
        case b->>'reason'
          when 'church' then 'надо выбрать храм'
          when 'wine' then 'укажите вино больше 0'
          else 'укажите цвет облачения'
        end),
      '; '
    )
    into v_blocker_text
    from jsonb_array_elements(v_blockers) b;
    raise exception 'Благословение невозможно: %', v_blocker_text using errcode = 'P0001';
  end if;

  if p_apply then
    -- Remove service rows without a church. Choice rows with several candidates
    -- (or status "На выбор") are not empty: they were rejected above and must be
    -- assigned first. Events without a church are valid and are kept.
    with base as (
      select e.*,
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
             where sc.kind = 'event' and btrim(sc.name) = btrim(e.service_type)
           )
         )) as is_event
      from public.schedule_entries e
      where e.date >= v_start and e.date < v_end
    ),
    flags as (
      select b.*,
        (not b.is_event
         and b.church_id is null
         and b.status in ('draft','choice')
         and (b.status = 'choice' or coalesce(array_length(b.candidates,1),0) >= 2)) as is_choice_needed
      from base b
    ),
    month_rows as (
      select f.*,
        (not f.is_event and f.church_id is null and not f.is_choice_needed) as is_empty
      from flags f
    )
    delete from public.schedule_entries e
    using month_rows m
    where e.id = m.id and m.is_empty;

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
        '; удалено строк без храма: ' || v_empty,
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
    'blockers', v_blockers,
    'applied', p_apply,
    'blessed_at', case when p_apply then v_blessed_at else v_existing end
  );
end;
$$;

revoke all on function public.bless_schedule_month(integer, integer, boolean) from public;
revoke all on function public.bless_schedule_month(integer, integer, boolean) from anon;
grant execute on function public.bless_schedule_month(integer, integer, boolean) to authenticated;
grant execute on function public.bless_schedule_month(integer, integer, boolean) to service_role;

commit;
