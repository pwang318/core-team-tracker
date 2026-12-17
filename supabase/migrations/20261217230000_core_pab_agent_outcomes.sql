-- Preapproved Buyers: agent (realtor) call outcomes alongside buyer outcomes (2026-12-17).
-- Additive: one widened check (activity kind 'agent_call'), four new buyer columns, function updates. No data changes.
-- * core_pab_api 'save' accepts agent_outcome (spoke / voicemail / no_answer / text_email) next to the buyer outcome;
--   both are saved in one transaction with the employee name and time.
-- * Completed = at least one outreach attempt to the buyer or the agent. Successful contact stays "spoke with buyer";
--   agent conversations are counted separately. Talking only to the agent keeps the buyer in Follow-ups.
-- Rollback: re-run the function definitions from 20261217220000_core_pab_simplify.sql and
--   20261217200000_core_preapproved_buyers.sql (core_pab_view); the new columns can stay.

alter table public.core_pab_activity drop constraint if exists core_pab_activity_kind_check;
alter table public.core_pab_activity add constraint core_pab_activity_kind_check check (kind in ('call','agent_call','note','preapproval','assignment'));
alter table public.core_pab_buyers add column if not exists agent_last_outcome text;
alter table public.core_pab_buyers add column if not exists agent_last_outcome_at timestamptz;
alter table public.core_pab_buyers add column if not exists agent_last_outcome_by text;
alter table public.core_pab_buyers add column if not exists agent_ever_spoke boolean not null default false;

create or replace function public.core_pab_view(b public.core_pab_buyers) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(b) || jsonb_build_object(
    'attempts', (select count(*) from public.core_pab_activity a where a.buyer_id = b.id and a.kind = 'call' and a.outcome <> 'not_contacted'),
    'agent_attempts', (select count(*) from public.core_pab_activity a where a.buyer_id = b.id and a.kind = 'agent_call'),
    'activity', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.kind, 'lp', a.lp, 'outcome', a.outcome, 'notes', a.notes,
                                  'follow_up_date', a.follow_up_date, 'new_preapproval_sent', a.new_preapproval_sent,
                                  'created_at', a.created_at, 'created_by', a.created_by) order by a.created_at desc)
                          from public.core_pab_activity a where a.buyer_id = b.id), '[]'::jsonb))
$$;

create or replace function public.core_pab_summary() returns jsonb
language sql stable security definer set search_path = public as $$
  with b as (
    select coalesce(assigned_lp, 'Needs LP') lp, closed, ever_spoke, agent_ever_spoke, follow_up_date, new_preapproval_sent,
           (select count(*) from public.core_pab_activity a where a.buyer_id = x.id and a.kind = 'call' and a.outcome <> 'not_contacted') attempts,
           (select count(*) from public.core_pab_activity a where a.buyer_id = x.id and a.kind = 'agent_call') agent_attempts
      from public.core_pab_buyers x
  ), s as (
    select *, (not closed and ((attempts + agent_attempts > 0 and not ever_spoke) or follow_up_date is not null)) follow from b
  )
  select jsonb_build_object(
    'by_lp', coalesce((select jsonb_agg(t order by t->>'lp') from (
      select jsonb_build_object('lp', lp, 'assigned', count(*),
        'remaining', count(*) filter (where attempts + agent_attempts = 0),
        'completed', count(*) filter (where attempts + agent_attempts > 0),
        'attempts', coalesce(sum(attempts + agent_attempts), 0),
        'contacted', count(*) filter (where ever_spoke),
        'agent_contacted', count(*) filter (where agent_ever_spoke),
        'follow_up', count(*) filter (where follow),
        'overdue', count(*) filter (where follow and follow_up_date < public.core_today()),
        'resolved', count(*) filter (where closed),
        'preapprovals', count(*) filter (where new_preapproval_sent)) t
      from s group by lp) u), '[]'::jsonb),
    'last_import', (select jsonb_build_object('imported_at', imported_at, 'file_name', file_name, 'new_rows', new_rows, 'updated_rows', updated_rows,
                       'unchanged_rows', unchanged_rows, 'duplicate_rows', duplicate_rows, 'unresolved', jsonb_array_length(unresolved))
                    from public.core_pab_imports order by imported_at desc limit 1))
