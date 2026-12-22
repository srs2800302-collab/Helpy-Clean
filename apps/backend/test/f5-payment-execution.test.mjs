import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { persistentBucket } from './f5-persistent-media.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1FinancialDispatch } from '../dist/infrastructure/d1/d1-financial-dispatch.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { PaymentExecution, financialTasks } from '../dist/application/payment-execution.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { sameFact } from '../dist/domain/provenance.js';
import { financialIdentity } from '../dist/infrastructure/financial-identity.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';

const identify=async text=>createHash('sha256').update(text).digest('hex'),ok=value=>({ok:true,value}),fail=code=>({ok:false,error:{code,detail:code}});
async function fixture(t,{incoming=false,zero=false,settlement=false}={}){
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-money-')),file=path.join(directory,'state.sqlite'),h=harness(zero?{commission:{numerator:1n,denominator:1n}}:{}),key=randomBytes(32);
  if(incoming)await h.reserved();else if(settlement){
    await h.assigned('card');
    await h.ok('master:master',{type:'cancel',jobId:'job',id:'cancel',reason:'false_call',explanation:'Synthetic circumstances',evidence:['master-evidence'],confirmed:true,classification:'false_call',remainingWork:''});
    await h.ok('admin',{type:'decide_resolution',caseId:'case:cancel',decision:{id:'decision',type:'false_call',reason:'Synthetic verified circumstances',evidence:['master-evidence'],facts:{arrived:true,partialWork:false,voluntaryRefusalProven:false,acceptanceReviewed:true,historyReviewed:true}}});
  }else await h.completed('card');
  const bucket=await persistentBucket(path.join(directory,'provider'),'application/json'),control={status:'success',drop:false,calls:0,capabilities:true,verified:true,blocked:false,providerId:'synthetic-provider-account'};
  const clean=operation=>({...operation,status:'pending',reason:null}),location=id=>`payment-provider/${encodeURIComponent(id)}`;
  const proof=outcome=>{const encoded=Buffer.from(pack(outcome)).toString('base64url');return `${encoded}.${createHmac('sha256',key).update(encoded).digest('hex')}`;};
  const payments={...h.ports.payments,async payoutDestination(masterId){return ok({id:'bank',masterId,route:'bank_transfer',verified:control.verified,available:true});},
    async capabilities(route){return control.capabilities?ok({providerId:control.providerId,route,kinds:['payment','payout','refund','compensation'],idempotentCreate:true,lookupByKey:true,authenticatedOutcomes:true,requestSeconds:5}):fail('RouteUnavailable');},
    async reconcile(operation){const object=await bucket.get(location(operation.id));if(!object)return ok({state:'absent',reference:null,proof:null,anomaly:null});const value=unpack(Buffer.from(await object.arrayBuffer()).toString());if(!sameFact(value.operation,clean(operation)))return fail('ProviderConflict');
      if(control.blocked)return ok({state:'blocked',reference:`synthetic:${operation.id}`,proof:null,anomaly:'chargeback'});
      return ok({state:'found',reference:`synthetic:${operation.id}`,proof:proof({operationId:operation.id,binding:operation.binding,amount:operation.amount,currency:'THB',status:control.status,...(control.status==='failed'?{reason:'unavailable'}:{})}),anomaly:null});},
    async dispatch(operation){control.calls++;const state=await repository.read();assert.ok([...Object.values(state.jobs).flatMap(job=>job.reservation?.operations??[]),...Object.values(state.payouts).flatMap(value=>value.attempts),...Object.values(state.obligations).flatMap(value=>value.attempts)].some(value=>sameFact(value,operation)),'Provider effect must follow the saved canonical attempt');
      const bytes=Buffer.from(pack({operation:clean(operation)}));await bucket.put(location(operation.id),bytes,{onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/json'},customMetadata:{sourceSignature:await identify(bytes.toString())}});
      if(control.drop){control.drop=false;return fail('PaymentOutcomeUnknown');}return payments.reconcile(operation);},
    async verifyOutcome(value){try{const [encoded,signature]=value.split('.'),actual=createHmac('sha256',key).update(encoded).digest();if(!signature||!timingSafeEqual(actual,Buffer.from(signature,'hex')))return fail('ProviderConflict');return ok(unpack(Buffer.from(encoded,'base64url').toString()));}catch{return fail('ProviderConflict');}}};
  let db=new LocalDatabase(file,{f5:true}),repository=new D1AtomicRepository(db);const auth={...h.ports.auth,async authenticate(token){return token==='private-executor'?ok({userId:'executor',role:'admin',permissions:['payment_execution']}):h.ports.auth.authenticate(token);}};
  const ports={...h.ports,repository,payments,auth};let core=new DomainCore(ports);
  const executionKey=key.toString('hex');
  const engine=(retry={maxAttempts:3,backoffSeconds:0})=>new PaymentExecution(repository,payments,new D1FinancialDispatch(db),h.clock,financialIdentity(executionKey),randomUUID,(id,command)=>core.execute('private-executor',id,command),60,retry);
  assert.equal((await repository.transact('seed-execution','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok,true);
  if(incoming)assert.equal((await core.execute('client:client','incoming-intent',{type:'initiate_payment',jobId:'job',id:'incoming',route:'card'})).ok,true);
  t.after(async()=>{if(db.sqlite.isOpen)db.close();await rm(directory,{recursive:true,force:true});});
  return {h,payments,control,ports,engine,executionKey,get repository(){return repository;},get core(){return core;},get db(){return db;},async reopen(){db.close();db=new LocalDatabase(file,{openExisting:true,f5:true});repository=new D1AtomicRepository(db);ports.repository=repository;core=new DomainCore(ports);}};
}

test('F5 FIN-04/09 saved completed obligation automatically prepares and executes one exact payout through the accepted commands, without broad finance authority',async t=>{
  const f=await fixture(t),before=await f.repository.read(),prepare=financialTasks(before).find(task=>task.type==='payout');assert.ok(prepare);
  assert.equal((await f.engine().run(prepare)).ok,true);const attempt=(await f.repository.read()).payouts.job.attempts[0];assert.equal(attempt.amount,before.payouts.job.amount);
  assert.equal((await f.core.execute('private-executor','forbidden-repayment',{type:'close_repayment',requestId:'other',reason:'forbidden'})).error.code,'Unauthorized');
  assert.equal((await f.engine().run({type:'operation',id:attempt.id})).ok,true);assert.equal(f.control.calls,1);
  const after=await f.repository.read();assert.equal(after.jobs.job.state,'completed');assert.equal(after.payouts.job.settled,true);assert.deepEqual(after.debt,before.debt);assert.deepEqual(after.ledger,before.ledger);
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('F5 FIN-08 lost provider response and repository recreation reconcile the original operation without a second external effect',async t=>{
  const f=await fixture(t);await f.engine().run(financialTasks(await f.repository.read()).find(task=>task.type==='payout'));const id=(await f.repository.read()).payouts.job.attempts[0].id;
  f.control.drop=true;assert.equal((await f.engine().run({type:'operation',id})).error.code,'PaymentOutcomeUnknown');assert.equal(f.control.calls,1);await f.reopen();
  assert.equal((await f.engine().run({type:'operation',id})).ok,true);assert.equal(f.control.calls,1);assert.equal((await f.repository.read()).payouts.job.settled,true);
});

test('F5 FIN-09 missing capabilities, unverified destination and zero amount do not call the external provider or roll back completed',async t=>{
  const f=await fixture(t),task=financialTasks(await f.repository.read()).find(task=>task.type==='payout');f.control.capabilities=false;assert.equal((await f.engine().run(task)).error.code,'RouteUnavailable');
  f.control.capabilities=true;f.control.verified=false;assert.equal((await f.engine().run(task)).error.code,'DestinationUnverified');assert.equal(f.control.calls,0);assert.equal((await f.repository.read()).payouts.job.attempts.length,0);assert.equal((await f.repository.read()).jobs.job.state,'completed');
  const zero=await fixture(t,{zero:true});assert.equal(financialTasks(await zero.repository.read()).length,0);assert.equal(zero.control.calls,0);
});

test('F5 FIN-11 unknown incoming outcome blocks Cash/new route/deadline release until authenticated late success',async t=>{
  const f=await fixture(t,{incoming:true});f.control.status='unknown';assert.equal((await f.engine().run({type:'operation',id:'incoming'})).ok,true);assert.equal(f.control.calls,1);
  assert.equal((await f.core.execute('client:client','cash-while-unknown',{type:'cash',jobId:'job'})).error.code,'PaymentOutcomeUnknown');
  f.h.clock.value+=100000;assert.equal((await f.core.execute('admin','deadline-unknown',{type:'reservation_deadline',jobId:'job'})).error.code,'PaymentOutcomeUnknown');
  f.control.status='success';assert.equal((await f.engine().run({type:'operation',id:'incoming'})).ok,true);assert.equal(f.control.calls,1);assert.equal((await f.repository.read()).jobs.job.state,'assigned');
});

test('F5 FIN-04 confirmed failed payout permits only a new unchanged-amount attempt, while an anomaly blocks automatic outcomes',async t=>{
  const f=await fixture(t);await f.engine().run(financialTasks(await f.repository.read()).find(task=>task.type==='payout'));let state=await f.repository.read(),first=state.payouts.job.attempts[0];
  f.control.status='failed';assert.equal((await f.engine().run({type:'operation',id:first.id})).ok,true);
  await f.engine().run(financialTasks(await f.repository.read()).find(task=>task.type==='payout'));state=await f.repository.read();assert.equal(state.payouts.job.attempts.length,2);const second=state.payouts.job.attempts[1];assert.equal(first.amount,second.amount);
  f.control.drop=true;await f.engine().run({type:'operation',id:second.id});f.control.blocked=true;assert.equal((await f.engine().run({type:'operation',id:second.id})).error.code,'ProviderConflict');assert.equal((await f.repository.read()).payouts.job.settled,false);
});

test('F5 FIN-08 financial identities are keyed, stable across instances and concurrent calls, and fail closed without valid configuration',async()=>{
  const key=randomBytes(32).toString('hex'),scope=JSON.stringify(['payout','job',0]);
  const expected=createHmac('sha256',Buffer.from(key,'hex')).update(scope).digest('hex');
  assert.deepEqual(await Promise.all(Array.from({length:8},()=>financialIdentity(key)(scope))),Array(8).fill(expected));
  assert.notEqual(await financialIdentity(randomBytes(32).toString('hex'))(scope),expected);
  assert.notEqual(await financialIdentity(key)(JSON.stringify(['payout','job',1])),expected);
  for(const value of [undefined,'','a'.repeat(63),'g'.repeat(64),key.toUpperCase()])await assert.rejects(financialIdentity(value)(scope),error=>error.message==='Financial execution configuration unavailable');
});

test('F5 BG-03/05 financial_pending survives the next real runner tick and database reopen without resending the external effect',async t=>{
  const f=await fixture(t);f.control.status='unknown';
  const tick=()=>composeBackground(f.ports,f.db,16,f.executionKey).tick();
  assert.equal((await tick()).status,'completed');
  assert.ok((await tick()).outcomes.some(value=>value.code==='financial_pending'));
  await f.reopen();assert.equal((await tick()).status,'completed');assert.equal(f.control.calls,1);
  f.control.status='success';assert.equal((await tick()).status,'completed');assert.equal((await f.repository.read()).payouts.job.settled,true);assert.equal(f.control.calls,1);
});

test('F5 FIN-04/08 two independent executors prepare the same canonical attempt and claim only one provider dispatch',async t=>{
  const f=await fixture(t),task=financialTasks(await f.repository.read()).find(value=>value.type==='payout');
  assert.ok((await Promise.all([f.engine().run(task),f.engine().run(task)])).some(value=>value.ok));
  let state=await f.repository.read();assert.equal(state.payouts.job.attempts.length,1);const id=state.payouts.job.attempts[0].id;
  await Promise.all([f.engine().run({type:'operation',id}),f.engine().run({type:'operation',id})]);
  state=await f.repository.read();assert.equal(state.payouts.job.settled,true);assert.equal(f.control.calls,1);
  assert.equal(state.events.filter(value=>value.type==='operation:payout_outcome').length,1);
});

test('F5 BG-06 financial retry uses confirmed failure time, bounded backoff and an infrastructure attempt limit',async t=>{
  const f=await fixture(t),retry={maxAttempts:2,backoffSeconds:60};f.control.status='failed';
  const prepare=async()=>f.engine(retry).run(financialTasks(await f.repository.read()).find(value=>value.type==='payout'));
  const resolve=async()=>{const id=(await f.repository.read()).payouts.job.attempts.at(-1).id;return f.engine(retry).run({type:'operation',id});};
  assert.equal((await prepare()).ok,true);assert.equal((await resolve()).ok,true);
  assert.equal((await prepare()).value,'pending');assert.equal(f.control.calls,1);
  f.h.clock.value+=60;assert.equal((await prepare()).ok,true);assert.equal((await resolve()).ok,true);
  f.h.clock.value+=600;assert.equal((await prepare()).error.code,'RouteUnavailable');assert.equal(f.control.calls,2);assert.equal((await f.repository.read()).payouts.job.attempts.length,2);
});

test('F5 FIN-09/10 provider account replacement, changed route policy and durable anomaly block do not authorize a new transfer',async t=>{
  const f=await fixture(t);await f.engine().run(financialTasks(await f.repository.read()).find(value=>value.type==='payout'));
  const id=(await f.repository.read()).payouts.job.attempts[0].id;
  f.control.drop=true;await f.engine().run({type:'operation',id});f.control.providerId='other-account';
  assert.equal((await f.engine().run({type:'operation',id})).error.code,'ProviderConflict');assert.equal(f.control.calls,1);
  f.control.providerId='synthetic-provider-account';f.control.status='failed';assert.equal((await f.engine().run({type:'operation',id})).ok,true);
  const progress=new D1FinancialDispatch(f.db),record=await progress.read(id);assert.equal((await progress.observe(record.value,record.value.reference,true)).ok,true);
  assert.equal((await f.engine().run(financialTasks(await f.repository.read()).find(value=>value.type==='payout'))).error.code,'ProviderConflict');assert.equal(f.control.calls,1);
  const route=await fixture(t);await route.engine().run(financialTasks(await route.repository.read()).find(value=>value.type==='payout'));
  assert.equal((await route.core.execute('admin','remove-route',{type:'publish_policy',policy:{...route.h.config,version:'route-removed',effectiveAt:route.h.clock.now(),masterPayoutRoutes:['wallet']}})).ok,true);
  const attempt=(await route.repository.read()).payouts.job.attempts[0];assert.equal((await route.engine().run({type:'operation',id:attempt.id})).error.code,'RouteUnavailable');assert.equal(route.control.calls,0);
});

test('F5 FIN-10/11 a forged or mismatched provider result blocks reconciliation, never creates a financial success, and remains blocked after reopen',async t=>{
  for(const corruption of ['amount','binding','currency','status','proof']){
    const f=await fixture(t,{incoming:true}),verify=f.payments.verifyOutcome;
    f.payments.verifyOutcome=async proof=>{const result=await verify(proof);if(!result.ok)return result;if(corruption==='proof')return fail('ProviderConflict');
      return ok({...result.value,...(corruption==='amount'?{amount:result.value.amount+1n}:corruption==='currency'?{currency:'USD'}:corruption==='status'?{status:'invented'}:{binding:{...result.value.binding,beneficiaryId:'stranger'}})});};
    assert.equal((await f.engine().run({type:'operation',id:'incoming'})).error.code,'ProviderConflict');assert.equal((await f.repository.read()).jobs.job.state,'reserved');
    f.payments.verifyOutcome=verify;await f.reopen();assert.equal((await f.engine().run({type:'operation',id:'incoming'})).error.code,'ProviderConflict');assert.equal(f.control.calls,1);
  }
});

test('F5 FIN-08 absent provider record after a known reference is a conflict, not permission to dispatch again',async t=>{
  const f=await fixture(t,{incoming:true});f.control.status='unknown';await f.engine().run({type:'operation',id:'incoming'});
  f.payments.reconcile=async()=>ok({state:'absent',reference:null,proof:null,anomaly:null});f.h.clock.value+=100;
  assert.equal((await f.engine().run({type:'operation',id:'incoming'})).error.code,'ProviderConflict');assert.equal(f.control.calls,1);
});

test('F5 FIN-06/10 refunds and compensation execute only accepted Resolution obligations, preserving exact allocation, source binding and independent recipients',async t=>{
  const f=await fixture(t,{settlement:true}),before=await f.repository.read(),tasks=financialTasks(before).filter(value=>value.type==='settlement');assert.equal(tasks.length,2);
  for(const task of tasks)assert.equal((await f.engine().run(task)).ok,true);
  for(const task of financialTasks(await f.repository.read()).filter(value=>value.type==='operation'))assert.equal((await f.engine().run(task)).ok,true);
  const after=await f.repository.read();assert.equal(after.jobs.job.state,'cancelled');assert.deepEqual(after.ledger,before.ledger);assert.deepEqual(after.debt,before.debt);assert.equal(Object.keys(after.payouts).length,0);
  const obligations=Object.values(after.obligations);assert.equal(obligations.find(value=>value.kind==='refund').amount,700n);assert.equal(obligations.find(value=>value.kind==='compensation').amount,150n);
  assert.ok(obligations.every(value=>value.settled&&value.attempts.length===1));assert.equal(f.control.calls,2);
  for(const obligation of obligations){const event=after.events.find(value=>value.type==='payment_status'&&value.subjectId===obligation.attempts[0].id);assert.deepEqual(event.recipients,[obligation.beneficiaryId]);assert.equal(event.recipientRoles[obligation.beneficiaryId],obligation.kind==='refund'?'client':'master');}
  await f.reopen();assert.deepEqual(financialTasks(await f.repository.read()),[]);
});

test('F5 FIN-08 no provider dispatch precedes a confirmed saved attempt/claim; a lost claim acknowledgement is reconciled from durable storage',async t=>{
  const f=await fixture(t),task=financialTasks(await f.repository.read()).find(value=>value.type==='payout');
  f.db.fail=true;assert.equal((await f.engine().run(task)).error.code,'RepositoryUnavailable');assert.equal(f.control.calls,0);f.db.fail=false;
  assert.equal((await f.engine().run(task)).ok,true);const id=(await f.repository.read()).payouts.job.attempts[0].id,batch=f.db.batch.bind(f.db);let lost=false;
  f.db.batch=async statements=>{const result=await batch(statements);if(!lost&&statements.some(statement=>statement.sql.startsWith('INSERT INTO infrastructure_settings')&&statement.values.some(value=>typeof value==='string'&&value.startsWith('financial-dispatch:')))){lost=true;throw new Error('Lost claim acknowledgement');}return result;};
  assert.equal((await f.engine().run({type:'operation',id})).ok,true);assert.equal(lost,true);assert.equal(f.control.calls,1);assert.equal((await f.repository.read()).payouts.job.settled,true);
});

test('F5 independent regression: durable anomaly appears while first dispatch is awaiting reconciliation',async t=>{
  const f=await fixture(t,{incoming:true});
  const original=f.payments.reconcile;
  let entered, resume;
  const waiting=new Promise(r=>entered=r), proceed=new Promise(r=>resume=r);
  let observations=0;
  f.payments.reconcile=async op=>{
    observations++;
    if(observations===1){const absent=await original(op);entered();await proceed;return absent;}
    if(observations===2)return ok({state:'blocked',reference:'anomaly:incoming',proof:null,anomaly:'unexpected_receipt'});
    return original(op);
  };
  const task={type:'operation',id:'incoming'};
  const first=f.engine().run(task);
  await waiting;
  const second=await f.engine().run(task);
  const blocked=await new D1FinancialDispatch(f.db).read('incoming');
  resume();
  const result=await first;

  assert.equal(second.error.code,'ProviderConflict');
  assert.equal(blocked.value.blocked,true);
  assert.equal(result.error.code,'ProviderConflict');
  assert.equal(f.control.calls,0,'A committed anomaly must prevent external dispatch');
});
