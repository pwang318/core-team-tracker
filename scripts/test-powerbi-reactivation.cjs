'use strict';
// Power BI → Amanda Reactivation: matching, 90-day dormancy, protections, review routing and guards.
// Database behaviour (atomic transfer, idempotency, rollback) is covered end to end in
// test-reactivation-e2e.cjs and test-reactivation-migration.cjs against a real PostgreSQL.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const R=require('../core/powerbi-reactivation.js');

// Name normalization and verified aliases
assert.equal(R.canonicalKey('SHAYNE D. BOYD'),R.canonicalKey('Shayne Boyd'));
assert.equal(R.canonicalKey('Heather Minor'),R.canonicalKey('HEATHER HENRY-MINOR'));
assert.equal(R.canonicalKey('HEATHER HENRY- MINOR'),R.canonicalKey('Heather Henry-Minor'));
assert.equal(R.canonicalKey('Payne, Donald Jr.'),R.canonicalKey('DONALD PAYNE JR'));
assert.equal(R.canonicalKey('  José   García '),'jose garcia');
assert.equal(R.canonicalKey('JORDAN HOLLIBAUGH'),R.canonicalKey('Jordan Holibaugh'),'Holibaugh confirmed 12/17');
assert.equal(R.canonicalKey('Present Agent 1')===R.canonicalKey('Present Agent 2'),false,'digits are not initials');
const idx=R.buildReportIndex(['MEGAN LYNCH','SHAYNE BOYD','HEATHER HENRY-MINOR','YVETTA HARRISON','YVETTE HARRISON','KATHERINE DE LA ROSA']);
assert.equal(R.matchAgent('Megan  Lynch',idx).status,'present');
assert.equal(R.matchAgent('Shayne D. Boyd',idx).status,'present');
assert.equal(R.matchAgent('Yvetta',idx).status,'present','Yvetta is confirmed as Yvetta Harrison');
assert.equal(R.matchAgent('Megan',idx).status,'uncertain','first-name-only records are never moved automatically');
assert.equal(R.matchAgent('Katherine Rosa',idx).status,'uncertain');
assert.equal(R.matchAgent('Kevin Speart',R.buildReportIndex(['Kevin Speert'])).status,'uncertain','spelling variants are confirmed, not moved');
assert.equal(R.matchAgent('Calum Dilbert',idx).status,'missing');
assert.deepEqual(R.LPS,['Gavin','Karen','Osgood','Said'],'active LP2 roster');

// 90-day dormancy boundary (whole days, time-zone independent)
const today='2026-12-14';
const ev=(row,profile,leads)=>R.businessEvidence(row,profile,leads,today);
assert.equal(ev({'Latest Close':'2026-09-15'}).days,90);assert.equal(ev({'Latest Close':'2026-09-15'}).dormant,false,'exactly 90 days ago is still within the window');
assert.equal(ev({'Latest Close':'2026-09-14'}).dormant,true,'91 days ago is dormant');
assert.equal(ev({'Latest Lead (In Velocify)':'2026-12-01'}).dormant,false);
assert.equal(ev({'Latest File Started':'2026-10-01'}).dormant,false,'file started counts');
assert.equal(ev({'Latest Contract':'2026-11-01'}).dormant,false,'contract counts');
assert.equal(ev({'Latest Close':46005}).latest.date,'2025-12-14','Excel serial dates are read');
assert.equal(ev({'Latest Close':'2027-01-10','Latest Lead (In Velocify)':'2026-01-01'}).dormant,false,'scheduled closing = active');
assert.equal(ev({'Active Prequals':1,'Latest Lead (In Velocify)':'2026-01-01'}).dormant,false,'active preapproval = active');
assert.equal(ev({'Active In Pipeline':'2','Latest Lead (In Velocify)':'2026-01-01'}).dormant,false,'pipeline = active');
assert.equal(ev(null,{latest_close_date:'2026-11-30'}).dormant,false,'last known profile dates count when the agent is missing from the report');
assert.equal(ev(null,null,[{date_added:'2026-12-10',status:'New'}]).dormant,false,'a recent referred lead counts');
assert.equal(ev(null,null,[{date_added:'2026-12-10',status:'Fake Lead'}]).dormant,true,'junk leads do not');
assert.equal(ev(null,null,[]).dormant,true,'no evidence at all = dormant');

