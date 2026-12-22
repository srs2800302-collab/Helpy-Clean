import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {restoreDerivedFixture} from './p01-r7-restore-derived-fixture.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1RecipientLocales} from '../dist/infrastructure/d1/d1-recipient-locales.js';
import {D1BackgroundProgress} from '../dist/infrastructure/d1/d1-background-progress.js';
import {readBackgroundReadiness} from '../dist/infrastructure/d1/d1-background-readiness.js';
import {harness} from './f2-harness.mjs';
import {DomainCore} from '../dist/application/domain-core.js';
import {receiptNumbers} from '../dist/application/repayment-instructions.js';
import {composeBackground} from '../dist/infrastructure/cloudflare/background-composition.js';

const sql=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
function database(t,legacy=false){
  const db=legacy?new LocalDatabase(':memory:',{f5:true}):Object.assign(Object.create(LocalDatabase.prototype),{sqlite:new DatabaseSync(':memory:')});
  t.after(()=>db.close());
  db.sqlite.exec('PRAGMA foreign_keys=ON');
  for(const name of legacy?['migrations/0008_p01_transaction_background_indexes.sql','migrations/0009_p01_addressed_work.sql']:
    ['d1-target/TARGET_SCHEMA.sql','d1-target/bootstrap.sql'])db.sqlite.exec(sql(name));
  return db;
}
const damage={
  link:'DELETE FROM event_scope WHERE (scope_kind,scope_id,event_sequence) IN (SELECT scope_kind,scope_id,event_sequence FROM event_scope LIMIT 1)',
  index:'DROP INDEX event_scope_exact_context',
  due:"UPDATE jobs SET active_due_at=active_due_at+1 WHERE job_id='restore-due'",
  witness:"UPDATE saved_translations SET source_verified=1 WHERE status='ready'",
};

async function financialFixture(t,legacy=false,unnumbered=false){
  const h=harness();
  await h.completed();
  await h.ok('master:master',{type:'request_repayment',id:'first',amount:100n,confirmed:true});
  await h.ok('admin',{type:'support',id:'chat-first',userId:'master',userRole:'master',basis:'repayment',basisId:'first'});
  await h.ok('admin',{type:'agree_repayment',requestId:'first',amount:100n,method:'cash',agreementId:'a1'});
  await h.ok('admin',{type:'receive_repayment',requestId:'first',masterId:'master',amount:100n,receiptId:'receipt-first',agreementId:'a1',actuallyReceived:true,evidence:''});
  await h.reserved('next');
  const state=h.repository.state;
  if(unnumbered){
    const number=state.events.find(e=>e.type==='operation:receipt_number');
    state.events.splice(state.events.indexOf(number),1);
    delete state.retention['audit:'+number.id];delete state.retentionOrigins['audit:'+number.id];
  }
  const db=database(t,legacy),repository=new D1AtomicRepository(db);
  assert.ok((await repository.transact('seed','fixture','seed','return',s=>{Object.assign(s,state);return {ok:true,value:null};})).ok);
  const ports={...h.ports,repository};
  const core=new DomainCore(ports);
  async function execute(actor,id,command){
    const result=await core.execute(actor,id,command);
    assert.ok(result.ok,`${id}: ${result.error?.code}`);
    return result;
  }
  return {db,repository,core,ports,execute};
}

