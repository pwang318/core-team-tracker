/*
 * Runs the Power BI → Amanda Reactivation reconciliation right after a complete, verified Power BI
 * upload in the LP tracker. The shared module's guards (required columns, minimum size, newer than the
 * last accepted report, 60% move cap) stop partial or malformed uploads from reassigning anyone.
 * Agents are never returned to an LP automatically.
 */
(function(){
  'use strict';
  function call(method,path,body){
    var opts={method:method,cache:'no-store',headers:{apikey:window.SB_KEY,Authorization:'Bearer '+window.SB_KEY,'Content-Type':'application/json',Prefer:'return=representation'}};
    if(body!==undefined)opts.body=JSON.stringify(body);
    return fetch(window.SB_URL+'/rest/v1/'+path,opts).then(function(r){
      return r.text().then(function(t){var j=null;try{j=t?JSON.parse(t):null;}catch(e){}
        if(!r.ok)throw new Error((j&&j.message)||t||('HTTP '+r.status));return j;});
    });
  }
  var api={get:function(p){return call('GET',p);},post:function(p,b){return call('POST',p,b);},patch:function(p,b){return call('PATCH',p,b);}};
  window.lpReconcileReactivation=async function(opts){
    var R=window.CTReactivation;if(!R)throw new Error('Reactivation module not loaded');
    var o=await R.reconcile(api,Object.assign({},opts||{}));
    try{
      if(o.result)console.info('Power BI reactivation reconciliation:',o.result.moved.length,'moved,',o.plan.protected.length,'protected,',o.plan.uncertain.length,'to confirm',o.verifiedAfter);
      else console.info('Power BI reactivation reconciliation not run:',(o.check.errors||[]).concat(o.plan.blocked?[o.plan.blocked]:[]).join(' '));
    }catch(e){}
    return o;
  };
})();
