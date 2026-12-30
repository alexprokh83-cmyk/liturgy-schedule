-- Admin-only clearing of the action history.
-- Run after 2026_audit_log.sql. All current audit rows are deleted and one
-- system row about the cleanup is kept, so the action remains traceable.
begin;

create or replace function public.clear_audit_log()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email',''));
  v_count bigint := 0;
begin
  if v_email <> 'alexprokh@ukr.net' then
    raise exception 'Очистить журнал действий может только администратор.' using errcode = '42501';
  end if;

  select count(*) into v_count from public.audit_log;
  delete from public.audit_log;

  insert into public.audit_log (user_id, user_email, section, action, entity_id, entity_name, detail, changes)
  values (
    auth.uid(), v_email, 'Журнал', 'очищен', 'audit', 'Журнал действий',
    'Администратор очистил журнал действий. Удалено записей: ' || v_count || '.',
    jsonb_build_object('deleted', v_count)
  );

  return jsonb_build_object('deleted', v_count, 'remaining', 1);
end;
$$;

revoke all on function public.clear_audit_log() from public;
revoke all on function public.clear_audit_log() from anon;
grant execute on function public.clear_audit_log() to authenticated;
grant execute on function public.clear_audit_log() to service_role;

commit;
