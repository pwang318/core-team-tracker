-- Power BI → Reactivation reconciliation keeps its history in rm_work_queue under owner
-- 'Reactivation Ledger'. The existing checks only allowed owners Amanda/Nyny and work statuses,
-- so every history write (and therefore every transfer) was rejected. Additive: widens the
-- allowed values; no existing row changes. Every Amanda/Nyny reader filters by owner, so ledger
-- rows never appear in their work lists.
-- Rollback: re-create both checks with the original value lists (only after ledger rows are moved).
alter table public.rm_work_queue drop constraint if exists rm_work_queue_owner_check;
alter table public.rm_work_queue add constraint rm_work_queue_owner_check
  check (owner = any (array['Amanda','Nyny','Reactivation Ledger']));
alter table public.rm_work_queue drop constraint if exists rm_work_queue_status_check;
alter table public.rm_work_queue add constraint rm_work_queue_status_check
  check (status = any (array['open','worked','complete','skipped','superseded',
    'reactivation','ready_for_lp','reactivated','director','exception','run','merged','restored']));
