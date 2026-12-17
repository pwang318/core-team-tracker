-- Synthetic-data tests for supabase/migrations/20261217200000_core_preapproved_buyers.sql
--   createdb core_pab && psql -X -d core_pab -v ON_ERROR_STOP=1 -f scripts/sql/test-preapproved-buyers.sql   (from the repo root)
-- Every buyer, agent, phone number and key below is fictional.
\set QUIET on
\pset tuples_only on
\pset pager off
set client_min_messages = warning;
\i scripts/e2e/seed.sql
\i supabase/migrations/20261215154932_core_exact_lp_roster_and_unknown_review.sql
\i supabase/migrations/20261217150000_core_postclose_call_campaigns.sql
\i supabase/migrations/20261217200000_core_preapproved_buyers.sql
\i supabase/migrations/20261217220000_core_pab_simplify.sql
\i supabase/migrations/20261217220000_core_pab_simplify.sql
\i supabase/migrations/20261217230000_core_pab_agent_outcomes.sql
\i supabase/migrations/20261217230000_core_pab_agent_outcomes.sql
\echo 'PASS migrations apply twice (idempotent)'
\o /dev/null

create or replace function pg_temp.eq(p_label text, p_actual anyelement, p_expected anyelement) returns void language plpgsql as $$
begin if p_actual is distinct from p_expected then raise exception 'FAIL %: expected %, got %', p_label, p_expected, p_actual; end if; end $$;
create or replace function pg_temp.expect_error(p_sql text, p_like text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ilike '%' || p_like || '%' then return; end if;
    raise exception 'Expected error like "%" but got "%" for: %', p_like, sqlerrm, p_sql;
  end;
  raise exception 'Expected error like "%" but statement succeeded: %', p_like, p_sql;
end $$;

-- Browser key: no table access at all.
set role anon;
select pg_temp.expect_error('select count(*) from public.core_pab_buyers', 'permission denied');
select pg_temp.expect_error('select count(*) from public.core_pab_activity', 'permission denied');
select pg_temp.expect_error('select public.core_pab_i_import(''[]''::jsonb, ''x'')', 'permission denied');
select pg_temp.expect_error($q$select public.core_pab_import('core-open-team-access','Gavin','[{"borrower_name":"Test, A"}]'::jsonb,'f.xlsx')$q$, 'Manager sign-in');
select pg_temp.expect_error($q$select public.core_pab_api('core-open-team-access','Gavin','all','{}')$q$, 'Manager sign-in');
reset role;
\echo 'PASS browser key cannot read tables, import, or list every LP'

\set M '''e2e-mgr-key-0123456789abcdef0'''
\set T '''core-open-team-access'''
-- Upload 1: assignment sheet + data sheet (borrower phone), a duplicate row, unclear ownership, Jordan, unknown LP.
select public.core_pab_import(:M, 'Director', $j$[
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Alpha","agent_name":"Agent One","agent_phone":"555-0101","agent_email":"one@example.test","reassigned_to":"Karen","source_lp2":"Jordan Johnston"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test,  Bravo ","agent_name":"Agent Two","reassigned_to":"Gavin"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Bravo","agent_name":"Duplicate Agent","reassigned_to":"Said"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Charlie","reassigned_to":null,"source_lp2":"Said Saleh"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Delta","reassigned_to":"Jordan"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Echo","reassigned_to":"Ethan"},
 {"sheet":"Data","has_assign_col":false,"borrower_name":"Test, Alpha","borrower_phone":"555-0199","loan_amount":"250000","credit_score":"712","agent_name":"Other Agent"},
 {"sheet":"Data","has_assign_col":false,"borrower_name":"Test, Foxtrot","borrower_phone":"555-0177"}
]$j$::jsonb, 'jordan-v1.xlsx') as r \gset imp_
select pg_temp.eq('new', (:'imp_r'::jsonb->>'new_rows')::int, 6);
select pg_temp.eq('duplicates', (:'imp_r'::jsonb->>'duplicate_rows')::int, 1);
select pg_temp.eq('unresolved', jsonb_array_length(:'imp_r'::jsonb->'unresolved'), 4);
select pg_temp.eq('by_lp', :'imp_r'::jsonb->'by_lp', '{"Gavin":1,"Karen":1}'::jsonb);
select pg_temp.eq('no Jordan', (select count(*) from public.core_pab_buyers where assigned_lp = 'Jordan')::int, 0);
select pg_temp.eq('Bravo first row wins', (select agent_name from public.core_pab_buyers where buyer_key = 'test, bravo'), 'Agent Two');
select pg_temp.eq('borrower vs agent phone kept apart', (select borrower_phone || '|' || agent_phone from public.core_pab_buyers where buyer_key = 'test, alpha'), '555-0199|555-0101');
select pg_temp.eq('agent from assignment sheet', (select agent_name from public.core_pab_buyers where buyer_key = 'test, alpha'), 'Agent One');
select pg_temp.eq('unclear ownership not auto-assigned', (select assigned_lp from public.core_pab_buyers where buyer_key = 'test, charlie'), null::text);
select pg_temp.eq('LP2 hint', (select assignment_issue from public.core_pab_buyers where buyer_key = 'test, charlie'), 'No LP in REASSIGNED TO · Loan Partner 2 on file: Said');
select pg_temp.eq('Jordan issue', (select assignment_issue from public.core_pab_buyers where buyer_key = 'test, delta'), 'Reassigned to Jordan, who has departed');
select pg_temp.eq('data-only issue', (select assignment_issue from public.core_pab_buyers where buyer_key = 'test, foxtrot'), 'Not on the assignment list (REASSIGNED TO)');
\echo 'PASS first upload: merge, duplicates, unresolved, Jordan never assigned, agent/borrower contacts separate'

