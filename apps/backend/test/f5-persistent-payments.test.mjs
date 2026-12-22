import assert from 'node:assert/strict';
import { startStand } from './f5-stand.mjs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BrowserApi } from '../../admin/src/infrastructure/browser-api.ts';
import { persistentPayments } from './f5-persistent-payments.mjs';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';

test('F5 FIN-10 the controlled provider has a durable conditional effect, authenticated observations and stable private keys across independent instances',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-provider-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const [a,b]=await Promise.all([persistentPayments(directory),persistentPayments(directory)]);assert.equal(a.executionKey,b.executionKey);
  const h=harness();await h.reserved();await h.ok('client:client',{type:'initiate_payment',jobId:'job',id:'incoming',route:'card'});
  const operation=(await h.repository.read()).jobs.job.reservation.operations[0];a.control.initialStatus='unknown';b.control.initialStatus='unknown';
  const sent=await Promise.all([a.port.dispatch(operation),b.port.dispatch(operation)]);assert.ok(sent.every(result=>result.ok));assert.equal((await readdir(path.join(directory,'instructions'))).length,1);
  const found=await b.port.reconcile(operation);assert.equal((await a.port.verifyOutcome(found.value.proof)).value.status,'unknown');
  assert.equal((await a.setOutcome(operation.id,'success')).ok,true);const reopened=await persistentPayments(directory),success=await reopened.port.reconcile(operation,found.value.reference);
  assert.equal((await reopened.port.verifyOutcome(success.value.proof)).value.amount,operation.amount);
  assert.equal((await reopened.port.verifyOutcome(success.value.proof+'0')).error.code,'ProviderConflict');
  assert.equal((await reopened.port.dispatch({...operation,amount:operation.amount+1n})).error.code,'ProviderConflict');
  assert.equal((await reopened.setOutcome(operation.id,'failed')).error.code,'ProviderConflict');
  assert.equal((await reopened.setOutcome(operation.id,'success','chargeback')).ok,true);assert.equal((await reopened.port.reconcile(operation)).value.state,'blocked');
  assert.equal((await readdir(path.join(directory,'instructions'))).length,1);
});

test('F5 FIN-08/09 INT-07 shared HTTP stand reconciles a lost provider reply after SIGKILL and automatically pays completed through the same saved commands', {timeout:180000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-financial-http-')),children=[];let origin;
  const began=performance.now(),phase=name=>t.diagnostic(`${name}: ${Math.round(performance.now()-began)} ms`);
  t.after(async()=>{for(const stand of children)await stand.stop('SIGKILL');await rm(directory,{recursive:true,force:true});});
  async function start(port=0){
    const stand=await startStand(directory,{port});children.push(stand);origin=stand.origin;phase('stand ready');return stand;
  }
  async function control(route,input){const response=await fetch(`${origin}/api/v1/test/${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input),signal:AbortSignal.timeout(30000)});const result=await response.json();assert.equal(response.status,200,JSON.stringify(result));assert.equal(result.ok,true);return result.value;}
  async function api(fixture){const session=await control('session',{fixture}),api=new BrowserApi((url,options)=>fetch(`${origin}${url}`,options));api.open(session.token);return api;}
  const first=await start(),client=await api('client'),master=await api('master');
  const send=(api,operationId,command)=>api.command({operationId,command});
  const advance=async(predicate)=>{for(let index=0;index<16;index++){const result=await control('background',{});if(await predicate(result))return;}assert.fail('Financial work did not progress through the bounded shared queue');};
  await send(master,'financial-final',{type:'final_application',jobId:'conversation-job',masterId:'master',confirmed:true,amount:'1000',recipientId:'client'});
  await send(client,'financial-select',{type:'select_master',jobId:'conversation-job',masterId:'master',confirmed:true,amount:'1000'});
  await send(client,'financial-initiate',{type:'initiate_payment',jobId:'conversation-job',id:'incoming-http',route:'card'});
  phase('canonical payment initiated');
  await assert.rejects(send(await api('client'),'forged-outcome',{type:'payment_outcome',jobId:'conversation-job',proof:'success'}),error=>error.code==='Forbidden');
  await control('payments',{action:'configure',initialStatus:'unknown',dropNextReply:true});
  await advance(result=>result.outcomes.some(value=>value.code==='PaymentOutcomeUnknown'));
  phase('provider reply lost');
  assert.equal((await client.query({type:'job',jobId:'conversation-job'})).job.state,'reserved');
  const closed=new Promise(resolve=>first.child.once('close',resolve));first.child.kill('SIGKILL');await closed;
  await start(first.port);await advance(async()=> (await client.query({type:'payment',jobId:'conversation-job'})).view.providerStatus==='unknown');
  phase('unknown reconciled after SIGKILL');
  assert.equal((await client.query({type:'payment',jobId:'conversation-job'})).view.providerStatus,'unknown');
  await assert.rejects(send(client,'cash-unknown',{type:'cash',jobId:'conversation-job'}),error=>error.code==='PaymentOutcomeUnknown');
  await control('payments',{action:'outcome',operationId:'incoming-http',status:'success',anomaly:null});await advance(async()=> (await client.query({type:'job',jobId:'conversation-job'})).job.state==='assigned');
  assert.equal((await client.query({type:'job',jobId:'conversation-job'})).job.state,'assigned');
  phase('confirmed assignment');
  await send(client,'financial-accept',{type:'accept_work',jobId:'conversation-job',accepted:true,explanation:''});await send(master,'financial-complete',{type:'complete',jobId:'conversation-job'});
  const before=await master.query({type:'payout',jobId:'conversation-job'});assert.equal(before.state,'ready');
  await advance(async()=> (await master.query({type:'payout',jobId:'conversation-job'})).settled);
  const paid=await master.query({type:'payout',jobId:'conversation-job'});assert.equal(paid.settled,true);assert.equal(paid.amount,before.amount);
  phase('automatic payout settled');
  for(let index=0;index<3;index++)await control('background',{});
  assert.equal((await readdir(path.join(directory,'payments','instructions'))).length,2);
  const db=new LocalDatabase(path.join(directory,'state.sqlite'),{openExisting:true,f5:true});
  try{const state=await new D1AtomicRepository(db).read();assert.equal(state.payouts['conversation-job'].attempts.length,1);assert.equal(state.jobs['conversation-job'].state,'completed');assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);}finally{db.close();}
  assert.deepEqual(children.map(stand=>stand.errors()).filter(Boolean),[]);phase('durable effects and FK verified');
});