for(const legacy of [true,false]){
  const name=legacy?'R8':'P';
  test(`${name} next repayment after a numbered receipt, lost acknowledgement and replay`,async t=>{
    const {db,repository,core,execute}=await financialFixture(t,legacy);
    const request={type:'request_repayment',id:'second',amount:100n,confirmed:true};
    await execute('master:master','second-request',request);
    assert.equal((await core.execute('master:master','overlap',{...request,id:'third'})).error.code,'Conflict');
    await execute('admin','second-chat',{type:'support',id:'chat-second',userId:'master',userRole:'master',basis:'repayment',basisId:'second'});
    await execute('admin','second-agree',{type:'agree_repayment',requestId:'second',amount:100n,method:'cash',agreementId:'a2'});
    const receive={type:'receive_repayment',requestId:'second',masterId:'master',amount:100n,receiptId:'receipt-second',agreementId:'a2',actuallyReceived:true,evidence:''};
    db.loseAck=true;
    const result=await execute('admin','second-receive',receive);
    assert.deepEqual(await core.replayCommand('admin','second-receive',receive),result);
    const state=await repository.read();
    assert.equal(state.debt.master,100n);
    assert.deepEqual([...receiptNumbers(state).values()],['HP-70-00000001','HP-70-00000002']);
    assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  });
  test(`${name} cash and completion after repayment`,async t=>{
    const {db,repository,execute}=await financialFixture(t,legacy);
    const receipts=()=>db.sqlite.prepare('SELECT * FROM debt_repayments').all();
    const before=receipts(),statements=[],batch=db.batch.bind(db);
    db.batch=async queries=>{statements.push(...queries.map(q=>q.sql));return batch(queries);};
    await execute('client:client','next-cash',{type:'cash',jobId:'next'});
    await execute('client:client','next-accept',{type:'accept_work',jobId:'next',accepted:true,explanation:''});
    await execute('master:master','next-complete',{type:'complete',jobId:'next'});
    assert.ok(!statements.some(sql=>/\bdebt_repayments\b/i.test(sql)));
    assert.deepEqual(receipts(),before);
    const state=await repository.read();
    assert.equal(state.debt.master,500n);
    assert.equal(receiptNumbers(state).get('receipt-first'),'HP-70-00000001');
  });
  test(`${name} historical numbering after partial repayment`,async t=>{
    const {db,repository,ports}=await financialFixture(t,legacy,true);
    const runner=composeBackground({...ports,notifications:{...ports.notifications,supportedChannels:[]}},db,4);
    assert.deepEqual((await runner.tick()).outcomes.map(o=>o.code),['applied']);
    assert.deepEqual((await runner.tick()).outcomes,[]);
    assert.equal(receiptNumbers(await repository.read()).get('receipt-first'),'HP-70-00000001');
  });
}

test('P refuses receipt mutation from an addressed non-numbering transaction',async t=>{
  const {repository}=await financialFixture(t);
  const before=await repository.snapshot();
  const tx=await repository.operationTransaction({kind:'repayment',repaymentMode:'close',repaymentId:'first',actorId:'admin',role:'admin'});
  assert.ok((await tx.read()).receipts['receipt-first']);
  const result=await tx.transact('tamper','admin','tamper','return',state=>{
    state.receipts['receipt-first'].evidence='tampered';
    return {ok:true,value:null};
  });
  assert.equal(result.error.code,'RepositoryUnavailable');
  assert.deepEqual(await repository.snapshot('tamper'),before);
});

test('P numbering rejects incorrect pending order and inconsistent receive proof without writes',async t=>{
  for(const mutation of ['numbering_pending_order=numbering_pending_order+1',"received_amount='99'"]){
    const {db,repository}=await financialFixture(t,false,true);
    db.sqlite.exec(`UPDATE debt_repayments SET ${mutation} WHERE request_id='first'`);
    const changes=db.sqlite.prepare('SELECT total_changes() AS n').get().n;
    const tx=await repository.operationTransaction({kind:'receipt_numbering'});
    await assert.rejects(tx.read());
    await assert.rejects(repository.snapshot());
    assert.equal(db.sqlite.prepare('SELECT total_changes() AS n').get().n,changes);
  }
});

