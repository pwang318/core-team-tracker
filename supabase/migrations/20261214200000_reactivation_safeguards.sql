-- Power BI → Reactivation safeguards (2026-12-14)
--
-- Purpose: ownership transfers from LP to Amanda (Reactivation) happen only for a verified Power BI
-- import batch, one agent at a time inside one database transaction, with server-side protection
-- checks, duplicate-task prevention, a full audit trail and a rollback path.
--
-- Additive only: three new tables, one audit trigger, six functions. No existing row is changed and
-- no existing column, constraint or policy is altered.
--
-- Rollback of this migration (only after rolling back any transfers you want undone):
--   drop trigger if exists agent_assignments_ownership_audit on public.agent_assignments;
--   drop function if exists public.rx_audit_assignment_change(), public.rx_register_batch(text,text,integer,integer,date,jsonb),
--     public.rx_claim_batch(uuid), public.rx_apply_transfer(uuid,text,text,jsonb,jsonb), public.rx_finish_batch(uuid,jsonb,jsonb),
--     public.rx_rollback_transfer(uuid), public.rx_rollback_batch(uuid);
--   drop table if exists public.reactivation_transfers, public.agent_assignment_history, public.powerbi_import_batches;

begin;

-- 1) Import batches: one row per distinct Power BI file content (checksum), so the same upload
--    repeated never reconciles twice.
create table if not exists public.powerbi_import_batches (
  id uuid primary key default gen_random_uuid(),
  checksum text not null unique,
  file_name text,
  row_count integer not null,
  unique_agents integer not null,
  as_of date,
  levels jsonb not null default '{}'::jsonb,
  status text not null default 'verified'
    check (status in ('verified','reconciling','reconciled','failed','rolled_back')),
  summary jsonb,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  reconciled_at timestamptz,
  rolled_back_at timestamptz
);

-- 2) Every applied transfer, with everything needed to undo it.
create table if not exists public.reactivation_transfers (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.powerbi_import_batches(id),
  agent_name text not null,
  previous_lp text not null,
  previous_rm text,
  ledger_id text,
  ledger_created boolean not null default false,
  task_id text,
  task_created boolean not null default false,
  directory_before jsonb not null default '[]'::jsonb,
  entry jsonb,
  status text not null default 'applied' check (status in ('applied','rolled_back')),
  created_at timestamptz not null default now(),
  rolled_back_at timestamptz,
  rollback_note text
);
create unique index if not exists reactivation_transfers_once_per_batch
  on public.reactivation_transfers (batch_id, lower(agent_name)) where status = 'applied';

-- 3) Ownership history for every LP/RM change made by anyone (manual or automatic).
create table if not exists public.agent_assignment_history (
  id bigserial primary key,
  agent_name text not null,
  old_lp text, new_lp text,
  old_rm text, new_rm text,
  change_source text,
  changed_at timestamptz not null default now()
);
create index if not exists agent_assignment_history_agent on public.agent_assignment_history (lower(agent_name), changed_at desc);

create or replace function public.rx_audit_assignment_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (old.lp is distinct from new.lp) or (old.rm is distinct from new.rm) then
    insert into public.agent_assignment_history (agent_name, old_lp, new_lp, old_rm, new_rm, change_source)
    values (new.agent_name, old.lp, new.lp, old.rm, new.rm, coalesce(nullif(current_setting('app.change_source', true), ''), 'manual or app'));
  end if;
  return new;
end $$;
drop trigger if exists agent_assignments_ownership_audit on public.agent_assignments;
-- Plain AFTER UPDATE (not "update of lp, rm") so changes made by other BEFORE triggers are audited too.
create trigger agent_assignments_ownership_audit after update on public.agent_assignments
  for each row when (old.lp is distinct from new.lp or old.rm is distinct from new.rm)
  execute function public.rx_audit_assignment_change();

