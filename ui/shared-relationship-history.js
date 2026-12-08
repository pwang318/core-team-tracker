/* Read-through shared relationship history. Never fetches the private Director store. */
(function(root){
'use strict';
const node=(tag,text)=>{const x=document.createElement(tag);if(text!=null)x.textContent=String(text);return x};
function visible(events,role,query,excluded=[]){
 const ids=new Set(excluded),q=String(query||'').toLowerCase().trim();
 return events.filter(x=>!ids.has(x.id)&&(role==='All'||x.role===role)&&(!q||[x.date,x.author,x.type,x.sentiment,x.category,clean(x.summary),clean(x.intelligence),clean(x.recommendation),clean(x.action),x.action_owner,clean(x.resolution)].filter(Boolean).join(' ').toLowerCase().includes(q))).sort((a,b)=>String(b.date||'').localeCompare(String(a.date||''))||String(a.id).localeCompare(String(b.id)));
}
async function load(name){
 if(typeof SB_URL==='undefined'||typeof SB_KEY==='undefined')throw Error('Shared service unavailable');
 const r=await fetch(SB_URL+'/rest/v1/rpc/relationship_history',{method:'POST',cache:'no-store',headers:{apikey:SB_KEY,Authorization:'Bearer '+SB_KEY,'Content-Type':'application/json'},body:JSON.stringify({search_name:name})});
 if(!r.ok)throw Error('History request failed');
 return r.json();
}

// Presentation only: retain saved notes and internal transaction metadata unchanged.
function clean(value){
 const raw=String(value||"");
 const metadata=/\[(?:TXN_[A-Z0-9_]+|TUE_[A-Z0-9_]+|TUESDAY_LISTING|TUESDAY_EXECUTOR|FUNDED_[A-Z0-9_]+|POWERBI_[A-Z0-9_]+|PROSPECT_[A-Z0-9_]+|RM_OWNER|RM_ATTENDEES|LP_ATTENDEES?|ACTIVITY_OWNER|RELATIONSHIP_OWNER|RELATIONSHIP_OPP|NEXT_STEP_OWNER|UPDATE_KIND|CLASS_KEY|MATCH_KEY|OWNERSHIP_CONFIRMED|NOT_A_PROSPECT|EXCLUSION_REASON|MEETING_AGENTS|MEETING_GROUP|CONVERSION_MEETING|CAL_CONFIRMED|AUTO_AT_RISK|NEWBUILD_TOUCH_V143|NEWBUILD_MANAGER_NOTE_V1)(?::[^\]\r\n]*)?\]/gi;
 const out=raw.replace(/\u2063{3}[\s\S]*?\u2064{3}/g,'').replace(metadata,'').replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g,'').replace(/[ \t]{2,}/g,' ').replace(/^[ \t]+|[ \t]+$/gm,'').trim();
 return /\[TXN_/i.test(raw)?out.split(/\s*\|\s*/).filter(Boolean).join("\n"):out;
}
function humanDate(value){
 const m=String(value||"").match(/^(\d{4})-(\d{2})-(\d{2})/);
 return m?new Date(+m[1],+m[2]-1,+m[3]).toLocaleDateString("en-US",{month:"numeric",day:"numeric",year:"2-digit"}):value||"Date not recorded";
}
// Format visible dates without changing the source notes or inventing a missing year.
function formatNoteDates(value,recordDate){
 const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
 const recorded=String(recordDate||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);
 const valid=(y,m,d)=>{const dt=new Date(Date.UTC(y,m-1,d));return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d};
 return String(value||'').replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g,(all,y,m,d)=>valid(+y,+m,+d)?humanDate(all):all)
 .replace(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/gi,(all,month,day,year)=>{
  const m=months.indexOf(month.toLowerCase().slice(0,3))+1,d=+day;
  const y=year||(recorded&&+recorded[2]===m&&+recorded[3]===d?recorded[1]:null);
  if(!valid(y?+y:2000,m,d))return all;
  return m+'/'+d+(y?'/'+String(y).slice(-2):'');
 });
}
// Use a stored, dated note; never manufacture today's date or infer a new contact.
function latestDatedNote(events){
 return visible(events,'All','').find(x=>/^\d{4}-\d{2}-\d{2}$/.test(String(x.date||''))&&clean(x.summary))||null;
}
function latestNoteLabel(events){
 const x=latestDatedNote(events);
 if(!x)return "Latest relationship note: no dated note recorded";
 return "Latest relationship note: "+humanDate(x.date)+" · "+(x.role||"Team")+(/portfolio review/i.test(x.type||"")?" (portfolio review, no new contact)":"");
}
function styled(tag,text,cls){const x=node(tag,text);x.className=cls;return x}
// Structured review content stays compatible with older plain-text notes.
function reviewSections(intelligence,recommendation){
 let production=String(intelligence||""),next=String(recommendation||"");
 const growthMatch=production.match(/(?:^|\n)\s*Growth opportunity:\s*([^\n]+)/i);
 const conversationMatch=next.match(/(?:^|\n)\s*Conversation focus:\s*([^\n]+)/i);
 const suggested=next.match(/(?:^|\n)\s*Suggested relationship review:\s*(\d{4}-\d{2}-\d{2})\.?/i);
 if(growthMatch)production=production.replace(growthMatch[0],"").trim();
 if(conversationMatch)next=next.replace(conversationMatch[0],"").trim();
 if(suggested)next=next.replace(suggested[0],"").trim();
 const lines=next.split("\n").filter(l=>l.trim());
 const actions=lines.length&&lines.every(l=>/^\s*-\s+/.test(l))?lines.map(l=>l.replace(/^\s*-\s+/,"").trim()):null;
 return {production,growth:growthMatch?.[1]||"",conversation:conversationMatch?.[1]||"",next,actions,suggested:suggested?.[1]||""};
}

