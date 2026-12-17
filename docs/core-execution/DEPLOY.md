# CORE execution module: deploy, operate, roll back

Release date: 2026-11-24. Scope: CORE Team LP Tracker only. Amanda's RM Tracker
(`amanda-tracker`) and the Director Tracker (`DirectorRM`) are separate
repositories and are not touched.

## What shipped

| Area | Where |
|---|---|
| LP homepage: Tuesday Updates, 30/60/90 calls, My Scorecard, client concerns | `core/core-app.js` (injected at the top of each LP page) |
| Mack's Production Command Center | Nav: TEAM → Command Center |
| Daniel's 2027 Plan dashboard | Nav: TEAM → 2027 Plan |
| Completion rules (CCR/PCR), shared logic | `core/core-logic.js` (mirrored by the database) |
| Database (additive, `core_*` only) | `supabase/migrations/20261124_core_execution.sql` |
| Rollback | `supabase/migrations/20261124_core_execution_rollback.sql` |

`index.html` directly loads the two module files after the existing scripts. The retired installers must not rewrite the application; the Tracker validation workflow enforces one import per module. The existing scorecard, Face Time, leads, portfolio,
co-marketing, income, data hub, Production Manager and admin views are unchanged.

## Access model

* **Open LP access (2026-11-25):** the plain link `https://pwang318.github.io/core-team-tracker/`
  gives every LP their full call list with nothing to enter
  (`supabase/migrations/20261125190000_core_open_lp_access.sql`). Old `#team=` links still work.
  The original shared-team-link model is described below for reference.
* Previously, everyone used one shared team link: `https://pwang318.github.io/core-team-tracker/#team=<team key>`.
  The key is read from the link, kept on that device, and removed from the address bar.
  People keep selecting their name in the menu; the name is recorded on every call
  (attribution, not authentication).
* Borrower tables (`core_*`) have row-level security on, no policies, and no table
  privileges for the public browser key. The browser reaches them only through
  `core_api_*` functions that check the key (stored only as a SHA-256 hash).
* Manager actions (imports, assignment, coverage, bulk review, verifying corrective
  actions, funding review) need Mack's passcode, entered once per device under
  Command Center → Manager sign-in. The database enforces this, not the browser.
* With open LP access on, anyone with the URL can see LP call lists (borrower names, closing dates).

## Database setup (Supabase SQL editor, project uclucbdkjqyqdvifyptx)

1. Run `supabase/migrations/20261124_core_execution.sql`. It is idempotent and
   creates only `core_*` objects.
2. Set the keys (values are hashed; keep the originals somewhere safe):

```sql
select public.core_set_access_key('team',    '<team key>',        'Shared team link');
select public.core_set_access_key('manager', '<Mack passcode>',   'Production Manager');
select public.core_set_access_key('admin',   '<Director passcode>','Director');
```

3. Optional: change the date before which unlogged post-closing calls count as
   Needs Review (default `2026-11-24`):

```sql
update public.core_settings set value = '"2026-11-24"' where key = 'launch_date';
```

## First imports (Mack, Command Center → Imports and data)

1. Weekly pipeline report (Encompass Tuesday Updates workbook, sheet with
   "Loan Team Member Name - Loan Partner 2"). The LP2 column is the verified owner.
2. Funded Units report. A Funding milestone and a valid Closed Date set
   call eligibility. The Encompass LP2 column provides ownership when it
   matches the tracker roster. Conflicts, unknown owners, and funding
   exceptions go to review.
3. Apply `20261124203000_core_postclose_launch.sql` followed by
   `20261124203100_core_funded_lp2.sql` after the base migration.
   Loans closed on or after the launch date get all three milestones.
   Pre-launch closings get 30- and 60-day calls whose due dates are on or
   after launch. The launch migration cancels untouched pre-launch 90-day
   tasks from the initial import and retains their audit history.

Re-importing the same file creates no duplicate tasks; a corrected Closed Date
reschedules only calls that have not happened yet.

## Tests

