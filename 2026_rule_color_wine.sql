-- Цвет облачения и количество вина в правилах.
-- Выполните в Supabase SQL Editor.
alter table public.rules add column if not exists color text not null default '';
alter table public.rules add column if not exists wine integer;
alter table public.rules drop constraint if exists rules_wine_check;
alter table public.rules add constraint rules_wine_check
  check (wine is null or (wine between 0 and 10));
