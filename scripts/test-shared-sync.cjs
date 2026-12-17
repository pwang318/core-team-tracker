'use strict';
const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');

const {productionSnapshot,reviewSections}=require('../ui/shared-relationship-history.js');
const sample='Power BI (Dec 7, rolling 12 months): 13 leads · 4 closings · Level A. Last lead: Nov 30, 2026. Last closing: Dec 4, 2026.\nGrowth opportunity: Protect the relationship.';
const p=productionSnapshot(reviewSections(sample).production,'2026-12-07');
assert.deepEqual(p,{reportDate:'12/7/26',leads:'13',closings:'4',level:'A',lastLead:'11/30/26',lastClosing:'12/4/26',context:''});
const pending=productionSnapshot('Power BI (Dec 7, 2026, rolling 12 months): 84 leads · 7 closings · Level A. 3 more closings to reach Channel at the current rolling-year count. Last lead: Nov 16, 2026. Report lists Dec 18, 2026 as a closing date; confirm funding.','2026-12-07');
assert.equal(pending.lastClosing,'');assert.match(pending.context,/3 more closings/);assert.match(pending.context,/12\/18\/26.*confirm funding/);
const older=productionSnapshot('Power BI (Nov 25, 2026, rolling 12 months): 1 lead · 0 closings · Level C. Not in the Dec 7 import; these are the last verified figures. Last lead: Aug 27, 2026.','2026-12-07');
assert.equal(older.closings,'0');assert.equal(older.reportDate,'11/25/26');assert.match(older.context,/last verified figures/);
assert.equal(productionSnapshot('Power BI (Dec 7): Not listed in the report I reviewed; leads and closings are not confirmed.','2026-12-07'),null);

