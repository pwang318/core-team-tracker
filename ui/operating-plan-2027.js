/* Canonical operating-plan definitions (2027 CORE Team Business Plan, pp. 1–7).
 * Kept identical in both tracker repositories. No browser or network dependencies. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.CoreOperatingPlan=api;
})(typeof self!=='undefined'?self:this,function(){
  'use strict';
  const PLAN=Object.freeze({
    year:2027,funded:400,stretch:420,starts:1800,relationshipLeads:2200,
    quarterlyFunding:Object.freeze([80,120,120,80]),
    q1:Object.freeze({relationshipLeads:550,starts:450,funded:80,A:21,Channel:2,B:24,planningWeeks:13,preToContract:60}),
    yearEnd:Object.freeze({active:200,A:25,Channel:5,B:35}),
    conversion:Object.freeze({leadToApp:80,appToPre:55,appToPreStretch:60,preToContract:65,contractToFunded:75}),
    sources:Object.freeze({realtor:192,rockford:60,current_client:30,past_client:30,returning_client:40,personal_friend:33,advertising:15}),
    referrals:Object.freeze({currentMonthly:10,pastMonthly:10})
  });
  const key=value=>String(value??'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
  const day=value=>String(value??'').slice(0,10);
  const validDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&!Number.isNaN(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
  function isRecent(row,asOf){
    const end=Date.parse(asOf+'T00:00:00Z');
    return [row.latest_lead_date,row.latest_close_date].map(day).some(d=>{
      if(!validDay(d))return false;
      const age=(end-Date.parse(d+'T00:00:00Z'))/86400000;
      return age>=0&&age<=89;
    });
  }
  function eligible(row){
    const n=key(row.agent_name),type=key(row.relationship_type),status=key(row.relationship_status);
    return !!n&&!n.startsWith('__')&&row.display_name!=='__HIDDEN__'&&row.do_not_contact!==true&&
      !['inactive','deleted','archived','removed','excluded'].includes(status)&&
      !['strategic_partner','strategic partner','builder','builder_rep','builder rep','title','title rep','title_rep'].includes(type);
  }
  function portfolio(rows,asOf,canonicalKey=key){
    if(!Array.isArray(rows)||!validDay(asOf))return null;
    const by=new Map();
    rows.filter(eligible).forEach(r=>{
      const n=canonicalKey(r.agent_name);if(!n)return;
      const cur=by.get(n)||{active:false,closes:null,stamp:'',hasDates:false};
      cur.active=cur.active||isRecent(r,asOf);
      cur.hasDates=cur.hasDates||[r.latest_lead_date,r.latest_close_date].map(day).some(d=>validDay(d)&&d<=asOf);
      const raw=r.closes_past_year??r.closed_past_year,c=Number(raw),stamp=String(r.powerbi_last_seen_at||r.updated_at||'');
      if(raw!=null&&raw!==''&&Number.isFinite(c)&&c>=0&&(cur.closes===null||stamp>cur.stamp)){cur.closes=c;cur.stamp=stamp;}
      by.set(n,cur);
    });
    const unique=[...by.values()],count=fn=>unique.filter(fn).length;
    const hasDates=unique.some(r=>r.hasDates),hasCloses=unique.some(r=>r.closes!==null);
    return {active:hasDates?count(r=>r.active):null,A:hasCloses?count(r=>r.closes!==null&&r.closes>=4):null,
      Channel:hasCloses?count(r=>r.closes!==null&&r.closes>=10):null,B:hasCloses?count(r=>r.closes!==null&&r.closes>=2&&r.closes<4):null,
      AplusB:hasCloses?count(r=>r.closes!==null&&r.closes>=2):null,records:unique.length,
      missingDates:count(r=>!r.hasDates),missingCloses:count(r=>r.closes===null)};
  }
  // Only the plan's two explicit portfolio milestones are used. No invented Q2/Q3 goals.
  function portfolioTarget(asOf){
    if(day(asOf)<'2027-01-01')return null;
    return day(asOf)<='2027-03-31'?{Channel:2,A:21,B:24,label:'Q1 2027 checkpoint',date:'2027-03-31'}:
      {Channel:5,A:25,B:35,label:'2027 year-end goal',date:'2027-12-31'};
  }
  return {PLAN,isRecent,eligible,portfolio,portfolioTarget};
});
