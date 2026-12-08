/*
 * Power BI → Amanda Reactivation reconciliation (shared by the LP and RM trackers).
 *
 * Business rule: LPs service productive relationships. An LP-assigned agent who is no longer on
 * the latest complete Power BI report moves to LP "Unassigned" with Amanda as RM, categorized as
 * Reactivation. Previous LP/RM, the date and the reason are kept in a ledger row so nothing is lost.
 * Agents never return to an LP automatically; only the reintroduction step in Amanda's tracker does that.
 *
 * Storage (existing tables only, no schema change):
 *   agent_assignments  lp -> 'Unassigned', rm -> 'Amanda' (conditional on the previous LP, so a
 *                      concurrent manual change always wins)
 *   rm_work_queue      owner 'Reactivation Ledger'  status reactivation | ready_for_lp | reactivated | exception | run
 *                      owner 'Amanda' source 'Power BI Reactivation' status open -> outreach task
 *   partner_directory  lp -> 'Unassigned', rm -> 'Amanda' for the same agent
 * Profiles, production classification, contact details, notes and activity history are never written.
 */
(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory();
  else root.CTReactivation=factory();
})(typeof self!=="undefined"?self:this,function(){
  "use strict";
  var VERSION="2026-12-08.5";
  var LPS=["Gavin","Jordan","Karen","Osgood","Said"];
  var SOURCE="Power BI Reactivation";
  var LEDGER_OWNER="Reactivation Ledger";
  var REASON="Missing from Latest Power BI";
  var TASK_TYPE="Reconnect Outreach"; // existing activity type, so logged outreach clears the task automatically
  var TASKS_PER_DAY=8;
  var LIVE_LEDGER=["reactivation","ready_for_lp","director"];
  var DIRECTOR="Nyny";
  // Director-approved restores (12/8/2026): archived agents on Power BI who still work with this LP.
  // Every other archived Power BI agent stays off the roster (no longer with us, or with another LO).
  var APPROVED_RESTORES={"claudia chueco":"Karen","elton nguyen":"Osgood"};
  // Verified aliases: the same person written differently in Power BI and the tracker.
  var VERIFIED_ALIASES={"heather minor":"heather henry minor","heather minier":"heather henry minor","yvetta":"yvetta harrison","slavi jordanov":"slavisha jordanov","sasha antonova":"alexandra antonova","sarah shumaker":"sarah schumaker","calum dilbert":"calvin dibert","jennifer hochmiller":"jenny hochmiller"};
  // Director-confirmed correct spellings (12/8/2026): when duplicates merge, this record is kept.
  var PREFERRED_NAMES=["sarah schumaker","calvin dibert","jenny hochmiller"];
  var STRATEGIC_NAMES=["lyndsay myers","micah myers","morgan stone","ian temple","brian pol","addie ashworth","katie mastroianni","jennifer mcintyre","keisha todhunter"];
  var STRATEGIC_ORGS=[["rockford","Rockford"],["sam cooper","Sam Cooper Team"],["thrive","Thrive"]];
  var EXCLUDED=["patrick klein","tina hoffman","tina hoffman rockford","rockford","rockford homes","rockford homes deron"];
  var TERMINAL_LEAD=/not interested|denied|withdrawn|do not contact|does not qualify|bad phone|bad lead|fake/i;
  var TRANSACTION_LEAD=/funding|pack out|pre-closing|pre closing|closing|under contract|clear to close/i;
  var DAY=86400000;

  function nameKey(value){
    var s=String(value==null?"":value).normalize?String(value==null?"":value).normalize("NFKD"):String(value==null?"":value);
    s=s.replace(/[̀-ͯ]/g,"").replace(/ /g," ").trim();
    if(s.indexOf(",")>0){var parts=s.split(",");s=(parts.slice(1).join(" ")+" "+parts[0]);}
    s=s.toLowerCase().replace(/[^a-z0-9 ]+/g," ").replace(/\b(jr|sr|ii|iii|iv|realtor)\b/g," ");
    return s.replace(/\s+/g," ").trim();
  }
  // Middle initials are ignored ("Shayne D. Boyd" = "Shayne Boyd").
  function looseKey(value){return nameKey(value).split(" ").filter(function(t){return !/^[a-z]$/.test(t);}).join(" ");}
  function canonicalKey(value){var k=looseKey(value);return VERIFIED_ALIASES[k]||k;}
  // rm_work_queue is unique per (week, agent_key). History rows get their own key namespace so they
  // never block the agent's outreach task in the same week, or a duplicate's keeper. Readers match
  // history by agent_name, never by agent_key.
  function ledgerKey(kind,name){return "ledger:"+kind+":"+nameKey(name);}
  function editDistance(a,b){var m=[],i,j;for(i=0;i<=a.length;i++)m[i]=[i];for(j=1;j<=b.length;j++)m[0][j]=j;
    for(i=1;i<=a.length;i++)for(j=1;j<=b.length;j++)m[i][j]=Math.min(m[i-1][j]+1,m[i][j-1]+1,m[i-1][j-1]+(a[i-1]===b[j-1]?0:1));return m[a.length][b.length];}

  function buildReportIndex(names){
    var exact=new Set(),firstLast=new Map(),first=new Map(),list=[];
    (names||[]).forEach(function(n){
      var k=canonicalKey(n);if(!k)return;
      list.push(String(n));exact.add(k);exact.add(nameKey(n));
      var t=k.split(" "),fl=t[0]+"|"+t[t.length-1];
      if(!firstLast.has(fl))firstLast.set(fl,[]);firstLast.get(fl).push(String(n));
      if(!first.has(t[0]))first.set(t[0],[]);first.get(t[0]).push(String(n));
    });
    return {exact:exact,firstLast:firstLast,first:first,size:new Set(list.map(canonicalKey)).size,names:list};
  }
  // present | missing | uncertain (a probable match that a person must confirm before anything moves)
  function matchAgent(name,index){
    var k=canonicalKey(name);
    if(!k)return {status:"uncertain",note:"Blank agent name"};
    if(index.exact.has(k)||index.exact.has(nameKey(name)))return {status:"present",via:VERIFIED_ALIASES[looseKey(name)]?"verified alias":"name"};
    var t=k.split(" ");
    if(t.length===1&&index.first.has(t[0]))return {status:"uncertain",note:"First name only; Power BI has "+index.first.get(t[0]).join(", ")};
    var fl=index.firstLast.get(t[0]+"|"+t[t.length-1]);
    if(fl)return {status:"uncertain",note:"Probable match: "+fl.join(", ")};
    // Hyphenated or compound surname written partly ("Heather Minor" vs "Heather Henry-Minor").
    var partial=[];
    index.firstLast.forEach(function(v,key){var p=key.split("|");if(p[0]===t[0]&&(p[1].indexOf(t[t.length-1])>=0||t[t.length-1].indexOf(p[1])>=0)&&Math.min(p[1].length,t[t.length-1].length)>=4)partial=partial.concat(v);});
    if(partial.length)return {status:"uncertain",note:"Probable match: "+partial.join(", ")};
    // Same first name, surname one or two letters off ("Heather Minier" vs "Heather Henry-Minor"):
    // a probable spelling variant, so a person confirms it before anything moves.
    var last=t[t.length-1],near=[];
    if(last.length>=5)index.firstLast.forEach(function(v,key){var p=key.split("|");if(p[0]!==t[0])return;
      var surnames=p[1].split(" ").concat(String(v[0]||"").toLowerCase().split(/[^a-z]+/));
      if(surnames.some(function(s){return s.length>=5&&s!==last&&editDistance(s,last)<=2;}))near=near.concat(v);});
    if(near.length)return {status:"uncertain",note:"Possible spelling variant of "+near.join(", ")};
    return {status:"missing"};
  }

  function strategicReason(name,profile){
    var k=nameKey(name),p=profile||{};
    for(var i=0;i<STRATEGIC_ORGS.length;i++){
      var o=STRATEGIC_ORGS[i][0];
      if(k.indexOf(o)>=0||String(p.brokerage||"").toLowerCase().indexOf(o)>=0)return "Strategic partner ("+STRATEGIC_ORGS[i][1]+")";
    }
    if(String(p.email||"").toLowerCase().indexOf("rockfordhomes")>=0)return "Strategic partner (Rockford)";
    if(p.relationship_type==="strategic_partner")return "Strategic partner ("+(p.strategic_partner_category||"affiliate")+")";
    if(STRATEGIC_NAMES.indexOf(k)>=0)return "Strategic / Director-owned relationship";
    return "";
  }
  function isoDay(d){var x=d instanceof Date?d:new Date(d);return isNaN(x)?"":new Date(x.getTime()-x.getTimezoneOffset()*60000).toISOString().slice(0,10);}
  function mondayOf(day){var d=new Date(day+"T12:00:00");var w=(d.getDay()+6)%7;d.setDate(d.getDate()-w);return isoDay(d);}
  function businessDays(start,count){var out=[],d=new Date(start+"T12:00:00");while(out.length<count){if(d.getDay()!==0&&d.getDay()!==6)out.push(isoDay(d));d.setDate(d.getDate()+1);}return out;}
  function parseLedger(row){try{var j=JSON.parse(row&&row.reason||"{}");return j&&typeof j==="object"?j:{};}catch(e){return {};}}
  function levelRank(l){return {Channel:4,A:3,B:2,C:1}[l]||0;}
  function priorityScore(a,p){
    p=p||{};var lv=p.powerbi_level||a.level||p.tier||"";
    var closes=Number(a.closed_past_year||p.closes_past_year||0),leads=Number(p.total_leads_past_year||0);
    var score=levelRank(lv)*200+Math.min(closes,15)*40+Math.min(leads,40)*8;
    var last=Date.parse(p.latest_close_date||p.latest_lead_date||"");
    if(isFinite(last))score+=Math.max(0,120-Math.round((Date.now()-last)/DAY/3));
    return Math.round(score);
  }

  /*
   * Upload guard. A report may trigger reassignment only when it is complete, well-formed and not
   * older than the last accepted report.
   */
  function validateReport(report,previousRun,opts){
    opts=opts||{};var errors=[],warnings=[];
    var need=["Agent","Level","Total Leads Past Year","Closed Past Year"];
    if(report.headers){need.forEach(function(h){if(report.headers.indexOf(h)<0)errors.push("Missing required column: "+h);});}
    var size=report.index.size;
    if(size<(opts.minRows||50))errors.push("Only "+size+" named agents; a complete Power BI report has far more. Nothing was reassigned.");
    if(previousRun&&previousRun.named&&size<Math.floor(previousRun.named*0.6))errors.push("Report has "+size+" agents versus "+previousRun.named+" in the last accepted report; it looks incomplete. Nothing was reassigned.");
    if(previousRun&&previousRun.as_of&&report.asOf&&report.asOf<previousRun.as_of)errors.push("Report activity runs through "+report.asOf+", older than the last accepted report ("+previousRun.as_of+"). Nothing was reassigned.");
    if(report.asOf&&opts.today){var age=(Date.parse(opts.today)-Date.parse(report.asOf))/DAY;if(age>21)errors.push("Newest activity in this report is "+report.asOf+" ("+Math.round(age)+" days old); upload a current export.");}
    if(report.loanOfficers&&report.loanOfficers.length>1)warnings.push("Report includes more than one loan officer: "+report.loanOfficers.join(", "));
    return {ok:!errors.length,errors:errors,warnings:warnings};
  }

  /*
   * Duplicate identities: two live assignment rows that are the same person (same normalized name or a
   * verified alias). Keep the most complete record (active profile, then LP-assigned, then fuller name)
   * and retire the others as __REMOVED__ with a "merged" history row. Activity history is not moved.
   */
  function findDuplicates(assignments,profiles){
    var prof=new Map();(profiles||[]).forEach(function(p){prof.set(String(p.agent_name||"").trim().toLowerCase(),p);});
    var groups=new Map();
    (assignments||[]).forEach(function(a){if(!a||a.lp==="__REMOVED__")return;var k=canonicalKey(a.agent_name);if(!k)return;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(a);});
    var out=[];
    groups.forEach(function(rows,k){
      if(rows.length<2)return;
      function rank(a){var p=prof.get(String(a.agent_name||"").trim().toLowerCase());var active=p&&p.relationship_status!=="inactive"&&p.display_name!=="__HIDDEN__"&&p.display_name!=="__ROSTER_DELETE_V42__";
        return (PREFERRED_NAMES.indexOf(looseKey(a.agent_name))>=0?1000:0)+(active?100:p?0:20)+(LPS.indexOf(a.lp)>=0?10:0)+Math.min(9,nameKey(a.agent_name).length/4);}
      var sorted=rows.slice().sort(function(x,y){return rank(y)-rank(x)||String(y.agent_name).length-String(x.agent_name).length;});
      out.push({key:k,keep:sorted[0],retire:sorted.slice(1)});
    });
    return out;
  }

  /* Pure planning step: who stays, who moves, who is protected, and what is uncertain. */
  function plan(ctx,report,opts){
    opts=opts||{};var today=opts.today||isoDay(new Date()),now=Date.parse(today+"T12:00:00");
    var profiles=new Map();(ctx.profiles||[]).forEach(function(p){var k=canonicalKey(p.agent_name);if(!profiles.has(k))profiles.set(k,p);});
    var leadsBy=new Map();(ctx.leads||[]).forEach(function(l){var k=canonicalKey(l.referral_partner_name);if(!k)return;if(!leadsBy.has(k))leadsBy.set(k,[]);leadsBy.get(k).push(l);});
    var ledgerBy=new Map();(ctx.ledger||[]).forEach(function(r){if(r.status==="run")return;var k=canonicalKey(r.agent_name);if(!ledgerBy.has(k))ledgerBy.set(k,[]);ledgerBy.get(k).push(r);});
    var flagsBy=new Set((ctx.flags||[]).filter(function(f){return !f.resolved;}).map(function(f){return canonicalKey(f.agent_name);}));
    var followBy=new Map();(ctx.followups||[]).forEach(function(f){if(String(f.followup_date||"")>=today){var k=canonicalKey(f.agent_name);followBy.set(k,(followBy.get(k)||[]).concat(f.followup_date));}});
    var lpRows=(ctx.assignments||[]).filter(function(a){return LPS.indexOf(a.lp)>=0;});
    var before={};LPS.forEach(function(l){before[l]=0;});lpRows.forEach(function(a){before[a.lp]++;});
    var duplicates=findDuplicates(ctx.assignments,ctx.profiles),retired=new Set();
    duplicates.forEach(function(d){d.retire.forEach(function(r){retired.add(r.agent_name);});});
    var out={present:[],moves:[],protected:[],uncertain:[],duplicates:duplicates,before:before,lpTotal:lpRows.length,reportSize:report.index.size,today:today};
    lpRows.forEach(function(a){
      if(retired.has(a.agent_name))return; // duplicate record: merged into its keeper, not moved

      var m=matchAgent(a.agent_name,report.index);
      if(m.status==="present"){out.present.push({name:a.agent_name,lp:a.lp,via:m.via});return;}
      if(m.status==="uncertain"){out.uncertain.push({name:a.agent_name,lp:a.lp,rm:a.rm||"",note:m.note});return;}
      var k=canonicalKey(a.agent_name),p=profiles.get(k)||null,reasons=[];
      var strat=strategicReason(a.agent_name,p)||(opts.strategicCheck?opts.strategicCheck(a.agent_name,p):"");
      // Strategic / Director-owned relationships leave the LP portfolio but go to the Director, not Reactivation.
      if(EXCLUDED.indexOf(nameKey(a.agent_name))>=0)reasons.push("Excluded account");
      var archivedRel=!!(p&&(p.relationship_status==="inactive"||p.display_name==="__HIDDEN__"||p.display_name==="__ROSTER_DELETE_V42__"));
      if(p&&p.do_not_contact)reasons.push("Do not contact");
      (ledgerBy.get(k)||[]).forEach(function(r){if(r.status==="exception")reasons.push("Approved manual exception"+(parseLedger(r).note?": "+parseLedger(r).note:""));});
      var leads=leadsBy.get(k)||[];
      var txn=leads.filter(function(l){var t=Date.parse(l.last_update||l.date_added||"");return TRANSACTION_LEAD.test(l.status||"")&&isFinite(t)&&now-t<90*DAY;});
      if(txn.length)reasons.push("Outstanding transaction ("+txn.map(function(l){return l.status+" "+String(l.last_update||l.date_added).slice(0,10);}).join("; ")+")");
      var open=leads.filter(function(l){var t=Date.parse(l.last_update||l.date_added||"");return !TERMINAL_LEAD.test(l.status||"")&&!TRANSACTION_LEAD.test(l.status||"")&&isFinite(t)&&now-t<90*DAY;});
      if(open.length)reasons.push("Active buyer opportunity ("+open.length+" open lead"+(open.length>1?"s":"")+" in the last 90 days)");
      if(flagsBy.has(k))reasons.push("Unresolved LP flag");
      if(followBy.has(k))reasons.push("Open LP follow-up due "+followBy.get(k).join(", "));
      var item={name:a.agent_name,lp:a.lp,rm:a.rm||"",level:(p&&p.powerbi_level)||a.level||"",closed_past_year:Number(a.closed_past_year||(p&&p.closes_past_year)||0),
        route:strat?"director":"amanda",newRm:strat?DIRECTOR:"Amanda",strategic:strat||"",archived:archivedRel,
        total_leads:Number(p&&p.total_leads_past_year||0),latest_lead:p&&p.latest_lead_date||"",latest_close:p&&p.latest_close_date||"",hasProfile:!!p,score:priorityScore(a,p),updated_at:a.updated_at||null};
      if(reasons.length){item.reasons=reasons;out.protected.push(item);}else out.moves.push(item);
    });
    out.moves.sort(function(x,y){return y.score-x.score||x.name.localeCompare(y.name);});
    var after={};LPS.forEach(function(l){after[l]=before[l];});out.moves.forEach(function(m){after[m.lp]--;});
    var retiredLp=0;duplicates.forEach(function(d){d.retire.forEach(function(r){if(LPS.indexOf(r.lp)>=0){after[r.lp]--;retiredLp++;}});});
    // Approved restores: only rows currently __REMOVED__, on the report, with no live assignment elsewhere.
    var restoreMap=opts.restores||APPROVED_RESTORES,live=new Set();
    (ctx.assignments||[]).forEach(function(a){if(a.lp!=="__REMOVED__")live.add(canonicalKey(a.agent_name));});
    out.restores=[];var seenR=new Set();
    (ctx.assignments||[]).forEach(function(a){var k=canonicalKey(a.agent_name),lp=restoreMap[k];
      if(!lp||a.lp!=="__REMOVED__"||live.has(k)||seenR.has(k)||matchAgent(a.agent_name,report.index).status!=="present")return;
      seenR.add(k);out.restores.push({name:a.agent_name,lp:lp,rm:a.rm||"",level:a.level||""});after[lp]++;});
    out.after=after;out.lpTotalAfter=out.lpTotal-out.moves.length-retiredLp+out.restores.length;
    var cap=opts.maxShare||0.6;
    out.blocked=out.lpTotal>0&&out.moves.length>Math.floor(out.lpTotal*cap)&&!opts.allowLargeMove?"This report would move "+out.moves.length+" of "+out.lpTotal+" LP relationships (more than "+Math.round(cap*100)+"%). Confirm the report is complete before running.":"";
    // Outreach schedule: most productive history first, a steady number per business day.
    var load={};(ctx.openTasks||[]).forEach(function(t){load[t.work_date]=(load[t.work_date]||0)+1;});
    var days=businessDays(today,60),di=0;
    out.moves.forEach(function(m){if(m.route==="director"){m.task_date="";return;}while(di<days.length&&(load[days[di]]||0)>=TASKS_PER_DAY)di++;m.task_date=days[Math.min(di,days.length-1)];load[m.task_date]=(load[m.task_date]||0)+1;});
    return out;
  }

  async function pagedGet(api,path,max){
    var rows=[],size=1000;max=max||20000;
    for(var off=0;off<max;off+=size){
      var page=await api.get(path+(path.indexOf("?")>=0?"&":"?")+"limit="+size+"&offset="+off);
      if(!Array.isArray(page))throw new Error("Unexpected response reading "+path.split("?")[0]);
      rows=rows.concat(page);if(page.length<size)return rows;
    }
    throw new Error("Too many rows reading "+path.split("?")[0]+"; stopped for safety.");
  }
  async function loadContext(api){
    var q=encodeURIComponent;
    var res=await Promise.all([
      pagedGet(api,"agent_assignments?select=agent_name,lp,rm,level,closed_past_year,updated_at&order=agent_name.asc"),
      pagedGet(api,"agent_profiles?select=agent_name,email,phone,brokerage,relationship_type,strategic_partner_category,relationship_status,display_name,do_not_contact,powerbi_last_seen_at,powerbi_level,tier,closes_past_year,total_leads_past_year,latest_lead_date,latest_close_date&order=agent_name.asc"),
      pagedGet(api,"velocify_leads?select=referral_partner_name,status,date_added,last_update&order=date_added.desc"),
      pagedGet(api,"rm_followups?select=agent_name,lp,followup_date&order=id.asc").catch(function(){return [];}),
      pagedGet(api,"lp_flags?select=agent_name,lp,resolved&resolved=eq.false&order=id.asc").catch(function(){return [];}),
      pagedGet(api,"rm_work_queue?select=id,agent_name,agent_key,status,reason,tier,work_date,created_at&owner=eq."+q(LEDGER_OWNER)+"&order=created_at.asc"),
      pagedGet(api,"rm_work_queue?select=id,agent_name,agent_key,work_date,status&owner=eq.Amanda&source=eq."+q(SOURCE)+"&status=eq.open&order=work_date.asc"),
      pagedGet(api,"partner_directory?select=id,name,lp,rm,archived&order=name.asc").catch(function(){return [];})
    ]);
    return {assignments:res[0],profiles:res[1],leads:res[2],followups:res[3],flags:res[4],ledger:res[5],openTasks:res[6],directory:res[7]};
  }
  function lastRun(ctx){
    var runs=(ctx.ledger||[]).filter(function(r){return r.status==="run";}).map(parseLedger).filter(function(r){return r.named;});
    return runs.length?runs[runs.length-1]:null;
  }
  // Report from the rows of an upload (array of objects keyed by Power BI column header).
  function reportFromRows(rows,uploadDay){
    uploadDay=uploadDay||isoDay(new Date());
    var names=[],asOf="",los=new Set(),headers=null;
    (rows||[]).forEach(function(r){
      if(!headers)headers=Object.keys(r||{});
      var n=String(r&&r["Agent"]||"").trim();if(!n||/^agent$|^nan$/i.test(n))return;names.push(n);
      if(r["LO"])los.add(String(r["LO"]).trim().toUpperCase());
      ["Latest Lead (In Velocify)","Latest File Started","Latest Contract","Latest Close"].forEach(function(c){var d=excelDay(r[c]);if(d&&d<=uploadDay&&d>asOf)asOf=d;});
    });
    return {index:buildReportIndex(names),asOf:asOf,headers:headers,loanOfficers:Array.from(los),source:"upload"};
  }
  function excelDay(v){
    if(v==null||v==="")return "";
    var d=v instanceof Date?v:(typeof v==="number"&&v>20000?new Date(Math.round((v-25569)*DAY)):new Date(v));
    return isNaN(d)||d.getFullYear()<1990?"":d.toISOString().slice(0,10);
  }
  // Report from the population the last upload stamped on agent_profiles (same 140 rows as the file).
  function reportFromProfiles(profiles){
    var stamps=(profiles||[]).map(function(p){return Date.parse(p.powerbi_last_seen_at||"");}).filter(isFinite);
    if(!stamps.length)return {index:buildReportIndex([]),asOf:"",source:"profiles"};
    var latest=Math.max.apply(null,stamps),pop=(profiles||[]).filter(function(p){var t=Date.parse(p.powerbi_last_seen_at||"");return isFinite(t)&&latest-t<5*60000;});
    // Scheduled (future) closings are not evidence of report freshness; cap at the upload day.
    var cap=isoDay(new Date(latest)),asOf="";pop.forEach(function(p){[p.latest_lead_date,p.latest_close_date].forEach(function(d){d=String(d||"").slice(0,10);if(d<=cap&&d>asOf)asOf=d;});});
    return {index:buildReportIndex(pop.map(function(p){return p.agent_name;})),asOf:asOf,stamp:new Date(latest).toISOString(),source:"profiles"};
  }

  async function execute(api,planned,report,opts){
    opts=opts||{};var nowIso=new Date().toISOString(),today=planned.today,week=mondayOf(today);
    var ctx=opts.ctx||{},ledger=ctx.ledger||[],openTasks=ctx.openTasks||[],directory=ctx.directory||[];
    var result={moved:[],skipped:[],errors:[],tasksCreated:0,tasksExisting:0};
    if(planned.blocked)throw new Error(planned.blocked);
    result.merged=[];result.restored=[];
    for(var qi=0;qi<(planned.restores||[]).length;qi++){
      var q=planned.restores[qi];
      try{
        var rl=await api.post("rm_work_queue",{owner:LEDGER_OWNER,agent_name:q.name,agent_key:ledgerKey("restored",q.name),source:SOURCE,activity_type:"Restored to LP",status:"restored",
          reason:JSON.stringify({v:1,category:"Director-approved restore",restored_lp:q.lp,previous_lp:"__REMOVED__",restored_at:nowIso}),tier:q.level||null,priority_score:0,work_date:today,week_start:week});
        if(!Array.isArray(rl)||!rl.length)throw new Error("Restore history could not be verified");
        var back=await api.patch("agent_assignments?agent_name=eq."+encodeURIComponent(q.name)+"&lp=eq.__REMOVED__",{lp:q.lp,updated_at:nowIso});
        if(!Array.isArray(back)||back.length!==1){await api.patch("rm_work_queue?id=eq."+encodeURIComponent(rl[0].id),{status:"superseded"}).catch(function(){});result.skipped.push({name:q.name,why:"Changed by someone else during the run; not restored"});continue;}
        // Un-archive the shared profile so the directory and trackers show the agent again.
        await api.patch("agent_profiles?agent_name=eq."+encodeURIComponent(q.name),{relationship_status:"active"}).catch(function(e){result.errors.push({name:q.name,error:"Profile: "+e.message});});
        for(var dq=0;dq<directory.length;dq++){var dr=directory[dq];if(canonicalKey(dr.name)===canonicalKey(q.name))
          await api.patch("partner_directory?id=eq."+encodeURIComponent(dr.id),{archived:false,lp:q.lp}).catch(function(e){result.errors.push({name:q.name,error:"Directory: "+e.message});});}
        result.restored.push({name:q.name,lp:q.lp});
      }catch(e){result.errors.push({name:q.name,error:String(e&&e.message||e)});}
    }
    for(var di=0;di<(planned.duplicates||[]).length;di++){
      var dup=planned.duplicates[di];
      for(var ri=0;ri<dup.retire.length;ri++){
        var r=dup.retire[ri];
        try{
          var lg=await api.post("rm_work_queue",{owner:LEDGER_OWNER,agent_name:r.agent_name,agent_key:ledgerKey("merged",r.agent_name),source:SOURCE,activity_type:"Duplicate merged",status:"merged",
            reason:JSON.stringify({v:1,category:"Duplicate record",merged_into:dup.keep.agent_name,previous_lp:r.lp,previous_rm:r.rm||"Unassigned",merged_at:nowIso}),tier:r.level||null,priority_score:0,work_date:today,week_start:week});
          if(!Array.isArray(lg)||!lg.length)throw new Error("Merge history could not be verified");
          var gone=await api.patch("agent_assignments?agent_name=eq."+encodeURIComponent(r.agent_name)+"&lp=eq."+encodeURIComponent(r.lp),{lp:"__REMOVED__",updated_at:nowIso});
          if(!Array.isArray(gone)||gone.length!==1){await api.patch("rm_work_queue?id=eq."+encodeURIComponent(lg[0].id),{status:"superseded"}).catch(function(){});result.skipped.push({name:r.agent_name,why:"Changed by someone else during the run; duplicate left as is"});continue;}
          var keepKey=String(dup.keep.agent_name).trim().toLowerCase();
          for(var dj=0;dj<directory.length;dj++){var dd=directory[dj];if(String(dd.name).trim().toLowerCase()===String(r.agent_name).trim().toLowerCase()&&!dd.archived&&String(dd.name).trim().toLowerCase()!==keepKey)
            await api.patch("partner_directory?id=eq."+encodeURIComponent(dd.id),{archived:true}).catch(function(e){result.errors.push({name:r.agent_name,error:"Directory: "+e.message});});}
          result.merged.push({name:r.agent_name,into:dup.keep.agent_name,previous_lp:r.lp});
        }catch(e){result.errors.push({name:r.agent_name,error:String(e&&e.message||e)});}
      }
    }
    for(var i=0;i<planned.moves.length;i++){
      var m=planned.moves[i],key=canonicalKey(m.name);
      try{
        // 1) History first, so the previous LP/RM is never lost even if a later step fails.
        var live=ledger.filter(function(r){return canonicalKey(r.agent_name)===key&&LIVE_LEDGER.indexOf(r.status)>=0;}),created=null;
        if(!live.length){
          var dir=m.route==="director",st=dir?"director":"reactivation";
          var entry={v:1,category:dir?"Director strategic":"Reactivation",reason:REASON,previous_lp:m.lp,previous_rm:m.rm||"Unassigned",new_rm:m.newRm,strategic:m.strategic||"",archived:!!m.archived,reassigned_at:nowIso,
            report_as_of:report.asOf||"",report_rows:planned.reportSize,historical_level:m.level,closed_past_year:m.closed_past_year,total_leads:m.total_leads,latest_lead:m.latest_lead,latest_close:m.latest_close};
          var led=await api.post("rm_work_queue",{owner:LEDGER_OWNER,agent_name:m.name,agent_key:ledgerKey(st,m.name),source:SOURCE,activity_type:dir?"Director strategic":"Reactivation",status:st,
            reason:JSON.stringify(entry),tier:m.level||null,priority_score:m.score,work_date:today,week_start:week});
          if(!Array.isArray(led)||!led.length)throw new Error("Reactivation history could not be verified");
          created=led[0];ledger.push(created);
        }
        // 2) Ownership change, conditional on the previous LP: a concurrent manual change (or another
        //    browser running the same reconciliation) always wins and nothing is duplicated.
        var changed=await api.patch("agent_assignments?agent_name=eq."+encodeURIComponent(m.name)+"&lp=eq."+encodeURIComponent(m.lp),{lp:"Unassigned",rm:m.newRm,updated_at:nowIso});
        if(!Array.isArray(changed)||changed.length!==1){
          if(created&&created.id!=null){await api.patch("rm_work_queue?id=eq."+encodeURIComponent(created.id)+"&status=eq."+created.status,{status:"superseded"}).catch(function(){});created.status="superseded";}
          result.skipped.push({name:m.name,lp:m.lp,why:"Assignment changed by someone else during the run; left as is"});continue;
        }
        // 3) Outreach task for Amanda, once.
        var hasTask=m.route==="director"||openTasks.some(function(t){return canonicalKey(t.agent_name)===key;});
        if(!hasTask){
          var task=await api.post("rm_work_queue",{owner:"Amanda",agent_name:m.name,agent_key:key,source:SOURCE,activity_type:TASK_TYPE,status:"open",
            reason:"Reactivation · "+REASON+" · previously "+m.lp+"'s"+(m.level?" ("+m.level+")":"")+". Have a real conversation; a voicemail or unanswered text is not reactivation.",
            tier:m.level||null,priority_score:m.score,work_date:m.task_date,week_start:mondayOf(m.task_date)});
          if(!Array.isArray(task)||!task.length)throw new Error("Outreach task could not be verified");
          openTasks.push(task[0]);result.tasksCreated++;
        }else if(m.route!=="director")result.tasksExisting++;
        // 4) Partner Directory mirror.
        directory.filter(function(d){return canonicalKey(d.name)===key&&!d.archived&&d.lp===m.lp;}).forEach(function(d){d._update=true;});
        for(var j=0;j<directory.length;j++){var d=directory[j];if(!d._update)continue;delete d._update;
          await api.patch("partner_directory?id=eq."+encodeURIComponent(d.id)+"&lp=eq."+encodeURIComponent(m.lp),{lp:"Unassigned",rm:m.newRm}).catch(function(e){result.errors.push({name:m.name,error:"Directory: "+e.message});});}
        result.moved.push({name:m.name,previous_lp:m.lp,previous_rm:m.rm||"Unassigned",new_rm:m.newRm,route:m.route,archived:!!m.archived,level:m.level,task_date:m.task_date});
      }catch(e){result.errors.push({name:m.name,error:String(e&&e.message||e)});}
    }
    var runEntry={v:1,run_at:nowIso,named:planned.reportSize,as_of:report.asOf||"",source:report.source,stamp:report.stamp||"",lp_before:planned.before,lp_total_before:planned.lpTotal,
      moved:result.moved.length,merged:(result.merged||[]).length,restored:(result.restored||[]).length,protected:planned.protected.length,uncertain:planned.uncertain.length,errors:result.errors.length,module:VERSION};
    try{await api.post("rm_work_queue",{owner:LEDGER_OWNER,agent_name:"Power BI reconciliation run",agent_key:"__run__"+nowIso,source:SOURCE,activity_type:"Reconciliation Run",status:"run",reason:JSON.stringify(runEntry),work_date:today,week_start:week,priority_score:0});}
    catch(e){result.errors.push({name:"(run log)",error:e.message});}
    return result;
  }

  /* One call for both the upload hook and the manual Admin button. */
  async function reconcile(api,opts){
    opts=opts||{};var ctx=await loadContext(api);
    var report=opts.rows?reportFromRows(opts.rows,opts.today):reportFromProfiles(ctx.profiles);
    var check=validateReport(report,lastRun(ctx),{today:opts.today||isoDay(new Date())});
    var planned=plan(ctx,report,{today:opts.today,strategicCheck:opts.strategicCheck,allowLargeMove:opts.allowLargeMove});
    var out={report:{size:report.index.size,asOf:report.asOf,source:report.source,stamp:report.stamp||""},check:check,plan:planned,result:null};
    if(!check.ok||opts.dryRun||planned.blocked)return out;
    out.result=await execute(api,planned,report,{ctx:ctx});
    var fresh=await pagedGet(api,"agent_assignments?select=agent_name,lp&order=agent_name.asc");
    var verified={};LPS.forEach(function(l){verified[l]=0;});fresh.forEach(function(a){if(LPS.indexOf(a.lp)>=0)verified[a.lp]++;});
    out.verifiedAfter=verified;out.verifiedTotal=LPS.reduce(function(s,l){return s+verified[l];},0);
    return out;
  }

  /*
   * Automatic mode for future uploads: when a newer Power BI population has been stamped than the
   * last accepted run, reconcile it. The very first reconciliation is always run by a person from
   * the Director Hub so the initial move is reviewed; every later complete upload runs by itself.
   */
  async function autoRunIfNew(api,opts){
    opts=opts||{};
    var runs=await api.get("rm_work_queue?select=reason,created_at&owner=eq."+encodeURIComponent(LEDGER_OWNER)+"&status=eq.run&order=created_at.desc&limit=5");
    if(!Array.isArray(runs)||!runs.length)return {skipped:"No reviewed reconciliation yet; run the first one from the Director Hub."};
    var prev=parseLedger(runs[0]);
    if(Date.now()-Date.parse(runs[0].created_at||0)<2*60000)return {skipped:"A reconciliation just ran."};
    var stampRows=await api.get("agent_profiles?select=powerbi_last_seen_at&powerbi_last_seen_at=not.is.null&order=powerbi_last_seen_at.desc&limit=1");
    var stamp=Array.isArray(stampRows)&&stampRows[0]?stampRows[0].powerbi_last_seen_at:"";
    if(!stamp||!prev.stamp||Date.parse(stamp)<=Date.parse(prev.stamp)+1000)return {skipped:"No new Power BI upload since the last reconciliation."};
    // Let the upload finish stamping every row before reading the population.
    if(Date.now()-Date.parse(stamp)<3*60000)return {skipped:"Power BI upload still settling; will check again."};
    return reconcile(api,opts);
  }

  /* RM-side helpers used by Amanda's dashboard. */
  function stageFor(entry,ledgerRow,acts,leads){
    var since=String(entry.reassigned_at||ledgerRow.created_at||"").slice(0,10);
    var meaningful=(acts||[]).filter(function(a){return String(a.act_date||"")>=since&&a._meaningful;});
    var referrals=(leads||[]).filter(function(l){return String(l.date_added||"").slice(0,10)>=since;});
    var stage=ledgerRow.status==="reactivated"?"Reactivated":ledgerRow.status==="ready_for_lp"?"Ready for LP introduction":meaningful.length>=2?"Rebuilding":meaningful.length===1?"Meaningful conversation":"Not yet reached";
    return {stage:stage,meaningful:meaningful.length,referrals:referrals.length,lastMeaningful:meaningful.map(function(a){return a.act_date;}).sort().pop()||""};
  }
  function outreachStrategy(entry){
    var lv=entry.historical_level,c=Number(entry.closed_past_year||0);
    if(lv==="A"||lv==="Channel"||c>=4)return "High-value lapse: call personally, ask what changed and whether another lender is involved; offer a meeting.";
    if(lv==="B"||c>=2)return "Proven producer: call with a market update and a concrete offer (pre-approval turnaround, co-marketing).";
    if(c>=1||Number(entry.total_leads||0)>0)return "Past referrer: personal call or text referencing the last file; ask about current buyers.";
    return "Light history: introduce yourself as their RM, confirm they are active, and learn how they work buyers.";
  }

  /*
   * Conversation outcomes → next action. Each maps onto an existing activity outcome so activity
   * definitions and scorecard rules stay unchanged: attempts (no answer, voicemail, text) use the
   * existing non-meaningful outcomes and never count as a conversation or as reactivation.
   */
  var OUTCOMES=[
    {key:"no_answer",label:"No answer",outcome:"No answer",meaningful:false,days:2,next:"Try again at a different time of day."},
    {key:"vm_text",label:"Left voicemail or sent text",outcome:"Left voicemail",meaningful:false,days:3,next:"Follow up by phone if they have not replied."},
    {key:"meaningful",label:"Meaningful conversation",outcome:"Requires follow-up",meaningful:true,days:7,next:"Document where the relationship stands and confirm the agreed next step."},
    {key:"no_buyers",label:"Talked · no active buyers",outcome:"Requires follow-up",meaningful:true,days:21,next:"Keep developing the relationship: market update and a check-in on new buyers."},
    {key:"service",label:"Service concern raised",outcome:"Needs manager attention",meaningful:true,days:1,next:"Service recovery: resolve the concern, then confirm the fix with the agent.",recovery:true},
    {key:"buyer",label:"Active buyer opportunity",outcome:"Positive",meaningful:true,days:1,next:"Coordinate financing support: connect the buyer with an LP and confirm the pre-approval path."},
    {key:"positive",label:"Positive relationship development",outcome:"Positive",meaningful:true,days:5,next:"Book a meeting or business-planning conversation."},
    {key:"ready",label:"Ready for LP introduction",outcome:"Positive",meaningful:true,days:3,next:"Warm handoff: joint call or meeting with an LP, then record the reintroduction.",ready:true},
    {key:"referral",label:"New referral received",outcome:"Positive",meaningful:true,days:1,next:"Verify the referral in Velocify before counting it as new business."}
  ];
  function outcomeFor(key){for(var i=0;i<OUTCOMES.length;i++)if(OUTCOMES[i].key===key)return OUTCOMES[i];return null;}
  function addBusinessDays(day,n){var d=new Date(day+"T12:00:00"),added=0;while(added<n){d.setDate(d.getDate()+1);if(d.getDay()!==0&&d.getDay()!==6)added++;}return isoDay(d);}
  var RX_TAG=/\[RX_OUTCOME:([a-z_]+)\]/;
  function lastOutcome(history,since){
    var list=(history||[]).filter(function(a){return String(a.act_date||"")>=String(since||"")&&RX_TAG.test(String(a.notes||""));})
      .sort(function(a,b){return String(b.act_date).localeCompare(String(a.act_date))||String(b.created_at||b.id||"").localeCompare(String(a.created_at||a.id||""));});
    return list.length?{key:RX_TAG.exec(list[0].notes)[1],act:list[0]}:null;
  }
  /*
   * Daily priority. Commitments come first (overdue, then due today, then dated follow-ups), so
   * unfinished outreach carries forward on its own; then historical production, prior relationship
   * strength, referral potential, time since the last meaningful conversation and open opportunities.
   */
  function priorityFor(r,today){
    var s=Number(r.score||0)/4,why=[],p=r.profile||{};
    var overdue=(r.open||[]).some(function(t){return t.work_date<today;}),due=(r.open||[]).some(function(t){return t.work_date===today;});
    if(overdue){s+=1000;why.push("overdue follow-up");}else if(due){s+=700;why.push("outreach due today");}
    if(r.followUp&&r.followUp<=today&&!overdue&&!due){s+=500;why.push("follow-up commitment due");}
    if(r.pendingReferral){s+=600;why.push("referral to verify");}
    if(r.ledger&&r.ledger.status==="ready_for_lp"){s+=400;why.push("ready for LP introduction");}
    var prior=Number(r.priorMeaningful||0);if(prior){s+=Math.min(prior,5)*30;why.push(prior+" past conversation"+(prior>1?"s":""));}
    var leads=Number((r.entry&&r.entry.total_leads)||p.total_leads_past_year||0);if(leads){s+=Math.min(leads,20)*6;}
    if(p.high_potential_flag){s+=120;why.push("high potential");}
    if(String(p.next_growth_opportunity||"").trim()){s+=80;why.push("open opportunity");}
    var lm=r.stage&&r.stage.lastMeaningful||p.last_meaningful_contact_date||"";
    var gap=lm?Math.round((Date.parse(today)-Date.parse(String(lm).slice(0,10)))/DAY):365;
    s+=Math.min(Math.max(gap,0),365)/3;
    return {score:Math.round(s),why:why};
  }
  function dailyPriorities(rows,today,n){
    return (rows||[]).filter(function(r){return r.ledger&&(r.ledger.status==="reactivation"||r.ledger.status==="ready_for_lp");})
      .map(function(r){var p=priorityFor(r,today);return {row:r,score:p.score,why:p.why};})
      .sort(function(a,b){return b.score-a.score||a.row.name.localeCompare(b.row.name);}).slice(0,n||5);
  }

  return {VERSION:VERSION,LPS:LPS,OUTCOMES:OUTCOMES,outcomeFor:outcomeFor,addBusinessDays:addBusinessDays,lastOutcome:lastOutcome,priorityFor:priorityFor,dailyPriorities:dailyPriorities,editDistance:editDistance,SOURCE:SOURCE,LEDGER_OWNER:LEDGER_OWNER,REASON:REASON,TASK_TYPE:TASK_TYPE,
    nameKey:nameKey,looseKey:looseKey,canonicalKey:canonicalKey,buildReportIndex:buildReportIndex,matchAgent:matchAgent,strategicReason:strategicReason,
    validateReport:validateReport,plan:plan,findDuplicates:findDuplicates,execute:execute,reconcile:reconcile,autoRunIfNew:autoRunIfNew,loadContext:loadContext,reportFromRows:reportFromRows,reportFromProfiles:reportFromProfiles,
    parseLedger:parseLedger,stageFor:stageFor,outreachStrategy:outreachStrategy,priorityScore:priorityScore,businessDays:businessDays,mondayOf:mondayOf,isoDay:isoDay,lastRun:lastRun};
});
