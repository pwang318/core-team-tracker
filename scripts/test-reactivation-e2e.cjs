'use strict';
// End to end: the shared reactivation module + the safeguards migration in a real PostgreSQL,
// through a small PostgREST-compatible adapter. Needs: npm i --no-save @electric-sql/pglite
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const R=require('../core/powerbi-reactivation.js');
const SQL=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261214200000_reactivation_safeguards.sql'),'utf8');
const today='2026-12-14';

const SCHEMA=`
create role anon; create role authenticated; create role service_role;
create table agent_assignments(agent_name text primary key, lp text, level text, priority boolean, added boolean, updated_at timestamptz, closed_past_year integer, rm text);
create table agent_profiles(agent_name text primary key, email text, phone text, brokerage text, relationship_type text, strategic_partner_category text, relationship_status text,
  display_name text, do_not_contact boolean, powerbi_last_seen_at timestamptz, powerbi_level text, tier text, closes_past_year integer, total_leads_past_year integer, latest_lead_date date, latest_close_date date);
create table partner_directory(id uuid primary key default gen_random_uuid(), name text, lp text, rm text, level text, archived boolean default false, updated_at timestamptz);
create table velocify_leads(id serial primary key, referral_partner_name text, status text, date_added timestamptz, last_update timestamptz);
create table rm_followups(id serial primary key, agent_name text, lp text, followup_date date);
create table lp_flags(id serial primary key, agent_name text, lp text, resolved boolean default false);
create table rm_work_queue(id uuid primary key default gen_random_uuid(), week_start date, work_date date, owner text, agent_name text, agent_key text, tier text, source text,
  reason text, priority_score integer, activity_type text, status text, completed_at timestamptz, created_at timestamptz default clock_timestamp(), updated_at timestamptz,
  constraint rm_work_queue_week_agent_unique unique (week_start, agent_key),
  constraint rm_work_queue_owner_check check (owner = any (array['Amanda','Nyny','Reactivation Ledger'])),
  constraint rm_work_queue_status_check check (status = any (array['open','worked','complete','skipped','superseded','reactivation','ready_for_lp','reactivated','director','exception','run','merged','restored'])));
`;

// Minimal PostgREST: select, eq/in filters, order, limit/offset; rpc via POST rpc/<fn>.
function restApi(db){
  const ident=s=>{if(!/^[a-z_][a-z0-9_]*$/.test(s))throw new Error('bad ident '+s);return s;};
  return {
    async get(p){
      const [t,qs]=p.split('?');const params=new URLSearchParams(qs||'');let cols='*',where=[],vals=[],order='',limit='',offset='';
      for(const [k,v] of params){
        if(k==='select')cols=v.split(',').map(ident).join(',');
        else if(k==='order'){const [c,dir]=v.split('.');order=' order by '+ident(c)+(dir==='desc'?' desc':' asc');}
        else if(k==='limit')limit=' limit '+Number(v);else if(k==='offset')offset=' offset '+Number(v);
        else{const m=v.match(/^(eq|in|not)\.(.*)$/);if(!m)throw new Error('filter '+v);
          if(m[1]==='eq'){vals.push(m[2]);where.push(ident(k)+'::text=$'+vals.length);}
          else if(m[1]==='in'){const list=m[2].replace(/^\(|\)$/g,'').split(',');where.push(ident(k)+'::text in ('+list.map(x=>{vals.push(x);return '$'+vals.length;}).join(',')+')');}
          else if(m[2]==='is.null')where.push(ident(k)+' is not null');}
      }
      const r=await db.query('select '+cols+' from '+ident(t)+(where.length?' where '+where.join(' and '):'')+order+limit+offset,vals);
      return r.rows.map(x=>JSON.parse(JSON.stringify(x,(k,v)=>v instanceof Date?v.toISOString().slice(0,k.endsWith('_at')?undefined:10):v)));
    },
    async rpc(fn,args){
      const keys=Object.keys(args);
      const r=await db.query('select public.'+ident(fn)+'('+keys.map((k,i)=>ident(k)+'=>$'+(i+1)).join(',')+') as r',keys.map(k=>args[k]&&typeof args[k]==='object'?JSON.stringify(args[k]):args[k]));
      return r.rows[0].r;
    }
  };
}
const row=(Agent,o)=>Object.assign({LO:'DANIEL SA',Agent,Level:'C','Active Prequals':0,'Active In Pipeline':0,'Total Leads Past Year':1,'Closed Past Year':0,'Latest Lead (In Velocify)':'2026-12-01'},o||{});
const filler=Array.from({length:60},(_,i)=>'ACTIVE AGENT '+i);

