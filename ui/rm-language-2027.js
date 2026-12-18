/* Purpose-driven display language (2027).
 * Leadership asked that "check in / checking in / check-in" never appear in user-facing text.
 * Stored values (activity types, outcomes, notes) are NOT changed: historical records and
 * scorecard calculations keep their original values; only what is displayed is relabelled. */
(function(root){
  'use strict';
  const RULES=[
    [/\bActive (?:Partner|Agent) Check[\s-]?In\b/gi,'Strengthen Active Partnership'],
    [/\b(Weekly )?buyer check[\s-]?in\b/gi,(m,w)=>(w?w:'')+'buyer progress review'],
    [/\bPartner Check[\s-]?In\b/gi,'Partnership Review'],
    [/\bRelationship check[\s-]?in\b/gi,'Relationship Review'],
    [/\bRecovery check[\s-]?in\b/gi,'Recovery Progress Review'],
    [/\bDaily Check[\s-]?in\b/gi,'Daily Review'],
    [/\bLog check[\s-]?in\b/gi,'Log outreach'],
    [/\bSave check[\s-]?in\b/gi,'Save outreach'],
    [/\bBuild Buyer Check[\s-]?In\b/gi,'Build Buyer Progress Review'],
    [/\bIntentional (relationship )?check[\s-]?in\b/gi,'Purposeful relationship conversation'],
    [/\bRoutine check[\s-]?in\b/gi,'Routine relationship outreach'],
    [/\b(\d+)-minute check[\s-]?in\b/gi,'$1-minute progress review'],
    [/\bWeek (\d+) of (\d+) check[\s-]?in\b/gi,'Week $1 of $2 progress review'],
    [/\b(not just a|not a generic|a genuine|a proactive|a timely) check[\s-]?in\b/gi,(m,a)=>a+' purposeful conversation'],
    [/\bcheck[\s-]?in on (how )?their business( is)?/gi,'understand their current business needs'],
    [/\bcheck[\s-]?in on (the )?(new )?buyers/gi,(m,a,b)=>'review progress on '+(a||'')+(b||'')+'buyers'],
    [/\bchecking in on\b/gi,'following up on'],
    [/\bChecking in after\b/g,'Following up after'],
    [/\bchecking in after\b/g,'following up after'],
    [/\bwanted to check in\b/gi,'wanted to reach out'],
    [/\bcheck[\s-]?ins\b/gi,'purposeful conversations'],
    [/\bcheck-in\b/gi,'purposeful conversation'],
    [/\bchecking in\b/gi,'following up'],
    [/\bcheck in\b/gi,'connect']
  ];
  const TEST=/check[\s-]?in(?!g (?:latest|this|connection|for|whether|the|data|your|if))/i;
  function cap(orig,rep){return /^[A-Z]/.test(orig)&&/^[a-z]/.test(rep)?rep[0].toUpperCase()+rep.slice(1):rep;}
  function relabel(s){
    if(!s||!TEST.test(s))return s;
    let out=String(s);
    for(const [re,rep] of RULES)out=out.replace(re,(...a)=>cap(a[0],typeof rep==='function'?rep(...a):a[0].replace(new RegExp(re.source,re.flags.replace('g','')),rep)));
    return out;
  }
  /* Caveat / disclaimer sentences are dropped from what is displayed (stored text is unchanged). */
  const DISCLAIMER=/have a real conversation|compliance review|need(?:s)? compliance|not proof|is not reactivation|never guess|no fake|not a real (?:zero|0)|nothing shown is a real|do not delete the (?:record|agent)|never deletes|not a weekly call|conversations? alone never|never by a conversation|does not verify retention|not a completed contact|is not a confirmed contact|not a separate commitment was closed|not proof of causation|leave blank unless|only what the realtor|shared voluntarily|without compliance/i;
  function clean(s){
    if(!s||!DISCLAIMER.test(s))return s;
    const bits=String(s).split(/((?<=[.;!?])\s+|\s+·\s+)/); // keep separators
    const segs=[];for(let i=0;i<bits.length;i+=2)segs.push({t:bits[i],sep:bits[i+1]||''});
    const kept=segs.filter(x=>!DISCLAIMER.test(x.t));
    if(kept.length===segs.length)return s;
    let out=kept.map((x,i)=>x.t+(i<kept.length-1?x.sep:'')).join('').replace(/\s*;\s*$/,'.');
    const opens=(out.match(/\(/g)||[]).length-(out.match(/\)/g)||[]).length;
    if(opens>0)out=out.replace(/[;,.\s]*$/,'')+')'.repeat(opens)+'.';
    return out.trim()?(/^\s/.test(s)?' ':'')+out.trim()+(/\s$/.test(s)?' ':''):'';
  }
  const SKIP={SCRIPT:1,STYLE:1,TEXTAREA:1,INPUT:1,NOSCRIPT:1,CODE:1,PRE:1};
  const ATTRS=['title','placeholder','aria-label','data-label'];
  function fixNode(n){
    if(n.nodeType===3){const p=n.parentNode;if(p&&!SKIP[p.nodeName]&&!(p.isContentEditable)){const v=clean(relabel(n.nodeValue));if(v!==n.nodeValue)n.nodeValue=v;}return;}
    if(n.nodeType!==1||SKIP[n.nodeName]&&n.nodeName!=='INPUT')return;
    for(const a of ATTRS){if(n.hasAttribute&&n.hasAttribute(a)){const v=n.getAttribute(a),r=relabel(v);if(r!==v)n.setAttribute(a,r);}}
    if(n.nodeName==='INPUT'&&/^(button|submit)$/i.test(n.type)){const r=relabel(n.value);if(r!==n.value)n.value=r;}
    if(SKIP[n.nodeName])return;
    const w=document.createTreeWalker(n,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT);let c;
    const texts=[];while((c=w.nextNode())){if(c.nodeType===3)texts.push(c);else{for(const a of ATTRS){if(c.hasAttribute(a)){const v=c.getAttribute(a),r=relabel(v);if(r!==v)c.setAttribute(a,r);}}if(c.nodeName==='INPUT'&&/^(button|submit)$/i.test(c.type)){const r=relabel(c.value);if(r!==c.value)c.value=r;}}}
    texts.forEach(fixNode);
  }
  function start(){
    if(typeof document==='undefined'||!document.body)return;
    fixNode(document.body);
    if(document.title)document.title=relabel(document.title);
    const pending=new Set();let timer=0;
    const flush=()=>{timer=0;pending.forEach(fixNode);pending.clear();};
    new MutationObserver(ms=>{for(const m of ms){if(m.type==='characterData')pending.add(m.target);else if(m.type==='attributes')pending.add(m.target);else m.addedNodes.forEach(x=>pending.add(x));}
      if(!timer)timer=(root.requestAnimationFrame||setTimeout)(flush);})
      .observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:ATTRS});
  }
  root.RMLanguage2027=Object.freeze({relabel,clean,RULES,DISCLAIMER});
  if(typeof module!=='undefined'&&module.exports)module.exports=root.RMLanguage2027;
  else if(typeof document!=='undefined'){if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();}
})(typeof globalThis==='object'?globalThis:window);
