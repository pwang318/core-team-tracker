'use strict';
// Power BI → Amanda Reactivation reconciliation: matching, protections, guards and idempotency.
const assert=require('node:assert/strict');
const R=require('../core/powerbi-reactivation.js');

// Name normalization and verified aliases
assert.equal(R.canonicalKey('SHAYNE D. BOYD'),R.canonicalKey('Shayne Boyd'));
assert.equal(R.canonicalKey('Heather Minor'),R.canonicalKey('HEATHER HENRY-MINOR'));
assert.equal(R.canonicalKey('HEATHER HENRY- MINOR'),R.canonicalKey('Heather Henry-Minor'));
assert.equal(R.canonicalKey('Payne, Donald Jr.'),R.canonicalKey('DONALD PAYNE JR'));
assert.equal(R.canonicalKey('  José   García '),'jose garcia');

const idx=R.buildReportIndex(['MEGAN LYNCH','SHAYNE BOYD','HEATHER HENRY-MINOR','YVETTA HARRISON','YVETTE HARRISON','KATHERINE DE LA ROSA']);
assert.equal(R.matchAgent('Megan  Lynch',idx).status,'present');
assert.equal(R.matchAgent('Shayne D. Boyd',idx).status,'present');
assert.equal(R.matchAgent('Heather Minor',idx).status,'present');
assert.equal(R.matchAgent('Yvetta',idx).status,'present','Yvetta is confirmed as Yvetta Harrison and stays with her LP');
assert.equal(R.matchAgent('Megan',idx).status,'uncertain','other first-name-only records are never moved automatically');
assert.equal(R.matchAgent('Katherine Rosa',idx).status,'uncertain');
assert.equal(R.matchAgent('Calum Dilbert',idx).status,'missing');

// Planning
const many=Array.from({length:60},(_,i)=>'PRESENT AGENT '+i);
const report={index:R.buildReportIndex(many.concat(['MEGAN LYNCH'])),asOf:'2026-12-03',source:'test'};
const today='2026-12-08';
const ctx={
 assignments:[
  {agent_name:'Megan Lynch',lp:'Gavin',rm:'Nyny',level:'A'},
  {agent_name:'Lapsed Producer',lp:'Gavin',rm:'Nyny',level:'A',closed_past_year:5},
  {agent_name:'Lapsed Small',lp:'Karen',rm:null,level:'C'},
  {agent_name:'Builder Pat',lp:'Said',rm:'Nyny',level:'C'},
  {agent_name:'Sam Cooper Teammate',lp:'Said',rm:'Nyny',level:'C'},
  {agent_name:'Gone Inactive',lp:'Jordan',rm:'Amanda',level:'C'},
  {agent_name:'Open Buyer',lp:'Osgood',rm:'Amanda',level:'B'},
  {agent_name:'Closing Soon',lp:'Osgood',rm:'Amanda',level:'B'},
  {agent_name:'Old Funding',lp:'Osgood',rm:'Amanda',level:'C'},
  {agent_name:'Flagged Agent',lp:'Karen',rm:'Amanda',level:'C'},
  {agent_name:'Excepted Agent',lp:'Karen',rm:'Amanda',level:'C'},
  {agent_name:'Already Amanda',lp:'Unassigned',rm:'Amanda',level:'C'},
  {agent_name:'Removed One',lp:'__REMOVED__',rm:'Amanda',level:'C'},
  ...many.slice(0,40).map(n=>({agent_name:n,lp:'Jordan',rm:'Amanda',level:'C'}))
 ],
 profiles:[
  {agent_name:'Builder Pat',relationship_type:'strategic_partner',strategic_partner_category:'Builder / Developer'},
  {agent_name:'Sam Cooper Teammate',brokerage:'Sam Cooper Team'},
  {agent_name:'Gone Inactive',relationship_status:'inactive'},
  {agent_name:'Lapsed Producer',powerbi_level:'A',closes_past_year:5,total_leads_past_year:12,latest_close_date:'2026-05-01'}
 ],
 leads:[
  {referral_partner_name:'Open Buyer',status:'Nurture - Contacted',last_update:'2026-11-20'},
  {referral_partner_name:'Closing Soon',status:'Pre-Closing',last_update:'2026-11-30'},
  {referral_partner_name:'Old Funding',status:'Funding',last_update:'2026-04-13'},
  {referral_partner_name:'Lapsed Small',status:'Application Withdrawn',last_update:'2026-11-30'}
 ],
 flags:[{agent_name:'Flagged Agent',resolved:false}],
 followups:[],
 ledger:[{agent_name:'Excepted Agent',status:'exception',reason:JSON.stringify({note:'Director approved'})}],
 openTasks:[],directory:[{id:1,name:'LAPSED PRODUCER',lp:'Gavin',rm:'Nyny',archived:false}]
};
const p=R.plan(ctx,report,{today});
const names=a=>a.map(x=>x.name).sort();
assert.deepEqual(names(p.moves),['Builder Pat','Gone Inactive','Lapsed Producer','Lapsed Small','Old Funding','Sam Cooper Teammate']);
assert.deepEqual(names(p.protected),['Closing Soon','Excepted Agent','Flagged Agent','Open Buyer']);
const route=n=>p.moves.find(m=>m.name===n);
assert.equal(route('Builder Pat').route,'director');assert.equal(route('Builder Pat').newRm,'Nyny','strategic partners go to the Director');
assert.equal(route('Sam Cooper Teammate').newRm,'Nyny');
assert.equal(route('Gone Inactive').newRm,'Amanda','archived relationships go to Amanda for Reactivation');assert.ok(route('Gone Inactive').archived);
assert.equal(route('Builder Pat').task_date,'','no outreach task for Director-owned strategic partners');
assert.equal(p.moves[0].name,'Lapsed Producer','historically productive relationships come first');
assert.equal(p.lpTotal,51);assert.equal(p.lpTotalAfter,45);
assert.equal(p.after.Gavin,p.before.Gavin-1);
assert.equal(p.blocked,'');
assert.equal(p.moves[0].task_date,'2026-12-08');

