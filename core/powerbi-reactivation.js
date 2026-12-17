/*
 * Power BI → Amanda Reactivation (shared by the LP and RM trackers).
 *
 * Business rule (2026-12-14): an LP-assigned agent with no qualifying business in the last 90 days
 * (lead, file started, contract, close or referral) and nothing in progress moves to LP "Unassigned"
 * with Amanda as RM, categorized as Reactivation, unless a relationship-management decision protects
 * it (Director-owned, strategic partner, builder, archived/removed/excluded, do not contact, manual
 * exception, active transaction, pipeline, pending referral or open commitment). Presence in the
 * Power BI report alone never decides anything.
 *
 * Power BI is the source of truth for production; Supabase is the source of truth for ownership and
 * relationship decisions. This module never merges, restores, deletes or edits profiles.
 *
 * Writes happen only through database functions (migration 20261214200000_reactivation_safeguards.sql):
 *   rx_register_batch / rx_claim_batch  one verified upload = one reconciliation, never twice
 *   rx_apply_transfer                   one atomic transfer per agent with server-side protection checks,
 *                                       ledger history, at most one open task, directory mirror, audit row
 *   rx_finish_batch                     run record;  rx_rollback_transfer / rx_rollback_batch: undo (SQL editor)
 * Without those functions, or without a verified batch, everything here is preview only.
 */