// Parse only the known Power BI review format. Keep every unmatched qualifier.
function productionSnapshot(value,recordDate){
 const raw=String(value||'').trim();
 const match=raw.match(/^Power BI \(([^)]+),\s*rolling 12 months\):\s*([\d,]+) leads?\s*·\s*([\d,]+) closings?\s*·\s*Level (Channel|Builder|A|B|C)\.\s*/i);
 if(!match)return null;
 let remainder=raw.slice(match[0].length);
 const takeDate=label=>{
  const pattern=new RegExp('\\b'+label+':\\s*(\\d{1,2}/\\d{1,2}/\\d{2,4}|\\d{4}-\\d{2}-\\d{2}|[A-Za-z]+\\s+\\d{1,2}(?:,\\s*\\d{4})?)\\.(?:\\s*|$)','i');
  const found=remainder.match(pattern);if(!found)return '';
  remainder=remainder.replace(pattern,' ').trim();
  return formatNoteDates(found[1],recordDate);
 };
 const lastLead=takeDate('Last lead'),lastClosing=takeDate('Last closing');
 return {reportDate:formatNoteDates(match[1],recordDate),leads:match[2],closings:match[3],level:match[4],lastLead,lastClosing,context:formatNoteDates(remainder.trim(),recordDate)};
}
function renderProduction(value,recordDate){
 if(!String(value||'').trim())return null;
 const snapshot=productionSnapshot(value,recordDate),section=styled('section',null,'production-snapshot');
 if(!document.getElementById('production-snapshot-style')){
  const css=node('style',productionStyles);css.id='production-snapshot-style';document.head.append(css);
 }
 const heading=styled('div',null,'production-heading');heading.append(node('h4','Production at a glance'));
 section.append(heading);
 if(!snapshot){section.append(styled('p',formatNoteDates(value,recordDate),'production-context'));return section}
 const level=styled('span','Level '+snapshot.level,'production-level');level.dataset.level=snapshot.level;level.title='Level as reported in this review';heading.append(level);
 section.append(styled('div','Power BI · Rolling 12 months · '+snapshot.reportDate,'production-source'));
 const grid=styled('div',null,'production-grid');
 for(const [label,total,dateLabel,date] of [['Referred leads',snapshot.leads,'Last lead',snapshot.lastLead],[/confirm.*fund/i.test(snapshot.context)?'Reported closings':'Closings',snapshot.closings,'Last closing',snapshot.lastClosing]]){
  const tile=styled('div',null,'production-tile');
  tile.append(styled('div',label,'production-label'),styled('strong',total,'production-number'),styled('div',dateLabel+': '+(date||'Not recorded'),'production-date'));grid.append(tile);
 }
 section.append(grid);
 if(snapshot.context)section.append(styled('p',snapshot.context,'production-context'));
 return section;
}