const html=fs.readFileSync('index.html','utf8'), directory=fs.readFileSync('partner-directory.html','utf8');
const js=html.slice(html.indexOf('var _sharedRealtimeTimer='),html.indexOf('function startSharedDataPolling()'));
let calls=[],timer=0,timers=new Map();
const context={window:{ctInvalidateLivePowerBi(){calls.push('invalidate')},ctHydrateSharedPowerBiSnapshot:async()=>calls.push('profiles')},userTyping:false,editingLpContact:false,contactCache:{},currentUser:'Snapshot',pendingNote:{},document:{getElementById:()=>null,querySelector:()=>null},console,ctPowerBiWarning:()=>{},setTimeout(fn){timers.set(++timer,fn);return timer},clearTimeout(id){timers.delete(id)},loadAgentAssignments:async()=>calls.push('assignments'),loadCallLogs:async()=>calls.push('calls'),loadRmActivity:async()=>{},loadRmFollowups:async()=>{},loadAmandaSnapshot:async()=>{},loadFaceTime:async()=>{}};
vm.createContext(context);vm.runInContext(js,context);
(async()=>{
 await context.refreshLpSharedData('agent_profiles');await context.refreshLpSharedData('call_logs');
 let fn=[...timers.values()].pop();timers.clear();await fn();
 assert(calls.includes('profiles')&&calls.includes('calls')&&calls.includes('assignments'),'Rapid distinct events retain all affected refreshes');
 calls=[];context.userTyping=true;await context.refreshLpSharedData('call_logs');assert.equal(timers.size,0);context.userTyping=false;await context.refreshLpSharedData('queued');fn=[...timers.values()].pop();timers.clear();await fn();assert(calls.includes('calls'),'Editing defers rather than discards events');
 calls=[];context.document.hidden=true;await context.refreshLpSharedData('agent_profiles');assert.equal(timers.size,0);context.document.hidden=false;await context.refreshLpSharedData('poll');fn=[...timers.values()].pop();timers.clear();await fn();assert(calls.includes('profiles'),'Returning to a visible tab processes deferred updates');
 calls=[];await context.refreshLpSharedData('poll');assert.equal(timers.size,0,'Duplicate focus/poll is suppressed');
 assert(html.includes('},120000);\n}\nfunction initRealtimeSync()'),'Fallback polls every two minutes');
 context.window.__ctPowerBiImporting=true;await context.refreshLpSharedData('agent_profiles');assert.equal(timers.size,0);
 // A stalled response cannot leave the directory stuck on "Connecting".
 const apiCode=directory.slice(directory.indexOf('async function api('),directory.indexOf('function displayName('));
 let aborted=false,deadline;
 const stalled=new AbortController();
 const requestContext={endpoint:'https://example.invalid/',apiKey:'test',AbortController:class{constructor(){this.signal=stalled.signal}abort(){aborted=true;stalled.abort()}},fetch:()=>new Promise(()=>{}),setTimeout:fn=>{deadline=fn;return 1},clearTimeout:()=>{}};
 const request=vm.runInNewContext(apiCode+';api',requestContext)('partner_directory');
 deadline();await assert.rejects(request,/timed out/);assert(aborted);
 const successful=vm.runInNewContext(apiCode+';api',{...requestContext,AbortController,fetch:async(_url,opts)=>{assert.equal(opts.method,'GET');assert.equal(opts.headers['Content-Type'],undefined);assert(opts.signal);return {ok:true,json:async()=>[{name:'Partner'}]}},setTimeout,clearTimeout});
 assert.equal((await successful('partner_directory'))[0].name,'Partner');
 assert(directory.includes('restoreDirectoryView();load();')&&directory.includes('if(busy||!liveReady)return;')&&directory.includes('Retry now')&&directory.includes('sessionStorage.setItem("core-directory-view-v1"'));
 const extract=directory.slice(directory.indexOf('function displayName('),directory.indexOf('async function load()'));
 const {mergeDirectory:merge,displayName,displayEmail,displayPhone,phoneParts,comparePartners,matchesLevel,levelLabel}=vm.runInNewContext(extract+';({mergeDirectory,displayName,displayEmail,displayPhone,phoneParts,comparePartners,matchesLevel,levelLabel})');
 assert.equal(displayName('REED, ALEXIS'),'Alexis Reed');
 // Levels come from the latest Power BI upload only; agents not on it show "Not on Power BI".
 const pbLv=merge([{name:'On Report',lp:'Gavin',level:'C'},{name:'Off Report',lp:'Gavin',level:'B'},{name:'Builder Off',lp:'Gavin',level:'Builder'}],
  [{agent_name:'On Report',lp:'Gavin',level:'C'},{agent_name:'Off Report',lp:'Gavin',level:'B'},{agent_name:'Builder Off',lp:'Gavin',level:'Builder'}],
  [{agent_name:'On Report',powerbi_level:'A',powerbi_last_seen_at:'2026-12-08T17:40:14Z'},{agent_name:'Off Report',powerbi_level:'B',powerbi_last_seen_at:'2026-11-25T10:00:00Z'},{agent_name:'Builder Off',powerbi_last_seen_at:'2026-11-25T10:00:00Z'}]);
 assert.equal(pbLv[0].level,'A','current Power BI level wins over a stale saved level');
 assert.equal(pbLv[1].level,'');assert.equal(levelLabel(pbLv[1]),'Not on Power BI');assert.equal(pbLv[1]._lastLevel,'B');
 assert.equal(matchesLevel(pbLv[1],'B'),false,'level filters count current Power BI levels only');
 assert.equal(pbLv[2].level,'Builder');
 // Reactivation: Amanda-owned agents moved off an LP by Power BI reconciliation are labeled and filterable.
 const rx=merge([{name:'Lapsed Agent',lp:'Gavin',rm:'Nyny',level:'B'},{name:'New Agent',lp:'Unassigned',rm:'Amanda',level:'C'}],
  [{agent_name:'Lapsed Agent',lp:'Unassigned',rm:'Amanda',level:'B'},{agent_name:'New Agent',lp:'Unassigned',rm:'Amanda',level:'C'}],
  [{agent_name:'Lapsed Agent',email:''},{agent_name:'New Agent',email:''}],
  [{agent_name:'Lapsed Agent',status:'reactivation',reason:JSON.stringify({previous_lp:'Gavin',reassigned_at:'2026-12-08T21:00:00Z'})}]);
 assert.equal(rx[0].lp,'Unassigned');assert.equal(rx[0].rm,'Amanda');assert.equal(rx[0]._reactivation.previous_lp,'Gavin');
 assert.equal(rx[1]._reactivation,null,'ordinary Amanda agents are not Reactivation');
 assert.equal(merge([{name:'Lapsed Agent',lp:'Gavin'}],[{agent_name:'Lapsed Agent',lp:'Gavin',rm:'Nyny'}],[{agent_name:'Lapsed Agent'}],[{agent_name:'Lapsed Agent',status:'reactivation',reason:'{}'}])[0]._reactivation,null,'reintroduced or reassigned agents lose the label');
 assert(directory.includes('<option value="reactivation">Amanda · Reactivation</option>')&&directory.includes('rm==="reactivation"?!!r._reactivation'));
 assert.equal(displayName('bob MCCARTHY'),'Bob McCarthy');
 assert.equal(displayName('Mary McDonald'),'Mary McDonald');
 assert.equal(displayEmail('  ALEXIS@EXAMPLE.INVALID '),'alexis@example.invalid');
 assert.equal(displayPhone('614-312-8308'),'(614) 312-8308');
 assert.equal(displayPhone('+1 (724) 880-5364 x17'),'(724) 880-5364 ext. 17');
 assert.equal(phoneParts('+1 (724) 880-5364 x17').tel,'+17248805364;ext=17');
 assert.equal(displayPhone('+44 20 1234 5678'),'+44 20 1234 5678');
 const tiers=['Builder','B','C','Channel','A'].map(level=>({name:level,level}));
 assert.deepEqual(tiers.slice().sort((a,b)=>comparePartners(a,b,'level-asc')).map(x=>x.level),['Channel','A','B','C','Builder']);
 assert.deepEqual(tiers.slice().sort((a,b)=>comparePartners(a,b,'level-desc')).map(x=>x.level),['C','B','A','Channel','Builder']);
 assert.deepEqual([{name:'A',lp:'Gavin'},{name:'Z',lp:'Unassigned'},{name:'B',lp:'Said'}].sort((a,b)=>comparePartners(a,b,'lp-unassigned')).map(x=>x.lp),['Unassigned','Gavin','Said']);
 assert(directory.includes('id="lpfilter"')&&directory.includes('lp=$("lpfilter").value'));
 assert(!directory.includes('sms:'),'No text action in the directory');
 const d=[{name:'Sample, Agent',lp:'Jordan',rm:'Amanda',email:'legacy@example.invalid',phone:'',level:'C',archived:false}];
 const a=[{agent_name:'AGENT SAMPLE',lp:'Said',rm:'Nyny',level:'B'}];
 const p=[{agent_name:'Agent Sample',phone:'5550100',email:'latest@example.invalid'}];
 let out=merge(d,a,p)[0];assert.equal(out.lp,'Said');assert.equal(out.rm,'Nyny');assert.equal(out.email,'latest@example.invalid');assert.equal(out._conflict,true);
 out=merge(d,[{...a[0],lp:'Unassigned'}],p)[0];assert.equal(out.lp,'Unassigned');assert.match(out._issue,/LP assignment differs/);
 out=merge(d,[{...a[0],lp:'__REMOVED__'}],p)[0];assert.equal(out.archived,true);
 out=merge(d,a,[{...p[0],relationship_status:'inactive'}])[0];assert.equal(out.archived,true);
 out=merge(d,[a[0],a[0]],p)[0];assert.equal(out._conflict,true);assert.equal(out.lp,'Unassigned');
  // New report agents must appear even before directory membership is created.
 const current='2026-12-08T15:36:00Z',prior='2026-12-04T15:36:00Z';
 const fresh=[{agent_name:'New Agent',powerbi_level:'C',powerbi_last_seen_at:current,relationship_status:'active'},
 {agent_name:'Prior Unassigned',powerbi_level:'C',powerbi_last_seen_at:prior,relationship_status:'active'},
 {agent_name:'Deleted Agent',powerbi_level:'C',powerbi_last_seen_at:current,relationship_status:'inactive'},
 {agent_name:'Removed Marker',powerbi_level:'C',powerbi_last_seen_at:current,relationship_status:'active'},
 {agent_name:'Old Assigned',powerbi_level:'C',powerbi_last_seen_at:prior,relationship_status:'active'},
 {agent_name:'No Assignment',powerbi_level:'B',powerbi_last_seen_at:current,relationship_status:'active'}];
 const merged=merge([], [{agent_name:'New Agent',lp:null},{agent_name:'Prior Unassigned',lp:'Unassigned'},{agent_name:'Removed Marker',lp:'__REMOVED__'},{agent_name:'Old Assigned',lp:'Said'}],fresh);
 // Since Dec 14 shared active profiles define membership, including off-report relationships still assigned to an LP.
 assert.deepEqual(Array.from(merged,x=>x.name).sort(),['New Agent','No Assignment','Old Assigned','Prior Unassigned']);
 assert.equal(merged.find(x=>x.name==='Old Assigned').lp,'Said');
 assert(merged.filter(x=>x.name!=='Old Assigned').every(x=>x.lp==='Unassigned'&&!x.archived));
 assert(!merged.some(x=>x.name==='Removed Marker'||x.name==='Deleted Agent'),'removed and inactive stay out');
 assert.equal(merged.find(x=>x.name==='No Assignment')._assignmentAmbiguous,false);
 // Channel is an overlay on A, calculated from verified closings, not a stored grade.
 const channelRows=merge([{name:'Chris Reed',lp:'Said',level:'A'},{name:'Megan Lynch',lp:'Gavin',level:'A'},{name:'Nine Closes',lp:'Gavin',level:'A'},{name:'B Agent',lp:'Gavin',level:'B'}],
 [{agent_name:'Chris Reed',lp:'Said',level:'A'},{agent_name:'Megan Lynch',lp:'Gavin',level:'A'},{agent_name:'Nine Closes',lp:'Gavin',level:'A'},{agent_name:'B Agent',lp:'Gavin',level:'B'}],
 [{agent_name:'Chris Reed',closes_past_year:10},{agent_name:'Megan Lynch',closes_past_year:13},{agent_name:'Nine Closes',closes_past_year:9},{agent_name:'B Agent',closes_past_year:2}]);
 assert.deepEqual(Array.from(channelRows.filter(r=>matchesLevel(r,'Channel')),r=>r.name),['Chris Reed','Megan Lynch']);
 assert.equal(channelRows.filter(r=>matchesLevel(r,'A')).length,3);
 assert.equal(channelRows.filter(r=>matchesLevel(r,'B')).length,1);
 assert.equal(channelRows.filter(r=>matchesLevel(r,'C')).length,0);
 assert.equal(channelRows.filter(r=>matchesLevel(r,'Builder')).length,0);
 const builders=merge([{name:'Builder Rep',lp:'Gavin',level:'Builder'}],[{agent_name:'Builder Rep',lp:'Gavin',level:'C'}],[{agent_name:'Builder Rep',closes_past_year:0}]);
 assert.equal(builders.filter(r=>matchesLevel(r,'Builder')).length,1);
 assert.equal(builders.filter(r=>matchesLevel(r,'C')).length,1);
 assert.equal(levelLabel(builders[0]),'C · Builder');
 // Company-based builders keep their source grade; both company domains and brokerage names are recognized.
 const builderAffiliations=merge([
  {name:'Rockford A',level:'A',email:'r@ROCKFORDHOMES.COM'},
  {name:'Rockford B',level:'B'},
  {name:'Thrive C',level:'C'},
  {name:'Thrive A',level:'A',email:'t@thrivecos.com'},
  {name:'Other Agent',level:'C',email:'thrive@other.invalid'},
  {name:'False Match',level:'C',email:'a@notrockfordhomes.com'},
  {name:'Archived Rep',level:'C',email:'a@rockfordhomes.com',archived:true}
 ],[],[
  {agent_name:'Rockford A',powerbi_level:'A'},
  {agent_name:'Rockford B',powerbi_level:'B',email:'r@rockfordhomes.net'},
  {agent_name:'Thrive C',powerbi_level:'C',brokerage:' Thrive '},
  {agent_name:'Thrive A',powerbi_level:'A',closes_past_year:10}
 ]);
 assert.deepEqual(Array.from(builderAffiliations.filter(r=>!r.archived&&matchesLevel(r,'Builder')),r=>r.name),['Rockford A','Rockford B','Thrive C','Thrive A']);
 assert.equal(levelLabel(builderAffiliations[0]),'A · Builder');
 assert.equal(levelLabel(builderAffiliations[3]),'A · Channel · Builder');
 assert.equal(builderAffiliations.filter(r=>matchesLevel(r,'A')).length,2);
 assert.equal(builderAffiliations.find(r=>r.name==='Archived Rep').archived,true);

 assert.equal(channelRows.filter(r=>matchesLevel(r,'Channel')&&r.lp==='Gavin').length,1);
 assert.equal(levelLabel(channelRows[0]),'A · Channel');
 assert.equal(channelRows.slice().sort((a,b)=>comparePartners(a,b,'level-asc'))[0].name,'Chris Reed');
 const profileFields=new Set(directory.match(/agent_profiles\?select=([^&"]+)&order/)[1].split(','));
 for(const field of ['powerbi_level','closes_past_year','brokerage'])assert(profileFields.has(field),'Missing directory profile field '+field);
 assert(directory.includes('&&matchesLevel(r,level)&&'));
const payload=html.match(/var agentRows=up\.map\(function\(u\)\{return\{([^}]+)\}/)[1];assert(!/\blp:|\brm:|\bpriority:|\badded:/.test(payload),'Power BI production import cannot include ownership');
 assert(html.includes('lpSyncAgentProfilesFromUpload(validPbRows)')&&html.includes('(ctExcludedFromActiveAgentRoster(rawName)||ctInactiveRosterNames.has(key))&&!existingByKey[key]'),'Existing removed profiles receive source-only stamps; missing removed aliases are not created');
 assert(html.includes('excludedProfiles=')&&html.includes('duplicateRows='),'Receipts retain exclusions and duplicate counts');
 console.log('Shared sync PASS: event coalescing, edit/import deferral, authoritative directory, archive, ambiguous identity, owner-safe import and explicit receipt metadata.');
})().catch(e=>{console.error(e);process.exitCode=1});

// Concurrent automatic/manual refreshes share the same loader and leave the dashboard intact.
(async()=>{
 const source=html.slice(html.indexOf('async function lpLoadSnapshotFresh(opts)'),html.indexOf('window.lpLoadSnapshotFresh=lpLoadSnapshotFresh;'));
 let reads=0,built=0,release;const gate=new Promise(r=>release=r);
 const body={innerHTML:'existing dashboard'},btn={disabled:false,textContent:'Refresh',innerHTML:'Refresh'};
 const ctx={document:{getElementById:id=>id==='d-snapshot-body'?body:id==='snapshot-live-refresh'?btn:{classList:{contains:()=>true}}},window:{},lpSnapshotHydratedAt:1,lpSnapshotHydrationSeq:0,lpSnapshotHydrationPromise:null,lpSnapshotSafe:async()=>{reads++;await gate;return {ok:true}},currentUser:'Snapshot',buildSnapshot:()=>built++,setSyncStatus:()=>{},lpHandleSyncError:()=>{},console};
 for(const fn of ['loadInactiveRosterNames','loadAgentAssignments','loadCallLogs','loadAgentFirstCalls','loadRmActivity','loadReceivedLeads','loadVelocifyLeads','loadRmFollowups','loadAmandaSnapshot','lpLoadSnapshotScorecardsFresh','loadFaceTime','loadLeadPipeline'])ctx[fn]=()=>{};
 const run=vm.runInNewContext(source+';lpLoadSnapshotFresh',ctx),a=run({quiet:true}),b=run({force:true});
 assert.equal(body.innerHTML,'existing dashboard');assert.equal(reads,3);release();await Promise.all([a,b]);assert.equal(built,1);
 console.log('PASS LP silent, coalesced snapshot refresh');
})().catch(e=>{console.error(e);process.exitCode=1});
