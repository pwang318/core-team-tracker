-- 30/60/90-day post-closing calls as biweekly call campaigns (2026-12-17).
--
-- * core_call_blocks: the call-block schedule (Dec 17 2026 11-12 ET, Jan 7 2027 11-12 ET, then every
--   two weeks). The Production Manager can move or cancel any block; the schedule extends itself.
-- * core_i_import_postclose: imports the "30-60-90 DAY CALLS" report into the existing core_tasks
--   (pc30/pc60/pc90), so the existing call form, CCR/PCR rules, history and locks keep working.
--   Same report twice = no duplicates. Completed calls stay completed. Ownership follows the loan's
--   current LP (manual corrections win). Unresolved owners (none, or a departed LP) go to review.
-- Additive: one table, one widened check, new functions. Rollback:
--   drop function if exists public.core_import_postclose(text,text,jsonb,text,date), public.core_i_import_postclose(jsonb,text,date),
--     public.core_api_call_blocks(text,text,text,jsonb), public.core_call_blocks_extend(integer), public.core_active_lps();
--   drop table if exists public.core_call_blocks;
--   alter table public.core_import_runs drop constraint core_import_runs_kind_check;
--   alter table public.core_import_runs add constraint core_import_runs_kind_check check (kind = any (array['pipeline','funded_units']));

alter table public.core_import_runs drop constraint if exists core_import_runs_kind_check;
alter table public.core_import_runs add constraint core_import_runs_kind_check
  check (kind = any (array['pipeline','funded_units','postclose_calls']));

create or replace function public.core_active_lps() returns text[] language sql immutable as
$$ select array['Gavin','Karen','Osgood','Said','Isaak'] $$;  -- Jordan departed Dec 2026

create table if not exists public.core_call_blocks (
  id uuid primary key default gen_random_uuid(),
  block_date date not null unique,
  starts_at time not null default '11:00',
  ends_at time not null default '12:00',
  status text not null default 'scheduled' check (status in ('scheduled','cancelled')),
  note text,
  updated_by text,
  updated_at timestamptz not null default now()
);
alter table public.core_call_blocks enable row level security;  -- access only through the API functions

insert into public.core_call_blocks (block_date, starts_at, ends_at, note, updated_by) values
  ('2026-12-17','11:00','12:00','First biweekly 30/60/90 call block','system'),
  ('2027-01-07','11:00','12:00','Confirmed block (holiday spacing)','system')
on conflict (block_date) do nothing;

-- Keep at least p_ahead scheduled blocks in the future: every 14 days after the latest block.
create or replace function public.core_call_blocks_extend(p_ahead integer default 8) returns integer
language plpgsql security definer set search_path = public as $$
declare last date; n integer := 0; st time; en time;
begin
  loop
    exit when (select count(*) from public.core_call_blocks where block_date >= public.core_today() and status = 'scheduled') >= p_ahead;
    select block_date, starts_at, ends_at into last, st, en from public.core_call_blocks order by block_date desc limit 1;
    insert into public.core_call_blocks (block_date, starts_at, ends_at, note, updated_by)
    values (last + 14, st, en, 'Every two weeks', 'system') on conflict (block_date) do nothing;
    n := n + 1; exit when n > 60;
  end loop;
  return n;
end $$;

