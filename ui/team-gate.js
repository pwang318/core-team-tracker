/*
 * Team PIN. Must be the first script on the page. Tracker data requests wait until this device has entered the PIN;
 * the database checks it too (supabase/migrations/20261222230000_team_pin_gate.sql). The PIN is never stored.
 * One entry covers the RM Tracker, LP Tracker, Partner Directory and Director Hub on this device for 12 hours.
 * Identical copy in amanda-tracker, core-team-tracker and DirectorRM.
 */
(function(){
'use strict';
var KEY='team-gate-session-v1',API='https://uclucbdkjqyqdvifyptx.supabase.co/rest/v1/',real=window.fetch.bind(window),asking=null,ready=null,memory=null;
function saved(){var v=memory;try{v=JSON.parse(localStorage.getItem(KEY))||v;}catch(e){}return v&&v.session&&Date.parse(v.expires)>Date.now()?v.session:null;}
function save(v){memory=v;try{v?localStorage.setItem(KEY,JSON.stringify(v)):localStorage.removeItem(KEY);}catch(e){}}
function urlOf(i){return typeof i==='string'?i:i instanceof URL?i.href:i&&i.url||'';}
function apikey(input,init){var h=new Headers((init&&init.headers)||(input instanceof Request?input.headers:undefined));return h.get('apikey');}
function send(input,init){
  var h=new Headers((init&&init.headers)||(input instanceof Request?input.headers:undefined)),t=saved();if(t)h.set('x-team-session',t);
  return real(input instanceof Request?input.clone():input,Object.assign({},init,{headers:h}));
}
function screen(key,first){
  if(asking)return asking;
  asking=new Promise(function(done){
    var box=document.createElement('div');box.id='teamGate';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label','Team PIN');
    box.style.cssText='position:fixed;inset:0;z-index:2147483647;background:#f7f6fb;display:flex;align-items:center;justify-content:center;font:15px Lato,-apple-system,"Segoe UI",sans-serif;color:#2c2535';
    box.innerHTML='<form style="background:#fff;border:1px solid #e4e0ee;border-radius:14px;padding:28px;width:min(320px,88vw);text-align:center"><h1 style="font-size:20px;margin:0 0 16px">Enter team PIN</h1>'+
      '<input inputmode="numeric" type="password" autocomplete="off" maxlength="8" aria-label="Team PIN" style="width:100%;box-sizing:border-box;font-size:26px;letter-spacing:.35em;text-align:center;padding:10px;border:1px solid #cfc9dd;border-radius:10px">'+
      '<p role="alert" style="min-height:20px;margin:10px 0;color:#a1342c;font-size:13.5px"></p><button style="width:100%;padding:12px;border:0;border-radius:10px;background:#62507f;color:#fff;font:600 15px inherit;cursor:pointer">Open tracker</button></form>';
    var root=document.documentElement,inp=box.querySelector('input'),msg=box.querySelector('p'),btn=box.querySelector('button');
    root.appendChild(box);inp.focus();
    // The page behind must not take the keyboard while the PIN is up.
    function hold(e){if(!box.contains(e.target))setTimeout(function(){inp.focus();},0);}
    document.addEventListener('focusin',hold);
    ['keydown','keypress','keyup'].forEach(function(t){box.addEventListener(t,function(e){e.stopPropagation();});});
    box.querySelector('form').onsubmit=function(e){
      e.preventDefault();var pin=inp.value.replace(/\D/g,'');if(!pin)return;btn.disabled=true;msg.textContent='';
      real(API+'rpc/team_unlock',{method:'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({p_pin:pin})})
        .then(function(r){return r.json();}).then(function(j){
          if(!j||!j.ok)throw new Error(j&&j.error||'Could not verify the PIN. Try again.');
          save({session:j.session,expires:j.expires});document.removeEventListener('focusin',hold);
          if(first){location.reload();return;}  // start clean, so nothing that waited has timed out
          box.remove();asking=null;done();
        }).catch(function(err){btn.disabled=false;inp.value='';msg.textContent=err instanceof TypeError?'No connection. Try again.':err.message;inp.focus();});
    };
  });
  return asking;
}
// First data request with no session: ask the server whether a PIN is in use.
function begin(key){
  if(saved())return Promise.resolve();
  if(!ready)ready=real(API+'rpc/team_session',{cache:'no-store',headers:{apikey:key,Authorization:'Bearer '+key}})
    .then(function(r){return r.ok?r.json():null;}).catch(function(){return null;})
    .then(function(s){if(s&&s.active)return screen(key,true);});
  return ready;
}
window.fetch=function(input,init){
  if(urlOf(input).indexOf(API)!==0)return real(input,init);
  var key=apikey(input,init),used;
  return begin(key).then(function(){return asking;}).then(function(){used=saved();return send(input,init);}).then(function(res){
    if(res.status!==401)return res;
    return res.clone().text().then(function(t){
      if(t.indexOf('TEAM_PIN_REQUIRED')<0)return res;
      // Session ended or PIN changed: ask over the open page, keep what is being typed, then repeat the refused request.
      if(saved()===used)save(null);
      return (saved()?Promise.resolve():screen(key,false)).then(function(){return send(input,init);});
    });
  });
};
})();