-- LP list and outreach.
select public.core_pab_api(:T, 'Karen', 'mine', '{"lp":"Karen"}') as r \gset k_
select pg_temp.eq('Karen sees 1', jsonb_array_length(:'k_r'::jsonb->'buyers'), 1);
select pg_temp.eq('Gavin list excludes Karen', (select count(*) from jsonb_array_elements(public.core_pab_api(:T,'Gavin','mine','{"lp":"Gavin"}')->'buyers') e where e->>'borrower_name' = 'Test, Alpha')::int, 0);
select pg_temp.expect_error($q$select public.core_pab_api('core-open-team-access','Jordan','mine','{"lp":"Jordan"}')$q$, 'active LP');
select id as alpha from public.core_pab_buyers where buyer_key = 'test, alpha' \gset
select id as charlie from public.core_pab_buyers where buyer_key = 'test, charlie' \gset
select pg_temp.expect_error(format($q$select public.core_pab_api('core-open-team-access','Gavin','log','{"buyer_id":"%s","lp":"Gavin","outcome":"spoke"}')$q$, :'alpha'), 'assigned to Karen');
select pg_temp.expect_error(format($q$select public.core_pab_api('core-open-team-access','Said','log','{"buyer_id":"%s","lp":"Said","outcome":"spoke"}')$q$, :'charlie'), 'no LP yet');
select pg_temp.expect_error(format($q$select public.core_pab_api('core-open-team-access','Karen','log','{"buyer_id":"%s","lp":"Karen","outcome":"bogus"}')$q$, :'alpha'), 'call outcome');
select public.core_pab_api(:T, 'Karen', 'log', jsonb_build_object('buyer_id', :'alpha', 'lp', 'Karen', 'outcome', 'voicemail', 'notes', 'Left VM', 'follow_up_date', '2026-12-20'));
select pg_temp.eq('voicemail = follow-up, not contact', (select row(ever_spoke, closed, follow_up_date, last_outcome)::text from public.core_pab_buyers where id = :'alpha'), '(f,f,2026-12-20,voicemail)');
select pg_temp.eq('summary after voicemail', (select s from jsonb_array_elements(public.core_pab_summary()->'by_lp') s where s->>'lp' = 'Karen'),
  '{"lp":"Karen","assigned":1,"remaining":0,"completed":1,"attempts":1,"contacted":0,"agent_contacted":0,"follow_up":1,"overdue":0,"resolved":0,"preapprovals":0}'::jsonb);
select public.core_pab_api(:T, 'Karen', 'log', jsonb_build_object('buyer_id', :'alpha', 'lp', 'Karen', 'outcome', 'spoke', 'notes', 'Still looking', 'follow_up_date', null));
select public.core_pab_api(:T, 'Karen', 'preapproval', jsonb_build_object('buyer_id', :'alpha', 'lp', 'Karen', 'sent', true));
select pg_temp.eq('spoke = contacted', (select row(ever_spoke, closed, follow_up_date, new_preapproval_sent, new_preapproval_by)::text from public.core_pab_buyers where id = :'alpha'), '(t,f,,t,Karen)');
select pg_temp.eq('summary after spoke', (select s from jsonb_array_elements(public.core_pab_summary()->'by_lp') s where s->>'lp' = 'Karen'),
  '{"lp":"Karen","assigned":1,"remaining":0,"completed":1,"attempts":2,"contacted":1,"agent_contacted":0,"follow_up":0,"overdue":0,"resolved":0,"preapprovals":1}'::jsonb);