(async()=>{
  const db=new PGlite();await db.exec(SCHEMA);
  const ins=(t,o)=>db.query('insert into '+t+'('+Object.keys(o).join(',')+') values ('+Object.keys(o).map((_,i)=>'$'+(i+1)).join(',')+')',Object.values(o));
  for(const n of filler.slice(0,30)){await ins('agent_assignments',{agent_name:n,lp:'Gavin',level:'C'});await ins('agent_profiles',{agent_name:n,relationship_type:'realtor'});}
  const people=[
    ['Dormant Dan','Said',null,{relationship_type:'realtor',latest_close_date:'2026-03-01',closes_past_year:2}],
    ['Dormant Dora','Karen',null,{relationship_type:'realtor'}],
    ['Nyny Account','Karen','Nyny',{relationship_type:'realtor'}],
    ['Builder Bea','Osgood',null,{relationship_type:'builder'}],
    ['Archived Al','Osgood',null,{relationship_type:'realtor',relationship_status:'inactive'}],
    ['Busy Bo','Said',null,{relationship_type:'realtor'}],
    ['Removed Rae','__REMOVED__',null,{relationship_type:'realtor',relationship_status:'inactive'}],
    ['Mystery Max','Gavin',null,null]
  ];
  for(const [n,lp,rm,prof] of people){await ins('agent_assignments',{agent_name:n,lp,rm,level:'C'});if(prof)await ins('agent_profiles',Object.assign({agent_name:n},prof));}
  await ins('partner_directory',{name:'Dormant Dan',lp:'Said',rm:null});
  await ins('velocify_leads',{referral_partner_name:'Busy Bo',status:'Under Contract',date_added:'2026-11-01',last_update:'2026-12-10'});
  await ins('rm_work_queue',{owner:'Amanda',agent_name:'Dormant Dora',agent_key:'dormant dora',source:'Power BI Reactivation',status:'open',work_date:'2026-12-01',week_start:'2026-11-30',reason:'existing task'});
  const rows=filler.map(n=>row(n)).concat([row('Dormant Dora',{'Latest Lead (In Velocify)':'2026-08-01'}),row('Removed Rae')]);
  const api=restApi(db);

  // Before the migration: preview works, nothing moves.
  const pre=await R.reconcile(api,{rows,today,batchId:'00000000-0000-0000-0000-000000000000'});
  assert.ok(/not installed/.test(pre.previewOnly),pre.previewOnly);
  assert.equal((await db.query(`select count(*)::int c from agent_assignments where lp='Unassigned'`)).rows[0].c,0);

  await db.exec(SQL);
  // No batch → preview only.
  const preview=await R.reconcile(api,{rows,today});
  assert.match(preview.previewOnly,/verified Power BI upload/);
  assert.deepEqual(preview.plan.moves.map(m=>m.name).sort(),['Dormant Dan','Dormant Dora']);
  assert.deepEqual(preview.plan.review.map(m=>m.name),['Mystery Max']);

  // Verified upload: register, claim, transfer, finish.
  const b=await R.registerBatch(api,rows,{fileName:'data (19).xlsx',levels:{C:62}});
  const run=await R.reconcile(api,{rows,today,batchId:b.id});
  assert.equal(run.result.errors.length,0,JSON.stringify(run.result.errors));
  assert.deepEqual(run.result.moved.map(m=>m.name).sort(),['Dormant Dan','Dormant Dora']);
  assert.equal(run.result.tasksCreated,1);assert.equal(run.result.tasksExisting,1,'Dora already had an open task: no duplicate');
  const lp=async n=>(await db.query('select lp,rm from agent_assignments where agent_name=$1',[n])).rows[0];
  assert.deepEqual(await lp('Dormant Dan'),{lp:'Unassigned',rm:'Amanda'});
  for(const n of ['Nyny Account','Builder Bea','Archived Al','Busy Bo','Mystery Max'])assert.notEqual((await lp(n)).lp,'Unassigned',n+' stays');
  assert.equal((await lp('Removed Rae')).lp,'__REMOVED__','removed stays removed although on Power BI');
  const led=(await db.query(`select reason from rm_work_queue where owner='Reactivation Ledger' and agent_name='Dormant Dan' and status='reactivation'`)).rows;
  assert.equal(led.length,1);const entry=JSON.parse(led[0].reason);
  assert.equal(entry.previous_lp,'Said');assert.equal(entry.historical_level,'C');assert.equal(entry.batch_id,b.id);assert.equal(entry.last_business,'2026-03-01');
  assert.equal((await db.query(`select lp from partner_directory where name='Dormant Dan'`)).rows[0].lp,'Unassigned');
  assert.equal(run.verifiedTotal,run.plan.lpTotalAfter,'counts reconcile after the run');
  assert.equal((await db.query(`select status from powerbi_import_batches where id=$1`,[b.id])).rows[0].status,'reconciled');

  // Same upload again (another browser, a refresh, a double click): nothing happens.
  const again=await R.registerBatch(api,rows.slice().reverse(),{fileName:'data (19).xlsx'});
  assert.equal(again.id,b.id);assert.equal(again.existing,true);
  const rerun=await R.reconcile(api,{rows,today,batchId:again.id});
  assert.equal(rerun.result,null);assert.match(rerun.previewOnly,/already reconciled/);
  assert.equal((await db.query(`select count(*)::int c from rm_work_queue where owner='Amanda' and status='open'`)).rows[0].c,2,'no duplicate tasks');

  // Concurrent manual change between planning and applying: the manual change wins.
  await ins('agent_assignments',{agent_name:'Race Rita',lp:'Gavin',level:'C'});await ins('agent_profiles',{agent_name:'Race Rita',relationship_type:'realtor'});
  const rows2=rows.concat([row('New Person')]);const b2=await R.registerBatch(api,rows2,{});
  const realRpc=api.rpc;api.rpc=async(fn,args)=>{if(fn==='rx_apply_transfer'&&args.p_agent==='Race Rita')await db.query(`update agent_assignments set lp='Karen' where agent_name='Race Rita'`);return realRpc(fn,args);};
  const race=await R.reconcile(api,{rows:rows2,today,batchId:b2.id});api.rpc=realRpc;
  assert.deepEqual(race.result.skipped.map(s=>s.name),['Race Rita']);assert.equal((await lp('Race Rita')).lp,'Karen');
  assert.equal((await db.query(`select count(*)::int c from rm_work_queue where agent_name='Race Rita'`)).rows[0].c,0,'no orphan history or task');

  // A Director protection added after planning is still enforced by the database.
  await ins('agent_assignments',{agent_name:'Late Nyny',lp:'Gavin',level:'C'});await ins('agent_profiles',{agent_name:'Late Nyny',relationship_type:'realtor'});
  const b3=await R.registerBatch(api,rows2.concat([row('Another')]),{});
  api.rpc=async(fn,args)=>{if(fn==='rx_apply_transfer'&&args.p_agent==='Late Nyny')await db.query(`update agent_assignments set rm='Nyny' where agent_name='Late Nyny'`);return realRpc(fn,args);};
  const late=await R.reconcile(api,{rows:rows2.concat([row('Another')]),today,batchId:b3.id});api.rpc=realRpc;
  assert.match(late.result.skipped.find(s=>s.name==='Late Nyny').why,/Director-owned/);
  assert.deepEqual(await lp('Late Nyny'),{lp:'Gavin',rm:'Nyny'});

  // Rollback of a whole batch (service role / SQL editor).
  const rb=(await db.query(`select public.rx_rollback_batch($1) r`,[b.id])).rows[0].r;
  assert.equal(rb.rolled_back,2);assert.deepEqual(await lp('Dormant Dan'),{lp:'Said',rm:null});
  assert.equal((await db.query(`select status from rm_work_queue where owner='Amanda' and agent_name='Dormant Dora'`)).rows[0].status,'open','a task that existed before the run is left alone');
  const hist=(await db.query(`select count(*)::int c from agent_assignment_history where agent_name='Dormant Dan'`)).rows[0].c;
  assert.equal(hist,2,'transfer and rollback are both in the ownership history');
  console.log('reactivation end-to-end tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
