-- Migration for an existing project: per-user action history.
-- Run once in Supabase SQL Editor. Idempotent.

begin;

create table if not exists public.audit_log (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  user_id uuid default auth.uid(),
  user_email text not null,
  section text not null,
  action text not null,
  entity_id text,
  entity_name text not null default '',
  detail text not null default '',
  changes jsonb not null default '{}'::jsonb
);

create index if not exists audit_log_created_at_idx on public.audit_log(created_at desc);
create index if not exists audit_log_user_idx on public.audit_log(user_email);
create index if not exists audit_log_section_idx on public.audit_log(section);

alter table public.audit_log enable row level security;

drop policy if exists "audit read" on public.audit_log;
create policy "audit read" on public.audit_log
  for select to authenticated using (true);

drop policy if exists "audit insert own" on public.audit_log;
create policy "audit insert own" on public.audit_log
  for insert to authenticated with check (
    lower(user_email) = lower(auth.jwt() ->> 'email')
    and (user_id is null or user_id = auth.uid())
  );

-- No update/delete policies: history must be append-only.
revoke all on public.audit_log from anon;
revoke all on public.audit_log from public;
revoke update, delete on public.audit_log from authenticated;
grant select, insert on public.audit_log to authenticated;
grant usage, select on sequence public.audit_log_id_seq to authenticated;
grant all on public.audit_log to service_role;
grant usage, select on sequence public.audit_log_id_seq to service_role;

commit;
