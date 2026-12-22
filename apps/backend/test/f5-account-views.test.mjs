import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { handleHttp } from '../dist/transport/http-handler.js';
import { isApiQueryValue } from '@helpy/contracts';

async function fixture(t){
  const h=harness();await h.completed('card','card');await h.completed('cash','cash');
  await h.ok('master:master',{type:'request_repayment',id:'repayment',amount:60n,confirmed:true});
  await h.ok('admin',{type:'support',id:'repayment-support',userId:'master',userRole:'master',basis:'repayment',basisId:'repayment'});
  await h.ok('admin',{type:'agree_repayment',requestId:'repayment',amount:60n,method:'bank_transfer',agreementId:'agreement'});
  await h.ok('admin',{type:'receive_repayment',requestId:'repayment',masterId:'master',amount:60n,receiptId:'receipt',agreementId:'agreement',actuallyReceived:true,evidence:'Synthetic receipt reference'});
  const db=new LocalDatabase(':memory:',{f5:true}),repository=new D1AtomicRepository(db);t.after(()=>db.close());
  assert.equal((await repository.transact('seed-views','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  const auth={...h.ports.auth,async authenticate(token){if(['finance','resolution','support','policy'].includes(token))return {ok:true,value:{userId:`employee-${token}`,role:'admin',permissions:[token]}};return h.ports.auth.authenticate(token);}};
  const ports={...h.ports,repository,auth},core=new DomainCore(ports),app={ports,core,photos:{}};
  async function query(token,input,expected=200){const result=await handleHttp({method:'POST',path:'/api/v1/queries',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:new TextEncoder().encode(JSON.stringify({query:input}))},app);assert.equal(result.status,expected,JSON.stringify(result));if(expected===200){assert.equal(isApiQueryValue(result.body.value),true,JSON.stringify(result.body));return result.body.value;}return result.body;}
  return {h,db,repository,core,ports,query};
}

test('F5 FIN-07 bounded financial history exposes only exact authorized obligations/attempts/receipts and independent finance permission',async t=>{
  const f=await fixture(t),first=await f.query('master:master',{type:'financial_overview',masterId:null,cursor:null,limit:1});
  assert.equal(first.debt.outstandingDebt,'240');assert.equal(first.records.length,1);assert.ok(first.nextCursor);
  const second=await f.query('master:master',{type:'financial_overview',masterId:null,cursor:first.nextCursor,limit:1});assert.equal(second.records.length,1);assert.equal(second.nextCursor,null);
  const records=[...first.records,...second.records];assert.equal(new Set(records.map(value=>value.id)).size,2);
  assert.equal(records.find(value=>value.kind==='repayment').receipt.amount,'60');assert.equal(records.find(value=>value.kind==='payout').amount,'700');
  const staff=await f.query('finance',{type:'financial_overview',masterId:'master',cursor:null,limit:50});assert.deepEqual(staff.debt,first.debt);
  assert.equal((await f.query('finance',{type:'payout',jobId:'card'})).amount,'700');
  for(const token of ['support','resolution','policy'])await f.query(token,{type:'financial_overview',masterId:null,cursor:null,limit:1},403);
  await f.query('resolution',{type:'payout',jobId:'card'},403);
  await f.query('master2:master',{type:'financial_overview',masterId:'master',cursor:null,limit:50},403);
  assert.equal((await f.query('master2:master',{type:'financial_overview',masterId:null,cursor:null,limit:50})).records.length,0);
  assert.equal((await f.query('client:client',{type:'financial_overview',masterId:null,cursor:null,limit:50})).records.length,0);
  for(const limit of [0,51,-1,1.5])await f.query('finance',{type:'financial_overview',masterId:null,cursor:null,limit},limit===1.5?400:422);
  assert.equal(staff.records.find(value=>value.kind==='repayment').receipt.actorId,'admin');assert.equal(records.find(value=>value.kind==='repayment').receipt.actorId,undefined);
  const text=JSON.stringify(staff);for(const field of ['destinationId','proof','signature','PRIVATE EXACT ADDRESS'])assert.ok(!text.includes(field));
});

test('F5 NOT-02/03/04 payout status is emitted only on change and remains in role-bound Inbox without push permission or a new chat',async t=>{
  const f=await fixture(t),initial=await f.repository.read();
  assert.equal((await f.core.execute('admin','payout-start',{type:'start_payout',jobId:'card',attemptId:'payout-attempt'})).ok,true);
  const state=await f.repository.read(),attempt=state.payouts.card.attempts[0];
  f.ports.payments.verifyOutcome=async()=>({ok:true,value:{operationId:attempt.id,binding:attempt.binding,amount:attempt.amount,currency:'THB',status:'success'}});
  for(const id of ['payout-status','payout-status','same-status-new-operation'])assert.equal((await f.core.execute('admin',id,{type:'payout_outcome',jobId:'card',proof:'authenticated-fixture'})).ok,true);
  const inbox=await f.query('master:master',{type:'platform_inbox',cursor:null,limit:50});
  const paid=inbox.events.filter(value=>value.type==='payment_status'&&value.status==='success');assert.equal(paid.length,1);
  // R60 UX-22: the selected participant may see the authorized job context.
  // Keep the entire wire shape exact, including the absence of a chat link.
  assert.deepEqual(paid[0].resource,{kind:'job',id:'card',
    jobLabels:['th','ru','en'].map(locale=>({locale,text:`TEST ONLY ${locale}: entity:washer · TEST ONLY ${locale}: action:install_connect`})),
    chatId:null,counterpartId:'client',counterpartName:'client',counterpartRole:'client'});
  const after=await f.repository.read();assert.equal(after.events.filter(value=>value.type==='payment_status'&&value.subjectId===attempt.id).length,1);assert.deepEqual(after.deliveries,initial.deliveries);assert.deepEqual(after.threads,initial.threads);
  assert.ok(!(await f.query('master2:master',{type:'platform_inbox',cursor:null,limit:50})).events.some(value=>value.id===paid[0].id));
  const settings=await f.query('master:master',{type:'notification_settings'});assert.equal(settings.preference.soundRequested,true);assert.ok(settings.preference.eventTypes.includes('payment_status'));assert.deepEqual(settings.preference.channels,['test-channel']);assert.deepEqual(settings.channels,['test-channel']);
  for(const field of ['facts','proof','original','destinationId','PRIVATE EXACT ADDRESS'])assert.ok(!JSON.stringify(inbox.events).includes(field));
});

test('F5 NOT-03/04 existing Inbox messages are not duplicated as system events; paging and Client/Master preferences remain independent',async t=>{
  const f=await fixture(t);
  await f.core.execute('admin','inbox-write',{type:'inbox',id:'inbox',recipientId:'master',original:'Synthetic original'});
  assert.equal((await f.core.execute('master:master','activate-client',{type:'activate',role:'client'})).ok,true);
  const masterPreference={userId:'master',role:'master',channels:[],eventTypes:['payment_status'],soundRequested:false};
  const clientPreference={userId:'master',role:'client',channels:['test-channel'],eventTypes:['support_opened'],soundRequested:true};
  assert.equal((await f.core.execute('master:master','master-preference',{type:'preferences',preference:masterPreference})).ok,true);
  assert.equal((await f.core.execute('master:client','client-preference',{type:'preferences',preference:clientPreference})).ok,true);
  assert.deepEqual((await f.query('master:master',{type:'notification_settings'})).preference,masterPreference);assert.deepEqual((await f.query('master:client',{type:'notification_settings'})).preference,{...clientPreference,eventTypes:[]});
  assert.deepEqual((await f.repository.read()).preferences['master:client'],clientPreference);
  let cursor=null;const ids=new Set(),messages=[];
  do{const page=await f.query('master:master',{type:'platform_inbox',cursor,limit:1});for(const value of [...page.events,...page.messages]){assert.ok(!ids.has(value.id));ids.add(value.id);}messages.push(...page.messages);cursor=page.nextCursor;}while(cursor);
  assert.equal(messages.filter(value=>value.id==='inbox').length,1);assert.equal((await f.query('master:master',{type:'inbox'})).messages[0].original,'Synthetic original');
  assert.ok(!(await f.query('master:client',{type:'platform_inbox',cursor:null,limit:50})).events.some(value=>value.type==='debt_repayment_received'));
});
