'use strict';
// Runs supabase/migrations/20261214200000_reactivation_safeguards.sql in a real (in-process)
// PostgreSQL and exercises every function. Needs: npm i --no-save @electric-sql/pglite
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const SQL=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261214200000_reactivation_safeguards.sql'),'utf8');

// Minimal stand-ins for the existing production tables (only the columns the functions use).
const STUB=`
create role anon; create role authenticated; create role service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated;
create table agent_assignments(agent_name text primary key, lp text, rm text, level text, closed_past_year numeric, updated_at timestamptz);
create table agent_profiles(agent_name text primary key, relationship_type text, relationship_status text, display_name text, do_not_contact boolean);
create table partner_directory(id uuid primary key default gen_random_uuid(), name text, lp text, rm text, archived boolean default false);
create table rm_work_queue(id uuid primary key default gen_random_uuid(), owner text, agent_name text, agent_key text, source text, activity_type text,
  status text, reason text, tier text, priority_score integer, work_date date, week_start date, created_at timestamptz default now(),
  unique(week_start, agent_key),
  constraint rm_work_queue_owner_check check (owner = any (array['Amanda','Nyny','Reactivation Ledger'])),
  constraint rm_work_queue_status_check check (status = any (array['open','worked','complete','skipped','superseded',
    'reactivation','ready_for_lp','reactivated','director','exception','run','merged','restored'])));
insert into agent_assignments values
 ('Zach Repp','Said',null,'C',0,now()),('Nyny Owned','Gavin','Nyny','A',3,now()),('Builder Bob','Karen',null,'B',2,now()),
 ('Archived Ann','Osgood',null,'C',0,now()),('Moved Max','Karen',null,'C',0,now()),('No Profile','Said',null,'C',0,now()),
 ('Exception Eve','Gavin',null,'C',0,now()),('Dir Archived','Karen',null,'C',0,now());
insert into agent_profiles values ('Zach Repp','realtor',null,null,false),('Nyny Owned','realtor',null,null,false),
 ('Builder Bob','builder',null,null,false),('Archived Ann',null,'inactive',null,false),('Moved Max',null,null,null,false),
 ('Exception Eve','realtor',null,null,false),('Dir Archived','realtor',null,null,false);
insert into partner_directory(name,lp,rm,archived) values ('Zach Repp','Said','Amanda',false),('Dir Archived','Karen',null,true);
insert into rm_work_queue(owner,agent_name,agent_key,source,status,reason,work_date,week_start) values
 ('Reactivation Ledger','Exception Eve','ledger:exception:exception eve','Power BI Reactivation','exception','{}','2026-12-01','2026-11-30');
`;
const task=(name)=>({agent_key:name.toLowerCase(),activity_type:'Reconnect Outreach',reason:'Reactivation',tier:'C',priority_score:50,work_date:'2026-12-15',week_start:'2026-12-14'});
const j=r=>r.rows[0][Object.keys(r.rows[0])[0]];

