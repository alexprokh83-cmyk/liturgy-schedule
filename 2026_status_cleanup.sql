-- Remove the obsolete "На выбор" status; existing such rows become drafts.
-- Run once in Supabase SQL Editor. Idempotent.

begin;

update public.schedule_entries
set status = 'draft'
where status = 'choice';

commit;
