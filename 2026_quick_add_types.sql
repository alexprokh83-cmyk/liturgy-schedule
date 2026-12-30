-- Migration: admin-configurable quick-add types for the "Новая запись" modal.
-- Run after 2026_service_catalog.sql. Idempotent: on the first run it creates
-- the flag and enables the four legacy quick types; later runs keep the list
-- configured by the administrator.
begin;

do $$
begin
  if not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'service_catalog'
      and column_name = 'quick_add'
  ) then
    alter table public.service_catalog
      add column quick_add boolean not null default false;
  end if;
  if not exists (select 1 from public.service_catalog where quick_add) then
    update public.service_catalog
      set quick_add = true
      where id in ('svc-liturgy','svc-vigil','svc-great-vespers','evt-event');
  end if;
end;
$$;

comment on column public.service_catalog.quick_add is
  'Показывать тип в окне «Новая запись» при быстром добавлении по дате.';

commit;