// Guards
assert.equal(R.validateReport(report,null,{today}).ok,true);
assert.equal(R.validateReport({index:R.buildReportIndex(['A B','C D']),asOf:'2026-12-03'},null,{today}).ok,false,'tiny/partial upload is rejected');
assert.equal(R.validateReport(report,{named:140,as_of:'2026-12-03'},{today}).ok,false,'far fewer rows than last accepted report is rejected');
assert.equal(R.validateReport({index:R.buildReportIndex(many.concat(many.map(n=>n+' X'))),asOf:'2026-11-01'},{named:100,as_of:'2026-12-03'},{today}).ok,false,'older report is rejected');
assert.equal(R.validateReport({index:R.buildReportIndex(many),asOf:'2026-12-03',headers:['Agent','Level']},null,{today}).ok,false,'malformed upload is rejected');
const mass=R.plan(ctx,{index:R.buildReportIndex(Array.from({length:60},(_,i)=>'OTHER '+i)),asOf:'2026-12-03'},{today});
assert.ok(mass.blocked,'mass reassignment requires confirmation');

// Execution is idempotent: a second run creates no duplicate history, tasks or assignments.
function fakeApi(state){
 const rows=state;let id=100;
 const match=(r,q)=>q.every(([k,v])=>String(r[k])===v);
 const parse=path=>{const [t,qs]=path.split('?');const q=[];(qs||'').split('&').forEach(s=>{const m=s.match(/^([a-z_]+)=eq\.(.*)$/);if(m)q.push([m[1],decodeURIComponent(m[2])]);});return {t,q};};
 return {
  async get(path){const {t,q}=parse(path);if(/offset=([1-9])/.test(path))return [];return (rows[t]||[]).filter(r=>match(r,q)).map(r=>({...r}));},
  async post(path,body){const {t}=parse(path);const r={id:id++,created_at:new Date().toISOString(),...body};(rows[t]=rows[t]||[]).push(r);return [r];},
  async patch(path,body){const {t,q}=parse(path);const hit=(rows[t]||[]).filter(r=>match(r,q));hit.forEach(r=>Object.assign(r,body));return hit.map(r=>({...r}));}
 };
}
(async()=>{
 const state={agent_assignments:JSON.parse(JSON.stringify(ctx.assignments)),agent_profiles:ctx.profiles,velocify_leads:ctx.leads,rm_followups:[],lp_flags:ctx.flags.map(f=>({...f,lp:'Karen'})),
  rm_work_queue:[{id:1,owner:'Reactivation Ledger',agent_name:'Excepted Agent',status:'exception',reason:'{}'}],partner_directory:ctx.directory};
 const api=fakeApi(state);
 const rows=many.concat(['MEGAN LYNCH']).map(n=>({LO:'DANIEL SA',Agent:n,Level:'C','Total Leads Past Year':1,'Closed Past Year':0,'Latest Lead (In Velocify)':'2026-12-03'}));
 const first=await R.reconcile(api,{rows,today});
 assert.equal(first.check.ok,true,first.check.errors.join('; '));
 assert.equal(first.result.moved.length,6);
 assert.equal(state.agent_assignments.find(a=>a.agent_name==='Builder Pat').rm,'Nyny');assert.equal(state.agent_assignments.find(a=>a.agent_name==='Builder Pat').lp,'Unassigned');
 assert.equal(R.parseLedger(state.rm_work_queue.find(r=>r.agent_name==='Builder Pat'&&r.owner==='Reactivation Ledger')).previous_lp,'Said');assert.equal(first.result.errors.length,0,JSON.stringify(first.result.errors));
 const lapsed=state.agent_assignments.find(a=>a.agent_name==='Lapsed Producer');
 assert.equal(lapsed.lp,'Unassigned');assert.equal(lapsed.rm,'Amanda');assert.equal(lapsed.level,'A','production classification preserved');
 const led=state.rm_work_queue.find(r=>r.owner==='Reactivation Ledger'&&r.agent_name==='Lapsed Producer');
 const entry=R.parseLedger(led);
 assert.equal(entry.previous_lp,'Gavin');assert.equal(entry.previous_rm,'Nyny');assert.equal(entry.reason,'Missing from Latest Power BI');assert.ok(entry.reassigned_at);
 assert.equal(state.partner_directory[0].lp,'Unassigned');
 const tasks=()=>state.rm_work_queue.filter(r=>r.owner==='Amanda'&&r.source===R.SOURCE&&r.status==='open');
 assert.equal(tasks().length,4,'Amanda gets one task per Reactivation agent, none for strategic');
 assert.equal(first.verifiedTotal,first.plan.lpTotalAfter);
 const second=await R.reconcile(api,{rows,today});
 assert.equal(second.plan.moves.length,0,'a repeated upload moves nobody again');
 assert.equal(tasks().length,4,'no duplicate outreach tasks');
 assert.equal(state.rm_work_queue.filter(r=>r.owner==='Reactivation Ledger'&&['reactivation','director'].includes(r.status)).length,6,'no duplicate history');
 // Reappearing on Power BI does not return the agent to an LP.
 const back=await R.reconcile(api,{rows:rows.concat([{LO:'DANIEL SA',Agent:'LAPSED PRODUCER',Level:'A','Total Leads Past Year':3,'Closed Past Year':1,'Latest Lead (In Velocify)':'2026-12-05'}]),today});
 assert.equal(state.agent_assignments.find(a=>a.agent_name==='Lapsed Producer').lp,'Unassigned');
 assert.equal(back.plan.moves.length,0);
 // A concurrent manual LP change wins.
 const s2={...state,agent_assignments:[{agent_name:'Race Agent',lp:'Karen',rm:'Amanda',level:'C'},...many.slice(0,40).map(n=>({agent_name:n,lp:'Jordan',rm:'Amanda',level:'C'}))],rm_work_queue:[]};
 const api2=fakeApi(s2);const realPatch=api2.patch;
 api2.patch=async(path,body)=>{if(path.startsWith('agent_assignments')){s2.agent_assignments[0].lp='Said';}return realPatch(path,body);};
 const race=await R.reconcile(api2,{rows,today});
 assert.equal(race.result.skipped.length,1);assert.equal(s2.agent_assignments[0].lp,'Said');
 assert.equal(s2.rm_work_queue.find(r=>r.agent_name==='Race Agent'&&r.owner==='Reactivation Ledger').status,'superseded','losing run keeps no live history');
 assert.equal(s2.rm_work_queue.filter(r=>r.agent_name==='Race Agent'&&r.owner==='Amanda').length,0,'losing run creates no task');
 // Duplicate identities are merged into the most complete record, once.
 const s3={agent_assignments:[{agent_name:'Yvetta Harrison',lp:'Osgood',rm:'Amanda',level:'C'},{agent_name:'Yvetta',lp:'Osgood',rm:'Amanda',level:'C'},
   {agent_name:'HEATHER HENRY-MINOR',lp:'Jordan',rm:'Nyny',level:'C'},{agent_name:'HEATHER MINOR',lp:'Jordan',rm:'Amanda',level:'C'},
   {agent_name:'DONALD PAYNE JR',lp:'Osgood',rm:'Amanda',level:'C'},{agent_name:'DONALD PAYNE',lp:'Unassigned',rm:'Amanda',level:'C'},
   {agent_name:'Old Removed',lp:'__REMOVED__'},{agent_name:'OLD REMOVED',lp:'Gavin',rm:'Nyny'},
   ...many.slice(0,40).map(n=>({agent_name:n,lp:'Jordan',rm:'Amanda',level:'C'}))],
  agent_profiles:[{agent_name:'Yvetta Harrison'},{agent_name:'HEATHER HENRY-MINOR'},{agent_name:'HEATHER MINOR',relationship_status:'inactive'},{agent_name:'DONALD PAYNE JR',display_name:'__HIDDEN__'},{agent_name:'DONALD PAYNE'}],
  velocify_leads:[],rm_followups:[],lp_flags:[],rm_work_queue:[],partner_directory:[{id:9,name:'Yvetta',lp:'Osgood',archived:false}]};
 const api3=fakeApi(s3);
 const dupRows=rows.concat(['YVETTA HARRISON','HEATHER HENRY-MINOR','OLD REMOVED'].map(n=>({LO:'DANIEL SA',Agent:n,Level:'C','Total Leads Past Year':1,'Closed Past Year':0,'Latest Lead (In Velocify)':'2026-12-03'})));
 const d1=await R.reconcile(api3,{rows:dupRows,today});
 const lpOf=n=>s3.agent_assignments.find(a=>a.agent_name===n).lp;
 assert.deepEqual(d1.result.merged.map(m=>m.name).sort(),['DONALD PAYNE JR','HEATHER MINOR','Yvetta']);
 assert.equal(lpOf('Yvetta'),'__REMOVED__');assert.equal(lpOf('Yvetta Harrison'),'Osgood');
 assert.equal(lpOf('HEATHER MINOR'),'__REMOVED__');assert.equal(lpOf('HEATHER HENRY-MINOR'),'Jordan');
 assert.equal(lpOf('DONALD PAYNE JR'),'__REMOVED__','archived duplicate is merged, not sent to Reactivation');assert.equal(lpOf('DONALD PAYNE'),'Unassigned');
 assert.equal(lpOf('OLD REMOVED'),'Gavin','a removed row never pulls an active record with it');
 assert.equal(d1.result.moved.length,0);assert.equal(s3.partner_directory[0].archived,true);
 assert.equal(R.parseLedger(s3.rm_work_queue.find(r=>r.agent_name==='Yvetta'&&r.status==='merged')).merged_into,'Yvetta Harrison');
 assert.equal(d1.verifiedTotal,d1.plan.lpTotalAfter);
 const d2=await R.reconcile(api3,{rows:dupRows,today});
 assert.equal(d2.plan.duplicates.length,0);assert.equal(s3.rm_work_queue.filter(r=>r.status==='merged').length,3,'merges happen once');
 assert.equal(R.canonicalKey('Present Agent 1')===R.canonicalKey('Present Agent 2'),false,'digits are not treated as initials');
 // Director-approved restores: only the named agents come back, once, to the named LP.
 const s4={agent_assignments:[{agent_name:'Claudia Chueco',lp:'__REMOVED__',rm:'Amanda',level:'C'},{agent_name:'Elton Nguyen',lp:'__REMOVED__',rm:'Amanda',level:'C'},{agent_name:'Kerri Hensel',lp:'__REMOVED__',rm:'Amanda',level:'C'},
   ...many.slice(0,40).map(n=>({agent_name:n,lp:'Jordan',rm:'Amanda',level:'C'}))],
  agent_profiles:[{agent_name:'Claudia Chueco',relationship_status:'inactive'},{agent_name:'Kerri Hensel',relationship_status:'inactive'}],velocify_leads:[],rm_followups:[],lp_flags:[],rm_work_queue:[],
  partner_directory:[{id:3,name:'Claudia Chueco',lp:'Karen',archived:false}]};
 const api4=fakeApi(s4);
 const rRows=rows.concat(['CLAUDIA CHUECO','ELTON NGUYEN','KERRI HENSEL'].map(n=>({LO:'DANIEL SA',Agent:n,Level:'C','Total Leads Past Year':1,'Closed Past Year':0,'Latest Lead (In Velocify)':'2026-12-03'})));
 const r1=await R.reconcile(api4,{rows:rRows,today});
 const lp4=n=>s4.agent_assignments.find(a=>a.agent_name===n).lp;
 assert.equal(lp4('Claudia Chueco'),'Karen');assert.equal(lp4('Elton Nguyen'),'Osgood');assert.equal(lp4('Kerri Hensel'),'__REMOVED__','unapproved archived agents stay off the roster');
 assert.equal(s4.agent_profiles[0].relationship_status,'active');assert.equal(s4.agent_profiles[1].relationship_status,'inactive');
 assert.equal(r1.plan.after.Karen,r1.plan.before.Karen+1);assert.equal(r1.verifiedTotal,r1.plan.lpTotalAfter);
 const r2=await R.reconcile(api4,{rows:rRows,today});assert.equal(r2.plan.restores.length,0,'restores happen once');
 // Strategy text by history
 assert.match(R.outreachStrategy({historical_level:'A'}),/High-value/);
 console.log('powerbi-reactivation tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
// LP tracker runs the reconciliation after every verified upload, and loads the module first.
{const fs=require('node:fs'),html=fs.readFileSync(require('node:path').join(__dirname,'..','index.html'),'utf8');
 assert.ok(html.indexOf('core/powerbi-reactivation.js')>0&&html.indexOf('core/powerbi-reactivation.js')<html.indexOf('core/reactivation-hook.js'),'module loads before the upload hook');
 const i=html.indexOf('window.lpReconcileReactivation()');assert.ok(i>html.indexOf('lpWriteHealthSnapshots();'),'reconciliation runs after the verified upload sync');
 assert.equal(R.matchAgent('Kevin Speart',R.buildReportIndex(['Kevin Speert'])).status,'uncertain','spelling variants are confirmed, not moved');
 console.log('upload hook tests passed');}
// Duplicates confirmed by Nyny (Dec 8): one record per person survives.
{const d=R.findDuplicates([{agent_name:'Heather Minier',lp:'Osgood'},{agent_name:'HEATHER HENRY-MINOR',lp:'Jordan'},{agent_name:'SLAVI JORDANOV',lp:'Said'},{agent_name:'SLAVISHA JORDANOV',lp:'Said'},{agent_name:'Sasha Antonova',lp:'Said'},{agent_name:'Alexandra Antonova',lp:'Jordan'}],[]);
 assert.equal(d.length,3);assert.ok(d.some(g=>g.retire.some(r=>r.agent_name==='Heather Minier')&&g.keep.agent_name==='HEATHER HENRY-MINOR'));console.log('confirmed duplicate tests passed');}
// History rows never share an agent_key with outreach tasks (rm_work_queue is unique per week + agent_key).
(async()=>{const posts=[];const api={post:async(p,b)=>{posts.push(b);return [Object.assign({id:posts.length},b)];},patch:async()=>[{}],get:async()=>[]};
 const pl={moves:[{name:'Zach Repp',lp:'Said',rm:'',route:'amanda',newRm:'Amanda',task_date:'2026-12-08',level:'C'}],protected:[],uncertain:[],before:{},reportSize:140,today:'2026-12-08',duplicates:[{keep:{agent_name:'Alexandra Antonova',lp:'Jordan'},retire:[{agent_name:'Sasha Antonova',lp:'Said'}]}]};
 await R.execute(api,pl,{asOf:'2026-12-07'},{ctx:{}});
 const keys=posts.filter(b=>b.week_start==='2026-12-07').map(b=>b.agent_key);assert.equal(new Set(keys).size,keys.length,'no week/agent_key collisions: '+keys.join(','));
 console.log('ledger key tests passed');})().catch(e=>{console.error(e);process.exit(1);});
// Director-confirmed spellings win the merge even when the other record is the active one.
{const d=R.findDuplicates([{agent_name:'Sarah Shumaker',lp:'Unassigned'},{agent_name:'SARAH SCHUMAKER',lp:'Unassigned'},{agent_name:'Calum Dilbert',lp:'Unassigned'},{agent_name:'Calvin Dibert',lp:'Unassigned'}],[{agent_name:'Sarah Shumaker',relationship_status:'active'},{agent_name:'SARAH SCHUMAKER',relationship_status:'inactive',display_name:'__HIDDEN__'}]);
 assert.equal(d.find(g=>/schumaker/.test(g.key)).keep.agent_name,'SARAH SCHUMAKER');assert.equal(d.find(g=>/dibert/.test(g.key)).keep.agent_name,'Calvin Dibert');
 assert.equal(R.canonicalKey('Jennifer Hochmiller'),R.canonicalKey('Jenny Hochmiller'));console.log('preferred spelling tests passed');}
