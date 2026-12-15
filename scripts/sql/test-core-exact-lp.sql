-- Transactional regression: run as database administrator; synthetic data is rolled back.
BEGIN;
DO $test$
declare r jsonb; input jsonb;
begin
  perform set_config('core.tier','manager',true);
  perform set_config('core.actor','rollback-regression-test',true);
  if exists(select 1 from public.core_loans where loan_number in ('QA-LP-EXACT-01','QA-LP-EXACT-02')) then raise exception 'Test IDs already exist'; end if;
  if public.core_lp_short('Karen Ree') is not null or public.core_lp_short('Ree, Karen') is not null or public.core_lp_short('Someone Dill') is not null or public.core_lp_short('Jordan Other') is not null or public.core_lp_short('De La Riva, Karen') is distinct from 'Karen' or public.core_lp_short('Osgood Mcmahon') is distinct from 'Osgood' then raise exception 'Exact alias test failed'; end if;
  input := '[{"loan_number":"QA-LP-EXACT-01","borrower_name":"QA Synthetic Alpha","lp2":"Karen Ree","est_closing_date":"2026-12-30","loan_purpose":"Purchase"},{"loan_number":"QA-LP-EXACT-02","borrower_name":"QA Synthetic Bravo","lp2":"Karen De La Riva","est_closing_date":"2026-12-30","loan_purpose":"Purchase"}]'::jsonb;
  r := public.core_i_import_pipeline(input,'rollback-regression-test.xlsx','2026-12-15');
  if (select lp_owner from public.core_loans where loan_number='QA-LP-EXACT-01') is not null or (select ownership_status from public.core_loans where loan_number='QA-LP-EXACT-01') is distinct from 'unassigned' then raise exception 'Unknown new LP not queued'; end if;
  if (select lp_owner from public.core_loans where loan_number='QA-LP-EXACT-02') is distinct from 'Karen' then raise exception 'Exact match not assigned'; end if;
  r := public.core_i_import_pipeline(jsonb_build_array((input->1)||'{"lp2":"Karen Ree"}'::jsonb),'rollback-regression-test.xlsx','2026-12-15');
  if (select lp_owner from public.core_loans where loan_number='QA-LP-EXACT-02') is not null or jsonb_array_length(r->'exceptions') <> 1 or exists(select 1 from public.core_tasks where loan_number='QA-LP-EXACT-02' and owner_lp is not null and status='open') then raise exception 'Unknown existing LP not routed to review'; end if;
  perform public.core_i_assign_loans(array['QA-LP-EXACT-01'],'Osgood','Rollback test');
  r := public.core_i_import_pipeline(jsonb_build_array(input->0),'rollback-regression-test.xlsx','2026-12-15');
  if (select lp_owner from public.core_loans where loan_number='QA-LP-EXACT-01') is distinct from 'Osgood' or exists(select 1 from public.core_tasks where loan_number='QA-LP-EXACT-01' and owner_lp is distinct from 'Osgood' and status='open') then raise exception 'Manual assignment failed to survive reimport'; end if;
  if (select count(*) from public.core_tasks where loan_number='QA-LP-EXACT-01' and task_type='tuesday') <> 1 then raise exception 'Tuesday task duplicated'; end if;
end $test$;
ROLLBACK;
select 'PASS: exact aliases, unknown LP review, manual override, task dedup' as regression_result,
       (select count(*) from public.core_loans where loan_number in ('QA-LP-EXACT-01','QA-LP-EXACT-02')) as synthetic_rows_remaining;
