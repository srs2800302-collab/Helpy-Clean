import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {harness} from './f2-harness.mjs';
import {restoreDerivedFixture} from './p01-r7-restore-derived-fixture.mjs';
function database(t,indexed){
  const db=new LocalDatabase(':memory:',{f5:true});
  if(indexed)for(const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])db.sqlite.exec(readFileSync(new URL(`../migrations/${name}`,import.meta.url),'utf8'));
  t.after(()=>db.close());return db;
}
const id='synthetic-post-seal-notification';
async function setup(t,{pendingAtExport=false,reconciliation=false}={}){
  const h=harness();let sends=0,polls=0;
  const notifications={...h.ports.notifications,async deliver(){sends++;return {ok:false,error:{code:'RepositoryOutcomeUnknown',detail:'RepositoryOutcomeUnknown'}};}};
  if(reconciliation){notifications.capability=async channel=>({ok:true,value:{providerId:'f2-controlled-notifications',channel,kind:'test',available:true,authenticatedOutcomes:true,idempotentDelivery:false,reconciliation:true,safeRetry:false,maxAttempts:3,retrySeconds:5}});notifications.reconcile=async()=>{polls++;return {ok:true,value:'unknown'};};}
  const core=(db,clock)=>new DomainCore({...h.ports,clock,repository:new D1AtomicRepository(db),notifications});
  let event;
  const dispatch=(db,clock)=>core(db,clock).dispatchNotification('admin',event.id,'master','test-channel',id);
  const f=await restoreDerivedFixture(t,database,true,async(db,now)=>{
    h.clock.value=now;
    const result=await core(db,h.clock).execute('master:master','notify-preference',{type:'preferences',preference:{userId:'master',role:'master',channels:['test-channel'],eventTypes:['job_published'],soundRequested:false}});
    assert.equal(result.ok,true,JSON.stringify(result));
    event=(await new D1AtomicRepository(db).read()).events.find(e=>e.type==='job_published'&&e.recipients.includes('master'));
    assert.ok(event,'fixture must contain an addressed publication');
    if(pendingAtExport)assert.equal((await dispatch(db,h.clock)).error?.code,'RepositoryOutcomeUnknown');
  });
  return {...f,dispatch:()=>dispatch(f.sourceDb,f.clock),targetDispatch:()=>dispatch(f.targetDb,f.clock),get sends(){return sends;},get polls(){return polls;}};
}
async function refuse(f){
  assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:false,error:{code:'RetentionBlocked',detail:'RetentionBlocked'}});
  await assert.rejects(new D1AtomicRepository(f.targetDb).read());
  assert.equal((await new D1AtomicRepository(f.sourceDb).read()).deliveries[id].status,'pending');
  assert.equal(f.sends,1);
}
test('R7 logical cutover refuses a notification claim recorded after sealing',async t=>{
  const f=await setup(t);
  assert.equal(f.archive.content.state.deliveries[id],undefined);
  assert.equal((await f.dispatch()).error?.code,'RepositoryOutcomeUnknown');
  await refuse(f);
});
test('R7 logical cutover rechecks a notification claim during object copy under source admission',async t=>{
  const f=await setup(t);const restore=f.objects.restore.bind(f.objects);let changed=false;
  f.objects.restore=async(...args)=>{if(!changed){changed=true;assert.equal((await f.dispatch()).error?.code,'RepositoryOutcomeUnknown');}return restore(...args);};
  await refuse(f);assert.equal(changed,true);
});
test('R7 unchanged pending notification survives cutover and never authorizes another send',async t=>{
  const f=await setup(t,{pendingAtExport:true});
  assert.equal(f.archive.content.state.deliveries[id].status,'pending');
  const restored=await f.service.restore('admin',f.archive,f.target,f.objects,f.source);
  assert.equal(restored.ok,true,JSON.stringify(restored));
  await assert.rejects(new D1AtomicRepository(f.sourceDb).read());
  assert.equal((await new D1AtomicRepository(f.targetDb).read()).deliveries[id].status,'pending');
  assert.deepEqual(await f.targetDispatch(),{ok:true,value:'requested'});
  assert.equal(f.sends,1);
});
test('R7 logical cutover refuses a later reconciliation poll even if delivery status did not change',async t=>{
  const f=await setup(t,{pendingAtExport:true,reconciliation:true});
  f.clock.value+=5;
  await f.dispatch();
  assert.equal(f.polls,1);
  const live=await new D1AtomicRepository(f.sourceDb).read();
  assert.deepEqual(live.deliveries[id],f.archive.content.state.deliveries[id]);
  assert.ok(live.events.some(e=>e.type==='operation:notification_reconcile'&&e.subjectId===id));
  await refuse(f);
});
