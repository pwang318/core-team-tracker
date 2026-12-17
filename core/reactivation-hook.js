/*
 * Runs Power BI → Amanda Reactivation after a complete, server-verified Power BI upload in the LP tracker.
 * 1) The upload's content is registered as an import batch (same file twice = same batch, reconciled once).
 * 2) The shared module plans from the upload rows (90-day dormancy + relationship protections).
 * 3) Each transfer is applied by the database in one transaction (rx_apply_transfer), which re-checks
 *    every protection. Without the database functions nothing moves.
 * Agents are never returned to an LP, merged or restored automatically.
 */
(function(){
  'use strict';
  function call(method,path,body){
    var opts={method:method,cache:'no-store',headers:{apikey:window.SB_KEY,Authorization:'Bearer '+window.SB_KEY,'Content-Type':'application/json',Prefer:'return=representation'}};
    if(body!==undefined)opts.body=JSON.stringify(body);
    return fetch(window.SB_URL+'/rest/v1/'+path,opts).then(function(r){
      return r.text().then(function(t){var j=null;try{j=t?JSON.parse(t):null;}catch(e){}
        if(!r.ok){var err=new Error((j&&(j.message||j.hint))||t||('HTTP '+r.status));err.code=j&&j.code;if(r.status===404&&!err.code)err.message+=' (404)';if(err.code)err.message+=' ('+err.code+')';throw err;}
        return j;});
    });
  }
  var api={get:function(p){return call('GET',p);},rpc:function(fn,args){return call('POST','rpc/'+fn,args);}};
  // opts: {rows, fileName, levels} from the verified upload. Without rows this is a preview only.
  window.lpReconcileReactivation=async function(opts){
    var R=window.CTReactivation;if(!R)throw new Error('Reactivation module not loaded');
    opts=Object.assign({},opts||{});
    if(opts.rows&&!opts.dryRun){
      try{
        var batch=await R.registerBatch(api,opts.rows,{fileName:opts.fileName,levels:opts.levels});
        if(batch&&batch.id)opts.batchId=batch.id;
      }catch(e){console.warn('Power BI import batch not registered; reconciliation will preview only:',e.message);}
    }
    var o=await R.reconcile(api,opts);
    try{
      if(o.result)console.info('Power BI reactivation:',o.result.moved.length,'moved,',o.result.skipped.length,'skipped by database checks,',o.plan.protected.length,'protected,',o.plan.review.length,'for Director review',o.verifiedAfter);
      else console.info('Power BI reactivation not run:',[o.previewOnly||''].concat(o.check.errors||[],o.plan.blocked?[o.plan.blocked]:[]).filter(Boolean).join(' '));
    }catch(e){}
    return o;
  };
})();