$$;

create or replace function public.core_pab_api(p_key text, p_actor text, p_action text, p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.core_pab_buyers; v_lp text; v_out text; v_fu date; v_notes text; v_by text; mgr boolean; v_did boolean := false; v_aout text;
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
  if p_action not in ('log','note','preapproval','assign','save') then raise exception 'CORE_VALIDATION: Unknown action'; end if;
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
    if p_action = 'save' then
      -- One save from the LP card: an optional call outcome, notes, follow-up date and New pre-approval sent,
      -- all in this one transaction. Without an outcome nothing is recorded as an outreach attempt.
      v_out := nullif(p->>'outcome','');
      v_aout := nullif(p->>'agent_outcome','');
      if v_aout is not null then
        -- Call with the buyer's agent (realtor): its own outcome, separate from the buyer's.
        if v_aout not in ('spoke','voicemail','no_answer','text_email') then raise exception 'CORE_VALIDATION: Choose an agent call outcome'; end if;
        insert into public.core_pab_activity (buyer_id, kind, lp, outcome, notes, follow_up_date, created_by)
        values (b.id, 'agent_call', v_lp, v_aout, case when v_out is null then v_notes end, case when v_out is null then v_fu end, v_by);
        update public.core_pab_buyers set agent_last_outcome = v_aout, agent_last_outcome_at = now(), agent_last_outcome_by = v_by,
               agent_ever_spoke = agent_ever_spoke or v_aout = 'spoke', updated_at = now() where id = b.id;
        if v_out is null and (p ? 'follow_up_date') then update public.core_pab_buyers set follow_up_date = v_fu where id = b.id; end if;
        v_did := true;
      end if;
      if v_out is not null then
        if v_out not in ('spoke','voicemail','no_answer','text_email','not_looking','other_lender') then raise exception 'CORE_VALIDATION: Choose a call outcome'; end if;
        if v_out in ('not_looking','other_lender') then v_fu := null; end if;
        insert into public.core_pab_activity (buyer_id, kind, lp, outcome, notes, follow_up_date, created_by) values (b.id, 'call', v_lp, v_out, v_notes, v_fu, v_by);
        update public.core_pab_buyers set last_outcome = v_out, last_outcome_at = now(), last_outcome_by = v_by,
               ever_spoke = ever_spoke or v_out = 'spoke', closed = v_out in ('not_looking','other_lender'),
               follow_up_date = v_fu, updated_at = now() where id = b.id;
        v_did := true;
      elsif v_aout is null and (v_notes is not null or ((p ? 'follow_up_date') and v_fu is distinct from b.follow_up_date)) then
        insert into public.core_pab_activity (buyer_id, kind, lp, notes, follow_up_date, created_by) values (b.id, 'note', v_lp, v_notes, v_fu, v_by);
        if p ? 'follow_up_date' then update public.core_pab_buyers set follow_up_date = v_fu, updated_at = now() where id = b.id; end if;
        v_did := true;
      end if;
      if (p->>'new_preapproval_sent') is not null and (p->>'new_preapproval_sent')::boolean is distinct from b.new_preapproval_sent then
        insert into public.core_pab_activity (buyer_id, kind, lp, new_preapproval_sent, created_by) values (b.id, 'preapproval', v_lp, (p->>'new_preapproval_sent')::boolean, v_by);
        update public.core_pab_buyers set new_preapproval_sent = (p->>'new_preapproval_sent')::boolean,
               new_preapproval_at = case when (p->>'new_preapproval_sent')::boolean then now() end,
               new_preapproval_by = case when (p->>'new_preapproval_sent')::boolean then v_by end, updated_at = now() where id = b.id;
        v_did := true;
      end if;
      if not v_did then raise exception 'CORE_VALIDATION: Nothing to save'; end if;
    elsif p_action = 'log' then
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

revoke all on function public.core_pab_summary(), public.core_pab_view(public.core_pab_buyers) from public, anon, authenticated;
grant execute on function public.core_pab_api(text,text,text,jsonb) to anon, authenticated;