const productionStyles="\n .production-snapshot{min-width:0;margin:12px 0;overflow-wrap:anywhere}\n .production-snapshot .production-heading{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px}\n .production-snapshot .production-heading h4{font-size:13px;font-weight:750;margin:0;text-transform:none;letter-spacing:normal;color:inherit;opacity:1}\n .production-level{font-size:11px;font-weight:700;border-radius:5px;padding:3px 7px;background:#e9edf2;color:#41556a;white-space:nowrap}\n .production-level[data-level=\"A\"],.production-level[data-level=\"Channel\"]{background:#e1f2e9;color:#24684e}\n .production-level[data-level=\"B\"]{background:#e5effb;color:#24577a}\n .production-source,.production-date{font-size:11px;line-height:1.45;color:inherit;opacity:.8}\n .production-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:8px}\n .production-tile{background:var(--surface-2,#f3f6f9);border:1px solid var(--border,#dce4ec);border-radius:8px;padding:10px;min-width:0}\n .production-label{font-size:12px;font-weight:600;line-height:1.3}\n .production-number{display:block;font-size:25px;font-weight:750;line-height:1.25;margin:3px 0;font-variant-numeric:tabular-nums}\n .production-snapshot .production-context{font-size:12px;line-height:1.55;margin:8px 0 0;white-space:pre-wrap}\n";