test('P financial reconciliation after repayment retains unknown outcome without redispatch',async t=>{
  const {db,ports,execute,repository}=await financialFixture(t);
  await execute('client:client','initiate',{type:'initiate_payment',jobId:'next',id:'pending-operation',route:'card'});
  const operation=(await repository.read()).jobs.next.reservation.operations[0];
  let dispatches=0;
  const ok=value=>({ok:true,value});
  const payments={...ports.payments,
    async capabilities(){return ok({providerId:'synthetic-fixture',route:'card',kinds:['payment'],idempotentCreate:true,lookupByKey:true,authenticatedOutcomes:true,requestSeconds:5});},
    async reconcile(){return ok({state:'found',proof:'unknown-proof',reference:'fixture-reference',anomaly:null});},
    async verifyOutcome(){return ok({operationId:operation.id,amount:operation.amount,currency:'THB',status:'unknown',binding:operation.binding});},
    async dispatch(){dispatches++;throw new Error('Already observed');}};
  const runner=composeBackground({...ports,payments,notifications:{...ports.notifications,supportedChannels:[]}},db,8,'ab'.repeat(32));
  const report=await runner.tick();
  assert.equal(report.status,'completed');
  assert.deepEqual(report.outcomes.map(row=>row.code),['financial_pending']);
  assert.equal(dispatches,0);
  const after=await repository.read();
  assert.equal(after.jobs.next.reservation.operations[0].status,'unknown');
  assert.equal(after.debt.master,200n);
  assert.equal(receiptNumbers(after).get('receipt-first'),'HP-70-00000001');
});
for(const scenario of ['R8','P',...Object.keys(damage)])test(`P logical restore ${scenario}`,async t=>{
  let first=true;
  const fixture=await restoreDerivedFixture(t,()=>{
    const db=database(t,first&&scenario==='R8');first=false;return db;
  },true,undefined,'P');
  const {sourceDb,targetDb,service,archive,target,source,objects}=fixture;
  const repo=new D1AtomicRepository(targetDb);
  await assert.rejects(repo.read());
  if(damage[scenario])targetDb.sqlite.exec(damage[scenario]);
  const result=await service.restore('admin',archive,target,objects,source);
  if(damage[scenario]){
    assert.equal(result.ok,false);
    await assert.rejects(repo.read());
    assert.ok((await new D1AtomicRepository(sourceDb).read()).jobs['restore-due']);
  }else{
    assert.deepEqual(result,{ok:true,value:undefined});
    assert.ok((await repo.read()).jobs['restore-due']);
    await assert.rejects(new D1AtomicRepository(sourceDb).read());
  }
});

test('P deadline checkpoint survives lost ACK, rotation, rescheduling and late origins',async t=>{
  const h=harness();
  await h.published('a');await h.published('b');
  const db=database(t),repo=new D1AtomicRepository(db),progress=new D1BackgroundProgress(db);
  assert.ok((await repo.transact('seed','fixture','seed','return',state=>{
    Object.assign(state,h.repository.state);return {ok:true,value:null};
  })).ok);
  const now=10**10;
  const read=async(window,at=now,admission=null)=>readBackgroundReadiness(new D1AtomicRepository(db),at,[],{
    media:false,translations:false,pushNotBefore:null,traversal:{capacity:1,window,admission}});
  const page=await read({next:'deadlines',after:{deadlines:[0,'zz',now,0]}});
  assert.equal(page.deadlines[0].jobId,'a');
  assert.notEqual(page.window.next,'deadlines');
  const original=db.batch.bind(db);
  db.batch=async statements=>{await original(statements);throw new Error('lost ACK');};
  await assert.rejects(progress.advance(0,null,now,[],{admission:null,window:page.window}));
  db.batch=original;
  const saved=await new D1BackgroundProgress(db).readForTick();
  assert.deepEqual(saved.window,page.window);
  assert.equal(await progress.advance(0,null,now,[],{admission:null,window:page.window}),false);
  await assert.rejects(read(saved.window,now,'stale'));
  const previous={...saved.window,next:'deadlines'};
  assert.equal((await read(previous,0)).deadlines.length,0);
  db.sqlite.prepare("UPDATE jobs SET active_due_at=? WHERE job_id='b'").run(now+1);
  assert.equal((await read(previous,now+2)).deadlines.length,0);
  assert.equal((await read({next:'deadlines',after:{deadlines:[now,'a',now+2,0,2]}},now+2)).deadlines.length,0);
  assert.equal((await read({next:'deadlines',after:{deadlines:[now,'a',now+2,99999,2]}},now+2)).deadlines[0].jobId,'b');
});

test('P independent locale and preferences share a single physical key',async t=>{
  const db=database(t),h=harness(),repository=new D1AtomicRepository(db);
  const locales=new D1RecipientLocales(db),core=new DomainCore({...h.ports,repository});
  assert.ok((await repository.transact('seed','fixture','seed','return',state=>{
    Object.assign(state,h.repository.state);return {ok:true,value:null};
  })).ok);
  const actor={userId:'client',role:'client'};
  assert.ok((await locales.remember(actor,'th',{source:'synthetic_source_1',revision:1})).ok);
  const command={type:'preferences',preference:{userId:'client',eventTypes:['chat_message'],channels:['test-channel'],soundRequested:false}};
  assert.ok((await core.execute('client:client','preference',command)).ok);
  assert.deepEqual(await locales.read('client','client'),{ok:true,value:'th'});
  assert.ok((await locales.remember(actor,'en',{source:'synthetic_source_1',revision:2})).ok);
  assert.equal((await repository.read()).preferences['client:client'].soundRequested,false);
  assert.equal((await locales.all())[0].locale,'en');
});