select public.core_pab_api(:T, 'Karen', 'log', jsonb_build_object('buyer_id', :'alpha', 'lp', 'Karen', 'outcome', 'other_lender', 'follow_up_date', '2027-01-01'));
select pg_temp.eq('other lender closes, clears follow-up', (select row(closed, follow_up_date)::text from public.core_pab_buyers where id = :'alpha'), '(t,)');
select public.core_pab_api(:T, 'Karen', 'note', jsonb_build_object('buyer_id', :'alpha', 'lp', 'Karen', 'notes', 'Recheck in spring'));
select pg_temp.eq('history kept (assignment + 3 calls + preapproval + note)', (select count(*) from public.core_pab_activity where buyer_id = :'alpha')::int, 6);
select pg_temp.eq('activity carries LP and time', (select count(*) from public.core_pab_activity where buyer_id = :'alpha' and kind = 'call' and lp = 'Karen' and created_at is not null and created_by = 'Karen')::int, 3);
\echo 'PASS outreach: only the assigned LP, outcomes, follow-up, preapproval, closing, history'

-- Manager assignment of an unresolved buyer; LPs cannot assign; Jordan not an option.
select pg_temp.expect_error(format($q$select public.core_pab_api('core-open-team-access','Said','assign','{"buyer_id":"%s","lp":"Said"}')$q$, :'charlie'), 'Only a manager');
select pg_temp.expect_error(format($q$select public.core_pab_api('e2e-mgr-key-0123456789abcdef0','Mack','assign','{"buyer_id":"%s","lp":"Jordan"}')$q$, :'charlie'), 'Jordan has departed');
select public.core_pab_api(:M, 'Mack', 'assign', jsonb_build_object('buyer_id', :'charlie', 'lp', 'Said'));
select pg_temp.eq('manager assigned', (select assigned_lp || '/' || assignment_source from public.core_pab_buyers where id = :'charlie'), 'Said/manager');
select pg_temp.eq('all list (manager)', jsonb_array_length(public.core_pab_api(:M, 'Mack', 'all', '{}')->'buyers'), 6);
\echo 'PASS manager assignment and all-LP list'

