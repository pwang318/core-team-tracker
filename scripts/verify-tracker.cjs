'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const html = fs.readFileSync('index.html', 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
let checked = 0;
const errors = [];
for (const [index, script] of scripts.entries()) {
  if (/\bsrc\s*=/.test(script[1])) continue;
  if (/\btype\s*=\s*["'](?:application\/json|text\/plain)/i.test(script[1])) continue;
  const id = /\bid\s*=\s*["']([^"']+)/i.exec(script[1])?.[1] ?? 'unnamed';
  try { new vm.Script(script[2], { filename: `inline-script-${index}-${id}.js` }); checked++; }
  catch (error) { errors.push(`Script ${index} (${id}): ${error.message}`); }
}
const staticMarkup = html
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
const ids = [...staticMarkup.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]);
const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
if (duplicates.length) errors.push('Duplicate static HTML IDs: ' + [...new Set(duplicates)].join(', '));
for (const id of ['view-lp', 'view-facetime', 'view-data-hub', 'view-snapshot', 'view-production-manager', 'v56Summary', 'v56Rows']) {
  if (!html.includes(`id="${id}"`) && !html.includes(`id=\'${id}\'`)) errors.push('Required tracker ID missing: ' + id);
}
// Business rule regression: co-marketing aliases identify the same agent, and
// leads shared by multiple roster aliases must count exactly once.
const rosterFn = html.match(/function coMktLeadsForRoster\(roster\)\{[\s\S]*?\n\}/)?.[0];
assert(rosterFn, 'Co-marketing roster calculator missing');
const billingContext = {
  coMktLeadKeysByName: {
    'AGENT A': new Set(['L1', 'L2']),
    'A ALIAS': new Set(['L2', 'L3']),
    'AGENT B': new Set(['L3', 'L4']),
  },
  coMktClosedCounts: {'AGENT A': 2, 'A ALIAS': 1, 'AGENT B': 1},
};
vm.runInNewContext(rosterFn, billingContext);
const billing = billingContext.coMktLeadsForRoster([
  {name:'Agent A', alias:'A Alias', spend:250},
  {name:'Agent B', spend:250}
]);
assert.equal(billing.total, 4, 'Lead keys must be counted once across aliases and team members');
assert.equal(billing.perAgent[0].leads, 3, 'Unique referrals under both names must be retained');
assert.equal(billing.perAgent[1].leads, 1, 'Shared lead must not be double-counted');
assert.equal(billing.closed, 3, 'Aliases must not double-count closings');
assert(html.includes('co_marketing_partners?status=eq.active&select=partner_name,agent_roster'), 'Verified billing roster must feed co-marketing flags');
assert(html.includes('Edit partner spend · expand only when needed'), 'Co-marketing quick spend table should not dominate the default view');
assert(html.includes('Leave it blank if you only track the partner total.'), 'Co-marketing should distinguish partner billing from unallocated agent spend');
const paceFn = html.match(/function coMktPaceMetrics\(spend,leads,asOf\)\{[\s\S]*?\n\}/)?.[0];
assert(paceFn, 'Co-marketing pacing calculator missing');
const paceContext={};
vm.runInNewContext(paceFn,paceContext);
const onNov5=new Date('2026-11-05T12:00:00');
const missingSpend=paceContext.coMktPaceMetrics(0,0,onNov5);
assert.equal(missingSpend.status,'Spend not entered','Missing spend must not be flagged as low performance');
const oneThousand=paceContext.coMktPaceMetrics(1000,3,onNov5);
assert.equal(oneThousand.expected,4,'$1,000 must expect four leads per month');
assert.equal(oneThousand.minimum,4,'80% goal must round up to four whole leads');
assert.equal(oneThousand.fullPct,75,'Three out of four is 75% full-month attainment');
assert.equal(oneThousand.status,'On track MTD','November 5 should use elapsed-month pacing');
assert.equal(paceContext.coMktPaceMetrics(1000,4,onNov5).status,'Monthly goal met','Four leads must satisfy monthly goal');
assert.equal(paceContext.coMktPaceMetrics(1000,0,onNov5).status,'Behind MTD pace','Zero leads should be behind pace');
assert(html.includes('if(lp==="Isaak")return [];'), 'LP1 must not receive realtor FaceTime tasks');
assert(!/lp-source-freshness|ct-snapshot-freshness|snapshot-live-status|Live Snapshot synced from current server data/.test(html), 'Team Snapshot must not render freshness or redundant sync notices');
assert(html.includes('id="snapshot-live-refresh" onclick="refreshSnapshotFresh(this)"'), 'Team Snapshot must keep the manual refresh button');
assert(html.includes("if(owner!==lp)return false;"), 'Tuesday exports must match completions only to their actual LP owner');
assert(html.includes("meta(a.notes,'TUE_PLAN_LANE')==='LP_TXN'"), 'LP Tuesday export must not include RM listing-agent plan rows');

assert(html.includes("if(cls==='NEW_BUILD'&&((closing&&closing<todayIso)||"), 'LP new-build queue must exclude closed files');
assert(html.includes("meta(p.notes,'TXN_LOAN_STATUS')"), 'Manager new-build queue must honor loan status');
assert(html.includes('Ownership conflict — review'), 'Conflicting LP lead ownership must not be silently assigned');
assert(html.includes('id="lp-pb-reconciliation"'), 'Power BI Data Hub must reconcile source rows with unique agent profiles');
assert(!html.includes('wb-Leads" data-route')&&!html.includes('id="pm-overdue-export-btn"'), 'Unused lead pages were retired Dec 2026');
assert(html.includes('velocify_coverage?select=last_full_month'), 'Scorecard leads must use the last full month uploaded');
assert(html.includes('source records are retained pending Velocify confirmation'), 'Do not silently erase contested Velocify rows');
const uniqueFn = html.match(/function ctUniqueVelocifyReferralRows\(rows\)\{[\s\S]*?\n\}/)?.[0];
assert(uniqueFn, 'Velocify lead deduplication missing');
const leadContext = {
  ctIsLeadAppConverted(v){return String(v.status||'').toLowerCase()==='started';},
  ctIsLeadResolved(v){return /bad lead|do not qualify/i.test(String(v.status||''));}
};
vm.runInNewContext(uniqueFn,leadContext);
const leadResult=leadContext.ctUniqueVelocifyReferralRows([
  {lead_key:'same',lp_user:'Said',status:'Started',created_at:'2026-11-02T00:00:00Z'},
  {lead_key:'same',lp_user:'Jordan',status:'Started',created_at:'2026-11-02T00:00:00Z'},
  {lead_key:'bad-conflict',lp_user:'Said',status:'Started',created_at:'2026-11-02T00:00:00Z'},
  {lead_key:'bad-conflict',lp_user:'Said',status:'Bad Lead / Fake Data',created_at:'2026-11-02T00:00:00Z'}
]);
assert.equal(leadResult.length,2,'Duplicate lead keys must count once');
assert.equal(leadResult[0].lp_user,'Ownership conflict — review','Conflicting LP owner must be flagged');
assert.equal(leadResult[1].status,'Started','An undated bad-lead duplicate cannot erase proof an application started');


assert(html.includes('active_partner_rows:officialTotal,score_partner_rows:scorePartners'),'LP must use shared official Power BI total, not managed roster count');
assert(html.includes('const official={A:receipt.A,B:receipt.B,C:receipt.C},officialTotal=official.A+official.B+official.C;'),'Official total must equal A+B+C; Channel is a subset');
assert(html.includes("String(logs[0].errors||'0')!=='0'"),'Only successful shared Power BI reports may be used');
assert(html.includes("if(!live.verified){const tiers=live.source_levels||{};host.innerHTML="),'LP scorecard must show raw counts but withhold weighted results on unmatched Power BI imports');
assert(html.includes('profile_rows:rows.length'),'LP must expose matched profile count separately from import rows');assert(html.includes('record_match_verified:reconciliation.matched'),'Keep verified record-level matching separate from acknowledged historical exceptions');
assert(html.includes('managed_active_rows:managed.length'),'Managed relationship count must stay separate from official report totals');
assert(html.includes('var total=live?Number(live.active_partner_rows):null;'),'LP summary displays successful source report totals, never a browser or managed count');
assert(html.includes("(total===null?'—':total)"),'LP summary must withhold missing source totals');
assert(html.length > 100000, 'Tracker file unexpectedly truncated');
// CORE execution module (Tuesday Updates, 30/60/90 calls, Command Center, 2027 Plan)
const imports = scripts.flatMap(m => { const src=/\bsrc\s*=\s*["']([^"']+)/i.exec(m[1]); return src ? [src[1].split('?')[0]] : []; });
for (const path of ['./core/core-logic.js','./core/core-app.js','./ui/director-only-warnings.js']) {
  assert.equal(imports.filter(s => s === path).length, 1, path + ' must load exactly once');
}
assert(imports.indexOf('./core/core-logic.js') < imports.indexOf('./core/core-app.js'), 'CORE logic must load before CORE app');
assert(!html.includes('CT_INCOME_WORKSHEET_B64'), 'Income worksheet must be an on-demand binary asset');
assert.equal(fs.readFileSync('assets/Income-Worksheet-Macro-Free.xlsx').subarray(0,4).toString('hex'),'504b0304','Worksheet ZIP signature');
assert(fs.existsSync('assets/jszip-3.10.1.min.js'),'Word export library must be available locally');
assert(!scripts.some(m=>m[1].includes('ct-portfolio-word-zip')), 'Word ZIP library must not load on initial render');
assert.equal((html.match(/xlsx\.full\.min\.js/g)||[]).length,2,'Only the shared Excel loader may specify CDN URLs');
assert(html.trimEnd().endsWith('</body>\n</html>'),'All scripts and styles must precede the closing document tags');
for (const f of ['core/core-logic.js', 'core/core-app.js', 'core/core-app.css']) {
  assert(fs.existsSync(f), 'Missing ' + f);
  if (f.endsWith('.js')) { try { new vm.Script(fs.readFileSync(f, 'utf8'), { filename: f }); } catch (e) { errors.push(f + ': ' + e.message); } }
}
const coreApp = fs.readFileSync('core/core-app.js', 'utf8');
assert(!coreApp.includes('xlsx.full.min.js'),'CORE uploads must use the shared Excel loader');
assert(!/service_role/i.test(coreApp + html), 'No service-role key may appear in browser code');
assert(!/rest\/v1\/core_/.test(coreApp), 'Borrower tables must only be reached through key-checked core_api functions');
assert(!/sample|demo data|fixture/i.test(coreApp.replace(/\/\*[\s\S]*?\*\//g, '')), 'No sample-data workflow in production code');

// RM outcome metrics: only confirmed outcomes qualify; drilldowns must use the same predicates.
const rmBlock=scripts.find(m=>m[1].includes('ct-v72-rm-alignment'));
assert(rmBlock,'RM outcome script missing');
const rmCode=rmBlock[2];
const rmStart=rmCode.indexOf('const V72_PHONE_TYPES=');
const rmEnd=rmCode.indexOf('function v72DecodeRmPeople');
assert(rmStart>=0&&rmEnd>rmStart,'RM outcome functions missing');
const rmContext={window:{}};
vm.runInNewContext(rmCode.slice(rmStart,rmEnd),rmContext);
const receiptFixture=vm.runInNewContext(rmCode.slice(rmStart,rmEnd)+'\n({parse:ctV72ParseReceipt,reconcile:ctV72ReceiptReconciliation})',{window:{}});
const stamp='2026-12-04T17:13:04.036Z',levels={Channel:2,A:19,B:18,C:98};
const receipt=receiptFixture.parse('core-team-tracker;raw=136;Channel=2;A=19;B=18;C=98;blank=1;profileStamp='+encodeURIComponent(stamp)+';reportVerified=1;profileReconciliation=verified',stamp);
assert.equal(receiptFixture.reconcile(receipt,levels,135,Date.parse(stamp)).verified,true);
assert.equal(receiptFixture.reconcile(receipt,{...levels,A:18,B:19},135,Date.parse(stamp)).verified,false,'Identical total with wrong tier counts must not pass');
assert.equal(receiptFixture.reconcile(receipt,{...levels,C:95},132,Date.parse(stamp)).verified,false,'Three missing rows must not pass automatically');
assert.equal(receiptFixture.reconcile({...receipt,profile_reconciliation:'pending'},levels,135,Date.parse(stamp)).verified,false,'Pending profile reconciliation must withhold score');
assert.equal(receiptFixture.reconcile(receipt,levels,135,Date.parse(stamp)+180000).verified,false,'Stale import stamp must withhold score');
assert.equal(receiptFixture.reconcile(receipt,{...levels,Channel:1},135,Date.parse(stamp)).verified,false,'Wrong Channel count must not pass');
const record=(act_type,outcome)=>({act_type,outcome});
const rows=[
 record('Agent Talk-to','Left voicemail'),record('Agent Talk-to','Voicemail'),
 record('Agent Talk-to','Positive'),record('Listing Agent Update','Reached / talked'),
 record('CTC Call','No answer'),record('Agent Talk-to','Requires follow-up'),
 record('Agent Talk-to','Meeting Scheduled'),record('New Realtor Meeting','Meeting Scheduled'),
 record('New Realtor Meeting','Meeting Held'),record('Partner Meeting','Positive'),
 record('Break Breads','No answer'),record('Reconnect Outreach','Completed non-call task'),
 record('Cold Calls','Left voicemail'),
 {...record('Agent Talk-to','Positive'),notes:'📱 text reply'},
 {...record('Agent Talk-to','Talked with agent + sent follow-up text'),notes:'☎ call'}
];
const metrics=rmContext.window.ctV72WeeklyMetrics(rows,rows);
assert.equal(metrics.partnerConversations,2,'Only confirmed live relationship conversations count; transactions and text are separate');
assert.equal(metrics.transactionConversations,1,'Confirmed transaction calls count separately');
assert.equal(metrics.partnerMeetings,2,'Only held meetings count, including verified legacy Positive outcome');
assert.equal(metrics.teamNewMeetings,1,'Booked meetings must not count as held');
assert.equal(metrics.meaningfulContacts,5,'Meaningful contact excludes attempts and unverified outcomes');
assert.equal(metrics.coldCalls,1,'Unanswered cold calls still count as attempts');
assert.equal(metrics.meetingsScheduled,2,'Booked meetings are reported separately');
const filterCode=rmCode.match(/const v72WeeklyFilters=\{[\s\S]*?\n\};/)?.[0];
assert(filterCode,'RM drilldown filters missing');
const filters=vm.runInNewContext(rmCode.slice(rmStart,rmEnd)+'\n'+filterCode+'\nv72WeeklyFilters',{window:{}});
assert.equal(filters.conversations(rows).length,metrics.partnerConversations,'Conversation drilldown must match tile');
assert.equal(filters.transactionConversations(rows).length,metrics.transactionConversations,'Transaction drilldown must match tile');
assert.equal(filters.partner(rows).length,metrics.partnerMeetings,'Meeting drilldown must match tile');
assert.equal(filters.teamNew(rows,rows).length,metrics.teamNewMeetings,'Team meeting drilldown must match tile');
assert(rmCode.includes('Weekly activity unavailable. Refresh to retry; no zero totals substituted.'),'Failed activity fetch must not render false zero counts');

if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Tracker static checks passed: ${checked} JavaScript blocks, ${ids.length} unique page IDs, core sections present.`);
}

// Regression: the UI's actual LP2 config and fallback metrics must agree, and
// legacy counts must not be reclassified as received CCRs.
const lpscBlock=html.slice(html.indexOf('const LPSC_TEAM_LPS='),html.indexOf('// ── RELATIONSHIP MANAGER TAB (Amanda)'));
const lpscTotals=html.slice(html.indexOf('function lpscGetTotal('),html.indexOf('function lpscFmtRange('));
const nodes=new Map(),node=id=>{if(!nodes.has(id))nodes.set(id,{textContent:'',innerHTML:'',style:{}});return nodes.get(id)};
const ctx={document:{getElementById:node,querySelectorAll:()=>[]},setTimeout:()=>0,console};
vm.createContext(ctx);
vm.runInContext(lpscBlock+'\n'+lpscTotals,ctx);
const ui=vm.runInContext('({map:LPSC_METRICS_MAP,team:lpscTeamGoals(),active:LPSC_TEAM_LPS})',ctx);
const fallback=require('../core/core-logic.js');
// Departed LPs stay in fallback.LPS for historical loan attribution but leave the active scorecard.
assert.ok(!ui.active.includes('Jordan')&&!ui.map.Jordan,'Jordan must not be on the active scorecard');
for(const lp of ui.active){
  assert.deepEqual(JSON.parse(JSON.stringify(ui.map[lp])),fallback.scorecardMetrics(lp));
}
// Team weekly totals follow the active LP2 roster (four LP2s after Jordan's departure, Dec 17 2026).
assert.equal(ui.team.apps_1003,50);
assert.equal(ui.team.pre_approvals,24);
assert.equal(ui.team.contracts,16);
assert.equal(ui.team.ccrs_received,4);
vm.runInContext("lpscCurrentLP='Gavin';lpscEditData={referred_leads_Mon:9,past_client_talks_Mon:7};lpscRenderEditTable()",ctx);
const editor=node('lpsc-edit-body').innerHTML;
assert(editor.includes('Applications (1003s)')&&editor.includes('CCRs received')&&editor.includes('% Goal')&&editor.includes('Remaining'));
assert(!editor.includes('data-key="referred_leads"')&&!editor.includes('data-key="past_client_talks"'));
assert(!editor.includes('data-day="Sat"')&&!editor.includes('data-day="Sun"'));
vm.runInContext("lpscEditInput({value:'2',getAttribute:a=>a==='data-key'?'ccrs_received':'Mon'})",ctx);
assert.equal(node('lpsc-pct-ccrs_received').textContent,'200%');
assert.equal(node('lpsc-remaining-ccrs_received').textContent,0);
assert.equal(node('lpsc-mobile-total-ccrs_received').textContent,'2 / 1 · 200% · 0 left');
assert.equal(vm.runInContext('lpscEditData.referred_leads_Mon',ctx),9);
assert.equal(vm.runInContext('lpscEditData.past_client_talks_Mon',ctx),7);
vm.runInContext("lpscEditInput({value:'',getAttribute:a=>a==='data-key'?'ccrs_received':'Mon'})",ctx);
assert.equal(vm.runInContext("Object.hasOwn(lpscEditData,'ccrs_received_Mon')",ctx),false);
vm.runInContext("lpscCurrentLP='Isaak';lpscEditData={};lpscRenderEditTable()",ctx);
assert(node('lpsc-edit-body').innerHTML.includes('data-day="Sat"'));
assert(node('lpsc-edit-body').innerHTML.includes('data-key="realtor_calls"'));
assert(!node('lpsc-edit-body').innerHTML.includes('data-key="ccrs_received"'));
vm.runInContext("lpscCurrentLP='Gavin';lpscEditData={apps_1003_Sat:2};lpscRenderEditTable()",ctx);
assert(node('lpsc-edit-body').innerHTML.includes('data-day="Sat"'));
console.log('LP2 scorecard UI goal, progress, data retention, role and historical-weekend tests passed.');
