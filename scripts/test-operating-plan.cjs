const assert=require('node:assert/strict');
const {PLAN:p,portfolio,portfolioTarget,isRecent,eligible}=require('../ui/operating-plan-2027.js');
assert.equal(Object.values(p.sources).reduce((a,b)=>a+b,0),400);
assert.deepEqual(p.quarterlyFunding,[80,120,120,80]);
assert.deepEqual([p.relationshipLeads,p.starts,p.q1.relationshipLeads,p.q1.starts,p.q1.funded],[2200,1800,550,450,80]);
assert.deepEqual(p.conversion,{leadToApp:80,appToPre:55,appToPreStretch:60,preToContract:65,contractToFunded:75});
const base={relationship_type:'realtor',relationship_status:'active'};
const rows=[
 {...base,agent_name:'Alpha',closes_past_year:10,latest_lead_date:'2027-01-01'},
 {...base,agent_name:' alpha ',closes_past_year:10,latest_lead_date:'2027-01-01'},
 {...base,agent_name:'Beta',closes_past_year:4,latest_close_date:'2027-03-31'},
 {...base,agent_name:'Gamma',closes_past_year:2,latest_lead_date:'2026-12-31'},
 {...base,agent_name:'Delta',closes_past_year:1,latest_lead_date:'2027-04-01'},
 {...base,agent_name:'Epsilon'},
 {...base,agent_name:'Excluded',closes_past_year:12,display_name:'__HIDDEN__',latest_lead_date:'2027-03-31'},
 {...base,agent_name:'Builder',relationship_type:'builder_rep',closes_past_year:12},
 {...base,agent_name:'Strategic',relationship_type:'strategic_partner',closes_past_year:12},
 {...base,agent_name:'Archived',relationship_status:'archived',closes_past_year:12}
];
assert.deepEqual(portfolio(rows,'2027-03-31'),{active:2,A:2,Channel:1,B:1,AplusB:3,records:5,missingDates:2,missingCloses:1});
assert(!isRecent({latest_lead_date:'2027-02-30'},'2027-03-31'));
assert(!eligible({agent_name:'__test'}));
assert.equal(portfolio([{agent_name:'No Evidence'}],'2027-03-31').active,null);
assert.equal(portfolio([{agent_name:'No Evidence'}],'2027-03-31').A,null);
assert.equal(portfolioTarget('2026-12-31'),null);
assert.deepEqual(portfolioTarget('2027-01-01'),{Channel:2,A:21,B:24,label:'Q1 2027 checkpoint',date:'2027-03-31'});
assert.deepEqual(portfolioTarget('2027-04-01'),{Channel:5,A:25,B:35,label:'2027 year-end goal',date:'2027-12-31'});
console.log('2027 plan targets, active boundary, deduplication, missing evidence, exclusions and portfolio checkpoints passed.');
const L=require('../core/core-logic.js');
assert.deepEqual(Object.fromEntries(L.PLAN.sources.map(([key,label,target])=>[key,target])),p.sources);
assert.deepEqual(Object.values(L.PLAN.fundings.quarters),p.quarterlyFunding);
const labels=['Realtor Referral','Builder Referral','Current Client Referral','Past Client Referral','Returning Past Client','Personal Friend Referral','Advertising'];
const leadRows=labels.map((lead_source,i)=>({lead_key:String(i),lead_source,status:'Started'}));
leadRows.push({lead_key:' 0 ',lead_source:'Realtor Referral',status:'Funded'},{lead_key:'conflict',lead_source:'Realtor Referral'},{lead_key:'CONFLICT',lead_source:'Advertising'},{lead_source:'Realtor Referral'},{lead_key:'unknown',lead_source:'Unknown'});
const classified=L.velocifySources(leadRows);
assert.equal(classified.relationship.length,6);
assert.equal(classified.advertising.length,1);
assert.equal(classified.unclassified.length,3);
assert.equal(classified.coveredSources.length,7);
assert.equal(L.velocifyFunnel(classified.relationship).leads,6);
console.log('LP 2027 source classification and unique leads passed.');

// The weighted LP snapshot uses the current calendar-year milestone, not the recurring
// 2026 labels, and rolls over at Eastern midnight.
const fs=require('node:fs'),vm=require('node:vm'),html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const milestone=html.match(/function v72Milestone\(\)\{[^\n]+\}/)[0];
for(const [iso,expectedA,expectedB] of [['2027-01-01T04:59:00Z',20,30],['2027-01-01T05:00:00Z',21,24],['2027-04-01T05:00:00Z',25,35]]){
 const FixedDate=class extends Date{constructor(){super(iso)}};
 const ctx={window:{CoreOperatingPlan:{portfolioTarget}},Intl,Date:FixedDate};
 vm.createContext(ctx);vm.runInContext(milestone,ctx);
 const target=ctx.v72Milestone();assert.equal(target.A,expectedA);assert.equal(target.B,expectedB);
}
console.log('LP weighted milestone rollover passed (Eastern time).');