-- One-step save from the simplified card (action 'save'): atomic, attempts only when an outcome is chosen.
select id as bravo from public.core_pab_buyers where buyer_key = 'test, bravo' \gset
select pg_temp.expect_error(format($q$select public.core_pab_api('core-open-team-access','Gavin','save','{"buyer_id":"%s","lp":"Gavin","outcome":"not_contacted"}')$q$, :'bravo'), 'call outcome');
select pg_temp.expect_error(format($q$select public.core_pab_api('core-open-team-access','Gavin','save','{"buyer_id":"%s","lp":"Gavin","notes":"","new_preapproval_sent":false}')$q$, :'bravo'), 'Nothing to save');
select pg_temp.expect_error(format($q$select public.core_pab_api('core-open-team-access','Karen','save','{"buyer_id":"%s","lp":"Karen","outcome":"spoke"}')$q$, :'bravo'), 'assigned to Gavin');
-- Notes + pre-approval without an outcome: no outreach attempt recorded, buyer stays Remaining.
select public.core_pab_api(:T, 'Gavin', 'save', jsonb_build_object('buyer_id', :'bravo', 'lp', 'Gavin', 'notes', 'Sent rate sheet', 'follow_up_date', null, 'new_preapproval_sent', true));
select pg_temp.eq('no attempt from a note', (select count(*) from public.core_pab_activity where buyer_id = :'bravo' and kind = 'call')::int, 0);
select pg_temp.eq('note + preapproval recorded', (select string_agg(kind, ',' order by kind) from public.core_pab_activity where buyer_id = :'bravo' and kind <> 'assignment'), 'note,preapproval');
select pg_temp.eq('Gavin remaining 1, preapproval 1', (select (s->>'remaining') || '/' || (s->>'preapprovals') || '/' || (s->>'completed') from jsonb_array_elements(public.core_pab_summary()->'by_lp') s where s->>'lp' = 'Gavin'), '1/1/0');
-- Outcome with follow-up in one save; overdue detection.
select public.core_pab_api(:T, 'Gavin', 'save', jsonb_build_object('buyer_id', :'bravo', 'lp', 'Gavin', 'outcome', 'no_answer', 'notes', 'Try evening', 'follow_up_date', (public.core_today() - 1)::text, 'new_preapproval_sent', true));
select pg_temp.eq('attempt saved once, preapproval unchanged', (select count(*) from public.core_pab_activity where buyer_id = :'bravo')::int, 4);
select pg_temp.eq('Gavin completed, follow-up overdue', (select (s->>'remaining') || '/' || (s->>'completed') || '/' || (s->>'follow_up') || '/' || (s->>'overdue') || '/' || (s->>'contacted') from jsonb_array_elements(public.core_pab_summary()->'by_lp') s where s->>'lp' = 'Gavin'), '0/1/1/1/0');
-- Resolve the follow-up by clearing the date after speaking with the buyer; history stays.
select public.core_pab_api(:T, 'Gavin', 'save', jsonb_build_object('buyer_id', :'bravo', 'lp', 'Gavin', 'outcome', 'spoke', 'follow_up_date', null));
select pg_temp.eq('follow-up resolved, contacted', (select (s->>'follow_up') || '/' || (s->>'contacted') from jsonb_array_elements(public.core_pab_summary()->'by_lp') s where s->>'lp' = 'Gavin'), '0/1');
select pg_temp.eq('history kept', (select count(*) from public.core_pab_activity where buyer_id = :'bravo')::int, 5);
-- Agent (realtor) outcome: separate from the buyer outcome, saved in the same transaction.
select pg_temp.expect_error(format($q$select public.core_pab_api('core-open-team-access','Gavin','save','{"buyer_id":"%s","lp":"Gavin","agent_outcome":"not_looking"}')$q$, :'bravo'), 'agent call outcome');
select public.core_pab_api(:T, 'Gavin', 'save', jsonb_build_object('buyer_id', :'bravo', 'lp', 'Gavin', 'agent_outcome', 'spoke', 'notes', 'Agent says buyer still looking'));
select pg_temp.eq('agent call recorded, buyer outcome unchanged', (select agent_last_outcome || '/' || agent_ever_spoke || '/' || last_outcome from public.core_pab_buyers where id = :'bravo'), 'spoke/true/spoke');
select pg_temp.eq('agent call carries the note', (select notes from public.core_pab_activity where buyer_id = :'bravo' and kind = 'agent_call'), 'Agent says buyer still looking');
select public.core_pab_api(:T, 'Gavin', 'save', jsonb_build_object('buyer_id', :'bravo', 'lp', 'Gavin', 'outcome', 'voicemail', 'agent_outcome', 'voicemail', 'notes', 'Both called'));
select pg_temp.eq('buyer + agent in one save', (select count(*) from public.core_pab_activity where buyer_id = :'bravo' and kind in ('call','agent_call') and created_at = (select max(created_at) from public.core_pab_activity where buyer_id = :'bravo'))::int, 2);
select pg_temp.eq('summary counts agent attempts and conversations', (select (s->>'attempts') || '/' || (s->>'agent_contacted') || '/' || (s->>'contacted') from jsonb_array_elements(public.core_pab_summary()->'by_lp') s where s->>'lp' = 'Gavin'), '5/1/1');
select pg_temp.eq('view exposes agent attempts', (public.core_pab_api(:T, 'Gavin', 'mine', '{"lp":"Gavin"}')->'buyers'->0->>'agent_attempts')::int, 2);
-- Agent-only outreach on a buyer nobody had called: Completed, not a buyer contact, stays in Follow-ups.
select public.core_pab_api(:M, 'Mack', 'assign', jsonb_build_object('buyer_id', (select id from public.core_pab_buyers where buyer_key = 'test, foxtrot'), 'lp', 'Isaak'));
select public.core_pab_api(:T, 'Isaak', 'save', jsonb_build_object('buyer_id', (select id from public.core_pab_buyers where buyer_key = 'test, foxtrot'), 'lp', 'Isaak', 'agent_outcome', 'text_email'));
select pg_temp.eq('agent-only: completed 1, remaining 0, follow-up 1, contacted 0', (select (s->>'completed') || '/' || (s->>'remaining') || '/' || (s->>'follow_up') || '/' || (s->>'contacted') from jsonb_array_elements(public.core_pab_summary()->'by_lp') s where s->>'lp' = 'Isaak'), '1/0/1/0');
-- Reopen a resolved buyer explicitly with a new outcome (Alpha was resolved as "other lender" above).
select public.core_pab_api(:M, 'Mack', 'save', jsonb_build_object('buyer_id', :'alpha', 'lp', 'Karen', 'outcome', 'voicemail'));
select pg_temp.eq('reopened by a new outcome', (select closed from public.core_pab_buyers where id = :'alpha'), false);
\echo 'PASS one-step save: optional outcome, notes, follow-up, pre-approval; follow-up resolution; reopen'