-- list (anyone with tracker access) | save / cancel (Production Manager).
create or replace function public.core_api_call_blocks(p_key text, p_actor text, p_action text, p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform public.core_auth(p_key, p_actor);
  if p_action in ('save','cancel') then
    if not public.core_is_manager() then raise exception 'CORE_FORBIDDEN: Only the Production Manager can change the call schedule'; end if;
    if p_action = 'save' then
      if (p->>'block_date') is null then raise exception 'CORE_VALIDATION: Date required'; end if;
      if coalesce((p->>'ends_at')::time, '12:00') <= coalesce((p->>'starts_at')::time, '11:00') then raise exception 'CORE_VALIDATION: End time must be after start time'; end if;
      if (p->>'id') is not null then
        update public.core_call_blocks set block_date = (p->>'block_date')::date, starts_at = coalesce((p->>'starts_at')::time, starts_at),
               ends_at = coalesce((p->>'ends_at')::time, ends_at), status = 'scheduled', note = coalesce(p->>'note', note),
               updated_by = current_setting('core.actor', true), updated_at = now()
         where id = (p->>'id')::uuid returning id into v_id;
      else
        insert into public.core_call_blocks (block_date, starts_at, ends_at, note, updated_by)
        values ((p->>'block_date')::date, coalesce((p->>'starts_at')::time,'11:00'), coalesce((p->>'ends_at')::time,'12:00'), p->>'note', current_setting('core.actor', true))
        on conflict (block_date) do update set status = 'scheduled', starts_at = excluded.starts_at, ends_at = excluded.ends_at,
               note = coalesce(excluded.note, core_call_blocks.note), updated_by = excluded.updated_by, updated_at = now()
        returning id into v_id;
      end if;
    else
      update public.core_call_blocks set status = 'cancelled', note = coalesce(p->>'note', note), updated_by = current_setting('core.actor', true), updated_at = now()
       where id = (p->>'id')::uuid returning id into v_id;
    end if;
    if v_id is null then raise exception 'CORE_VALIDATION: Call block not found'; end if;
  end if;
  perform public.core_call_blocks_extend(8);
  return jsonb_build_object('blocks', coalesce((select jsonb_agg(to_jsonb(b) order by b.block_date) from public.core_call_blocks b
                                                where b.block_date >= public.core_today() - 120), '[]'::jsonb),
                            'next', (select to_jsonb(b) from public.core_call_blocks b where b.block_date >= public.core_today() and b.status = 'scheduled' order by b.block_date limit 1));
end $$;

/*
 * Import rows: [{loan_number, bucket (30|60|90), lp_name, borrower_name}] for the call block p_block.
 * Returns totals and exceptions; records the run in core_import_runs (kind 'postclose_calls').
 */
create or replace function public.core_i_import_postclose(p_rows jsonb, p_file text, p_block date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  run_id uuid := gen_random_uuid(); r record; l public.core_loans; t public.core_tasks; v_key text; v_owner text; v_rep text;
  src integer := jsonb_array_length(coalesce(p_rows,'[]'::jsonb)); accepted integer := 0; dups integer := 0;
  created integer := 0; existing integer := 0; moved integer := 0; reopened integer := 0; done integer := 0; carried integer := 0;
  ex jsonb := '[]'::jsonb; seen text[] := '{}'; by_bucket jsonb := '{"30":0,"60":0,"90":0}'::jsonb;
begin
  if p_block is null then raise exception 'CORE_VALIDATION: Call block date required'; end if;
  if src = 0 then raise exception 'CORE_VALIDATION: The report has no call rows'; end if;
  perform set_config('core.system_write', 'on', true);
  for r in select x.loan_number, x.bucket, x.lp_name, x.borrower_name
             from jsonb_to_recordset(p_rows) as x(loan_number text, bucket integer, lp_name text, borrower_name text) loop
    if coalesce(btrim(r.loan_number),'') = '' or r.bucket is null or r.bucket not in (30,60,90) then
      ex := ex || jsonb_build_object('loan', r.loan_number, 'borrower', r.borrower_name, 'issue', 'Missing loan number or 30/60/90 bucket; row skipped');
      continue;
    end if;
    v_key := 'PC' || r.bucket || ':' || btrim(r.loan_number);
    if v_key = any(seen) then dups := dups + 1; continue; end if;
    seen := seen || v_key; accepted := accepted + 1;
    by_bucket := jsonb_set(by_bucket, array[r.bucket::text], to_jsonb((by_bucket->>r.bucket::text)::int + 1));
    select * into l from public.core_loans where loan_number = btrim(r.loan_number);
    if l.loan_number is null then
      ex := ex || jsonb_build_object('loan', r.loan_number, 'borrower', r.borrower_name, 'lp', r.lp_name, 'issue', 'Loan not found in CORE; upload Funded Units or review');
      continue;
    end if;
    v_rep := public.core_lp_short(r.lp_name);
    v_owner := case when l.lp_owner = any(public.core_active_lps()) then l.lp_owner end;
    if v_owner is null then
      ex := ex || jsonb_build_object('loan', l.loan_number, 'borrower', l.borrower_name, 'lp', coalesce(l.lp_owner, r.lp_name), 'bucket', r.bucket,
                                     'issue', 'No active LP (' || coalesce(l.lp_owner,'unassigned') || '); assign in Production Command');
    elsif v_rep is not null and v_rep <> v_owner then
      ex := ex || jsonb_build_object('loan', l.loan_number, 'borrower', l.borrower_name, 'lp', v_owner, 'bucket', r.bucket,
                                     'issue', 'Report lists ' || v_rep || '; kept current assignment ' || v_owner, 'info', true);
    end if;
    select * into t from public.core_tasks where task_key = v_key;
    if t.id is null then
      insert into public.core_tasks (task_key, task_type, loan_number, owner_lp, due_date, plan_week, status, review_note)
      values (v_key, 'pc' || r.bucket, l.loan_number, v_owner, p_block, p_block,
              case when v_owner is null then 'needs_review' else 'open' end,
              case when v_owner is null then 'Assign an active LP (30/60/90 call report)' end);
      created := created + 1;
    else
      existing := existing + 1;
      if t.status = 'completed' or t.status = 'exception' then
        done := done + 1;
      elsif v_owner is null and t.status = 'needs_review' then
        carried := carried + 1;  -- already waiting for an LP assignment (reported above)
        update public.core_tasks set plan_week = p_block where id = t.id and plan_week is distinct from p_block;
      elsif t.status in ('open','attempted') then
        -- On this report: part of this campaign. Due dates only ever move earlier, never later.
        if t.due_date > p_block then update public.core_tasks set due_date = p_block, plan_week = p_block where id = t.id; moved := moved + 1;
        else update public.core_tasks set plan_week = p_block where id = t.id and plan_week is distinct from p_block; carried := carried + 1; end if;
      elsif t.status in ('needs_review','cancelled') and (t.review_note is null or t.review_note ilike '90-day calls start with loans closed%' or t.review_note ilike 'Due before launch%') then
        update public.core_tasks set status = case when v_owner is null then 'needs_review' else 'open' end, due_date = p_block, plan_week = p_block,
               review_note = 'Reopened by 30/60/90 call report ' || coalesce(p_file,'') || ' (was: ' || coalesce(t.review_note, t.status) || ')'
         where id = t.id;
        reopened := reopened + 1;
      else
        ex := ex || jsonb_build_object('loan', l.loan_number, 'borrower', l.borrower_name, 'lp', v_owner, 'bucket', r.bucket,
                                       'issue', 'Call was ' || t.status || ' by the Production Manager (' || coalesce(t.review_note,'no note') || '); left as is');
      end if;
      -- Ownership follows the loan (manual corrections included); departed or missing owners go to review.
      if t.status in ('open','attempted','needs_review','cancelled') and t.owner_lp is distinct from v_owner then
        update public.core_tasks set owner_lp = v_owner,
               status = case when v_owner is null and status in ('open','attempted') then 'needs_review' else status end
         where id = t.id;
      end if;
    end if;
  end loop;
  perform set_config('core.system_write', 'off', true);
  insert into public.core_import_runs (id, kind, file_name, plan_date, source_rows, accepted_rows, duplicate_rows, loans_inserted, loans_updated,
                                       tasks_created, tasks_rescheduled, exceptions, status, imported_by)
  values (run_id, 'postclose_calls', p_file, p_block, src, accepted, dups, 0, 0, created, moved + reopened, ex,
          case when exists (select 1 from jsonb_array_elements(ex) e where not coalesce((e->>'info')::boolean,false)) then 'partial' else 'ok' end,
          nullif(current_setting('core.actor', true), ''));
  return jsonb_build_object('run_id', run_id, 'block_date', p_block, 'source_rows', src, 'accepted', accepted, 'duplicates', dups, 'by_bucket', by_bucket,
    'created', created, 'existing', existing, 'brought_forward', moved, 'reopened', reopened, 'already_done', done, 'carried', carried,
    'exceptions', ex);
end $$;

create or replace function public.core_import_postclose(p_key text, p_actor text, p_rows jsonb, p_file text, p_block date) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.core_auth(p_key, p_actor);
  if not public.core_is_manager() then raise exception 'CORE_FORBIDDEN: Only the Production Manager can import the 30/60/90 call report'; end if;
  return public.core_i_import_postclose(p_rows, p_file, p_block);
end $$;

revoke all on function public.core_i_import_postclose(jsonb,text,date), public.core_call_blocks_extend(integer) from public, anon, authenticated;
grant execute on function public.core_api_call_blocks(text,text,text,jsonb), public.core_import_postclose(text,text,jsonb,text,date) to anon, authenticated;
select public.core_call_blocks_extend(8);

-- Team self-service upload (same access as the pipeline report).
create or replace function public.core_import_postclose(p_key text, p_actor text, p_rows jsonb, p_file text, p_block date) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.core_auth(p_key, p_actor);
  if not (public.core_is_manager() or coalesce(public.core_role() = 'lp', false)) then
    raise exception 'CORE_FORBIDDEN: Team access is required to import the 30/60/90 call report';
  end if;
  return public.core_i_import_postclose(p_rows, p_file, p_block);
end $$;

-- Counts only (no borrower names or loan numbers) for the Director Hub and dashboards.
create or replace function public.core_api_postclose_summary() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare cur date; nxt jsonb;
begin
  select plan_date into cur from public.core_import_runs where kind = 'postclose_calls' and status <> 'failed' order by imported_at desc limit 1;
  select to_jsonb(b) into nxt from public.core_call_blocks b where b.block_date >= public.core_today() and b.status = 'scheduled' order by b.block_date limit 1;
  return jsonb_build_object(
    'current_block', cur,
    'next_block', nxt,
    'upcoming', coalesce((select jsonb_agg(jsonb_build_object('block_date', block_date, 'starts_at', starts_at, 'ends_at', ends_at, 'status', status, 'note', note) order by block_date)
                          from public.core_call_blocks where block_date >= public.core_today() - 1 and block_date <= public.core_today() + 120), '[]'::jsonb),
    'by_lp', coalesce((select jsonb_agg(x order by x->>'lp') from (
        select jsonb_build_object('lp', coalesce(t.owner_lp, 'Needs LP'),
          'assigned', count(*), 'completed', count(*) filter (where t.status in ('completed','exception')),
          'remaining', count(*) filter (where t.status in ('open','attempted','needs_review')),
          'carried', count(*) filter (where t.plan_week is distinct from cur),
          'pc30', count(*) filter (where t.task_type = 'pc30'), 'pc60', count(*) filter (where t.task_type = 'pc60'), 'pc90', count(*) filter (where t.task_type = 'pc90')) x
        from public.core_tasks t
        where cur is not null and t.task_type in ('pc30','pc60','pc90') and t.status <> 'cancelled'
          and (t.plan_week = cur or (t.status in ('open','attempted','needs_review') and t.plan_week < cur)
               or (t.status in ('open','attempted') and t.plan_week is null and t.due_date <= cur))
        group by coalesce(t.owner_lp, 'Needs LP')) s), '[]'::jsonb),
    'history', coalesce((select jsonb_agg(jsonb_build_object('block_date', plan_week, 'assigned', n, 'completed', c) order by plan_week desc) from (
        select plan_week, count(*) n, count(*) filter (where status in ('completed','exception')) c from public.core_tasks
         where task_type in ('pc30','pc60','pc90') and status <> 'cancelled' and plan_week in (select block_date from public.core_call_blocks)
         group by plan_week) h), '[]'::jsonb),
    'last_import', (select jsonb_build_object('imported_at', imported_at, 'file_name', file_name, 'block_date', plan_date, 'accepted_rows', accepted_rows,
                       'tasks_created', tasks_created, 'status', status, 'exceptions', jsonb_array_length(coalesce(exceptions,'[]'::jsonb)))
                    from public.core_import_runs where kind = 'postclose_calls' order by imported_at desc limit 1));
end $$;
grant execute on function public.core_api_postclose_summary() to anon, authenticated;