(function(root,factory){
  if(typeof module==="object"&&module.exports)module.exports=factory();
  else root.CTReactivation=factory();
})(typeof self!=="undefined"?self:this,function(){
  "use strict";
  var VERSION="2026-12-14.1";
  var LPS=["Gavin","Karen","Osgood","Said"]; // active LP2 roster (Jordan departed Dec 2026)
  var SOURCE="Power BI Reactivation";
  var LEDGER_OWNER="Reactivation Ledger";
  var REASON="Missing from Latest Power BI"; // fallback label for ledger rows written before 2026-12-14
  var TASK_TYPE="Reconnect Outreach"; // existing activity type, so logged outreach clears the task automatically
  var TASKS_PER_DAY=8;
  var DIRECTOR="Nyny";
  // Verified aliases: the same person written differently in Power BI and the tracker.
  var VERIFIED_ALIASES={"heather minor":"heather henry minor","heather minier":"heather henry minor","yvetta":"yvetta harrison","slavi jordanov":"slavisha jordanov","sasha antonova":"alexandra antonova","sarah shumaker":"sarah schumaker","calum dilbert":"calvin dibert","jennifer hochmiller":"jenny hochmiller","jordan hollibaugh":"jordan holibaugh"}; // Holibaugh confirmed by Nyny 12/17/2026
  // Director-confirmed correct spellings (12/8/2026): suggested keeper when a Director reviews a duplicate.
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
   * Possible duplicate identities: two live assignment rows that normalize to the same name or a
   * verified alias. Reported for Director review only, with a suggested keeper (most complete record);
   * this module never retires, merges or deletes a record.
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

  /*
   * Qualifying business for one agent. Sources: the Power BI row in this upload (lead, file started,
   * contract and close dates; active prequals and pipeline), the last stamped profile dates and
   * Velocify referrals. A future contract or closing date is scheduled business, so the agent is active.
   * Dormant = no qualifying business for more than DORMANT_DAYS whole days and nothing in progress.
   */
  var DORMANT_DAYS=90;
  var BUSINESS_COLUMNS=[["Latest Lead (In Velocify)","Latest lead"],["Latest File Started","Latest file started"],["Latest Contract","Latest contract"],["Latest Close","Latest close"]];
  var PROFILE_DATES=[["latest_lead_date","Latest lead"],["latest_file_started_date","Latest file started"],["latest_contract_date","Latest contract"],["latest_close_date","Latest close"]];
  var NOT_A_REFERRAL=/fake|bad lead|test lead|duplicate/i;
  function dayNumber(iso){var t=Date.parse(String(iso||"").slice(0,10)+"T00:00:00Z");return isFinite(t)?Math.round(t/DAY):NaN;}
  function daysSince(iso,today){return dayNumber(today)-dayNumber(iso);}
  function num(v){var n=parseFloat(String(v==null?"":v).replace(/[$,%\s]/g,""));return isFinite(n)?n:0;}
  function businessEvidence(row,profile,leads,today){
    var dates=[];
    if(row)BUSINESS_COLUMNS.forEach(function(c){var d=excelDay(row[c[0]]);if(d)dates.push({date:d,what:c[1]});});
    if(profile)PROFILE_DATES.forEach(function(c){var d=String(profile[c[0]]||"").slice(0,10);if(/^\d{4}-\d\d-\d\d$/.test(d))dates.push({date:d,what:c[1]});});
    (leads||[]).forEach(function(l){var d=String(l.date_added||"").slice(0,10);if(/^\d{4}-\d\d-\d\d$/.test(d)&&!NOT_A_REFERRAL.test(l.status||""))dates.push({date:d,what:"Referred lead"});});
    var scheduled=dates.filter(function(d){return d.date>today&&/contract|close/i.test(d.what);});
    var past=dates.filter(function(d){return d.date<=today;}).sort(function(a,b){return b.date.localeCompare(a.date);});
    var pipeline=row?num(row["Active Prequals"])+num(row["Active In Pipeline"]):0;
    var latest=past[0]||null,days=latest?daysSince(latest.date,today):Infinity;
    return {latest:latest,days:days,pipeline:pipeline,scheduled:scheduled.length>0,dormant:days>DORMANT_DAYS&&pipeline<=0&&!scheduled.length};
  }

  /*
   * Pure planning step. Every LP-assigned relationship lands in exactly one list:
   *   active     qualifying business within 90 days, or business in progress: stays with the LP
   *   protected  dormant or missing but protected by a relationship-management decision: stays
   *   review     ambiguous (possible duplicate, uncertain name match, no shared profile): a Director decides
   *   moves      dormant, unprotected and unambiguous: eligible for Reactivation with Amanda
   * Nothing is merged, restored or deleted by this module.
   */
  function plan(ctx,report,opts){
    opts=opts||{};var today=opts.today||isoDay(new Date());
    var profiles=new Map();(ctx.profiles||[]).forEach(function(p){var k=canonicalKey(p.agent_name);if(!profiles.has(k))profiles.set(k,p);});
    var leadsBy=new Map();(ctx.leads||[]).forEach(function(l){var k=canonicalKey(l.referral_partner_name);if(!k)return;if(!leadsBy.has(k))leadsBy.set(k,[]);leadsBy.get(k).push(l);});
    var ledgerBy=new Map();(ctx.ledger||[]).forEach(function(r){if(r.status==="run")return;var k=canonicalKey(r.agent_name);if(!ledgerBy.has(k))ledgerBy.set(k,[]);ledgerBy.get(k).push(r);});
    var flagsBy=new Set((ctx.flags||[]).filter(function(f){return !f.resolved;}).map(function(f){return canonicalKey(f.agent_name);}));
    var followBy=new Map();(ctx.followups||[]).forEach(function(f){if(String(f.followup_date||"")>=today){var k=canonicalKey(f.agent_name);followBy.set(k,(followBy.get(k)||[]).concat(f.followup_date));}});
    var workBy=new Map();(ctx.openWork||[]).forEach(function(w){if(w.source===SOURCE)return;var k=canonicalKey(w.agent_name);if(!k)return;workBy.set(k,(workBy.get(k)||[]).concat(w.owner+" "+(w.work_date||"")));});
    var dirBy=new Map();(ctx.directory||[]).forEach(function(d){var k=canonicalKey(d.name);if(!dirBy.has(k))dirBy.set(k,[]);dirBy.get(k).push(d);});
    var lpRows=(ctx.assignments||[]).filter(function(a){return LPS.indexOf(a.lp)>=0;});
    var before={};LPS.forEach(function(l){before[l]=0;});lpRows.forEach(function(a){before[a.lp]++;});
    var duplicates=findDuplicates(ctx.assignments,ctx.profiles),dupKeys=new Set(duplicates.map(function(d){return d.key;}));
    var out={active:[],present:[],moves:[],protected:[],review:[],duplicates:duplicates,restores:[],before:before,lpTotal:lpRows.length,reportSize:report.index.size,today:today,dormantDays:DORMANT_DAYS};
    out.uncertain=out.review; // older readers
    lpRows.forEach(function(a){
      var k=canonicalKey(a.agent_name),p=profiles.get(k)||null,base={name:a.agent_name,lp:a.lp,rm:a.rm||""};
      if(dupKeys.has(k)){out.review.push(Object.assign(base,{kind:"duplicate",note:"Possible duplicate record; a Director confirms before anything changes"}));return;}
      var m=matchAgent(a.agent_name,report.index);
      if(m.status==="uncertain"){out.review.push(Object.assign(base,{kind:"name match",note:m.note}));return;}
      var row=m.status==="present"&&report.rowsByKey?report.rowsByKey.get(canonicalKey(a.agent_name))||report.rowsByKey.get(nameKey(a.agent_name))||null:null;
      var ev=businessEvidence(row,p,leadsBy.get(k),today),reasons=[];
      // Relationship-management decisions (Supabase) always win over production data.
      var strat=strategicReason(a.agent_name,p)||(opts.strategicCheck?opts.strategicCheck(a.agent_name,p):"");
      var dirs=dirBy.get(k)||[];
      if(EXCLUDED.indexOf(nameKey(a.agent_name))>=0)reasons.push("Excluded account");
      if(String(a.rm||"").trim().toLowerCase()===DIRECTOR.toLowerCase()||dirs.some(function(d){return String(d.rm||"").trim().toLowerCase()===DIRECTOR.toLowerCase();}))reasons.push("Director-owned account");
      if(strat)reasons.push(strat);
      else if(p&&p.relationship_type&&p.relationship_type!=="realtor")reasons.push("Protected relationship type ("+p.relationship_type+")");
      if(/builder/i.test(String(p&&(p.powerbi_level||p.tier)||"")+" "+String(a.level||"")))reasons.push("Builder");
      if(p&&(p.relationship_status==="inactive"||p.display_name==="__HIDDEN__"||p.display_name==="__ROSTER_DELETE_V42__"))reasons.push("Archived or removed relationship");
      if(dirs.length&&dirs.every(function(d){return d.archived;}))reasons.push("Archived in Partner Directory");
      if(p&&p.do_not_contact)reasons.push("Do not contact");
      (ledgerBy.get(k)||[]).forEach(function(r){
        if(r.status==="exception")reasons.push("Approved manual exception"+(parseLedger(r).note?": "+parseLedger(r).note:""));
        var back=parseLedger(r).reactivated_at||"";if(r.status==="reactivated"&&back&&daysSince(back,today)<=DORMANT_DAYS)reasons.push("Reintroduced to LP on "+back.slice(0,10));
      });
      var leads=leadsBy.get(k)||[];
      var txn=leads.filter(function(l){var d=String(l.last_update||l.date_added||"").slice(0,10);return TRANSACTION_LEAD.test(l.status||"")&&/^\d{4}/.test(d)&&daysSince(d,today)<=DORMANT_DAYS;});
      if(txn.length)reasons.push("Active transaction ("+txn.map(function(l){return l.status;}).join("; ")+")");
      if(ev.scheduled)reasons.push("Scheduled contract or closing");
      if(ev.pipeline>0)reasons.push("Active preapprovals or pipeline ("+ev.pipeline+")");
      var open=leads.filter(function(l){var d=String(l.last_update||l.date_added||"").slice(0,10);return !TERMINAL_LEAD.test(l.status||"")&&!TRANSACTION_LEAD.test(l.status||"")&&/^\d{4}/.test(d)&&daysSince(d,today)<=DORMANT_DAYS;});
      if(open.length)reasons.push("Pending referral ("+open.length+" open lead"+(open.length>1?"s":"")+")");
      if(flagsBy.has(k))reasons.push("Unresolved LP flag");
      if(followBy.has(k))reasons.push("Open follow-up commitment due "+followBy.get(k).join(", "));
      if(workBy.has(k))reasons.push("Open commitment ("+workBy.get(k).join("; ")+")");
      var item=Object.assign(base,{level:(p&&p.powerbi_level)||a.level||"",closed_past_year:Number(a.closed_past_year||(p&&p.closes_past_year)||0),
        route:"amanda",newRm:"Amanda",inReport:m.status==="present",lastBusiness:ev.latest?ev.latest.date:"",lastBusinessWhat:ev.latest?ev.latest.what:"",daysSinceBusiness:isFinite(ev.days)?ev.days:null,
        total_leads:Number(p&&p.total_leads_past_year||0),latest_lead:p&&p.latest_lead_date||"",latest_close:p&&p.latest_close_date||"",hasProfile:!!p,score:priorityScore(a,p),updated_at:a.updated_at||null});
      if(!ev.dormant){out.active.push(item);if(m.status==="present")out.present.push(item);return;}
      if(reasons.length){item.reasons=reasons;out.protected.push(item);return;}
      if(!p){item.kind="no profile";item.note="No shared relationship profile; a Director confirms who this is before it moves";out.review.push(item);return;}
      out.moves.push(item);
    });
    out.moves.sort(function(x,y){return y.score-x.score||x.name.localeCompare(y.name);});
    var after={};LPS.forEach(function(l){after[l]=before[l];});out.moves.forEach(function(m){after[m.lp]--;});
    out.after=after;out.lpTotalAfter=out.lpTotal-out.moves.length;
    var cap=opts.maxShare||0.6;
    out.blocked=out.lpTotal>0&&out.moves.length>Math.floor(out.lpTotal*cap)&&!opts.allowLargeMove?"This report would move "+out.moves.length+" of "+out.lpTotal+" LP relationships (more than "+Math.round(cap*100)+"%). Confirm the report is complete before running.":"";
    // Outreach schedule: most productive history first, a steady number per business day.
    var load={};(ctx.openTasks||[]).forEach(function(t){load[t.work_date]=(load[t.work_date]||0)+1;});
    var days=businessDays(today,60),di=0;
    out.moves.forEach(function(m){while(di<days.length&&(load[days[di]]||0)>=TASKS_PER_DAY)di++;m.task_date=days[Math.min(di,days.length-1)];load[m.task_date]=(load[m.task_date]||0)+1;});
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
  // Every protection source is required: if one cannot be read, nothing is planned (no silent gaps).
  async function loadContext(api){
    var q=encodeURIComponent;
    var res=await Promise.all([
      pagedGet(api,"agent_assignments?select=agent_name,lp,rm,level,closed_past_year,updated_at&order=agent_name.asc"),
      pagedGet(api,"agent_profiles?select=agent_name,email,phone,brokerage,relationship_type,strategic_partner_category,relationship_status,display_name,do_not_contact,powerbi_last_seen_at,powerbi_level,tier,closes_past_year,total_leads_past_year,latest_lead_date,latest_close_date&order=agent_name.asc"),
      pagedGet(api,"velocify_leads?select=referral_partner_name,status,date_added,last_update&order=date_added.desc"),
      pagedGet(api,"rm_followups?select=agent_name,lp,followup_date&order=id.asc"),
      pagedGet(api,"lp_flags?select=agent_name,lp,resolved&resolved=eq.false&order=id.asc"),
      pagedGet(api,"rm_work_queue?select=id,agent_name,agent_key,status,reason,tier,work_date,created_at&owner=eq."+q(LEDGER_OWNER)+"&order=created_at.asc"),
      pagedGet(api,"rm_work_queue?select=id,agent_name,agent_key,work_date,status&owner=eq.Amanda&source=eq."+q(SOURCE)+"&status=eq.open&order=work_date.asc"),
      pagedGet(api,"partner_directory?select=id,name,lp,rm,archived&order=name.asc"),
      pagedGet(api,"rm_work_queue?select=agent_name,owner,source,work_date&status=eq.open&owner=in.(Amanda,Nyny)&order=work_date.asc")
    ]);
    return {assignments:res[0],profiles:res[1],leads:res[2],followups:res[3],flags:res[4],ledger:res[5],openTasks:res[6],directory:res[7],openWork:res[8]};
  }
  function lastRun(ctx){
    var runs=(ctx.ledger||[]).filter(function(r){return r.status==="run";}).map(parseLedger).filter(function(r){return r.named;});
    return runs.length?runs[runs.length-1]:null;
  }
  // Report from the rows of an upload (array of objects keyed by Power BI column header).
  function reportFromRows(rows,uploadDay){
    uploadDay=uploadDay||isoDay(new Date());
    var names=[],asOf="",los=new Set(),headers=null,byKey=new Map();
    (rows||[]).forEach(function(r){
      if(!headers)headers=Object.keys(r||{});
      var n=String(r&&r["Agent"]||"").trim();if(!n||/^agent$|^nan$/i.test(n))return;names.push(n);
      [canonicalKey(n),nameKey(n)].forEach(function(k){if(k&&!byKey.has(k))byKey.set(k,r);});
      if(r["LO"])los.add(String(r["LO"]).trim().toUpperCase());
      BUSINESS_COLUMNS.forEach(function(c){var d=excelDay(r[c[0]]);if(d&&d<=uploadDay&&d>asOf)asOf=d;});
    });
    return {index:buildReportIndex(names),rowsByKey:byKey,asOf:asOf,headers:headers,loanOfficers:Array.from(los),source:"upload"};
  }
  function excelDay(v){
    if(v==null||v==="")return "";
    var d=v instanceof Date?v:(typeof v==="number"&&v>20000?new Date(Math.round((v-25569)*DAY)):new Date(v));
    return isNaN(d)||d.getFullYear()<1990?"":d.toISOString().slice(0,10);
  }
  // Preview-only report from the population the last upload stamped on agent_profiles.
  function reportFromProfiles(profiles){
    var stamps=(profiles||[]).map(function(p){return Date.parse(p.powerbi_last_seen_at||"");}).filter(isFinite);
    if(!stamps.length)return {index:buildReportIndex([]),asOf:"",source:"profiles"};
    var latest=Math.max.apply(null,stamps),pop=(profiles||[]).filter(function(p){var t=Date.parse(p.powerbi_last_seen_at||"");return isFinite(t)&&latest-t<5*60000;});
    var cap=isoDay(new Date(latest)),asOf="";pop.forEach(function(p){[p.latest_lead_date,p.latest_close_date].forEach(function(d){d=String(d||"").slice(0,10);if(d<=cap&&d>asOf)asOf=d;});});
    return {index:buildReportIndex(pop.map(function(p){return p.agent_name;})),asOf:asOf,stamp:new Date(latest).toISOString(),source:"profiles"};
  }

  /* Stable fingerprint of an upload's content, so the same report is reconciled once. */
  async function batchChecksum(rows){
    var cols=["Agent","Level","Active Prequals","Active In Pipeline","Total Leads Past Year","Closed Past Year","Closed Past Year Vol"].concat(BUSINESS_COLUMNS.map(function(c){return c[0];}));
    var lines=(rows||[]).map(function(r){return cols.map(function(c){var v=r&&r[c];return v instanceof Date?isoDay(v):String(v==null?"":v).trim();}).join("\u001f");}).sort();
    var bytes=new TextEncoder().encode(lines.join("\u001e"));
    var subtle=(typeof crypto!=="undefined"&&crypto.subtle)?crypto.subtle:null;
    if(!subtle)throw new Error("This browser cannot fingerprint the upload; reconciliation was not run.");
    var h=await subtle.digest("SHA-256",bytes);
    return Array.from(new Uint8Array(h)).map(function(b){return b.toString(16).padStart(2,"0");}).join("");
  }
  async function registerBatch(api,rows,meta){
    meta=meta||{};var report=reportFromRows(rows,meta.today);
    return api.rpc("rx_register_batch",{p_checksum:await batchChecksum(rows),p_file_name:meta.fileName||"",p_row_count:(rows||[]).length,p_unique_agents:report.index.size,p_as_of:report.asOf||null,p_levels:meta.levels||{}});
  }
  function missingSafeguards(e){return /PGRST202|could not find the function|function .* does not exist|404/i.test(String(e&&e.message||e));}
  var SAFEGUARDS_MISSING="Database safeguards are not installed yet (migration 20261214200000_reactivation_safeguards.sql). Nothing was moved.";

  /*
   * Applies planned moves. Each transfer is one database transaction (rx_apply_transfer) that re-checks
   * every protection, writes history, changes ownership, creates at most one open outreach task,
   * mirrors the Partner Directory and records an audit row for rollback. Requires a claimed batch.
   */
  async function execute(api,planned,report,opts){
    opts=opts||{};var nowIso=new Date().toISOString(),today=planned.today;
    var result={moved:[],skipped:[],errors:[],tasksCreated:0,tasksExisting:0,merged:[],restored:[]};
    if(planned.blocked)throw new Error(planned.blocked);
    if(!opts.batchId||typeof api.rpc!=="function")throw new Error("Transfers run only for a verified Power BI import batch. Nothing was changed.");
    for(var i=0;i<planned.moves.length;i++){
      var m=planned.moves[i];
      var entry={v:2,category:"Reactivation",reason:"No qualifying business in "+DORMANT_DAYS+" days",previous_lp:m.lp,previous_rm:m.rm||"Unassigned",new_rm:"Amanda",reassigned_at:nowIso,
        report_as_of:report.asOf||"",report_rows:planned.reportSize,in_report:!!m.inReport,last_business:m.lastBusiness||"",last_business_kind:m.lastBusinessWhat||"",days_since_business:m.daysSinceBusiness,
        historical_level:m.level,closed_past_year:m.closed_past_year,total_leads:m.total_leads,latest_lead:m.latest_lead,latest_close:m.latest_close};
      var task={agent_key:canonicalKey(m.name),activity_type:TASK_TYPE,tier:m.level||null,priority_score:m.score,work_date:m.task_date,week_start:mondayOf(m.task_date),
        reason:"Reactivation · no qualifying business since "+(m.lastBusiness||"before the last 12 months")+" · previously "+m.lp+"'s"+(m.level?" ("+m.level+")":"")+". Have a real conversation; a voicemail or unanswered text is not reactivation."};
      try{
        var r=await api.rpc("rx_apply_transfer",{p_batch:opts.batchId,p_agent:m.name,p_expected_lp:m.lp,p_entry:entry,p_task:task});
        if(r&&r.status==="applied"){
          if(r.task_created)result.tasksCreated++;else result.tasksExisting++;
          result.moved.push({name:m.name,previous_lp:m.lp,previous_rm:m.rm||"Unassigned",new_rm:"Amanda",route:"amanda",level:m.level,task_date:m.task_date,transfer_id:r.transfer_id});
        }else result.skipped.push({name:m.name,why:(r&&r.reason)||"Not applied"});
      }catch(e){
        if(missingSafeguards(e)){result.errors.push({name:"(database)",error:SAFEGUARDS_MISSING});result.safeguardsMissing=true;break;}
        result.errors.push({name:m.name,error:String(e&&e.message||e)});
      }
    }
    return result;
  }

  /*
   * Single entry point. Without upload rows and a verified batch this is a preview only.
   * opts: rows (upload rows), batchId (from registerBatch), dryRun, today, strategicCheck.
   */
  async function reconcile(api,opts){
    opts=opts||{};var today=opts.today||isoDay(new Date());var ctx=await loadContext(api);
    var report=opts.rows?reportFromRows(opts.rows,today):reportFromProfiles(ctx.profiles);
    var check=validateReport(report,lastRun(ctx),{today:today});
    var planned=plan(ctx,report,{today:today,strategicCheck:opts.strategicCheck,allowLargeMove:opts.allowLargeMove});
    var out={report:{size:report.index.size,asOf:report.asOf,source:report.source,stamp:report.stamp||""},check:check,plan:planned,result:null};
    if(!check.ok||opts.dryRun||planned.blocked)return out;
    if(report.source!=="upload"||!opts.batchId){out.previewOnly="Preview only: transfers run only after a verified Power BI upload.";return out;}
    var claim;
    try{claim=await api.rpc("rx_claim_batch",{p_batch:opts.batchId});}
    catch(e){if(missingSafeguards(e)){out.previewOnly=SAFEGUARDS_MISSING;return out;}throw e;}
    if(!claim||!claim.claimed){out.previewOnly="This Power BI report was already reconciled ("+((claim&&claim.status)||"unknown")+"); nothing to do.";return out;}
    out.result=await execute(api,planned,report,{batchId:opts.batchId});
    var summary={v:2,run_at:new Date().toISOString(),batch_id:opts.batchId,named:planned.reportSize,as_of:report.asOf||"",source:report.source,lp_before:planned.before,lp_total_before:planned.lpTotal,
      moved:out.result.moved.length,skipped:out.result.skipped.length,active:planned.active.length,protected:planned.protected.length,review:planned.review.length,errors:out.result.errors.length,module:VERSION};
    try{await api.rpc("rx_finish_batch",{p_batch:opts.batchId,p_summary:summary,p_run:{work_date:today,week_start:mondayOf(today)}});}
    catch(e){out.result.errors.push({name:"(run log)",error:String(e&&e.message||e)});}
    var fresh=await pagedGet(api,"agent_assignments?select=agent_name,lp&order=agent_name.asc");
    var verified={};LPS.forEach(function(l){verified[l]=0;});fresh.forEach(function(a){if(LPS.indexOf(a.lp)>=0)verified[a.lp]++;});
    out.verifiedAfter=verified;out.verifiedTotal=LPS.reduce(function(s,l){return s+verified[l];},0);
    return out;
  }

  /* Retired: reconciliation no longer starts from timestamps and a waiting period. */
  async function autoRunIfNew(){return {skipped:"Reconciliation now runs only after a verified Power BI upload in the LP tracker."};}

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

  return {VERSION:VERSION,LPS:LPS,OUTCOMES:OUTCOMES,outcomeFor:outcomeFor,addBusinessDays:addBusinessDays,lastOutcome:lastOutcome,priorityFor:priorityFor,dailyPriorities:dailyPriorities,editDistance:editDistance,SOURCE:SOURCE,LEDGER_OWNER:LEDGER_OWNER,REASON:REASON,TASK_TYPE:TASK_TYPE,DORMANT_DAYS:DORMANT_DAYS,
    nameKey:nameKey,looseKey:looseKey,canonicalKey:canonicalKey,buildReportIndex:buildReportIndex,matchAgent:matchAgent,strategicReason:strategicReason,businessEvidence:businessEvidence,
    validateReport:validateReport,plan:plan,findDuplicates:findDuplicates,execute:execute,reconcile:reconcile,autoRunIfNew:autoRunIfNew,loadContext:loadContext,reportFromRows:reportFromRows,reportFromProfiles:reportFromProfiles,
    batchChecksum:batchChecksum,registerBatch:registerBatch,
    parseLedger:parseLedger,stageFor:stageFor,outreachStrategy:outreachStrategy,priorityScore:priorityScore,businessDays:businessDays,mondayOf:mondayOf,isoDay:isoDay,lastRun:lastRun};
});