-- Upload 2: same file again → nothing new, nothing lost.
select public.core_pab_import(:M, 'Director', $j$[
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Alpha","agent_name":"Agent One","agent_phone":"555-0101","agent_email":"one@example.test","reassigned_to":"Karen","source_lp2":"Jordan Johnston"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Bravo","agent_name":"Agent Two","reassigned_to":"Gavin"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Charlie","reassigned_to":null,"source_lp2":"Said Saleh"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Delta","reassigned_to":"Jordan"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Echo","reassigned_to":"Ethan"},
 {"sheet":"Data","has_assign_col":false,"borrower_name":"Test, Alpha","borrower_phone":"555-0199","loan_amount":"250000","credit_score":"712"},
 {"sheet":"Data","has_assign_col":false,"borrower_name":"Test, Foxtrot","borrower_phone":"555-0177"}
]$j$::jsonb, 'jordan-v1.xlsx') as r \gset imp2_
select pg_temp.eq('re-upload new', (:'imp2_r'::jsonb->>'new_rows')::int, 0);
select pg_temp.eq('re-upload updated', (:'imp2_r'::jsonb->>'updated_rows')::int, 0);
select pg_temp.eq('re-upload unchanged', (:'imp2_r'::jsonb->>'unchanged_rows')::int, 6);
select pg_temp.eq('manual assignment kept when file is blank', (select assigned_lp from public.core_pab_buyers where id = :'charlie'), 'Said');
select pg_temp.eq('unresolved now 2 (Charlie and Foxtrot assigned by a manager)', jsonb_array_length(:'imp2_r'::jsonb->'unresolved'), 2);

-- Upload 3: Alpha moves to Osgood, new phone; Bravo missing from file; a blank never erases.
select public.core_pab_import(:M, 'Director', $j$[
 {"sheet":"Table","has_assign_col":true,"borrower_name":"TEST, ALPHA","agent_name":"","agent_phone":"555-0102","reassigned_to":"Osgood Mcmahon"},
 {"sheet":"Table","has_assign_col":true,"borrower_name":"Test, Golf","reassigned_to":"Isaak"}
]$j$::jsonb, 'jordan-v2.xlsx') as r \gset imp3_
select pg_temp.eq('v2 new', (:'imp3_r'::jsonb->>'new_rows')::int, 1);
select pg_temp.eq('v2 updated', (:'imp3_r'::jsonb->>'updated_rows')::int, 1);
select pg_temp.eq('v2 reassigned', (:'imp3_r'::jsonb->>'reassigned')::int, 1);
select pg_temp.eq('v2 not in file kept', (:'imp3_r'::jsonb->>'not_in_file')::int, 5);
select pg_temp.eq('moved to Osgood, history and outcome kept', (select row(assigned_lp, agent_name, agent_phone, closed, new_preapproval_sent)::text from public.core_pab_buyers where id = :'alpha'), '(Osgood,"Agent One",555-0102,f,t)');
select pg_temp.eq('history intact + reassignment logged', (select count(*) from public.core_pab_activity where buyer_id = :'alpha')::int, 8);
select pg_temp.eq('Bravo kept', (select count(*) from public.core_pab_buyers where buyer_key = 'test, bravo' and assigned_lp = 'Gavin')::int, 1);
select pg_temp.eq('import runs', (select count(*) from public.core_pab_imports)::int, 3);
\echo 'PASS re-uploads keep outreach history, notes and completed actions; update assignments and info'
\echo 'ALL PREAPPROVED BUYERS SQL TESTS PASSED'
