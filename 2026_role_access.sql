-- Role access for the three app users. Run after 2026_service_catalog.sql.
-- Bishop is read-only here; the separate month blessing is performed by bless_schedule_month (2026_blessing.sql).
-- Editor edits; administrator also sees history, manages the calendar,
-- and is the only role allowed to edit schedule rows of past months.
-- Idempotent.

begin;

-- Service data: all signed-in users read; bishop never writes; editor/admin (and extra editor accounts) write.
drop policy if exists "authenticated full access" on public.churches;
drop policy if exists "churches read" on public.churches;
drop policy if exists "churches write non-bishop" on public.churches;
create policy "churches read" on public.churches for select to authenticated using (true);
create policy "churches write non-bishop" on public.churches for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net')
  with check (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net');

drop policy if exists "authenticated full access" on public.rules;
drop policy if exists "rules read" on public.rules;
drop policy if exists "rules write non-bishop" on public.rules;
create policy "rules read" on public.rules for select to authenticated using (true);
create policy "rules write non-bishop" on public.rules for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net')
  with check (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net');

drop policy if exists "authenticated full access" on public.schedule_entries;
drop policy if exists "entries read" on public.schedule_entries;
drop policy if exists "entries write non-bishop" on public.schedule_entries;
create policy "entries read" on public.schedule_entries for select to authenticated using (true);
create policy "entries write non-bishop" on public.schedule_entries for all to authenticated
  using (
    lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net'
    or (
      lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net'
      and date >= date_trunc('month', now())::date
    )
  )
  with check (
    lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net'
    or (
      lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net'
      and date >= date_trunc('month', now())::date
    )
  );

-- Calendar reference: everyone reads; only the administrator imports/updates.
drop policy if exists "authenticated full access" on public.calendar_reference;
drop policy if exists "calendar read" on public.calendar_reference;
drop policy if exists "calendar admin write" on public.calendar_reference;
create policy "calendar read" on public.calendar_reference for select to authenticated using (true);
create policy "calendar admin write" on public.calendar_reference for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net')
  with check (lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net');

-- Service catalog: editor/admin edit (the bishop only reads).
drop policy if exists "authenticated full access" on public.service_catalog;
drop policy if exists "service_catalog read" on public.service_catalog;
drop policy if exists "service_catalog write non-bishop" on public.service_catalog;
create policy "service_catalog read" on public.service_catalog for select to authenticated using (true);
create policy "service_catalog write non-bishop" on public.service_catalog for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net')
  with check (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net');

-- Color catalog: editor/admin edit; bishop only reads.
drop policy if exists "authenticated full access" on public.color_catalog;
drop policy if exists "color_catalog read" on public.color_catalog;
drop policy if exists "color_catalog write non-bishop" on public.color_catalog;
create policy "color_catalog read" on public.color_catalog for select to authenticated using (true);
create policy "color_catalog write non-bishop" on public.color_catalog for all to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net')
  with check (lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net');

-- History: only the administrator reads it. Editors still append their actions;
-- the bishop is read-only. The log remains append-only.
drop policy if exists "audit read" on public.audit_log;
drop policy if exists "audit read admin" on public.audit_log;
drop policy if exists "audit insert own" on public.audit_log;
drop policy if exists "audit insert non-bishop" on public.audit_log;
create policy "audit read admin" on public.audit_log for select to authenticated
  using (lower(coalesce(auth.jwt() ->> 'email','')) = 'alexprokh@ukr.net');
create policy "audit insert non-bishop" on public.audit_log for insert to authenticated
  with check (
    lower(coalesce(auth.jwt() ->> 'email','')) <> 'arhierey.zp@ukr.net'
    and lower(user_email) = lower(coalesce(auth.jwt() ->> 'email',''))
    and (user_id is null or user_id = auth.uid())
  );

revoke update, delete on public.audit_log from authenticated;
grant select, insert on public.audit_log to authenticated;

commit;