-- 4) Register a verified upload (called by the LP tracker only after its server read-back matched).
create or replace function public.rx_register_batch(p_checksum text, p_file_name text, p_row_count integer,
  p_unique_agents integer, p_as_of date, p_levels jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.powerbi_import_batches; v_existing boolean := false;
begin
  if coalesce(length(p_checksum),0) < 32 then raise exception 'Invalid batch checksum'; end if;
  insert into public.powerbi_import_batches (checksum, file_name, row_count, unique_agents, as_of, levels)
  values (p_checksum, p_file_name, p_row_count, p_unique_agents, p_as_of, coalesce(p_levels,'{}'::jsonb))
  on conflict (checksum) do nothing returning * into b;
  if b.id is null then select * into b from public.powerbi_import_batches where checksum = p_checksum; v_existing := true; end if;
  return to_jsonb(b) || jsonb_build_object('existing', v_existing);
end $$;

-- 5) Claim a verified batch for reconciliation (one runner at a time; a stale claim expires in 15 min).
create or replace function public.rx_claim_batch(p_batch uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.powerbi_import_batches;
begin
  update public.powerbi_import_batches set status = 'reconciling', claimed_at = now()
   where id = p_batch and (status = 'verified' or (status = 'reconciling' and claimed_at < now() - interval '15 minutes'))
  returning * into b;
  if b.id is null then
    select * into b from public.powerbi_import_batches where id = p_batch;
    return jsonb_build_object('claimed', false, 'status', coalesce(b.status, 'missing'));
  end if;
  return jsonb_build_object('claimed', true, 'status', b.status);
end $$;

-- 6) One atomic, re-checked transfer. Everything happens or nothing does.
create or replace function public.rx_apply_transfer(p_batch uuid, p_agent text, p_expected_lp text, p_entry jsonb, p_task jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  b public.powerbi_import_batches; a record; prof record;
  v_ledger text; v_ledger_created boolean := false; v_task text; v_task_created boolean := false;
  v_dir_before jsonb; v_tid uuid; v_key text := lower(btrim(p_agent));
begin
  select * into b from public.powerbi_import_batches where id = p_batch;
  if b.id is null or b.status <> 'reconciling' then
    return jsonb_build_object('status','skipped','reason','Import batch is not claimed for reconciliation');
  end if;
  if p_expected_lp not in ('Gavin','Karen','Osgood','Said') then
    return jsonb_build_object('status','skipped','reason','Only LP-assigned relationships can move to Reactivation');
  end if;

  select agent_name, lp, rm into a from public.agent_assignments where agent_name = p_agent for update;
  if not found then return jsonb_build_object('status','skipped','reason','No assignment row'); end if;
  if a.lp is distinct from p_expected_lp then return jsonb_build_object('status','skipped','reason','Ownership changed since planning'); end if;
  if lower(coalesce(a.rm,'')) = 'nyny' then return jsonb_build_object('status','skipped','reason','Director-owned account'); end if;

  select relationship_type, relationship_status, display_name, do_not_contact into prof
    from public.agent_profiles where lower(btrim(agent_name)) = v_key limit 1;
  if not found then return jsonb_build_object('status','skipped','reason','No relationship profile; Director review'); end if;
  if coalesce(prof.relationship_type,'realtor') not in ('realtor','') then
    return jsonb_build_object('status','skipped','reason','Protected relationship type: '||prof.relationship_type); end if;
  if coalesce(prof.relationship_status,'') = 'inactive' or coalesce(prof.display_name,'') in ('__HIDDEN__','__ROSTER_DELETE_V42__') then
    return jsonb_build_object('status','skipped','reason','Archived or removed relationship'); end if;
  if coalesce(prof.do_not_contact,false) then return jsonb_build_object('status','skipped','reason','Do not contact'); end if;
  if exists (select 1 from public.rm_work_queue where owner = 'Reactivation Ledger' and lower(btrim(agent_name)) = v_key and status = 'exception') then
    return jsonb_build_object('status','skipped','reason','Approved manual exception'); end if;
  if exists (select 1 from public.partner_directory where lower(btrim(name)) = v_key and (coalesce(archived,false) or lower(coalesce(rm,'')) = 'nyny')) then
    return jsonb_build_object('status','skipped','reason','Protected directory relationship'); end if;

  perform set_config('app.change_source', 'reactivation batch '||p_batch::text, true);

  select id::text into v_ledger from public.rm_work_queue
   where owner = 'Reactivation Ledger' and lower(btrim(agent_name)) = v_key and status in ('reactivation','ready_for_lp','director') limit 1;
  if v_ledger is null then
    insert into public.rm_work_queue (owner, agent_name, agent_key, source, activity_type, status, reason, tier, priority_score, work_date, week_start)
    select 'Reactivation Ledger', p_agent, 'ledger:reactivation:'||v_key, 'Power BI Reactivation', 'Reactivation', 'reactivation',
           (p_entry || jsonb_build_object('batch_id', p_batch))::text, r.tier, r.priority_score, r.work_date, r.week_start
      from jsonb_populate_record(null::public.rm_work_queue, p_task) r
    returning id::text into v_ledger;
    v_ledger_created := true;
  end if;

  update public.agent_assignments set lp = 'Unassigned', rm = 'Amanda', updated_at = now()
   where agent_name = p_agent and lp = p_expected_lp;

  select id::text into v_task from public.rm_work_queue
   where owner = 'Amanda' and source = 'Power BI Reactivation' and status = 'open' and lower(btrim(agent_name)) = v_key limit 1;
  if v_task is null then
    insert into public.rm_work_queue (owner, agent_name, agent_key, source, activity_type, status, reason, tier, priority_score, work_date, week_start)
    select 'Amanda', p_agent, r.agent_key, 'Power BI Reactivation', r.activity_type, 'open', r.reason, r.tier, r.priority_score, r.work_date, r.week_start
      from jsonb_populate_record(null::public.rm_work_queue, p_task) r
    returning id::text into v_task;
    v_task_created := true;
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', id::text, 'lp', lp, 'rm', rm)), '[]'::jsonb) into v_dir_before
    from public.partner_directory where lower(btrim(name)) = v_key and not coalesce(archived,false) and lp = p_expected_lp;
  update public.partner_directory set lp = 'Unassigned', rm = 'Amanda'
   where lower(btrim(name)) = v_key and not coalesce(archived,false) and lp = p_expected_lp;

  insert into public.reactivation_transfers (batch_id, agent_name, previous_lp, previous_rm, ledger_id, ledger_created, task_id, task_created, directory_before, entry)
  values (p_batch, p_agent, p_expected_lp, a.rm, v_ledger, v_ledger_created, v_task, v_task_created, v_dir_before, p_entry)
  returning id into v_tid;

  return jsonb_build_object('status','applied','transfer_id',v_tid,'ledger_id',v_ledger,'ledger_created',v_ledger_created,
    'task_id',v_task,'task_created',v_task_created,'directory_rows',jsonb_array_length(v_dir_before));
end $$;

-- 7) Close the batch and write the run record.
create or replace function public.rx_finish_batch(p_batch uuid, p_summary jsonb, p_run jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.powerbi_import_batches;
begin
  update public.powerbi_import_batches set status = 'reconciled', reconciled_at = now(), summary = p_summary
   where id = p_batch and status = 'reconciling' returning * into b;
  if b.id is null then return jsonb_build_object('finished', false); end if;
  insert into public.rm_work_queue (owner, agent_name, agent_key, source, activity_type, status, reason, priority_score, work_date, week_start)
  select 'Reactivation Ledger', 'Power BI reconciliation run', '__run__'||p_batch::text, 'Power BI Reactivation', 'Reconciliation Run', 'run',
         (coalesce(p_summary,'{}'::jsonb) || jsonb_build_object('batch_id', p_batch))::text, 0, r.work_date, r.week_start
    from jsonb_populate_record(null::public.rm_work_queue, p_run) r;
  return jsonb_build_object('finished', true);
end $$;

-- 8) Rollback (SQL editor / service role only). Never overwrites a later manual change.
create or replace function public.rx_rollback_transfer(p_transfer uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare t public.reactivation_transfers; n integer; d jsonb;
begin
  select * into t from public.reactivation_transfers where id = p_transfer and status = 'applied' for update;
  if t.id is null then return jsonb_build_object('rolled_back', false, 'reason', 'Transfer not found or already rolled back'); end if;
  perform set_config('app.change_source', 'reactivation rollback '||p_transfer::text, true);
  update public.agent_assignments set lp = t.previous_lp, rm = t.previous_rm, updated_at = now()
   where agent_name = t.agent_name and lp = 'Unassigned' and rm = 'Amanda';
  get diagnostics n = row_count;
  if n = 0 then
    update public.reactivation_transfers set rollback_note = 'Ownership changed after transfer; left as is' where id = t.id;
    return jsonb_build_object('rolled_back', false, 'reason', 'Ownership changed after the transfer; resolve manually');
  end if;
  if t.task_created then update public.rm_work_queue set status = 'superseded' where id::text = t.task_id and status = 'open'; end if;
  if t.ledger_created then update public.rm_work_queue set status = 'superseded' where id::text = t.ledger_id and status = 'reactivation'; end if;
  for d in select * from jsonb_array_elements(t.directory_before) loop
    update public.partner_directory set lp = d->>'lp', rm = d->>'rm' where id::text = d->>'id' and lp = 'Unassigned';
  end loop;
  update public.reactivation_transfers set status = 'rolled_back', rolled_back_at = now() where id = t.id;
  return jsonb_build_object('rolled_back', true);
end $$;

create or replace function public.rx_rollback_batch(p_batch uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; res jsonb; ok integer := 0; conflicts jsonb := '[]'::jsonb;
begin
  for r in select id, agent_name from public.reactivation_transfers where batch_id = p_batch and status = 'applied' order by created_at desc loop
    res := public.rx_rollback_transfer(r.id);
    if (res->>'rolled_back')::boolean then ok := ok + 1; else conflicts := conflicts || jsonb_build_object('agent', r.agent_name, 'reason', res->>'reason'); end if;
  end loop;
  update public.powerbi_import_batches set status = 'rolled_back', rolled_back_at = now() where id = p_batch;
  return jsonb_build_object('rolled_back', ok, 'conflicts', conflicts);
end $$;

-- 9) Access. Tables are readable (no borrower data in them); writes only through the functions.
alter table public.powerbi_import_batches enable row level security;
alter table public.reactivation_transfers enable row level security;
alter table public.agent_assignment_history enable row level security;
drop policy if exists rx_batches_read on public.powerbi_import_batches;
create policy rx_batches_read on public.powerbi_import_batches for select using (true);
drop policy if exists rx_transfers_read on public.reactivation_transfers;
create policy rx_transfers_read on public.reactivation_transfers for select using (true);
drop policy if exists rx_history_read on public.agent_assignment_history;
create policy rx_history_read on public.agent_assignment_history for select using (true);
grant select on public.powerbi_import_batches, public.reactivation_transfers, public.agent_assignment_history to anon, authenticated;

revoke all on function public.rx_register_batch(text,text,integer,integer,date,jsonb), public.rx_claim_batch(uuid),
  public.rx_apply_transfer(uuid,text,text,jsonb,jsonb), public.rx_finish_batch(uuid,jsonb,jsonb),
  public.rx_rollback_transfer(uuid), public.rx_rollback_batch(uuid), public.rx_audit_assignment_change() from public;
grant execute on function public.rx_register_batch(text,text,integer,integer,date,jsonb), public.rx_claim_batch(uuid),
  public.rx_apply_transfer(uuid,text,text,jsonb,jsonb), public.rx_finish_batch(uuid,jsonb,jsonb) to anon, authenticated;
-- Rollback functions stay private: run them from the Supabase SQL editor (or with the service role).
-- Supabase grants anon/authenticated EXECUTE on new functions by default; take it back explicitly.
revoke execute on function public.rx_rollback_transfer(uuid), public.rx_rollback_batch(uuid), public.rx_audit_assignment_change() from anon, authenticated;
grant execute on function public.rx_rollback_transfer(uuid), public.rx_rollback_batch(uuid) to service_role;

commit;
