-- Exact roster aliases, shared by Pipeline and Funded Units imports.
-- Keep this list in sync with core/core-logic.js. Reject unknown full names.
CREATE OR REPLACE FUNCTION public.core_lp_short(p_name text)
RETURNS text LANGUAGE plpgsql IMMUTABLE
AS $function$
declare n text := lower(btrim(regexp_replace(coalesce(p_name,''), '[[:space:]]+', ' ', 'g')));
begin
  if position(',' in n) > 0 then
    n := btrim(split_part(n, ',', 2)) || ' ' || btrim(split_part(n, ',', 1));
  end if;
  return case n
    when 'gavin' then 'Gavin' when 'gavin dill' then 'Gavin'
    when 'karen' then 'Karen' when 'karen de la riva' then 'Karen'
    when 'osgood' then 'Osgood' when 'osgood mcmahon' then 'Osgood'
    when 'jordan' then 'Jordan' when 'jordan johnston' then 'Jordan'
    when 'said' then 'Said' when 'said saleh' then 'Said'
    when 'isaak' then 'Isaak' when 'isaak caldwell' then 'Isaak'
    else null end;
end $function$;

-- Do not silently retain unverified ownership on an explicit unknown/conflicting LP2.
CREATE OR REPLACE FUNCTION public.core_i_import_pipeline(p_rows jsonb, p_file text, p_plan_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  run_id uuid := gen_random_uuid();
  tuesday date := public.core_tuesday_of(p_plan_date);
  baseline boolean := not exists (select 1 from public.core_import_runs where kind = 'pipeline' and status <> 'failed');
  r record; v_lp text; existing public.core_loans; ins integer := 0; upd integer := 0; created integer := 0; c integer;
  src integer := jsonb_array_length(coalesce(p_rows,'[]'::jsonb)); dups integer := 0; accepted integer := 0;
  ex jsonb := '[]'::jsonb; closing_milestone boolean;
begin
  if not (public.core_is_manager() or coalesce(public.core_role() = 'lp', false)) then raise exception 'CORE_FORBIDDEN: Team access is required to import reports'; end if;
  if p_plan_date is null then raise exception 'CORE_VALIDATION: Report date required'; end if;
  perform set_config('core.system_write', 'on', true);

  drop table if exists _rows;
  create temp table _rows on commit drop as
  select trim(x->>'loan_number') as loan_number, x, ord
    from jsonb_array_elements(coalesce(p_rows,'[]'::jsonb)) with ordinality as e(x, ord);
  select count(*) into c from _rows where coalesce(loan_number,'') !~ '^[0-9A-Za-z-]{4,30}$';
  if c > 0 then ex := ex || jsonb_build_object('type','missing_loan_number','count',c); end if;
  delete from _rows where coalesce(loan_number,'') !~ '^[0-9A-Za-z-]{4,30}$';
  select count(*) - count(distinct loan_number) into dups from _rows;

  for r in
    select loan_number,
           (array_agg(x order by ord desc))[1] as x,
           count(distinct coalesce(public.core_lp_short(x->>'lp2'), nullif(lower(btrim(x->>'lp2')), ''))) as lp_variants,
           min(public.core_lp_short(x->>'lp2')) as lp_one
      from _rows group by loan_number order by min(ord)
  loop
    accepted := accepted + 1;
    v_lp := r.lp_one;
    select * into existing from public.core_loans where loan_number = r.loan_number;
    closing_milestone := coalesce(r.x->>'last_milestone','') ~* '^(funding|completion|purchased|shipping)';
    if existing.loan_number is null then
      insert into public.core_loans(loan_number, borrower_name, loan_purpose, loan_type, loan_program, loan_amount,
        est_closing_date, cd_issued_date, last_milestone, milestone_date, pipeline_status, lp_owner, ownership_status,
        ownership_source, ownership_set_at, buyer_agent_name, buyer_agent_phone, buyer_agent_email,
        referral_source_name, loan_processor, in_pipeline_baseline, last_seen_pipeline_at, last_import_id)
      values (r.loan_number, nullif(trim(r.x->>'borrower_name'),''), nullif(trim(r.x->>'loan_purpose'),''),
        nullif(trim(r.x->>'loan_type'),''), nullif(trim(r.x->>'loan_program'),''), nullif(r.x->>'loan_amount','')::numeric,
        nullif(r.x->>'est_closing_date','')::date, nullif(r.x->>'cd_issued_date','')::date,
        nullif(trim(r.x->>'last_milestone'),''), nullif(r.x->>'milestone_date','')::timestamptz,
        case when closing_milestone then 'inactive' else 'active' end,
        case when r.lp_variants > 1 then null else v_lp end,
        case when r.lp_variants > 1 then 'conflict' when v_lp is null then 'unassigned' else 'verified' end,
        case when v_lp is not null and r.lp_variants <= 1 then 'pipeline_lp2' end,
        case when v_lp is not null then now() end,
        nullif(trim(r.x->>'buyer_agent_name'),''), nullif(trim(r.x->>'buyer_agent_phone'),''), nullif(trim(r.x->>'buyer_agent_email'),''),
        nullif(trim(r.x->>'referral_source_name'),''), nullif(trim(r.x->>'loan_processor'),''), baseline, now(), run_id);
      ins := ins + 1;
      if r.lp_variants > 1 then ex := ex || jsonb_build_object('type','lp_conflict','loan_number',r.loan_number); end if;
      if v_lp is null and r.lp_variants <= 1 then ex := ex || jsonb_build_object('type','unassigned','loan_number',r.loan_number,'lp2',r.x->>'lp2'); end if;
    else
      update public.core_loans set
        borrower_name = coalesce(nullif(trim(r.x->>'borrower_name'),''), borrower_name),
        loan_purpose = coalesce(nullif(trim(r.x->>'loan_purpose'),''), loan_purpose),
        loan_type = coalesce(nullif(trim(r.x->>'loan_type'),''), loan_type),
        loan_program = coalesce(nullif(trim(r.x->>'loan_program'),''), loan_program),
        loan_amount = coalesce(nullif(r.x->>'loan_amount','')::numeric, loan_amount),
        est_closing_date = coalesce(nullif(r.x->>'est_closing_date','')::date, est_closing_date),
        cd_issued_date = coalesce(nullif(r.x->>'cd_issued_date','')::date, cd_issued_date),
        last_milestone = coalesce(nullif(trim(r.x->>'last_milestone'),''), last_milestone),
        milestone_date = coalesce(nullif(r.x->>'milestone_date','')::timestamptz, milestone_date),
        pipeline_status = case when pipeline_status in ('funded','not_funded','funding_exception') then pipeline_status
                               when closing_milestone then 'inactive' else 'active' end,
        -- Manual assignment by Mack always wins; otherwise the LP2 column is the verified source.
        lp_owner = case when ownership_source = 'manual' then lp_owner
                        when r.lp_variants > 1 or (v_lp is null and r.lp_variants > 0) then null
                        when v_lp is not null then v_lp else lp_owner end,
        ownership_status = case when ownership_source = 'manual' then ownership_status
                                when r.lp_variants > 1 then 'conflict'
                                when v_lp is null and r.lp_variants > 0 then 'unassigned'
                                when v_lp is not null then 'verified' else ownership_status end,
        ownership_source = case when ownership_source = 'manual' then ownership_source
                                when r.lp_variants > 1 or (v_lp is null and r.lp_variants > 0) then null
                                when v_lp is not null and r.lp_variants <= 1 then 'pipeline_lp2' else ownership_source end,
        buyer_agent_name = coalesce(nullif(trim(r.x->>'buyer_agent_name'),''), buyer_agent_name),
        buyer_agent_phone = coalesce(nullif(trim(r.x->>'buyer_agent_phone'),''), buyer_agent_phone),
        buyer_agent_email = coalesce(nullif(trim(r.x->>'buyer_agent_email'),''), buyer_agent_email),
        referral_source_name = coalesce(nullif(trim(r.x->>'referral_source_name'),''), referral_source_name),
        loan_processor = coalesce(nullif(trim(r.x->>'loan_processor'),''), loan_processor),
        last_seen_pipeline_at = now(), last_import_id = run_id
      where loan_number = r.loan_number;
      upd := upd + 1;
      -- A blank LP2 is missing evidence, not a reassignment. An explicit unknown or
      -- conflicting LP2 on a non-manual loan must be reviewed, not guessed.
      if existing.ownership_source is distinct from 'manual' then
        if r.lp_variants > 1 then ex := ex || jsonb_build_object('type','lp_conflict','loan_number',r.loan_number);
        elsif v_lp is null and r.lp_variants > 0 then ex := ex || jsonb_build_object('type','unassigned','loan_number',r.loan_number,'lp2',r.x->>'lp2'); end if;
      end if;
    end if;

    select * into existing from public.core_loans where loan_number = r.loan_number;
    -- Open work follows a verified ownership change; completed history never moves.
    update public.core_tasks set owner_lp = existing.lp_owner
     where loan_number = r.loan_number and status in ('open','attempted','needs_review')
       and owner_lp is distinct from existing.lp_owner;

    if existing.pipeline_status = 'active' then
      -- One Tuesday call per transaction, not per first/second mortgage loan number.
      -- The stable lowest loan number is the call's anchor; all loan rows still import.
      if not exists (
        select 1 from _rows o
        where o.loan_number < r.loan_number
          and lower(btrim(coalesce(o.x->>'borrower_name',''))) = lower(btrim(coalesce(r.x->>'borrower_name','')))
          and coalesce(nullif(btrim(o.x->>'est_closing_date'),''),'') = coalesce(nullif(btrim(r.x->>'est_closing_date'),''),'')
          and public.core_lp_short(o.x->>'lp2') is not distinct from public.core_lp_short(r.x->>'lp2')
          and lower(coalesce(nullif(btrim(o.x->>'buyer_agent_name'),''),nullif(btrim(o.x->>'referral_source_name'),''),'')) =
              lower(coalesce(nullif(btrim(r.x->>'buyer_agent_name'),''),nullif(btrim(r.x->>'referral_source_name'),''),''))
          and lower(btrim(coalesce(o.x->>'loan_purpose',''))) = lower(btrim(coalesce(r.x->>'loan_purpose','')))
      ) then
        insert into public.core_tasks(task_key, task_type, loan_number, owner_lp, due_date, plan_week)
        values ('TUE:' || r.loan_number || ':' || tuesday, 'tuesday', r.loan_number, existing.lp_owner, tuesday, tuesday)
        on conflict (task_key) do nothing;
        get diagnostics c = row_count; created := created + c;
      end if;

      -- New contract conversation: loans that appear after the baseline import
      if not existing.in_pipeline_baseline and coalesce(existing.loan_purpose,'') ~* 'purchase' then
        insert into public.core_tasks(task_key, task_type, loan_number, owner_lp, due_date)
        values ('CONTRACT:' || r.loan_number, 'contract', r.loan_number, existing.lp_owner, p_plan_date)
        on conflict (task_key) do nothing;
        get diagnostics c = row_count; created := created + c;
      end if;

      -- Pre-closing review: closing within 7 days of the report date
      if existing.est_closing_date between p_plan_date and p_plan_date + 7 then
        insert into public.core_tasks(task_key, task_type, loan_number, owner_lp, due_date)
        values ('PRECLOSE:' || r.loan_number, 'preclose', r.loan_number, existing.lp_owner,
                greatest(p_plan_date, existing.est_closing_date - 1))
        on conflict (task_key) do nothing;
        get diagnostics c = row_count; created := created + c;
      end if;
      update public.core_tasks set due_date = greatest(p_plan_date, existing.est_closing_date - 1)
       where task_key = 'PRECLOSE:' || r.loan_number and status in ('open','attempted')
         and existing.est_closing_date is not null and due_date <> greatest(p_plan_date, existing.est_closing_date - 1);
    end if;
  end loop;

  insert into public.core_import_runs(id, kind, file_name, plan_date, source_rows, accepted_rows, duplicate_rows,
     loans_inserted, loans_updated, tasks_created, exceptions, status, imported_by)
  values (run_id, 'pipeline', p_file, p_plan_date, src, accepted, dups, ins, upd, created, ex,
          case when jsonb_array_length(ex) > 0 then 'partial' else 'ok' end, public.core_me_email());
  perform set_config('core.system_write', 'off', true);
  return jsonb_build_object('import_id', run_id, 'source_rows', src, 'accepted', accepted, 'duplicates', dups,
    'loans_inserted', ins, 'loans_updated', upd, 'tasks_created', created, 'tuesday', tuesday, 'exceptions', ex);
end $function$;