function card(x,latest){
 const detail=styled("details",null,"rel-card"+(latest?" rel-latest":""));detail.open=!!latest;
 detail.dataset.noteId=String(x.id);
 const title=styled("summary",null,"rel-summary"),role=styled("span",x.role||"Team","rel-role");role.dataset.role=x.role||"";
 const heading=styled("div",null,"rel-title-wrap"),review=/portfolio review/i.test(x.type||"");
 const author=x.author&&x.author!==x.role&&!/author not recorded/i.test(x.author)?x.author:null;
 heading.append(styled("div",review?"Portfolio review · no new contact":x.type||"Relationship note","rel-title"),styled("div",[humanDate(x.date),author,x.sentiment].filter(Boolean).join(" · "),"rel-meta"));
 title.append(role,heading,styled("span",null,"rel-chevron"));detail.append(title);
 const fields=styled("div",null,"rel-fields");
 const field=(label,value)=>{value=clean(value);if(!value)return;const item=styled("div",null,"rel-field");item.append(node("h4",label),node("p",formatNoteDates(value,x.date)));fields.append(item)};
 const sections=reviewSections(x.intelligence,x.recommendation);
 const production=renderProduction(clean(sections.production),x.date);if(production)fields.append(production);
 field("Relationship focus",clean(sections.growth));
 field("Relationship notes",clean(x.summary)||"No written note");
 if(sections.actions){const item=styled("div",null,"rel-field"),list=styled("ul",null,"rel-action-list");item.append(node("h4","Next steps"),list);for(const action of sections.actions)list.append(node("li",formatNoteDates(clean(action),x.date)));fields.append(item)}
 else field("Next steps",clean(sections.next));
 field("Conversation focus",clean(sections.conversation));
 if(sections.suggested){const next=styled("div",null,"rel-next");next.append(node("small","Suggested next check-in"),node("strong",humanDate(sections.suggested)),node("p","Suggested review date · not a confirmed commitment"));fields.append(next)}
 field("Actual commitment",clean(x.action));field("Owner",x.action_owner);field("Recorded due date",x.due_date?humanDate(x.due_date):null);field("Category",x.category);field("Resolution",clean(x.resolution));
 if(x.status)fields.append(styled("span",review&&x.status==="Complete"&&!x.action?"Review recorded · no new contact":x.status,"rel-status"));
 detail.append(fields);return detail;
}
const styles=`
.shared-rel-history{width:100%;min-width:0;box-sizing:border-box;overflow-wrap:anywhere}
.shared-rel-history .rel-controls{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0}
.shared-rel-history .rel-controls input{flex:1 1 160px;min-width:0;max-width:100%;padding:9px;border:1px solid #cbd7e1;border-radius:7px;background:var(--surface,#fff);color:inherit}
.shared-rel-history .rel-controls select,.shared-rel-history .rel-controls button{font:inherit;min-height:36px;padding:7px 10px;border:1px solid #cbd7e1;border-radius:7px;color:inherit;background:var(--surface,#fff)}
.shared-rel-history .rel-section-label{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;margin:17px 0 8px;opacity:.75}
.shared-rel-history .rel-card{background:var(--surface,#fff);border:1px solid #dce4ec;border-radius:10px;margin:0 0 8px;overflow:hidden}
.shared-rel-history .rel-latest{border-color:#9ebed3}
.shared-rel-history .rel-summary{display:flex;align-items:center;gap:10px;padding:12px;cursor:pointer;list-style:none}
.shared-rel-history .rel-summary::-webkit-details-marker{display:none}
.shared-rel-history .rel-title-wrap{flex:1;min-width:0}
.shared-rel-history .rel-title{font-size:13px;line-height:1.4;font-weight:700;overflow-wrap:anywhere}
.shared-rel-history .rel-meta{font-size:11px;margin-top:3px;opacity:.75;overflow-wrap:anywhere}
.shared-rel-history .rel-role{font-size:10px;padding:4px 7px;border-radius:5px;background:#edf2f6;color:#526478;font-weight:700;white-space:nowrap}
.shared-rel-history .rel-role[data-role="Director"]{background:#e5eff8;color:#24577a}
.shared-rel-history .rel-role[data-role="RM"]{background:#e7f3ed;color:#24684e}
.shared-rel-history .rel-role[data-role="LP"]{background:#f0ebf9;color:#72519b}
.shared-rel-history .rel-chevron{width:7px;height:7px;border-bottom:1.5px solid currentColor;border-right:1.5px solid currentColor;transform:rotate(45deg);flex:none;margin-right:3px}
.shared-rel-history .rel-card[open] .rel-chevron{transform:rotate(225deg)}
.shared-rel-history .rel-fields{padding:0 14px 14px;border-top:1px solid #dce4ec}
.shared-rel-history .rel-field{margin-top:14px}
.shared-rel-history .rel-field h4{margin:0 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.04em;opacity:.78;font-weight:700}
.shared-rel-history .rel-field p{margin:0;font-size:13px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}
.shared-rel-history .rel-action-list{margin:4px 0 0;padding-left:19px;font-size:13px;line-height:1.65}
.shared-rel-history .rel-action-list li+li{margin-top:4px}
.shared-rel-history .rel-next{margin-top:14px;padding:12px;border:1px solid #cfe0eb;background:#eaf3f9;color:#24577a;border-radius:8px}
.shared-rel-history .rel-next small,.shared-rel-history .rel-next strong{display:block}
.shared-rel-history .rel-next small{font-size:10px;text-transform:uppercase;letter-spacing:.05em;font-weight:700}
.shared-rel-history .rel-next strong{font-size:17px;margin-top:3px}
.shared-rel-history .rel-next p{font-size:12px;margin:4px 0 0;color:#435e74}
.shared-rel-history .rel-status{display:inline-block;margin-top:12px;padding:4px 8px;border-radius:6px;background:#eff3f7;color:#415a6c;font-size:11px;font-weight:650}
@media(max-width:480px){.shared-rel-history .rel-controls input{flex:1 1 100%}.shared-rel-history .rel-controls select{flex:1}.shared-rel-history .rel-summary{gap:7px;padding:10px}.shared-rel-history .rel-fields{padding:0 11px 11px}}
`;
// Refresh visible profiles only; stop when removed, and recheck on return to tab.
function watch(host,reload,active=()=>true){
 const check=()=>{if(!host.isConnected){stop();return}if(!document.hidden&&active()&&host.getClientRects().length)void reload(true)};
 const timer=setInterval(check,10000);
 const stop=()=>{clearInterval(timer);document.removeEventListener('visibilitychange',check);root.removeEventListener('focus',check)};
 document.addEventListener('visibilitychange',check);root.addEventListener('focus',check);
 return stop;
}
function mount(host,name,opts={}){
 if(!host||!name)return;
 const prior=host.querySelector(':scope > .shared-rel-history');if(prior)prior.remove();
 const section=node('section');section.className='shared-rel-history';section.style.cssText='margin:14px 0;padding:14px;border:1px solid #dce4ec;border-radius:12px;background:var(--surface,#fff);color:inherit;max-width:100%';
 const css=node('style',styles);section.append(css);
 const header=node('h3','Shared relationship history');header.style.cssText='margin:0 0 8px;font-size:15px';
 const controls=node('div');controls.className='rel-controls';
 const search=node('input');search.type='search';search.placeholder='Search notes, feedback, actions';search.setAttribute('aria-label','Search relationship notes');
 const role=node('select');role.setAttribute('aria-label','Filter relationship history by role');for(const value of ['All','Director','RM','LP']){const opt=node('option',value==='All'?'All roles':value);opt.value=value;role.append(opt)}
 const refresh=node('button','Refresh');refresh.type='button';
 controls.append(search,role,refresh);
 const status=node('p');status.setAttribute('role','status');status.style.cssText='font-size:12px;margin:6px 0;color:inherit';
 const results=node('div');section.append(header,controls,status,results);if(opts.before?.parentNode===host)host.insertBefore(section,opts.before);else host.append(section);
 let generation=0,events=[],limit=20,signature=null,busy=false;
 const paint=()=>{
  const rows=visible(events,role.value,search.value,opts.excludeIds||[]);const previous=new Map([...results.querySelectorAll('details[data-note-id]')].map(d=>[d.dataset.noteId,d.open]));results.replaceChildren();status.textContent=rows.length+' matching interactions · Auto-sync on'+(events.length===500?' · latest 500 returned':'');
  if(!rows.length){results.append(node('p','No matching shared notes.'));return;}
  const director=rows.find(x=>x.role==="Director");
  if(director)results.append(styled("h4","Latest Director note","rel-section-label"),card(director,true));
  const remaining=rows.filter(x=>x!==director);
  if(remaining.length){results.append(styled("h4","Activity timeline","rel-section-label"));for(const x of remaining.slice(0,limit))results.append(card(x,false))}
  for(const d of results.querySelectorAll('details[data-note-id]'))if(previous.has(d.dataset.noteId))d.open=previous.get(d.dataset.noteId);
  if(remaining.length>limit){const more=node('button','Show more');more.type='button';more.onclick=()=>{limit+=30;paint()};results.append(more)}
 };
 const updateLatest=message=>{if(opts.latestNoteTarget)opts.latestNoteTarget.textContent=message||latestNoteLabel(events)};
 const reload=async(quiet=false)=>{
  if(busy)return;busy=true;const seq=++generation;
  if(!quiet){status.textContent='Loading shared history…';refresh.disabled=true}
  try{
   const response=await (opts.load||load)(name);
   if(seq!==generation||!section.isConnected)return;
   if(!response?.agent_name){events=[];signature=null;results.replaceChildren();status.textContent='No unique relationship found. Choose the exact saved profile.';updateLatest('Latest relationship note: unavailable');return}
   const next=Array.isArray(response.events)?response.events:[],key=JSON.stringify(next);
   if(key!==signature){events=next;signature=key;updateLatest();paint()}
   else if(!quiet||!status.textContent.includes('Auto-sync on'))status.textContent=visible(events,role.value,search.value,opts.excludeIds||[]).length+' matching interactions · Auto-sync on'+(events.length===500?' · latest 500 returned':'');
  }catch(e){if(seq===generation){status.textContent=signature===null?'Shared history unavailable. Refresh to retry.':'Connection interrupted · showing last synced notes; retrying automatically.';if(signature===null)updateLatest('Latest relationship note: unavailable — refresh to retry')}}
  finally{busy=false;refresh.disabled=false}
 };
 role.onchange=search.oninput=()=>{limit=20;paint()};refresh.onclick=()=>reload(false);void reload();watch(section,reload,opts.active);return section;
}
 root.SharedRelationshipHistory={mount,load,visible,watch,cleanNote:clean,humanDate,formatNoteDates,reviewSections,productionSnapshot,renderProduction};
 if(typeof module==='object'&&module.exports)module.exports={cleanNote:clean,productionSnapshot,renderProduction,visible,latestDatedNote,latestNoteLabel,reviewSections,humanDate,formatNoteDates};
})(typeof window!=='undefined'?window:globalThis);
