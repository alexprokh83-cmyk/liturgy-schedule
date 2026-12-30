-- Bishop schedule editing permissions (current/future months only).
-- Run after 2026_role_access.sql and 2026_blessing.sql. Idempotent.
-- The bishop may add/edit/delete schedule entries, but cannot edit past months,
-- rules, churches, dictionaries, the calendar, or generate a month.
begin;

-- 1. Schedule entries: current/future months are writable by authenticated staff
-- (bishop, editor, administrator); past months remain administrator-only.
drop policy if exists "entries write non-bishop" on public.schedule_entries;
drop policy if exists "entries write" on public.schedule_entries;
create policy "entries write" on public.schedule_entries for all to authenticated
  using (
    lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net'
    or date >= date_trunc('month', now())::date
  )
  with check (
    lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net'
    or date >= date_trunc('month', now())::date
  );

-- 2. Audit: every role, including the bishop, may append its own actions.
-- Only the administrator can read the log.
drop policy if exists "audit insert non-bishop" on public.audit_log;
drop policy if exists "audit insert own" on public.audit_log;
create policy "audit insert own" on public.audit_log for insert to authenticated
  with check (
    lower(user_email) = lower(coalesce(auth.jwt() ->> 'email',''))
    and (user_id is null or user_id = auth.uid())
  );

-- 3. A bishop's edit must invalidate an active month blessing just like an
-- editor's. The blessing RPC re-inserts the blessing row at the end and clears
-- invalidation, so removing the bishop shortcut is safe.
create or replace function public.mark_blessing_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(coalesce(auth.jwt() ->> 'email',''));
begin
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

commit;
