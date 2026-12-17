-- Preapproved Buyers (2026-12-17): outreach to Jordan's former preapproved buyers, reassigned to active LPs.
--
-- * core_pab_buyers: one row per buyer (borrower), keyed by the normalized borrower name. Buyer details,
--   buyer agent details (kept in agent_* columns, never mixed with borrower contact) and the assigned LP.
--   assigned_lp is NULL when ownership is unclear: those buyers wait for management review and are never
--   auto-assigned. Jordan (departed) is never an assignment.
-- * core_pab_activity: every outreach attempt, note, pre-approval change and assignment change, with the
--   LP name and time. Rows are never updated or deleted; uploads never touch them.
-- * core_pab_imports: one row per spreadsheet upload with new / updated / unchanged / duplicate / unresolved.
-- Separate from the 30/60/90-day calls and Tuesday Updates (no core_tasks rows, no scorecard changes).
-- Security: RLS on with no policies and no table privileges for the browser key. The browser reaches the
-- data only through core_pab_api / core_pab_import (security definer), which run core_auth. Uploads and
-- the all-LP list are manager/admin only.
-- Additive. Rollback:
--   drop function if exists public.core_pab_api(text,text,text,jsonb), public.core_pab_import(text,text,jsonb,text),
--     public.core_pab_i_import(jsonb,text), public.core_pab_key(text), public.core_pab_view(public.core_pab_buyers),
--     public.core_pab_summary();
--   drop table if exists public.core_pab_activity, public.core_pab_imports, public.core_pab_buyers;

create table if not exists public.core_pab_buyers (
  id uuid primary key default gen_random_uuid(),
  buyer_key text not null unique,
  borrower_name text not null,
  borrower_phone text,
  loan_number text,
  file_started date,
  prequal_at text,
  loan_type text,
  loan_amount numeric,
  loan_purpose text,
  credit_score integer,
  last_milestone text,
  milestone_comments text,
  preapproval_followup text,
  lead_source text,
  referral_source text,
  agent_name text,
  agent_phone text,
  agent_email text,
  source_lp1 text,
  source_lp2 text,
  source_reassigned_to text,
  source_new_preapp text,
  source_talked text,
  assigned_lp text check (assigned_lp is null or assigned_lp <> 'Jordan'),
  assignment_source text check (assignment_source in ('file','manager')),
  assignment_issue text,
  assigned_at timestamptz,
  assigned_by text,
  new_preapproval_sent boolean not null default false,
  new_preapproval_at timestamptz,
  new_preapproval_by text,
  follow_up_date date,
  last_outcome text,
  last_outcome_at timestamptz,
  last_outcome_by text,
  ever_spoke boolean not null default false,
  closed boolean not null default false,
  in_latest_file boolean not null default true,
  source_file text,
  first_imported_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists core_pab_buyers_lp_idx on public.core_pab_buyers (assigned_lp);

create table if not exists public.core_pab_activity (
  id uuid primary key default gen_random_uuid(),
  buyer_id uuid not null references public.core_pab_buyers(id) on delete restrict,
  kind text not null check (kind in ('call','note','preapproval','assignment')),
  lp text,
  outcome text check (outcome is null or outcome in ('not_contacted','spoke','voicemail','no_answer','text_email','not_looking','other_lender')),
  notes text,
  follow_up_date date,
  new_preapproval_sent boolean,
  created_at timestamptz not null default now(),
  created_by text
);
create index if not exists core_pab_activity_buyer_idx on public.core_pab_activity (buyer_id, created_at);

create table if not exists public.core_pab_imports (
  id uuid primary key default gen_random_uuid(),
  file_name text,
  imported_at timestamptz not null default now(),
  imported_by text,
  source_rows integer, buyers_in_file integer, new_rows integer, updated_rows integer, unchanged_rows integer,
  duplicate_rows integer, reassigned integer, not_in_file integer,
  unresolved jsonb not null default '[]'::jsonb,
  by_lp jsonb not null default '{}'::jsonb
);

alter table public.core_pab_buyers enable row level security;
alter table public.core_pab_activity enable row level security;
alter table public.core_pab_imports enable row level security;
revoke all on public.core_pab_buyers, public.core_pab_activity, public.core_pab_imports from public, anon, authenticated;

-- "Sample,  Ava " → "sample, ava". Same person in two sheets of the same workbook = one buyer.
create or replace function public.core_pab_key(p_name text) returns text language sql immutable set search_path = public as $$
  select nullif(lower(btrim(regexp_replace(regexp_replace(coalesce(p_name,''), '\s*,\s*', ', ', 'g'), '\s+', ' ', 'g'), ' ,')), '')
$$;

-- One buyer as the browser sees it, with the outreach state and full history.
create or replace function public.core_pab_view(b public.core_pab_buyers) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(b) || jsonb_build_object(
    'attempts', (select count(*) from public.core_pab_activity a where a.buyer_id = b.id and a.kind = 'call' and a.outcome <> 'not_contacted'),
    'activity', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'lp', a.lp, 'outcome', a.outcome, 'notes', a.notes,
                                  'follow_up_date', a.follow_up_date, 'new_preapproval_sent', a.new_preapproval_sent,
                                  'created_at', a.created_at, 'created_by', a.created_by) order by a.created_at desc)
                          from public.core_pab_activity a where a.buyer_id = b.id), '[]'::jsonb))
