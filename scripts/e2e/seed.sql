-- E2E database: Supabase-like roles, the CORE migration, stand-ins for the
-- shared tables the 2027 dashboard reads, and fictional users. Synthetic only.
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end $$;
grant usage on schema public to anon, authenticated;

create table if not exists public.agent_profiles(
  agent_name text primary key, closes_past_year int, total_leads_past_year int, latest_lead_date date, latest_close_date date,
  relationship_status text default 'active', relationship_type text default 'realtor', do_not_contact boolean default false,
  retained boolean default false, powerbi_last_seen_at timestamptz not null, powerbi_level text
);
create table if not exists public.velocify_leads(
  id serial primary key, lead_key text, referral_partner_name text, date_added date, created_at timestamptz default now(),
  lp_user text, status text, lead_source text, last_update timestamptz, buyer_name text, last_action_date date
);
create table if not exists public.lp_scorecards(person text not null, week_key text not null, data jsonb, unique(person, week_key));
grant select, insert, update on public.lp_scorecards to anon;
insert into public.lp_scorecards(person, week_key, data) values
 ('Gavin', to_char(date_trunc('week', (now() at time zone 'America/New_York'))::date, 'YYYY-MM-DD'), '{"past_client_talks_Mon":4,"apps_1003_Mon":2,"pre_approvals_Tue":1}'),
 ('Gavin', to_char(date_trunc('week', (now() at time zone 'America/New_York'))::date - 7, 'YYYY-MM-DD'), '{"referred_leads_Mon":10,"apps_1003_Tue":8,"pre_approvals_Wed":3,"contracts_Thu":2}')
on conflict do nothing;
create table if not exists public.powerbi_import_log(id serial primary key, imported_at timestamptz default now(), source_app text, rows_processed int, errors jsonb);
create or replace view public.velocify_coverage as select current_date data_through, (date_trunc('month', current_date) - interval '1 month')::date last_full_month, null::timestamptz last_upload_at;
grant select on public.velocify_coverage to anon, authenticated;
grant select on public.agent_profiles, public.velocify_leads, public.powerbi_import_log to anon, authenticated;
with receipt as (
  insert into public.powerbi_import_log(source_app, rows_processed, errors)
  values ('core-team-tracker;raw=5;Channel=1;A=3;B=1;C=1;profileReconciliation=verified', 5, '0')
  returning imported_at
)
insert into public.agent_profiles(agent_name, powerbi_level, closes_past_year, latest_lead_date, latest_close_date, powerbi_last_seen_at)
select sample.name, sample.level, sample.closings, current_date - sample.last_lead, current_date - sample.last_close, receipt.imported_at
from receipt cross join (values
  ('FICTIONAL CHANNEL ONE', 'A', 12, 10, 20), ('FICTIONAL A ONE', 'A', 5, 40, null),
  ('FICTIONAL A TWO', 'A', 4, 200, 150), ('FICTIONAL B ONE', 'B', 2, 5, null), ('FICTIONAL C ONE', 'C', 1, null, null)
) as sample(name, level, closings, last_lead, last_close);
insert into public.velocify_leads(lead_key, referral_partner_name, date_added, lp_user, status, lead_source) values
 ('L1', 'FICTIONAL A ONE', current_date, 'Gavin', 'Started', 'Real Estate Agent'),
 ('L2', 'FICTIONAL B ONE', current_date - 1, 'Karen', 'Contacted', 'Real Estate Agent');

create table public.co_marketing_partners(
  id serial primary key, partner_name text not null, status text, platform text,
  your_spend numeric, agent_roster jsonb
);
grant select on public.co_marketing_partners to anon, authenticated;
insert into public.co_marketing_partners(partner_name,status,platform,your_spend,agent_roster) values
 ('FICTIONAL A ONE','active','zillow',500,'[{"name":"FICTIONAL A ONE"}]');

\i supabase/migrations/20261124_core_execution.sql
\i supabase/migrations/20261124201000_core_public_lp_summary.sql
\i supabase/migrations/20261124202000_core_public_lp_schedule.sql
\i supabase/migrations/20261124203000_core_postclose_launch.sql
\i supabase/migrations/20261124203100_core_funded_lp2.sql
\i supabase/migrations/20261125020000_core_weekly_actions.sql
\i supabase/migrations/20261125021000_core_forecast_reviews.sql
\i supabase/migrations/20261125022000_core_forecast_status_since.sql
\i supabase/migrations/20261125024000_core_tuesday_completion.sql
\i supabase/migrations/20261125190000_core_open_lp_access.sql
\i supabase/migrations/20261125193000_core_simpler_tuesday.sql
\i supabase/migrations/20261125200000_core_fsbo_no_agent.sql
\i supabase/migrations/20261125210000_core_simpler_postclose.sql
\i supabase/migrations/20261125220000_core_simpler_all_calls.sql
\i supabase/migrations/20261125230000_core_tuesday_text_completes.sql
\i supabase/migrations/20261125233000_core_loan_agent.sql
\i supabase/migrations/20261201190000_core_tuesday_pipeline_transaction_dedup.sql

select public.core_set_access_key('team',    'e2e-team-key-0123456789abcdef', 'LPs');
select public.core_set_access_key('manager', 'e2e-mgr-key-0123456789abcdef0', 'Mack');
select public.core_set_access_key('leader',  'e2e-lead-key-0123456789abcdef', 'Daniel');
-- Keep synthetic funded loans inside the rollout window.
update public.core_settings set value = to_jsonb(((now() at time zone 'America/New_York')::date - 100)::text) where key = 'launch_date';