(async()=>{
  const db=new PGlite();await db.exec(STUB);await db.exec(SQL);
  const call=async(fn,args)=>j(await db.query('select public.'+fn+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as r',args));
  const sum='a'.repeat(64);

  // Batches are idempotent by checksum.
  const b1=await call('rx_register_batch',[sum,'data (19).xlsx',155,140,'2026-12-12',{A:10}]);
  const b2=await call('rx_register_batch',[sum,'data (19).xlsx',155,140,'2026-12-12',{A:10}]);
  assert.equal(b1.existing,false);assert.equal(b2.existing,true);assert.equal(b1.id,b2.id);
  await assert.rejects(call('rx_register_batch',['short','x',1,1,null,{}]),/checksum/);
  const B=b1.id;

  // Transfers need a claimed batch.
  let r=await call('rx_apply_transfer',[B,'Zach Repp','Said',{v:1},task('Zach Repp')]);
  assert.equal(r.status,'skipped');assert.match(r.reason,/not claimed/);
  assert.equal((await call('rx_claim_batch',[B])).claimed,true);
  assert.equal((await call('rx_claim_batch',[B])).claimed,false,'a second runner cannot claim the same batch');

  // Eligible agent: ledger, assignment, one task, directory, audit — together.
  r=await call('rx_apply_transfer',[B,'Zach Repp','Said',{v:1,previous_lp:'Said'},task('Zach Repp')]);
  assert.equal(r.status,'applied');assert.equal(r.task_created,true);assert.equal(r.ledger_created,true);assert.equal(r.directory_rows,1);
  const a=(await db.query(`select lp,rm from agent_assignments where agent_name='Zach Repp'`)).rows[0];
  assert.deepEqual(a,{lp:'Unassigned',rm:'Amanda'});
  assert.equal((await db.query(`select lp from partner_directory where name='Zach Repp'`)).rows[0].lp,'Unassigned');
  const hist=(await db.query(`select old_lp,new_lp,change_source from agent_assignment_history where agent_name='Zach Repp'`)).rows;
  assert.equal(hist.length,1);assert.match(hist[0].change_source,/reactivation batch/);

  // Repeat: nothing duplicated.
  r=await call('rx_apply_transfer',[B,'Zach Repp','Said',{v:1},task('Zach Repp')]);
  assert.equal(r.status,'skipped');assert.match(r.reason,/Ownership changed/);
  assert.equal(Number(j(await db.query(`select count(*) from rm_work_queue where owner='Amanda' and agent_name='Zach Repp' and status='open'`))),1);

  // Server-side protections hold even if the browser planned a move.
  const prot={'Nyny Owned':['Gavin',/Director-owned/],'Builder Bob':['Karen',/Protected relationship type/],'Archived Ann':['Osgood',/Archived/],
    'No Profile':['Said',/No relationship profile/],'Exception Eve':['Gavin',/manual exception/],'Dir Archived':['Karen',/Protected directory/]};
  for(const [n,[lp,re]] of Object.entries(prot)){
    r=await call('rx_apply_transfer',[B,n,lp,{v:1},task(n)]);assert.equal(r.status,'skipped',n);assert.match(r.reason,re,n);
    assert.equal((await db.query('select lp from agent_assignments where agent_name=$1',[n])).rows[0].lp,lp,n+' unchanged');
  }
  // Wrong expected LP (concurrent manual change) never moves anyone.
  r=await call('rx_apply_transfer',[B,'Moved Max','Said',{v:1},task('Moved Max')]);assert.match(r.reason,/Ownership changed/);
  assert.match((await call('rx_apply_transfer',[B,'Moved Max','Unassigned',{v:1},task('Moved Max')])).reason,/Only LP-assigned/);

  // Atomicity: a failure partway (task insert violates a constraint) leaves nothing behind.
  await db.query(`insert into rm_work_queue(owner,agent_name,agent_key,source,status,week_start,work_date) values('Amanda','Blocker','moved max','Other','worked','2026-12-14','2026-12-14')`);
  await assert.rejects(call('rx_apply_transfer',[B,'Moved Max','Karen',{v:1},task('Moved Max')]),/duplicate key|unique/);
  assert.equal((await db.query(`select lp from agent_assignments where agent_name='Moved Max'`)).rows[0].lp,'Karen','assignment rolled back');
  assert.equal(Number(j(await db.query(`select count(*) from rm_work_queue where agent_name='Moved Max'`))),0,'no orphan ledger row');
  assert.equal(Number(j(await db.query(`select count(*) from reactivation_transfers where agent_name='Moved Max'`))),0);

  // Finish once.
  assert.equal((await call('rx_finish_batch',[B,{moved:1},{work_date:'2026-12-14',week_start:'2026-12-14'}])).finished,true);
  assert.equal((await call('rx_finish_batch',[B,{moved:1},{work_date:'2026-12-14',week_start:'2026-12-14'}])).finished,false);
  assert.equal((await call('rx_claim_batch',[B])).claimed,false,'a reconciled batch never runs again');
  assert.equal(Number(j(await db.query(`select count(*) from rm_work_queue where status='run'`))),1);

  // Rollback restores ownership, retires the task and ledger, restores the directory.
  const tid=(await db.query(`select id from reactivation_transfers where agent_name='Zach Repp'`)).rows[0].id;
  assert.equal((await call('rx_rollback_transfer',[tid])).rolled_back,true);
  assert.deepEqual((await db.query(`select lp,rm from agent_assignments where agent_name='Zach Repp'`)).rows[0],{lp:'Said',rm:null});
  assert.equal((await db.query(`select lp,rm from partner_directory where name='Zach Repp'`)).rows[0].lp,'Said');
  assert.equal(Number(j(await db.query(`select count(*) from rm_work_queue where agent_name='Zach Repp' and status in ('open','reactivation')`))),0);
  assert.equal((await call('rx_rollback_transfer',[tid])).rolled_back,false,'rollback runs once');

  // Rollback never overwrites a later manual change.
  const b3=(await call('rx_register_batch',['b'.repeat(64),'next.xlsx',150,140,'2026-12-20',{}])).id;
  await call('rx_claim_batch',[b3]);
  assert.equal((await call('rx_apply_transfer',[b3,'Zach Repp','Said',{v:1},Object.assign(task('Zach Repp'),{week_start:'2026-12-21'})])).status,'applied');
  await db.query(`update agent_assignments set lp='Karen',rm=null where agent_name='Zach Repp'`);
  const t3=(await db.query(`select id from reactivation_transfers where batch_id=$1`,[b3])).rows[0].id;
  assert.equal((await call('rx_rollback_transfer',[t3])).rolled_back,false);
  assert.equal((await db.query(`select lp from agent_assignments where agent_name='Zach Repp'`)).rows[0].lp,'Karen');
  const manual=(await db.query(`select change_source from agent_assignment_history where agent_name='Zach Repp' order by id desc limit 1`)).rows[0];
  assert.equal(manual.change_source,'manual or app','manual changes are audited too');

  // Rollback functions are not callable by the public key.
  const g=(await db.query(`select has_function_privilege('anon','public.rx_rollback_batch(uuid)','execute') as x, has_function_privilege('anon','public.rx_apply_transfer(uuid,text,text,jsonb,jsonb)','execute') as y`)).rows[0];
  assert.equal(g.x,false);assert.equal(g.y,true);
  console.log('reactivation migration tests passed');
})().catch(e=>{console.error(e);process.exit(1);});