// Planning
const D90='2026-09-14',RECENT='2026-12-01';
const filler=Array.from({length:60},(_,i)=>'ACTIVE AGENT '+i);
const row=(Agent,o)=>Object.assign({LO:'DANIEL SA',Agent,Level:'C','Total Leads Past Year':1,'Closed Past Year':0,'Latest Lead (In Velocify)':RECENT},o||{});
const rows=filler.map(n=>row(n)).concat([
  row('Dormant On Report',{'Latest Lead (In Velocify)':D90}),
  row('Recent On Report'),
  row('Pipeline On Report',{'Latest Lead (In Velocify)':D90,'Active In Pipeline':1}),
  row('Nyny On Report',{'Latest Lead (In Velocify)':D90}),
  row('Removed Reappears'),
  row('Megan Lynch')
]);
const report=R.reportFromRows(rows,today);
const P=n=>({agent_name:n,relationship_type:'realtor'});
const ctx={
 assignments:[
  {agent_name:'Dormant On Report',lp:'Gavin',level:'C'},
  {agent_name:'Recent On Report',lp:'Gavin',level:'C'},
  {agent_name:'Pipeline On Report',lp:'Karen',level:'B'},
  {agent_name:'Nyny On Report',lp:'Karen',rm:'Nyny',level:'A'},
  {agent_name:'Missing Dormant',lp:'Said',level:'C',closed_past_year:2},
  {agent_name:'Missing But Recent',lp:'Said',level:'C'},
  {agent_name:'Builder Pat',lp:'Said',level:'C'},
  {agent_name:'Sam Cooper Teammate',lp:'Said',level:'C'},
  {agent_name:'Gone Inactive',lp:'Osgood',level:'C'},
  {agent_name:'Open Buyer',lp:'Osgood',level:'B'},
  {agent_name:'Closing Soon',lp:'Osgood',level:'B'},
  {agent_name:'Flagged Agent',lp:'Karen',level:'C'},
  {agent_name:'Excepted Agent',lp:'Karen',level:'C'},
  {agent_name:'Committed Agent',lp:'Karen',level:'C'},
  {agent_name:'Dnc Agent',lp:'Gavin',level:'C'},
  {agent_name:'Dir Archived',lp:'Gavin',level:'C'},
  {agent_name:'No Profile Person',lp:'Gavin',level:'C'},
  {agent_name:'Megan',lp:'Gavin',level:'C'},
  {agent_name:'Twin One',lp:'Osgood',level:'C'},{agent_name:'TWIN ONE',lp:'Said',level:'C'},
  {agent_name:'Already Amanda',lp:'Unassigned',rm:'Amanda',level:'C'},
  {agent_name:'Removed Reappears',lp:'__REMOVED__',level:'C'},
  ...filler.slice(0,30).map(n=>({agent_name:n,lp:'Gavin',level:'C'}))
 ],
 profiles:[P('Dormant On Report'),P('Recent On Report'),P('Pipeline On Report'),P('Nyny On Report'),
  Object.assign(P('Missing Dormant'),{latest_close_date:'2026-03-01',closes_past_year:2,total_leads_past_year:4}),
  Object.assign(P('Missing But Recent'),{latest_lead_date:'2026-11-20'}),
  {agent_name:'Builder Pat',relationship_type:'builder'},{agent_name:'Sam Cooper Teammate',brokerage:'Sam Cooper Team'},
  {agent_name:'Gone Inactive',relationship_status:'inactive'},P('Open Buyer'),P('Closing Soon'),P('Flagged Agent'),P('Excepted Agent'),P('Committed Agent'),
  Object.assign(P('Dnc Agent'),{do_not_contact:true}),P('Dir Archived'),P('Megan'),P('Twin One'),P('Removed Reappears')],
 leads:[{referral_partner_name:'Open Buyer',status:'Nurture - Contacted',date_added:'2026-06-01',last_update:'2026-11-20'},
  {referral_partner_name:'Closing Soon',status:'Pre-Closing',date_added:'2026-05-01',last_update:'2026-11-30'}],
 flags:[{agent_name:'Flagged Agent',resolved:false}],followups:[],
 openWork:[{agent_name:'Committed Agent',owner:'Amanda',source:'Follow-up',work_date:'2026-12-18'}],
 ledger:[{agent_name:'Excepted Agent',status:'exception',reason:JSON.stringify({note:'Director approved'})}],
 openTasks:[],directory:[{id:'d1',name:'Dir Archived',lp:'Gavin',archived:true}]
};
const p=R.plan(ctx,report,{today});
const names=a=>a.map(x=>x.name).sort();
assert.deepEqual(names(p.moves),['Dormant On Report','Missing Dormant'],'only dormant, unprotected, unambiguous relationships move');
assert.ok(p.moves.find(m=>m.name==='Dormant On Report').inReport,'appearing on Power BI does not protect a dormant agent');
assert.deepEqual(names(p.active),[...filler.slice(0,30),'Missing But Recent','Pipeline On Report','Recent On Report'].sort(),'recent business or pipeline keeps the LP, even when missing from the report');
const prot=Object.fromEntries(p.protected.map(x=>[x.name,x.reasons.join('; ')]));
assert.deepEqual(Object.keys(prot).sort(),['Builder Pat','Closing Soon','Committed Agent','Dir Archived','Dnc Agent','Excepted Agent','Flagged Agent','Gone Inactive','Nyny On Report','Open Buyer','Sam Cooper Teammate'].sort());
assert.match(prot['Nyny On Report'],/Director-owned/);assert.match(prot['Builder Pat'],/builder/i);assert.match(prot['Sam Cooper Teammate'],/Strategic/);
assert.match(prot['Gone Inactive'],/Archived/);assert.match(prot['Closing Soon'],/Active transaction/);assert.match(prot['Open Buyer'],/Pending referral/);
assert.match(prot['Committed Agent'],/Open commitment/);assert.match(prot['Excepted Agent'],/exception/);
assert.match(prot['Dir Archived'],/Archived in Partner Directory/);assert.match(prot['Dnc Agent'],/Do not contact/);
const rev=Object.fromEntries(p.review.map(x=>[x.name,x.kind]));
assert.deepEqual(rev,{'No Profile Person':'no profile','Megan':'name match','Twin One':'duplicate','TWIN ONE':'duplicate'},'ambiguous relationships go to Director review');
assert.equal(p.uncertain,p.review);assert.equal(p.restores.length,0,'nothing is ever restored automatically');
assert.equal(p.moves[0].name,'Missing Dormant','historically productive relationships first');
assert.equal(p.moves[0].task_date,today);
assert.equal(p.after.Said,p.before.Said-1);assert.equal(p.lpTotalAfter,p.lpTotal-2);assert.equal(p.blocked,'');
assert.ok(!('Unassigned' in p.before)&&!p.moves.some(m=>m.name==='Already Amanda'),'already-unassigned relationships are not planned again');
assert.ok(!p.moves.concat(p.protected,p.review,p.active).some(m=>m.name==='Removed Reappears'),'a removed relationship stays removed when it reappears on Power BI');
// Repeated planning is stable (idempotent).
assert.deepEqual(names(R.plan(ctx,report,{today}).moves),names(p.moves));

