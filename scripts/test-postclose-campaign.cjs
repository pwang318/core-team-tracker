'use strict';
// 30/60/90-day call campaigns: report parsing (xlsx rows or CSV), duplicates, carry-forward and completion math.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const L = require('../core/core-logic.js');
const H = ['Loan Team Member Name - Loan Partner 2', 'Loan Number', 'Est Closing Date', 'Borrower Name', 'Last Finished Milestone', 'Lead Gen Source', 'Referral Source Name', 'Loan Type', 'Buyers Agent Contact Name', 'Sellers Agent Contact Name', 'CALLED', 'SPOKE TOO', 'ASKED FOR PCR', 'REFERRAL NAME', 'NOTES'];
const row = (lp, loan, close, name) => [lp, loan, close, name, 'Funding', 'RLTR', 'X', 'FHA', 'A', 'B', null, null, null, null, null];
const sheet = [['PAST 30 DAYS'], H, row('Gavin Dill', '9100000001', new Date(2026, 11, 14), 'Sample, Avery'), row('Jordan Johnston', '9100000002', '2026-12-11', 'Sample, Blake'),
  ['PAST 60 DAYS'], row('Karen De La Riva', '9100000003', '2026-11-06', 'Sample, Casey'), ['PAST 90 DAYS'], row('Said Saleh', '9100000004', '2026-09-29', 'Sample, Drew'),
  ['None', 'None', 'None'], [null, null, null]];
// The combined sheet plus a per-LP sheet repeating a call: counted once.
const p = L.parsePostclose(sheet.concat([[], ['PAST 30 DAYS'], H, row('Gavin Dill', '9100000001', '2026-12-14', 'Sample, Avery')]), '2026-12-17');
assert.equal(p.error, undefined);
assert.equal(p.uniqueCalls, 4, 'duplicates across sheets count once');
assert.deepEqual(p.byBucket, { 30: 2, 60: 1, 90: 1 });
assert.deepEqual(p.byLp, { Gavin: 1, Jordan: 1, Karen: 1, Said: 1 });
assert.equal(p.rows[0].closing, '2026-12-14');
assert.equal(p.rows.find(r => r.loan_number === '9100000002').lp_short, 'Jordan', 'report LP is read, ownership is decided by the database');
// CSV without section rows: bucket from days since closing.
const csv = [H.slice(0, 4), ['Gavin Dill', '1111', '2026-12-01', 'A'], ['Said Saleh', '2222', '2026-10-20', 'B'], ['Karen De La Riva', '3333', '2026-09-20', 'C'], ['Osgood Mcmahon', '4444', '2026-06-01', 'D']];
const c = L.parsePostclose(csv, '2026-12-17');
assert.deepEqual(c.rows.map(r => r.bucket), [30, 60, 90]); assert.equal(c.issues.length, 1, 'older than 90 days goes to review');
assert.ok(L.parsePostclose([['Agent', 'Level'], ['A', 'C']], '2026-12-17').error, 'wrong report is rejected');
assert.ok(L.parsePostclose([['PAST 30 DAYS'], H], '2026-12-17').error, 'empty report is rejected');

// Campaigns: this block's calls + unfinished earlier calls; completed stay completed.
const B = '2026-12-17', N = '2027-01-07';
const t = (id, type, status, plan, due) => ({ id, task_key: 'PC' + type.slice(2) + ':' + id, task_type: type, status, plan_week: plan, due_date: due || plan, owner_lp: 'Gavin' });
const tasks = [t('a', 'pc30', 'open', B), t('b', 'pc60', 'completed', B), t('c', 'pc90', 'attempted', B), t('d', 'pc30', 'cancelled', B),
  t('e', 'pc60', 'open', '2026-12-03'), t('f', 'pc30', 'open', null, '2026-12-10'), t('g', 'pc30', 'open', null, '2027-02-01'), t('h', 'tuesday', 'open', B), t('i', 'pc90', 'completed', '2026-12-03')];
const cur = L.campaignStats(L.campaignCalls(tasks, B), B);
assert.deepEqual(cur.all.map(x => x.id).sort(), ['a', 'b', 'c', 'e', 'f'], 'cancelled, future, Tuesday and finished earlier calls are not in this campaign');
assert.deepEqual(cur.left.map(x => x.id).sort(), ['a', 'c', 'e', 'f']); assert.deepEqual(cur.done.map(x => x.id), ['b']);
assert.deepEqual(cur.carried.map(x => x.id).sort(), ['e', 'f']); assert.equal(cur.pct, 20);
assert.deepEqual(Object.keys(cur.byType).map(k => cur.byType[k].length), [2, 2, 1]);
// Next block: unfinished calls carry forward, the completed one does not.
const next = L.campaignStats(L.campaignCalls(tasks, N), N);
assert.deepEqual(next.all.map(x => x.id).sort(), ['a', 'c', 'e', 'f']); assert.equal(next.carried.length, 4);
assert.equal(L.campaignCalls(tasks, null).length, 0);
assert.ok(L.ACTIVE_LPS.indexOf('Jordan') < 0, 'Jordan is not an active LP');

// UI wiring (static): no daily overdue post-closing alerts, campaign tiles, Data Hub upload, schedule editing.
const app = fs.readFileSync(path.join(__dirname, '../core/core-app.js'), 'utf8');
assert.ok(!/post-closing call' \+ \(pcLate/.test(app) && !/post-closing calls overdue/.test(app), 'daily overdue post-closing alerts removed');
assert.ok(!/tileHtml\('pc-overdue'/.test(app), 'overdue tile removed');
['Next call block', 'Total assigned', "'Completed'", "'Remaining'", "'Completion'"].forEach(x => assert.ok(app.includes(x), x));
assert.ok(app.includes("accept=\".xlsx,.xls,.csv\"") && app.includes("'drop'") && app.includes('Last successful upload'), 'Data Hub upload: xlsx/csv, drag and drop, last upload');
assert.ok(app.includes("['postclose', '30/60/90 calls']") && app.includes("apiAct('core_api_call_blocks'"), 'Production Command campaign tab with schedule editing');
assert.ok(app.includes('Monthly post-closing') === false, 'old monthly schedule text removed');
const sql = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261217150000_core_postclose_call_campaigns.sql'), 'utf8');
assert.ok(/core_active_lps\(\) returns text\[\][^;]*'Gavin','Karen','Osgood','Said','Isaak'/.test(sql), 'database roster excludes Jordan');
assert.ok(!/borrower|loan_number/.test(sql.slice(sql.indexOf('core_api_postclose_summary() returns'), sql.indexOf('grant execute on function public.core_api_postclose_summary'))), 'public summary has no borrower data');
console.log('postclose campaign tests passed');
