-- Admin reset of invalidated monthly blessings.
-- Run after 2026_blessing.sql (and 2026_audit_log.sql for history).
-- It removes only the schedule_blessings rows marked invalidated_at; schedule
-- entries and the rest of the database are not touched. The month becomes
-- unblessed and can be blessed again by the bishop later.
begin;

create or replace function public.clear_schedule_blessing(
  p_year integer,
  p_month integer
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email',''));
  v_entity text;
  v_blessed_at timestamptz;
  v_invalidated_at timestamptz;
  v_invalidated_email text;
begin
  if v_email <> 'alexprokh@ukr.net' then
    raise exception 'Снять благословение может только администратор.' using errcode = '42501';
  end if;
  if p_year is null or p_month is null or p_year < 1900 or p_year > 2099 or p_month < 1 or p_month > 12 then
    raise exception 'Некорректный месяц или год.';
  end if;

  v_entity := p_year::text || '-' || lpad(p_month::text, 2, '0');
  select blessed_at, invalidated_at, invalidated_email
    into v_blessed_at, v_invalidated_at, v_invalidated_email
  from public.schedule_blessings
  where year = p_year and month = p_month
  for update;

  if not found then
    raise exception 'Отметка благословения за % не найдена.', v_entity using errcode = 'P0001';
  end if;
  if v_invalidated_at is null then
    raise exception 'Месяц % не помечен как изменённый после благословения.', v_entity using errcode = 'P0001';
  end if;

  delete from public.schedule_blessings
  where year = p_year and month = p_month;

  if to_regclass('public.audit_log') is not null then
    insert into public.audit_log (user_id, user_email, section, action, entity_id, entity_name, detail, changes)
    values (
      auth.uid(), v_email, 'График', 'снято благословение', v_entity, v_entity,
      'Администратор снял изменённую отметку благословения; месяц требует нового благословения архиерея. График не изменялся.',
      jsonb_build_object('invalidated_at', v_invalidated_at, 'invalidated_email', coalesce(v_invalidated_email,''))
    );
  end if;

  return jsonb_build_object(
    'year', p_year,
    'month', p_month,
    'cleared', 1,
    'unblessed', true
  );
end;
$$;

create or replace function public.clear_invalidated_blessings()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email',''));
  v_count integer := 0;
  v_list text := '';
  v_found jsonb := '[]'::jsonb;
begin
  if v_email <> 'alexprokh@ukr.net' then
    raise exception 'Снять благословение может только администратор.' using errcode = '42501';
  end if;

  select count(*),
         coalesce(string_agg(format('%s-%s', year, lpad(month::text, 2, '0')), ', ' order by year, month), ''),
         coalesce(jsonb_agg(jsonb_build_object('year', year, 'month', month, 'invalidated_at', invalidated_at, 'invalidated_email', coalesce(invalidated_email,'')) order by year, month), '[]'::jsonb)
    into v_count, v_list, v_found
  from public.schedule_blessings
  where invalidated_at is not null;

  if v_count > 0 then
    delete from public.schedule_blessings where invalidated_at is not null;
    if to_regclass('public.audit_log') is not null then
      insert into public.audit_log (user_id, user_email, section, action, entity_id, entity_name, detail, changes)
      values (
        auth.uid(), v_email, 'График', 'снято благословение', 'invalidated', 'изменённые месяцы',
        'Администратор снял изменённые отметки благословения (' || v_count || ': ' || v_list || '). График не изменялся.',
        jsonb_build_object('cleared', v_count, 'months', v_found)
      );
    end if;
  end if;

  return jsonb_build_object('cleared', v_count, 'months', v_found);
end;
$$;

revoke all on function public.clear_schedule_blessing(integer, integer) from public;
revoke all on function public.clear_schedule_blessing(integer, integer) from anon;
grant execute on function public.clear_schedule_blessing(integer, integer) to authenticated;
grant execute on function public.clear_schedule_blessing(integer, integer) to service_role;

revoke all on function public.clear_invalidated_blessings() from public;
revoke all on function public.clear_invalidated_blessings() from anon;
grant execute on function public.clear_invalidated_blessings() to authenticated;
grant execute on function public.clear_invalidated_blessings() to service_role;

commit;