| Suite | Command | Result at release |
|---|---|---|
| Static tracker checks (existing, extended) | `node scripts/verify-tracker.cjs` | pass |
| Logic unit tests | `node scripts/test-core-logic.cjs` | 26 pass |
| Database tests (local Postgres, synthetic data) | `psql -v ON_ERROR_STOP=1 -f scripts/sql/test-core-execution.sql` | 63 assertions pass + rejection checks |
| Browser end-to-end (desktop, iPhone 13, Pixel 7) | see `scripts/e2e/README.md` | 52 pass |
| Regression vs. previous production `index.html` | same, `ONLY=regression` | routes, LP pages, scorecards identical; no new page errors |

## Rollback

* Website: `git revert` the release commit, or reset `main` to the tag
  `backup-pre-core-20261124` and push. GitHub Pages republishes automatically.
* Database (only if needed): back up the `core_*` tables, then run
  `supabase/migrations/20261124_core_execution_rollback.sql`. It removes only
  `core_*` objects. Reverting the website alone is enough to hide the module.

## Preapproved Buyers (2026-12-17)

Outreach to Jordan's former preapproved buyers, reassigned to active LPs. Separate from Tuesday Updates
and 30/60/90-day calls; no scorecard changes.

| Area | Where |
|---|---|
| LP page: Preapproved Buyers tile near the top of Your Work, list with one-tap call outcomes | `core/preapproved-buyers.js`, hooks in `core/core-app.js` |
| Completion rules shared by the browser and the tests | `core/preapproved-logic.js` |
| Management: Production → Preapproved buyers (counts by LP, every count opens its buyers, filter by LP, assign unresolved buyers) | `core/preapproved-buyers.js` |
| Weekly Data Hub → Preapproved Buyers upload (new / updated / unchanged / duplicate / unresolved summary) | `core/preapproved-buyers.js` |
| Database (additive, `core_pab_*` only) | `supabase/migrations/20261217200000_core_preapproved_buyers.sql` |
| Tests | `scripts/test-preapproved-logic.cjs`, `scripts/sql/test-preapproved-buyers.sql`, `scripts/test-preapproved-browser.cjs` |

* Buyer data lives only in Supabase (`core_pab_buyers`, `core_pab_activity`, `core_pab_imports`): RLS on, no
  policies, no table privileges for the browser key. Access only through `core_pab_api` / `core_pab_import`.
* LPs see and record only their own buyers. The all-LP list, uploads and assignments need a manager passcode.
* LP screen (simplified 2026-12-17): three tiles (Assigned, Remaining = no outreach attempt yet, Completed = at least
  one attempt), worklists Remaining (default) / Follow-ups / All Buyers, compact cards, one outcome dropdown. Choosing an
  outcome opens notes, follow-up date, New pre-approval sent and Save; nothing is saved until Save (`core_pab_api` action
  `save`, one transaction). "Update notes / follow-up" saves without recording an outreach attempt.
* Each card has a Buyer outcome and an Agent (realtor) outcome (Spoke with agent, Left voicemail, No answer,
  Text/email sent), saved together or separately (`20261217230000_core_pab_agent_outcomes.sql`). An agent call counts as
  outreach (Completed) but not as a buyer conversation, so the buyer stays in Follow-ups until reached. Management shows
  Agent conversations next to Successful contacts.
* Rules (one place: `core/preapproved-logic.js`, mirrored by `core_pab_summary`): Spoke with buyer = successful contact.
  Left voicemail, No answer, Text/email sent = attempts that stay in Follow-ups. A follow-up date keeps a buyer in
  Follow-ups; a date before today is overdue. No longer looking / Working with another lender = outreach resolved
  (a new outcome reopens it). New pre-approval sent is tracked separately. Every outcome, note, pre-approval change and
  assignment is kept with the name, date and time.
* Uploads: the REASSIGNED TO column is the source of truth when it names an active LP. Blank, Jordan or unknown
  names are never auto-assigned (management review). Blanks never erase stored details; uploads never change
  outreach history, notes, follow-up dates or preapproval status. Buyers missing from a later file are kept.
* With open LP access on, anyone with the tracker URL can open an LP's buyer list (same as LP call lists).