// Guards
assert.equal(R.validateReport(report,null,{today}).ok,true);
assert.equal(R.validateReport({index:R.buildReportIndex(['A B','C D']),asOf:'2026-12-03'},null,{today}).ok,false,'tiny/partial upload is rejected');
assert.equal(R.validateReport(report,{named:140,as_of:'2026-12-03'},{today}).ok,false,'far fewer rows than last accepted report');
assert.equal(R.validateReport({index:R.buildReportIndex(filler.concat(filler.map(n=>n+' X'))),asOf:'2026-11-01'},{named:100,as_of:'2026-12-03'},{today}).ok,false,'older report');
assert.equal(R.validateReport({index:R.buildReportIndex(filler),asOf:'2026-12-03',headers:['Agent','Level']},null,{today}).ok,false,'missing columns');
const big={assignments:Array.from({length:10},(_,i)=>({agent_name:'P'+i+' Q',lp:'Gavin'})),profiles:Array.from({length:10},(_,i)=>P('P'+i+' Q')),leads:[],ledger:[],openTasks:[]};
assert.ok(R.plan(big,{index:R.buildReportIndex(['X Y'])},{today}).blocked,'mass reassignment is blocked');

// Execution requires a verified batch and the database functions; otherwise nothing is written.
(async()=>{
 const writes=[];const api={get:async()=>[],post:async(p,b)=>{writes.push(p);return [b];},patch:async(p,b)=>{writes.push(p);return [b];}};
 await assert.rejects(R.execute(api,p,report,{}),/verified Power BI import batch/);
 const noFn={...api,rpc:async()=>{throw new Error('Could not find the function public.rx_apply_transfer (PGRST202)');}};
 const res=await R.execute(noFn,p,report,{batchId:'b1'});
 assert.equal(res.moved.length,0);assert.ok(res.safeguardsMissing);assert.match(res.errors[0].error,/not installed/);
 assert.equal(writes.length,0,'no direct table writes, ever');
 assert.deepEqual(await R.autoRunIfNew(),{skipped:'Reconciliation now runs only after a verified Power BI upload in the LP tracker.'},'timer-based reconciliation is retired');
 const a1=await R.batchChecksum(rows),a2=await R.batchChecksum(rows.slice().reverse());
 assert.equal(a1,a2,'row order does not change the fingerprint');assert.notEqual(a1,await R.batchChecksum(rows.slice(1)));
 // Source: the module never writes tables directly.
 const src=fs.readFileSync(path.join(__dirname,'../core/powerbi-reactivation.js'),'utf8');
 assert.ok(!/api\.(post|patch)\(/.test(src),'all writes go through the database functions');
 console.log('powerbi-reactivation tests passed');
})().catch(e=>{console.error(e);process.exit(1);});

// LP tracker: module loads before the hook; reconciliation runs after the verified sync with the upload rows.
{const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8'),hook=fs.readFileSync(path.join(__dirname,'../core/reactivation-hook.js'),'utf8');
 assert.ok(html.indexOf('core/powerbi-reactivation.js')>0&&html.indexOf('core/powerbi-reactivation.js')<html.indexOf('core/reactivation-hook.js'),'module loads before the upload hook');
 const i=html.indexOf('window.lpReconcileReactivation({');assert.ok(i>html.indexOf('lpWriteHealthSnapshots();'),'reconciliation runs after the verified upload sync');
 assert.ok(html.slice(i,i+200).includes('rows:validPbRows'),'the verified upload rows are passed in');
 assert.ok(html.lastIndexOf('livePbSummary.verified',i)>0,'only when the server read-back verified the upload');
 assert.ok(hook.includes('registerBatch')&&hook.includes("rpc:"),'hook registers a batch and calls database functions');
 console.log('upload hook tests passed');}
// Duplicate suggestions (Director review only)
{const d=R.findDuplicates([{agent_name:'Heather Minier',lp:'Osgood'},{agent_name:'HEATHER HENRY-MINOR',lp:'Karen'},{agent_name:'Sarah Shumaker',lp:'Unassigned'},{agent_name:'SARAH SCHUMAKER',lp:'Unassigned'}],[]);
 assert.equal(d.length,2);assert.equal(d.find(g=>/schumaker/.test(g.key)).keep.agent_name,'SARAH SCHUMAKER','suggested keeper is the confirmed spelling');
 console.log('duplicate suggestion tests passed');}