$$;

/*
 * Rows: one object per spreadsheet row, every sheet ({sheet, borrower_name, reassigned_to, has_assign_col, ...fields}).
 * Rows for the same buyer in the same sheet are duplicates (first wins). Rows for the same buyer in other sheets fill
 * in blank fields (e.g. the borrower phone from the Data sheet). Outreach history, notes, follow-up dates and
 * pre-approval status are never changed by an upload. A buyer missing from a later file is kept, not deleted.
 */
create or replace function public.core_pab_i_import(p_rows jsonb, p_file text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  run_id uuid := gen_random_uuid(); r jsonb; k text; merged jsonb := '{}'::jsonb; seen text[] := '{}'; cur jsonb; f text;
  src integer := jsonb_array_length(coalesce(p_rows,'[]'::jsonb)); dups integer := 0; n_new integer := 0; n_upd integer := 0;
  n_same integer := 0; n_moved integer := 0; n_missing integer := 0; unresolved jsonb := '[]'::jsonb;
  b public.core_pab_buyers; v_raw text; v_lp text; v_target text; v_issue text; v_id uuid; changed boolean;
  fields text[] := array['borrower_phone','loan_number','file_started','prequal_at','loan_type','loan_amount','loan_purpose','credit_score',
    'last_milestone','milestone_comments','preapproval_followup','lead_source','referral_source','agent_name','agent_phone','agent_email',
    'source_lp1','source_lp2','source_reassigned_to','source_new_preapp','source_talked'];
  v_actor text := nullif(current_setting('core.actor', true), '');
begin
  if src = 0 then raise exception 'CORE_VALIDATION: The spreadsheet has no buyer rows'; end if;
  -- 1. Merge rows by buyer.
  for r in select value from jsonb_array_elements(p_rows) loop
    k := public.core_pab_key(r->>'borrower_name');
    if k is null then continue; end if;
    if (coalesce(r->>'sheet','') || '|' || k) = any(seen) then dups := dups + 1; continue; end if;
    seen := seen || (coalesce(r->>'sheet','') || '|' || k);
    cur := coalesce(merged->k, jsonb_build_object('borrower_name', btrim(r->>'borrower_name'), 'has_assign_col', false));
    foreach f in array fields || array['reassigned_to'] loop
      if nullif(btrim(coalesce(cur->>f,'')),'') is null and nullif(btrim(coalesce(r->>f,'')),'') is not null then
        cur := cur || jsonb_build_object(f, btrim(r->>f));
      end if;
    end loop;
    if coalesce((r->>'has_assign_col')::boolean, false) then cur := cur || '{"has_assign_col":true}'::jsonb; end if;
    merged := merged || jsonb_build_object(k, cur);
  end loop;
  if merged = '{}'::jsonb then raise exception 'CORE_VALIDATION: No borrower names found. Nothing was imported.'; end if;

  -- 2. Apply each buyer. Every buyer starts as 'not in this file' until the file names it.
  update public.core_pab_buyers set in_latest_file = false where in_latest_file;
  for k, cur in select key, value from jsonb_each(merged) loop
    v_raw := nullif(btrim(coalesce(cur->>'reassigned_to','')), '');
    v_lp := public.core_lp_short(v_raw);
    v_target := case when v_lp = any(public.core_active_lps()) then v_lp end;
    v_issue := case
      when v_target is not null then null
      when not coalesce((cur->>'has_assign_col')::boolean, false) then 'Not on the assignment list (REASSIGNED TO)'
      when v_raw is null then 'No LP in REASSIGNED TO'
      when v_lp = 'Jordan' then 'Reassigned to Jordan, who has departed'
      else 'Unknown LP "' || v_raw || '" in REASSIGNED TO' end;
    if v_issue is not null and public.core_lp_short(cur->>'source_lp2') = any(public.core_active_lps()) then
      v_issue := v_issue || ' · Loan Partner 2 on file: ' || public.core_lp_short(cur->>'source_lp2');
    end if;
    select * into b from public.core_pab_buyers where buyer_key = k;
    if b.id is null then
      insert into public.core_pab_buyers (buyer_key, borrower_name, borrower_phone, loan_number, file_started, prequal_at, loan_type, loan_amount,
        loan_purpose, credit_score, last_milestone, milestone_comments, preapproval_followup, lead_source, referral_source, agent_name, agent_phone,
        agent_email, source_lp1, source_lp2, source_reassigned_to, source_new_preapp, source_talked, assigned_lp, assignment_source, assignment_issue,
        assigned_at, assigned_by, source_file, in_latest_file)
      values (k, cur->>'borrower_name', cur->>'borrower_phone', cur->>'loan_number', (cur->>'file_started')::date, cur->>'prequal_at', cur->>'loan_type',
        (cur->>'loan_amount')::numeric, cur->>'loan_purpose', (cur->>'credit_score')::numeric::integer, cur->>'last_milestone', cur->>'milestone_comments',
        cur->>'preapproval_followup', cur->>'lead_source', cur->>'referral_source', cur->>'agent_name', cur->>'agent_phone', cur->>'agent_email',
        cur->>'source_lp1', cur->>'source_lp2', v_raw, cur->>'source_new_preapp', cur->>'source_talked', v_target,
        case when v_target is not null then 'file' end, v_issue, case when v_target is not null then now() end,
        case when v_target is not null then coalesce(v_actor, 'Upload') end, p_file, true)
      returning id into v_id;
      if v_target is not null then
        insert into public.core_pab_activity (buyer_id, kind, lp, notes, created_by)
        values (v_id, 'assignment', v_target, 'Assigned from ' || coalesce(p_file, 'upload'), coalesce(v_actor, 'Upload'));
      end if;
      n_new := n_new + 1;
      if v_target is null then unresolved := unresolved || jsonb_build_object('id', v_id, 'borrower', cur->>'borrower_name', 'agent', cur->>'agent_name', 'issue', v_issue); end if;
    else
      changed := false;
      -- Buyer information: a non-blank value in the file replaces the stored value. Blanks never erase.
      update public.core_pab_buyers set
        borrower_phone = coalesce(nullif(cur->>'borrower_phone',''), borrower_phone), loan_number = coalesce(nullif(cur->>'loan_number',''), loan_number),
        file_started = coalesce((cur->>'file_started')::date, file_started), prequal_at = coalesce(nullif(cur->>'prequal_at',''), prequal_at),
        loan_type = coalesce(nullif(cur->>'loan_type',''), loan_type), loan_amount = coalesce((cur->>'loan_amount')::numeric, loan_amount),
        loan_purpose = coalesce(nullif(cur->>'loan_purpose',''), loan_purpose), credit_score = coalesce((cur->>'credit_score')::numeric::integer, credit_score),
        last_milestone = coalesce(nullif(cur->>'last_milestone',''), last_milestone), milestone_comments = coalesce(nullif(cur->>'milestone_comments',''), milestone_comments),
        preapproval_followup = coalesce(nullif(cur->>'preapproval_followup',''), preapproval_followup),
        lead_source = coalesce(nullif(cur->>'lead_source',''), lead_source), referral_source = coalesce(nullif(cur->>'referral_source',''), referral_source),
        agent_name = coalesce(nullif(cur->>'agent_name',''), agent_name), agent_phone = coalesce(nullif(cur->>'agent_phone',''), agent_phone),
        agent_email = coalesce(nullif(cur->>'agent_email',''), agent_email), source_lp1 = coalesce(nullif(cur->>'source_lp1',''), source_lp1),
        source_lp2 = coalesce(nullif(cur->>'source_lp2',''), source_lp2), source_reassigned_to = coalesce(v_raw, source_reassigned_to),
        source_new_preapp = coalesce(nullif(cur->>'source_new_preapp',''), source_new_preapp), source_talked = coalesce(nullif(cur->>'source_talked',''), source_talked),
        source_file = p_file, in_latest_file = true
      where id = b.id;
      changed := (select row(x.borrower_phone, x.agent_name, x.agent_phone, x.agent_email, x.milestone_comments, x.last_milestone, x.loan_amount, x.source_reassigned_to, x.credit_score, x.loan_type)
                    is distinct from row(b.borrower_phone, b.agent_name, b.agent_phone, b.agent_email, b.milestone_comments, b.last_milestone, b.loan_amount, b.source_reassigned_to, b.credit_score, b.loan_type)
                    or row(x.loan_number, x.file_started, x.prequal_at, x.loan_purpose, x.preapproval_followup, x.lead_source, x.referral_source, x.source_lp1, x.source_lp2, x.source_new_preapp, x.source_talked)
                    is distinct from row(b.loan_number, b.file_started, b.prequal_at, b.loan_purpose, b.preapproval_followup, b.lead_source, b.referral_source, b.source_lp1, b.source_lp2, b.source_new_preapp, b.source_talked)
                    from public.core_pab_buyers x where x.id = b.id);
      -- Assignment: the file is the source of truth when it names an active LP. Blank or unclear never un-assigns.
      if v_target is not null and v_target is distinct from b.assigned_lp then
        update public.core_pab_buyers set assigned_lp = v_target, assignment_source = 'file', assignment_issue = null, assigned_at = now(),
               assigned_by = coalesce(v_actor, 'Upload') where id = b.id;
        insert into public.core_pab_activity (buyer_id, kind, lp, notes, created_by)
        values (b.id, 'assignment', v_target, case when b.assigned_lp is null then 'Assigned from ' else 'Reassigned from ' || b.assigned_lp || ' by ' end || coalesce(p_file, 'upload'), coalesce(v_actor, 'Upload'));
        changed := true; n_moved := n_moved + case when b.assigned_lp is not null then 1 else 0 end;
      elsif v_target is null and b.assigned_lp is null then
        update public.core_pab_buyers set assignment_issue = v_issue where id = b.id and assignment_issue is distinct from v_issue;
        unresolved := unresolved || jsonb_build_object('id', b.id, 'borrower', b.borrower_name, 'agent', coalesce(cur->>'agent_name', b.agent_name), 'issue', v_issue);
      end if;
      if changed then update public.core_pab_buyers set updated_at = now() where id = b.id; n_upd := n_upd + 1; else n_same := n_same + 1; end if;
    end if;
  end loop;
  -- Buyers not in this file stay, with their history; flagged so management can see them.
  select count(*) into n_missing from public.core_pab_buyers where not in_latest_file;
  insert into public.core_pab_imports (id, file_name, imported_by, source_rows, buyers_in_file, new_rows, updated_rows, unchanged_rows, duplicate_rows,
                                       reassigned, not_in_file, unresolved, by_lp)
  values (run_id, p_file, v_actor, src, n_new + n_upd + n_same, n_new, n_upd, n_same, dups, n_moved, n_missing, unresolved,
          coalesce((select jsonb_object_agg(assigned_lp, n) from (select assigned_lp, count(*) n from public.core_pab_buyers where assigned_lp is not null group by 1) s), '{}'::jsonb));
  return (select to_jsonb(i) from public.core_pab_imports i where i.id = run_id);
end $$;

create or replace function public.core_pab_import(p_key text, p_actor text, p_rows jsonb, p_file text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform public.core_auth(p_key, p_actor);
  if not public.core_is_manager() then raise exception 'CORE_FORBIDDEN: Manager sign-in is required to upload Preapproved Buyers assignments'; end if;
  return public.core_pab_i_import(p_rows, p_file);
end $$;

-- Counts only (no names): consistent with the list rules in core/preapproved-logic.js.
create or replace function public.core_pab_summary() returns jsonb
language sql stable security definer set search_path = public as $$
  with b as (
    select coalesce(assigned_lp, 'Needs LP') lp, assigned_lp, closed, ever_spoke, follow_up_date, last_outcome, new_preapproval_sent,
           (select count(*) from public.core_pab_activity a where a.buyer_id = x.id and a.kind = 'call' and a.outcome <> 'not_contacted') attempts
      from public.core_pab_buyers x
  )
  select jsonb_build_object(
    'by_lp', coalesce((select jsonb_agg(s order by s->>'lp') from (
      select jsonb_build_object('lp', lp, 'assigned', count(*),
        'remaining', count(*) filter (where not closed and not ever_spoke),
        'contacted', count(*) filter (where ever_spoke),
        'follow_up', count(*) filter (where not closed and ((not ever_spoke and last_outcome in ('voicemail','no_answer','text_email')) or follow_up_date is not null)),
        'closed', count(*) filter (where closed),
        'preapprovals', count(*) filter (where new_preapproval_sent),
        'attempts', coalesce(sum(attempts),0)) s
      from b group by lp) t), '[]'::jsonb),
    'last_import', (select jsonb_build_object('imported_at', imported_at, 'file_name', file_name, 'new_rows', new_rows, 'updated_rows', updated_rows,
                       'unchanged_rows', unchanged_rows, 'duplicate_rows', duplicate_rows, 'unresolved', jsonb_array_length(unresolved))
                    from public.core_pab_imports order by imported_at desc limit 1))
$$;

/*
 * core_pab_api actions:
 *   mine        {lp}                                   an active LP's buyers (team, manager)
 *   all         {}                                     every buyer incl. unresolved + imports (manager)
 *   summary     {}                                     counts by LP, no names (anyone with tracker access)
 *   log         {buyer_id, lp, outcome, notes, follow_up_date}   one call outcome (assigned LP, or manager)
 *   note        {buyer_id, lp, notes, follow_up_date}  note / follow-up date without a call
 *   preapproval {buyer_id, lp, sent}                    New preapproval sent Yes/No
 *   assign      {buyer_id, lp}                          manager assigns or moves a buyer to an active LP
 */
create or replace function public.core_pab_api(p_key text, p_actor text, p_action text, p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.core_pab_buyers; v_lp text; v_out text; v_fu date; v_notes text; v_by text; mgr boolean;
begin
  perform public.core_auth(p_key, p_actor);
  if public.core_role() is null then raise exception 'CORE_FORBIDDEN: Tracker access required'; end if;
  mgr := public.core_is_manager();
  v_by := left(coalesce(nullif(btrim(p_actor),''), current_setting('core.actor', true), 'Team'), 60);
  if p_action = 'summary' then return public.core_pab_summary(); end if;
  if p_action = 'mine' then
    v_lp := public.core_lp_short(p->>'lp');
    if v_lp is null or not (v_lp = any(public.core_active_lps())) then raise exception 'CORE_VALIDATION: Choose an active LP'; end if;
    return jsonb_build_object('lp', v_lp, 'buyers', coalesce((select jsonb_agg(public.core_pab_view(x) order by x.borrower_name)
                                                              from public.core_pab_buyers x where x.assigned_lp = v_lp), '[]'::jsonb));
  end if;
  if p_action = 'all' then
    if not mgr then raise exception 'CORE_FORBIDDEN: Manager sign-in is required to see every LP''s buyers'; end if;
    return jsonb_build_object('buyers', coalesce((select jsonb_agg(public.core_pab_view(x) order by x.borrower_name) from public.core_pab_buyers x), '[]'::jsonb),
                              'imports', coalesce((select jsonb_agg(to_jsonb(i) order by i.imported_at desc) from (select * from public.core_pab_imports order by imported_at desc limit 20) i), '[]'::jsonb),
                              'active_lps', to_jsonb(public.core_active_lps()));
  end if;
  if p_action not in ('log','note','preapproval','assign') then raise exception 'CORE_VALIDATION: Unknown action'; end if;
  select * into b from public.core_pab_buyers where id = (p->>'buyer_id')::uuid for update;
  if b.id is null then raise exception 'CORE_VALIDATION: Buyer not found'; end if;
  v_lp := public.core_lp_short(p->>'lp');

  if p_action = 'assign' then
    if not mgr then raise exception 'CORE_FORBIDDEN: Only a manager can assign buyers'; end if;
    if v_lp is null or not (v_lp = any(public.core_active_lps())) then raise exception 'CORE_VALIDATION: Choose an active LP (Jordan has departed)'; end if;
    if v_lp is distinct from b.assigned_lp then
      update public.core_pab_buyers set assigned_lp = v_lp, assignment_source = 'manager', assignment_issue = null, assigned_at = now(), assigned_by = v_by, updated_at = now() where id = b.id;
      insert into public.core_pab_activity (buyer_id, kind, lp, notes, created_by)
      values (b.id, 'assignment', v_lp, case when b.assigned_lp is null then 'Assigned by ' else 'Moved from ' || b.assigned_lp || ' by ' end || v_by, v_by);
    end if;
  else
    -- LPs record outreach only on their own buyers. Managers may record for any assigned buyer.
    if b.assigned_lp is null then raise exception 'CORE_VALIDATION: This buyer has no LP yet; a manager must assign it first'; end if;
    if not mgr and v_lp is distinct from b.assigned_lp then raise exception 'CORE_FORBIDDEN: This buyer is assigned to %', b.assigned_lp; end if;
    v_lp := b.assigned_lp;
    v_notes := nullif(btrim(coalesce(p->>'notes','')), '');
    v_fu := nullif(p->>'follow_up_date','')::date;
    if p_action = 'log' then
      v_out := p->>'outcome';
      if v_out is null or v_out not in ('not_contacted','spoke','voicemail','no_answer','text_email','not_looking','other_lender') then raise exception 'CORE_VALIDATION: Choose a call outcome'; end if;
      if v_out in ('not_looking','other_lender') then v_fu := null; end if;
      insert into public.core_pab_activity (buyer_id, kind, lp, outcome, notes, follow_up_date, created_by) values (b.id, 'call', v_lp, v_out, v_notes, v_fu, v_by);
      update public.core_pab_buyers set last_outcome = v_out, last_outcome_at = now(), last_outcome_by = v_by,
             ever_spoke = ever_spoke or v_out = 'spoke', closed = v_out in ('not_looking','other_lender'),
             follow_up_date = v_fu, updated_at = now() where id = b.id;
    elsif p_action = 'note' then
      if v_notes is null and v_fu is null and not (p ? 'follow_up_date') then raise exception 'CORE_VALIDATION: Add a note or a follow-up date'; end if;
      insert into public.core_pab_activity (buyer_id, kind, lp, notes, follow_up_date, created_by) values (b.id, 'note', v_lp, v_notes, v_fu, v_by);
      if p ? 'follow_up_date' then update public.core_pab_buyers set follow_up_date = v_fu, updated_at = now() where id = b.id; end if;
    else
      if (p->>'sent') is null then raise exception 'CORE_VALIDATION: Choose Yes or No'; end if;
      if (p->>'sent')::boolean is distinct from b.new_preapproval_sent then
        insert into public.core_pab_activity (buyer_id, kind, lp, new_preapproval_sent, notes, created_by) values (b.id, 'preapproval', v_lp, (p->>'sent')::boolean, v_notes, v_by);
        update public.core_pab_buyers set new_preapproval_sent = (p->>'sent')::boolean,
               new_preapproval_at = case when (p->>'sent')::boolean then now() end, new_preapproval_by = case when (p->>'sent')::boolean then v_by end,
               updated_at = now() where id = b.id;
      end if;
    end if;
  end if;
  return (select public.core_pab_view(x) from public.core_pab_buyers x where x.id = b.id);
end $$;

revoke all on function public.core_pab_i_import(jsonb,text), public.core_pab_view(public.core_pab_buyers), public.core_pab_summary() from public, anon, authenticated;
grant execute on function public.core_pab_api(text,text,text,jsonb), public.core_pab_import(text,text,jsonb,text) to anon, authenticated;
