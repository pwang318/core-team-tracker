/* Read-through shared relationship history. Never fetches the private Director store. */
(function(root){
'use strict';
const node=(tag,text)=>{const x=document.createElement(tag);if(text!=null)x.textContent=String(text);return x};
function visible(events,role,query,excluded=[]){
 const ids=new Set(excluded),q=String(query||'').toLowerCase().trim();
 return events.filter(x=>!ids.has(x.id)&&(role==='All'||x.role===role)&&(!q||[x.date,x.author,x.type,x.sentiment,x.category,x.summary,x.intelligence,x.recommendation,x.action,x.action_owner,x.resolution].filter(Boolean).join(' ').toLowerCase().includes(q))).sort((a,b)=>String(b.date||'').localeCompare(String(a.date||''))||String(a.id).localeCompare(String(b.id)));
}
async function load(name){
 if(typeof SB_URL==='undefined'||typeof SB_KEY==='undefined')throw Error('Shared service unavailable');
 const r=await fetch(SB_URL+'/rest/v1/rpc/relationship_history',{method:'POST',cache:'no-store',headers:{apikey:SB_KEY,Authorization:'Bearer '+SB_KEY,'Content-Type':'application/json'},body:JSON.stringify({search_name:name})});
 if(!r.ok)throw Error('History request failed');
 return r.json();
}
function mount(host,name,opts={}){
 if(!host||!name)return;
 const prior=host.querySelector(':scope > .shared-rel-history');if(prior)prior.remove();
 const section=node('section');section.className='shared-rel-history';section.style.cssText='margin:14px 0;padding:13px;border:1px solid #ded9e8;border-radius:10px;background:var(--surface,#fff);color:inherit;max-width:100%;overflow-wrap:anywhere';
 const header=node('h3','Shared relationship history');header.style.cssText='margin:0 0 8px;font-size:15px';
 const controls=node('div');controls.style.cssText='display:flex;gap:8px;flex-wrap:wrap;margin:8px 0';
 const search=node('input');search.type='search';search.placeholder='Search notes, feedback, actions';search.setAttribute('aria-label','Search relationship notes');search.style.cssText='flex:1;min-width:120px;max-width:100%;padding:8px;border:1px solid #ded9e8;border-radius:7px';
 const role=node('select');role.setAttribute('aria-label','Filter relationship history by role');for(const value of ['All','Director','RM','LP']){const opt=node('option',value==='All'?'All roles':value);opt.value=value;role.append(opt)}
 const refresh=node('button','Refresh');refresh.type='button';refresh.style.cssText='padding:7px 10px;border-radius:7px';
 controls.append(search,role,refresh);
 const status=node('p');status.setAttribute('role','status');status.style.cssText='font-size:12px;margin:6px 0;color:inherit';
 const results=node('div');section.append(header,controls,status,results);host.append(section);
 let generation=0,events=[],limit=20;
 const paint=()=>{
  const rows=visible(events,role.value,search.value,opts.excludeIds||[]);results.replaceChildren();status.textContent=rows.length+' matching interactions'+(events.length===500?' · latest 500 returned':'');
  if(!rows.length){results.append(node('p','No matching shared notes.'));return;}
  for(const x of rows.slice(0,limit)){
   const detail=node('details');detail.style.cssText='border-top:1px solid #e7e3ed;padding:10px 0';detail.open=x.role==='Director';
   const title=node('summary',[x.date||'Date not recorded',x.role,x.author!==x.role?x.author:null,x.type,x.sentiment].filter(Boolean).join(' · '));title.style.cssText='cursor:pointer;font-weight:650;font-size:13px';
   detail.append(title);if(x.category)detail.append(node('small',x.category));const summary=node('p',x.summary||'No written note');summary.style.whiteSpace='pre-wrap';detail.append(summary);
   for(const [label,value] of [['Business intelligence',x.intelligence],['Suggested strategy (not a commitment)',x.recommendation],['Actual commitment',x.action],['Owner',x.action_owner],['Due date',x.due_date],['Outcome / status',x.status],['Resolution',x.resolution]])if(value){const line=node('p');line.style.cssText='font-size:12px;white-space:pre-wrap;margin:5px 0';line.append(node('strong',label+': '),document.createTextNode(String(value)));detail.append(line)}
   results.append(detail);
  }
  if(rows.length>limit){const more=node('button','Show more');more.type='button';more.onclick=()=>{limit+=30;paint()};results.append(more)}
 };
 const reload=async()=>{const seq=++generation;status.textContent='Loading shared history…';refresh.disabled=true;try{const response=await (opts.load||load)(name);if(seq!==generation||!section.isConnected)return;if(!response?.agent_name){events=[];results.replaceChildren();status.textContent='No unique relationship found. Choose the exact saved profile.';return}events=Array.isArray(response.events)?response.events:[];paint()}catch(e){if(seq===generation){results.replaceChildren();status.textContent='Shared history unavailable. Refresh to retry; no records were deleted.'}}finally{if(seq===generation)refresh.disabled=false}};
 role.onchange=search.oninput=()=>{limit=20;paint()};refresh.onclick=reload;void reload();return section;
}
 root.SharedRelationshipHistory={mount,load,visible};
 if(typeof module==='object'&&module.exports)module.exports={visible};
})(typeof window!=='undefined'?window:globalThis);
