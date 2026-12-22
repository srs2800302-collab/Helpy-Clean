import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { catalog } from './f2-fixtures.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { isApiQueryValue } from '@helpy/contracts';
import { materializeAddressedEvents, materializeEventScope } from '../dist/infrastructure/d1/d1-projection.js';
import { addressedLifecycleResource } from '../dist/application/addressed-lifecycle.js';

async function fixture(t){
  const h=harness();await h.completed('card');
  await h.ok('client:client',{type:'request_support',id:'request-one',reason:'Synthetic request',photoIds:[],attachmentSetId:null});
  await h.ok('admin',{type:'support',id:'support-one',userId:'client',userRole:'client',basis:'contact',basisId:'request-one'});
  await h.ok('admin',{type:'message',chatId:'support-one',id:'support-message',original:'Synthetic support reply',photoIds:[],sender:'helpy'});
  await h.ok('client:client',{type:'preferences',preference:{userId:'client',role:'client',channels:[],eventTypes:[],soundRequested:false}});
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db);
  const seeded=await repository.transact('seed-addressed-updates','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};});
  assert.equal(seeded.ok,true);
  const stats={statements:0,returnedRows:0,bytes:0,queries:[]},batch=db.batch.bind(db);
  db.batch=async statements=>{const result=await batch(statements);stats.statements+=statements.length;stats.returnedRows+=result.reduce((sum,row)=>sum+row.results.length,0);stats.bytes+=Buffer.byteLength(JSON.stringify(result));stats.queries.push(...statements.map(s=>s.sql));return result;};
  const read=(session,input,repo=repository)=>query(repo,h.ports.auth,h.clock,session,input,h.ports);
  const measure=async fn=>{Object.assign(stats,{statements:0,returnedRows:0,bytes:0,queries:[]});const value=await fn();return {value,...stats,queries:[...stats.queries]};};
  const sync=async id=>{const next=await repository.transact(id,'fixture','sync','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};});assert.equal(next.ok,true);};
  return {h,db,repository,read,measure,sync};
}

test('P01 addressed updates expose only addressed change signals regardless of notification preferences',async t=>{
  const f=await fixture(t);
  const cursor=await f.repository.readEventCursor();
  const empty=await f.measure(()=>f.read('client:client',{type:'addressed_updates',after:String(cursor)}));
  assert.equal(empty.value.ok,true);
  assert.deepEqual(empty.value.value,{type:'addressed_updates',after:String(cursor),events:[]});
  assert.equal(empty.statements,5,'mobile empty window includes account provenance');
  const adminEmpty=await f.measure(()=>f.read('admin',{type:'addressed_updates',after:String(cursor)}));
  assert.equal(adminEmpty.statements,2,'admin empty window needs only metadata and indexed events');
  assert.deepEqual(adminEmpty.value.value.events,[]);
  assert.ok(empty.queries.every(sql=>!/(?:FROM|JOIN) (?:jobs|offers|payment_operations|job_financials|ledger_entries|financial_obligations|catalog_revisions|operation_receipts|deliveries|retention_records|chat_threads|chat_messages)\b/i.test(sql)));

  await f.h.ok('admin',{type:'message',chatId:'support-one',id:'support-new',original:'Synthetic addressed update',photoIds:[],sender:'helpy'});
  await f.sync('sync-addressed-one');
  const full=await f.read('client:client',{type:'addressed_updates',after:String(cursor)},{read:()=>f.repository.read()});
  const client=await f.measure(()=>f.read('client:client',{type:'addressed_updates',after:String(cursor)}));
  assert.equal(client.value.ok,true);
  assert.deepEqual(client.value,full);
  assert.deepEqual(client.value.value.events.map(event=>event.id.endsWith('support-new')), [true]);
  assert.deepEqual(client.value.value.events[0].resource,{kind:'support',id:'support-one'});
  assert.equal(client.statements,5,'mobile event window and account proof use one batch');
  assert.ok(client.queries.every(sql=>!/(?:FROM|JOIN) (?:jobs|offers|payment_operations|job_financials|ledger_entries|financial_obligations|catalog_revisions|operation_receipts|deliveries|retention_records|chat_messages)\b/i.test(sql)));
  console.log(JSON.stringify({type:'addressed_updates',session:'client:client',empty:{statements:empty.statements,returnedRows:empty.returnedRows,bytes:empty.bytes},nonempty:{statements:client.statements,returnedRows:client.returnedRows,bytes:client.bytes}}));

  const repeated=await f.read('client:client',{type:'addressed_updates',after:client.value.value.after});
  assert.deepEqual(repeated.value.events,[]);

  await f.h.ok('client:client',{type:'message',chatId:'support-one',id:'support-answer',original:'Synthetic client update',photoIds:[],sender:'user'});
  await f.sync('sync-addressed-two');
  const admin=await f.read('admin',{type:'addressed_updates',after:String(cursor)});
  assert.equal(admin.ok,true);
  assert.ok(admin.value.events.some(event=>event.id.endsWith('support-answer')&&event.resource?.kind==='support'&&event.resource.id==='support-one'));
  const master=await f.read('master:master',{type:'addressed_updates',after:String(cursor)});
  assert.equal(master.ok,true);
  assert.ok(!master.value.events.some(event=>event.resource?.kind==='support'));
});


test('P01 addressed updates preserve account admission for empty and nonempty windows',async t=>{
  const f=await fixture(t);await f.h.ok('client:client',{type:'locale',locale:'ru'});await f.sync('sync-account-proof');
  const cursor=await f.repository.readEventCursor();
  const before=String(cursor-1),empty=String(cursor);
  for(const after of [null,before,empty])assert.equal((await f.read('client:client',{type:'addressed_updates',after})).ok,true);
  f.db.sqlite.prepare("UPDATE users SET client_active=0 WHERE user_id='client'").run();
  for(const after of [null,before,empty])assert.equal((await f.read('client:client',{type:'addressed_updates',after})).error.code,'RoleInactive');
  f.db.sqlite.prepare("UPDATE users SET client_active=1,email='forged@example.invalid' WHERE user_id='client'").run();
  for(const after of [null,before,empty])assert.equal((await f.read('client:client',{type:'addressed_updates',after})).error.code,'InvalidReference');
});

test('P01 addressed updates include support opening independently of notification visibility',async t=>{
  const f=await fixture(t);
  await f.h.ok('master:master',{type:'preferences',preference:{userId:'master',role:'master',channels:[],eventTypes:[],soundRequested:false}});
  await f.h.ok('master:master',{type:'request_support',id:'master-request',reason:'Synthetic master request',photoIds:[],attachmentSetId:null});await f.sync('sync-master-request');
  const cursor=await f.repository.readEventCursor();
  await f.h.ok('admin',{type:'support',id:'master-support',userId:'master',userRole:'master',basis:'contact',basisId:'master-request'});await f.sync('sync-master-support');
  const value=await f.read('master:master',{type:'addressed_updates',after:String(cursor)});
  assert.equal(value.ok,true);assert.ok(value.value.events.some(event=>event.type==='support_opened'&&event.resource?.id==='master-support'));
  const stranger=await f.read('client:client',{type:'addressed_updates',after:String(cursor)});assert.equal(stranger.ok,true);assert.deepEqual(stranger.value.events,[]);
});

test('P01 addressed updates recheck the session after the window read',async t=>{
  const f=await fixture(t),cursor=await f.repository.readEventCursor();
  for(const session of ['client:client','master:master','admin']){
    let calls=0;const auth={async authenticate(token){return ++calls===1?f.h.ports.auth.authenticate(token):{ok:false,error:{code:'Unauthorized',detail:'revoked'}};}};
    const value=await query(f.repository,auth,f.h.clock,session,{type:'addressed_updates',after:String(cursor)},f.h.ports);
    assert.equal(value.error.code,'Unauthorized');assert.equal(calls,2);
  }
});

test('P01 addressed updates advance across an empty recipient window without dropping later events',async t=>{
  const f=await fixture(t),cursor=await f.repository.readEventCursor();
  const other=f.h.repository.state.events.find(event=>event.type==='contact_requested');assert.ok(other);
  for(let i=0;i<500;i++)f.h.repository.state.events.push({...structuredClone(other),id:`unrelated-${i}`,operationId:`unrelated-op-${i}`,recipients:['admin'],recipientRoles:{admin:'admin'}});
  await f.sync('sync-unrelated-window');
  await f.h.ok('admin',{type:'message',chatId:'support-one',id:'after-window',original:'Synthetic later message',photoIds:[],sender:'helpy'});await f.sync('sync-after-window');
  const first=await f.read('client:client',{type:'addressed_updates',after:String(cursor)});
  assert.equal(first.ok,true);assert.equal(first.value.after,String(cursor+500));assert.deepEqual(first.value.events,[]);
  const next=await f.read('client:client',{type:'addressed_updates',after:first.value.after});
  assert.equal(next.ok,true);assert.ok(next.value.events.some(event=>event.id.endsWith('after-window')));
  const last=await f.read('client:client',{type:'addressed_updates',after:next.value.after});assert.deepEqual(last.value.events,[]);
});


test('P01 both directions of job chat updates conform to the actual wire contract',async t=>{
  const f=await fixture(t);await f.h.published('wire-job');await f.h.offer('wire-job');
  await f.h.ok('master:master',{type:'preferences',preference:{userId:'master',role:'master',channels:[],eventTypes:[],soundRequested:false}});
  await f.sync('seed-wire-job');const cursor=String(await f.repository.readEventCursor());
  await f.h.message('client:client','Synthetic client message','wire-job','master',{id:'wire-client'});
  await f.h.message('master:master','Synthetic master message','wire-job','master',{id:'wire-master'});await f.sync('sync-wire-job');
  for(const [session,id] of [['client:client','wire-master'],['master:master','wire-client']]){
    const input={type:'addressed_updates',after:cursor};const value=await f.read(session,input);
    assert.equal(value.ok,true);assert.deepEqual(value,await f.read(session,input,{read:()=>f.repository.read()}));
    assert.equal(isApiQueryValue(value.value),true,'real query result must decode on the client');
    assert.ok(value.value.events.some(event=>event.id.endsWith(id)&&event.resource?.kind==='chat'&&event.resource.id==='chat:wire-job:master'));
  }
  assert.deepEqual((await f.read('stranger:client',{type:'addressed_updates',after:cursor})).value.events,[]);
});

test('P01 support lifecycle signals cover admin close, opening by another administrator and withdrawal without creating notifications',async t=>{
  const f=await fixture(t);const cursor=String(await f.repository.readEventCursor());
  await f.h.ok('admin',{type:'close_support',chatId:'support-one'});
  await f.h.ok('master:master',{type:'request_support',id:'withdraw-one',reason:'Synthetic',photoIds:[],attachmentSetId:null});
  await f.h.ok('master:master',{type:'withdraw_support_request',requestId:'withdraw-one'});
  await f.h.ok('master:master',{type:'request_support',id:'open-two',reason:'Synthetic',photoIds:[],attachmentSetId:null});
  await f.h.ok('admin',{type:'support',id:'support-two',userId:'master',userRole:'master',basis:'contact',basisId:'open-two'});
  await f.h.ok('admin',{type:'message',chatId:'support-two',id:'admin-support-two',original:'Synthetic reply',photoIds:[],sender:'helpy'});
  await f.h.ok('master:master',{type:'message',chatId:'support-two',id:'master-support-two',original:'Synthetic reply',photoIds:[],sender:'user'});
  await f.sync('sync-support-lifecycle');
  const input={type:'addressed_updates',after:cursor};
  const get=async session=>{const value=await f.read(session,input);assert.equal(value.ok,true);assert.deepEqual(value,await f.read(session,input,{read:()=>f.repository.read()}));assert.equal(isApiQueryValue(value.value),true);return value.value.events;};
  const contains=(events,type,id)=>events.some(event=>event.type===type&&event.resource?.id===id);
  const client=await get('client:client'),master=await get('master:master'),admin=await get('admin'),stranger=await get('stranger:client');
  assert.ok(contains(client,'operation:close_support','support-one'));assert.ok(!contains(master,'operation:close_support','support-one'));
  assert.ok(contains(master,'operation:withdraw_support_request','withdraw-one'));assert.ok(contains(master,'operation:request_support','open-two'));assert.ok(contains(master,'support_opened','support-two'));
  assert.ok(contains(admin,'operation:close_support','support-one'));assert.ok(contains(admin,'operation:withdraw_support_request','withdraw-one'));assert.ok(contains(admin,'operation:support','support-two'));
  assert.ok(contains(admin,'operation:message','support-two'));assert.ok(contains(master,'operation:message','support-two'));assert.ok(contains(master,'chat_message','support-two'));assert.ok(contains(admin,'chat_message','support-two'));
  assert.deepEqual(stranger,[]);
  const base=f.h.ports.auth;
  for(const [userId,permissions] of [['other-admin',['support']],['auditor',['audit']]]){
    const auth={...base,async authenticate(){return {ok:true,value:{userId,role:'admin',permissions}};}};
    const value=await query(f.repository,auth,f.h.clock,'fixture',input,f.h.ports);assert.equal(value.ok,true);
    assert.equal(contains(value.value.events,'operation:support','support-two'),permissions.includes('support'));
    assert.equal(contains(value.value.events,'operation:message','support-two'),permissions.includes('support'));
    if(!permissions.includes('support'))assert.deepEqual(value.value.events,[]);
  }
  const sound=await f.read('admin',{type:'notification_updates',after:cursor});assert.equal(sound.ok,true);
  assert.ok(!sound.value.events.some(event=>event.id.includes('operation:')),'operation signals must not become audible notifications');
  const state=await f.repository.read();assert.deepEqual(state.deliveries,f.h.repository.state.deliveries);
  assert.ok(!state.events.some(event=>event.type==='support_closed'&&event.subjectId==='support-one'),'unchanged existing notification policy');
});


test('P01 multi-device signals include own job messages and role-scoped immutable read receipts',async t=>{
  const f=await fixture(t);
  await f.h.published('multi-job');await f.h.offer('multi-job');
  await f.h.ok('master:master',{type:'preferences',preference:{userId:'master',role:'master',channels:[],eventTypes:[],soundRequested:false}});
  await f.h.ok('admin',{type:'inbox',id:'multi-notice',recipientId:'master',original:'Synthetic notice'});
  f.h.repository.state.users.client.masterActive=true;
  await f.sync('seed-multi-device');const cursor=String(await f.repository.readEventCursor());
  const chatId='chat:multi-job:master';
  await f.h.message('client:client','Synthetic own message','multi-job','master',{id:'multi-client'});
  await f.h.message('master:master','Synthetic other message','multi-job','master',{id:'multi-master'});
  await f.h.ok('client:client',{type:'mark_chat_read',chatId,messageIds:['multi-master']},'client-read-job');
  await f.h.ok('master:master',{type:'mark_chat_read',chatId,messageIds:['multi-client']},'master-read-job');
  await f.h.ok('client:client',{type:'mark_chat_read',chatId:'support-one',messageIds:['support-message']},'client-read-support');
  await f.h.ok('client:client',{type:'message',chatId:'support-one',id:'multi-support',original:'Synthetic support',photoIds:[],sender:'user'});
  await f.h.ok('admin',{type:'mark_chat_read',chatId:'support-one',messageIds:['multi-support']},'admin-read-support');
  await f.h.ok('master:master',{type:'mark_inbox_read',eventIds:[],inboxIds:['multi-notice']},'master-read-inbox');
  await f.sync('sync-multi-device');
  const input={type:'addressed_updates',after:cursor};
  const get=async session=>{const value=await f.measure(()=>f.read(session,input));assert.equal(value.value.ok,true);assert.equal(isApiQueryValue(value.value.value),true);assert.deepEqual(value.value,await f.read(session,input,{read:()=>f.repository.read()}));assert.equal(value.statements,session==='admin'?2:5);return value.value.value.events;};
  const client=await get('client:client'),master=await get('master:master'),admin=await get('admin'),stranger=await get('stranger:client'),otherRole=await get('client:master');
  const has=(events,type,id)=>events.some(e=>e.type===type&&e.resource?.id===id);
  const receipts=events=>events.filter(e=>e.type==='operation:mark_chat_read'||e.type==='operation:mark_inbox_read');
  for(const events of [client,master])assert.ok(has(events,'operation:message',chatId));
  assert.ok(has(client,'operation:mark_chat_read',chatId));assert.ok(has(client,'operation:mark_chat_read','support-one'));
  assert.ok(has(master,'operation:mark_chat_read',chatId));assert.ok(has(master,'operation:mark_inbox_read','master'));
  assert.ok(has(admin,'operation:mark_chat_read','support-one'));
  assert.equal(receipts(client).length,2);assert.equal(receipts(master).length,2);assert.equal(receipts(admin).length,1);
  assert.deepEqual(stranger,[]);assert.deepEqual(receipts(otherRole),[]);assert.ok(!has(otherRole,'operation:message',chatId));
  const supportStaff={async authenticate(){return {ok:true,value:{userId:'new-staff',role:'admin',permissions:['support']}};}};
  const staff=await query(f.repository,supportStaff,f.h.clock,'new-session',input,f.h.ports);
  assert.equal(staff.ok,true);assert.ok(has(staff.value.events,'chat_message','support-one'));assert.deepEqual(receipts(staff.value.events),[]);
  const sound=await f.read('admin',{type:'notification_updates',after:cursor});assert.equal(sound.ok,true);assert.ok(!sound.value.events.some(e=>e.id.includes('operation:mark_')));
  const state=await f.repository.read();assert.deepEqual(state.events,f.h.repository.state.events);assert.deepEqual(state.deliveries,f.h.repository.state.deliveries);
  console.log(JSON.stringify({type:'addressed_multidevice',signals:{client:client.length,master:master.length,admin:admin.length,otherRole:otherRole.length},receipts:{client:receipts(client).length,master:receipts(master).length,admin:receipts(admin).length}}));
});

// Addressed invalidation is not an audible notification or financial effect.
// Exercise actual committed operation facts through the existing domain core.
test('P01 order and financial lifecycle signals reach only the permitted roles',async t=>{
  const f=await fixture(t);const cursor=String(await f.repository.readEventCursor());
  await f.h.ok('admin',{type:'start_payout',jobId:'job',attemptId:'sync-payout'});
  const attempt=f.h.repository.state.payouts.job.attempts.at(-1);
  f.h.outcomes.set('sync-payout-proof',{operationId:attempt.id,amount:attempt.amount,currency:'THB',status:'success'});
  await f.h.ok('admin',{type:'payout_outcome',jobId:'job',proof:'sync-payout-proof'});
  await f.h.completed('cash','sync-cash');
  await f.h.assigned('card','sync-card');
  await f.h.ok('master:master',{type:'cancel',jobId:'sync-card',id:'sync-cancel',reason:'false_call',explanation:'Synthetic circumstances',evidence:['master-evidence'],confirmed:true,classification:'false_call',remainingWork:''});
  await f.h.ok('admin',{type:'decide_resolution',caseId:'case:sync-cancel',decision:{id:'sync-decision',type:'false_call',reason:'Synthetic verified circumstances',evidence:['master-evidence'],facts:{arrived:true,partialWork:false,voluntaryRefusalProven:false,acceptanceReviewed:true,historyReviewed:true}}});
  const obligations=Object.values(f.h.repository.state.obligations).filter(value=>value.jobId==='sync-card');
  assert.ok(obligations.some(value=>value.kind==='refund'));
  assert.ok(obligations.some(value=>value.kind==='compensation'));
  for(const obligation of obligations){
    const id=`sync-${obligation.kind}`;
    await f.h.ok('admin',{type:'start_settlement',obligationId:obligation.id,attemptId:id});
    f.h.outcomes.set(id,{operationId:id,amount:obligation.amount,currency:'THB',status:'success'});
    await f.h.ok('admin',{type:'settlement_outcome',obligationId:obligation.id,proof:id});
  }
  await f.h.ok('master:master',{type:'request_repayment',id:'sync-repay',amount:10n,confirmed:true});
  await f.h.ok('admin',{type:'support',id:'sync-repay-chat',userId:'master',userRole:'master',basis:'repayment',basisId:'sync-repay'});
  await f.h.ok('admin',{type:'agree_repayment',requestId:'sync-repay',amount:10n,method:'cash',agreementId:'sync-agree'});
  await f.h.ok('admin',{type:'receive_repayment',requestId:'sync-repay',masterId:'master',amount:10n,receiptId:'sync-receipt',agreementId:'sync-agree',actuallyReceived:true,evidence:''});
  await f.h.ok('master:master',{type:'request_repayment',id:'sync-repay-closed',amount:10n,confirmed:true});
  await f.h.ok('admin',{type:'close_repayment',requestId:'sync-repay-closed',reason:'Synthetic closure'});
  await f.sync('sync-financial-lifecycle');
  const input={type:'addressed_updates',after:cursor};
  const get=async session=>{const value=await f.measure(()=>f.read(session,input));assert.equal(value.value.ok,true);assert.equal(isApiQueryValue(value.value.value),true);assert.deepEqual(value.value,await f.read(session,input,{read:()=>f.repository.read()}));assert.equal(value.statements,session==='admin'?2:5);return value.value.value.events;};
  const client=await get('client:client'),master=await get('master:master'),admin=await get('admin'),stranger=await get('stranger:client'),otherMaster=await get('master2:master');
  const has=(events,type,id)=>events.some(e=>e.type===`operation:${type}`&&e.resource?.id===id);
  for(const type of ['new_job','publish_job']){assert.ok(has(client,type,'sync-cash'));assert.ok(!has(master,type,'sync-cash'));}
  for(const type of ['initial_offer','final_application','select_master','cash','accept_work','complete'])for(const events of [client,master])assert.ok(has(events,type,'sync-cash'),type);
  for(const type of ['initiate_payment','payment_outcome','cancel','decide_resolution'])for(const events of [client,master])assert.ok(has(events,type,'sync-card'),type);
  for(const type of ['start_payout','payout_outcome']){assert.ok(has(master,type,'job'));assert.ok(has(admin,type,'job'));assert.ok(!has(client,type,'job'));}
  for(const type of ['start_settlement','settlement_outcome']){
    const operations=f.h.repository.state.events.filter(e=>e.type===`operation:${type}`&&e.context.kind==='job'&&e.context.jobId==='sync-card');
    for(const operation of operations){const binding=operation.proof.kind==='instruction'?operation.proof.operation.binding:operation.proof.outcome.binding;
      assert.equal(client.some(e=>e.id===operation.id),binding.kind==='refund');assert.equal(master.some(e=>e.id===operation.id),binding.kind==='compensation');assert.ok(admin.some(e=>e.id===operation.id));}
  }
  for(const type of ['request_repayment','agree_repayment','receive_repayment']){assert.ok(has(master,type,'sync-repay'));assert.ok(has(admin,type,'sync-repay'));assert.ok(!has(client,type,'sync-repay'));}
  assert.ok(has(master,'support','sync-repay'),'support opening links the existing repayment card');
  assert.ok(master.some(e=>e.type==='support_opened'&&e.resource?.kind==='support'&&e.resource.id==='sync-repay-chat'));
  assert.ok(has(master,'receipt_number','sync-repay'),'receipt numbering is a separate committed fact');
  for(const events of [client,otherMaster,admin])assert.ok(!has(events,'receipt_number','sync-repay'));
  assert.ok(has(master,'close_repayment','sync-repay-closed'));assert.ok(has(admin,'close_repayment','sync-repay-closed'));assert.ok(!has(client,'close_repayment','sync-repay-closed'));
  assert.deepEqual(stranger,[]);assert.ok(!otherMaster.some(e=>e.type.startsWith('operation:')&&['sync-cash','sync-card','sync-repay','job'].includes(e.resource?.id)));
  for(const [permissions,finance,support] of [[['finance'],true,false],[['support'],false,true],[['audit'],false,false]]){
    const auth={async authenticate(){return {ok:true,value:{userId:'new-staff',role:'admin',permissions}};}};
    const value=await query(f.repository,auth,f.h.clock,'new-session',input,f.h.ports);assert.equal(value.ok,true);
    assert.equal(has(value.value.events,'start_payout','job'),finance);
    assert.equal(value.value.events.some(e=>e.type==='operation:complete'&&e.resource===null),finance);
    assert.equal(has(value.value.events,'receive_repayment','sync-repay'),finance||support);
  }
  const sound=await f.read('admin',{type:'notification_updates',after:cursor});assert.equal(sound.ok,true);assert.ok(!sound.value.events.some(e=>e.id.includes('operation:')));
  const state=await f.repository.read();assert.deepEqual(state.events,f.h.repository.state.events);assert.deepEqual(state.deliveries,f.h.repository.state.deliveries);assert.deepEqual(state.ledger,f.h.repository.state.ledger);
  // An event-only window must decode a receipt fact without weakening the
  // full aggregate loader. Malformed physical rows and receipt addresses fail.
  const row=f.db.sqlite.prepare("SELECT * FROM domain_events WHERE type='operation:receive_repayment'").get();
  const receiptEvent=state.events.find(event=>event.id===row.event_id);
  assert.deepEqual(materializeAddressedEvents([row]),[receiptEvent]);
  assert.throws(()=>materializeEventScope({domain_events:[row]}));
  assert.throws(()=>materializeAddressedEvents([row,{...row}]));
  assert.throws(()=>materializeAddressedEvents([{...row,proof_payload:'malformed'}]));
  const forged=structuredClone(receiptEvent);forged.proof.receipt.masterId='master2';
  assert.equal(addressedLifecycleResource(forged,{role:'master',userId:'master',permissions:[]}),undefined);
  assert.equal(addressedLifecycleResource(forged,{role:'master',userId:'master2',permissions:[]}),undefined);
  console.log(JSON.stringify({type:'addressed_financial',signals:{client:client.length,master:master.length,admin:admin.length,otherMaster:otherMaster.length}}));
});

test('P01 own preferences, linked orders and hidden history invalidate only the entitled session',async t=>{
  const f=await fixture(t);
  await f.h.published('linked-primary','kitchen','assemble');await f.h.published('linked-secondary','bi-oven');
  f.h.repository.state.users.client.masterActive=true;
  await f.sync('seed-personal-lifecycle');const after=String(await f.repository.readEventCursor());
  await f.h.ok('client:client',{type:'preferences',preference:{userId:'client',role:'client',channels:[],eventTypes:[],soundRequested:false}});
  await f.h.ok('master:master',{type:'preferences',preference:{userId:'master',role:'master',channels:[],eventTypes:[],soundRequested:false}});
  await f.h.ok('admin',{type:'preferences',preference:{userId:'admin',role:'admin',channels:[],eventTypes:[],soundRequested:false}});
  await f.h.ok('client:client',{type:'link_jobs',jobId:'linked-primary',linkedJobId:'linked-secondary'});
  await f.h.ok('client:client',{type:'hide_history',jobId:'job'});
  await f.sync('sync-personal-lifecycle');
  const input={type:'addressed_updates',after};
  const revision=f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  for(const [session,userId,role] of [['client:client','client','client'],['master:master','master','master'],['admin','admin','admin'],['stranger:client','stranger','client']]){
    const result=await f.measure(()=>f.read(session,input));assert.equal(result.value.ok,true);assert.equal(isApiQueryValue(result.value.value),true);
    assert.deepEqual(result.value,await f.read(session,input,{read:()=>f.repository.read()}));assert.equal(result.statements,role==='admin'?2:5);
    const events=result.value.value.events;
    const resources=type=>events.filter(e=>e.type===`operation:${type}`).map(e=>e.resource);
    assert.deepEqual({preferences:resources('preferences'),links:resources('link_jobs'),history:resources('hide_history')},
      {preferences:userId==='stranger'?[]:[{kind:'account',id:userId}],links:session==='client:client'?[null]:[],history:session==='client:client'?[{kind:'job',id:'job'}]:[]},session);
    console.log(JSON.stringify({type:'addressed_personal_lifecycle',session,statements:result.statements,returnedRows:result.returnedRows}));
  }
  const otherRole=await f.read('client:master',input);assert.equal(otherRole.ok,true);assert.deepEqual(otherRole.value.events,[]);
  const staffAuth={async authenticate(){return {ok:true,value:{userId:'other-admin',role:'admin',permissions:['support','finance']}};}};
  const staff=await query(f.repository,staffAuth,f.h.clock,'other-session',input,f.h.ports);assert.equal(staff.ok,true);assert.deepEqual(staff.value.events,[]);
  assert.equal(f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision,revision);
  const cursor=String(await f.repository.readEventCursor());
  await f.h.ok('master:master',{type:'hide_history',jobId:'job'});await f.sync('sync-master-hidden');
  const own=await f.read('master:master',{type:'addressed_updates',after:cursor});
  assert.deepEqual(own.value.events.map(e=>[e.type,e.resource]),[['operation:hide_history',{kind:'job',id:'job'}]]);
  assert.deepEqual((await f.read('client:client',{type:'addressed_updates',after:cursor})).value.events,[]);
  const committed=f.h.repository.state.events;
  const link=committed.findLast(e=>e.type==='operation:link_jobs');
  const hidden=committed.findLast(e=>e.type==='operation:hide_history');
  const preference=committed.findLast(e=>e.type==='operation:preferences'&&e.actorId==='client');
  const actor={role:'client',userId:'client',permissions:[]};
  assert.equal(addressedLifecycleResource({...link,proof:{...link.proof,jobId:'forged'}},actor),undefined);
  assert.equal(addressedLifecycleResource({...preference,proof:{...preference.proof,preference:{...preference.proof.preference,role:'master'}}},actor),undefined);
  assert.equal(addressedLifecycleResource({...hidden,actorId:'client',actorRole:'client',facts:{jobId:'forged'}},actor),undefined);
  assert.equal(addressedLifecycleResource(preference,{...actor,role:'master'}),undefined);
  assert.equal(f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision,revision+1,'only the explicit sync mutates the repository');
  const sound=await f.read('admin',{type:'notification_updates',after});assert.equal(sound.ok,true);assert.ok(!sound.value.events.some(e=>e.id.includes('operation:')));
  const state=await f.repository.read();assert.deepEqual(state.events,f.h.repository.state.events);assert.deepEqual(state.deliveries,f.h.repository.state.deliveries);
});


test('P01 account and configuration signals preserve public/private boundaries and current authority',async t=>{
  const f=await fixture(t);
  await f.sync('seed-config-roles');
  const after=String(await f.repository.readEventCursor());
  await f.h.ok('client:client',{type:'locale',locale:'ru'});
  await f.h.ok('client:client',{type:'profile',displayName:'Synthetic client profile',photoId:'client-portrait',specialization:{categoryIds:['appliance'],entityIds:[]}});
  f.h.claims.set('configuration-bind',{id:'configuration-bind',purpose:'bind',identity:{method:'phone',subject:'+660000000000'},email:null,phone:'+660000000000',ownerId:'client',expiresAt:1000});
  await f.h.ok('client:client',{type:'bind_contact',proof:'configuration-bind'});
  await f.h.ok('client:client',{type:'activate',role:'master'});
  const draft=catalog({approved:false,version:2}),key='test-catalog:2';
  await f.h.ok('admin',{type:'save_catalog',draft,expectedSequence:null});
  await f.h.ok('admin',{type:'approve_text',key,textId:'category:air',locale:'ru',sequence:1,revision:1});
  await f.h.ok('admin',{type:'approve_content_set',key,sequence:2,confirmed:true,revisions:draft.texts.map(text=>({textId:text.id,revision:text.revision}))});
  await f.h.ok('admin',{type:'publish_catalog',key,sequence:3});
  await f.h.ok('admin',{type:'translation_correction',oldCatalogKey:'test-catalog:1',newCatalogKey:key,textId:'category:air',sameMeaningConfirmed:true});
  await f.h.ok('admin',{type:'publish_policy',expectedVersion:f.h.config.version,policy:{...f.h.config,version:'addressed-future',effectiveAt:101,supportRequestPhotoLimit:3}});
  const principals={
    root:{userId:'root',role:'admin',administrativeLevel:'superadmin',permissions:[]},
    auditor:{userId:'auditor',role:'admin',permissions:['audit']},
    editor:{userId:'editor',role:'admin',permissions:['catalog']},
    policy:{userId:'policy',role:'admin',permissions:['policy','system_settings']},
    policyOnly:{userId:'policyOnly',role:'admin',permissions:['policy']},
    delegated:{userId:'delegated',role:'admin',permissions:[],delegatedPermissions:['policy']},
  };
  const auth={...f.h.ports.auth,async authenticate(token){return Object.hasOwn(principals,token)?{ok:true,value:principals[token]}:f.h.ports.auth.authenticate(token);}};
  const core=new DomainCore({...f.h.ports,auth});
  const old=f.h.ports.repaymentMethods.find(method=>method.method==='cash');
  assert.equal((await core.execute('root','config-method',{type:'configure_repayment_method',configuration:{...old,revision:'addressed-cash',instruction:'SYNTHETIC TEST'},expectedRevision:old.revision})).ok,true);
  await f.sync('sync-configuration-signals');
  const revision=f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  const input={type:'addressed_updates',after};
  for(const [session,expected] of [
    ['client:client',['locale','profile','bind_contact','activate','publish_catalog','translation_correction','publish_policy']],['client:master',['locale','profile','bind_contact','activate','publish_catalog','translation_correction','publish_policy']],
    ['stranger:client',['publish_catalog','translation_correction','publish_policy']],['master:master',['publish_catalog','translation_correction','publish_policy']],
    ['admin',['save_catalog','approve_text','approve_content_set','publish_catalog','translation_correction','publish_policy']],['editor',['save_catalog','approve_text','approve_content_set','publish_catalog','translation_correction']],
    ['policy',['publish_policy']],['policyOnly',[]],['root',['configure_repayment_method']],['delegated',['configure_repayment_method']],['auditor',[]],
  ]){
    const read=repo=>query(repo,auth,f.h.clock,session,input,f.h.ports);
    const result=await f.measure(()=>read(f.repository));
    assert.equal(result.value.ok,true);assert.equal(isApiQueryValue(result.value.value),true);
    assert.deepEqual(result.value,await read({read:()=>f.repository.read()}));
    assert.equal(result.statements,session.includes(':')?5:2);
    assert.deepEqual(result.value.value.events.map(e=>e.type),expected.map(type=>`operation:${type}`),session);
    assert.deepEqual(result.value.value.events.map(e=>e.resource),expected.map(type=>['locale','profile','bind_contact','activate'].includes(type)?{kind:'account',id:'client'}:null),session);
    console.log(JSON.stringify({type:'addressed_configuration',session,statements:result.statements,returnedRows:result.returnedRows}));
  }
  let calls=0;
  const revoked={async authenticate(){return {ok:true,value:{userId:'editor',role:'admin',permissions:++calls===1?['catalog']:[]}};}};
  const revokedResult=await query(f.repository,revoked,f.h.clock,'editor',input,f.h.ports);
  assert.equal(revokedResult.ok,true);assert.deepEqual(revokedResult.value.events,[]);assert.equal(calls,2);
  const before=await f.read('client:client',{type:'configuration'});assert.equal(before.value.version,f.h.config.version);
  f.h.clock.value=101;
  const effective=await f.read('client:client',{type:'configuration'});assert.equal(effective.value.version,'addressed-future');
  assert.equal(f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision,revision);
  const sound=await f.read('admin',{type:'notification_updates',after});assert.equal(sound.ok,true);assert.ok(!sound.value.events.some(e=>e.id.includes('operation:')));
  const actor={role:'client',userId:'client',permissions:[]};
  const records=f.h.repository.state.events;
  const locale=records.findLast(e=>e.type==='operation:locale');
  const published=records.findLast(e=>e.type==='operation:publish_catalog');
  const policy=records.findLast(e=>e.type==='operation:publish_policy');
  assert.equal(addressedLifecycleResource({...locale,context:{kind:'account',userId:'stranger'}},actor),undefined);
  assert.equal(addressedLifecycleResource({...locale,proof:{...locale.proof,user:{...locale.proof.user,id:'stranger'}}},actor),undefined);
  assert.equal(addressedLifecycleResource({...published,proof:{...published.proof,status:'draft'}},actor),undefined);
  assert.equal(addressedLifecycleResource({...policy,actorRole:'client'},actor),undefined);
});

test('P01 generation-qualified cursor detects logical replacement at equal sequence; legacy clients remain unchanged',async t=>{
  const {pack}=await import('../dist/infrastructure/d1/d1-codec.js');
  const f=await fixture(t),tail=await f.repository.readEventCursor();
  const set=(targetId,state='active')=>f.db.sqlite.prepare("INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES('transfer:admission',?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload").run(pack({state,snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId}));
  const revision=()=>f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  const initialRevision=revision(),input=after=>({type:'addressed_updates',after});
  for(const session of ['admin','client:client','master:master']){
    const first=await f.read(session,input('g1'));
    assert.deepEqual(first,{ok:true,value:{type:'addressed_updates',after:`g1.initial.${tail}`,events:[]}});
    assert.equal(isApiQueryValue(first.value),true);
  }
  const prior=await f.measure(()=>f.read('admin',input(String(tail))));
  const versioned=await f.measure(()=>f.read('admin',input(`g1.initial.${tail}`)));
  assert.equal(versioned.statements,prior.statements);assert.equal(versioned.returnedRows,prior.returnedRows);
  assert.deepEqual(versioned.queries,prior.queries);
  set('c'.repeat(32));
  for(const session of ['admin','client:client','master:master']){
    const result=await f.read(session,input(`g1.initial.${tail}`));
    assert.deepEqual(result,{ok:true,value:{type:'addressed_updates',after:`g1.${'c'.repeat(32)}.${tail}`,events:[]}});
    assert.deepEqual(await f.read(session,input(String(tail))),{ok:true,value:{type:'addressed_updates',after:String(tail),events:[]}});
  }
  // Stale cursor below the new tail must return the actual new tail, not an
  // intermediate old-generation window (nor the events within that window).
  assert.deepEqual(await f.read('admin',input('g1.initial.0')),{ok:true,value:{type:'addressed_updates',after:`g1.${'c'.repeat(32)}.${tail}`,events:[]}});
  set('d'.repeat(32));
  assert.equal((await f.read('admin',input(`g1.${'c'.repeat(32)}.${tail}`))).value.after,`g1.${'d'.repeat(32)}.${tail}`);
  assert.equal(revision(),initialRevision);
  set('d'.repeat(32),'staged');assert.equal((await f.read('admin',input('g1'))).error.code,'RepositoryUnavailable');
  set('d'.repeat(32));
  const revoked={async authenticate(){return {ok:false,error:{code:'Unauthorized',detail:'revoked'}};}};
  assert.equal((await query(f.repository,revoked,f.h.clock,'admin',input('g1'),f.h.ports)).error.code,'Unauthorized');
  f.db.sqlite.prepare("INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES('transfer:retired',?,1)").run(pack({}));
  assert.equal((await f.read('admin',input('g1'))).error.code,'RepositoryUnavailable');
  console.log(JSON.stringify({profile:'generation-cursor',legacyStatements:prior.statements,qualifiedStatements:versioned.statements,legacyRows:prior.returnedRows,qualifiedRows:versioned.returnedRows,remoteD1Certified:false}));
});

test('P01 generation-qualified windows preserve addressed event delivery and old repository fallback',async t=>{
  const f=await fixture(t),cursor=await f.repository.readEventCursor();
  await f.h.ok('admin',{type:'message',chatId:'support-one',id:'generation-message',original:'Synthetic',photoIds:[],sender:'helpy'});await f.sync('generation-message');
  const legacy=await f.read('client:client',{type:'addressed_updates',after:String(cursor)});
  const qualified=await f.read('client:client',{type:'addressed_updates',after:`g1.initial.${cursor}`});
  assert.deepEqual(qualified,{ok:true,value:{...legacy.value,after:`g1.initial.${legacy.value.after}`}});
  assert.ok(qualified.value.events.some(event=>event.id.endsWith('generation-message')));
  const fallback=await f.read('client:client',{type:'addressed_updates',after:qualified.value.after},{read:()=>f.repository.read()});
  assert.deepEqual(fallback,{ok:true,value:{type:'addressed_updates',after:legacy.value.after,events:[]}});
});

test('P01 replacement reboots at the actual tail beyond a 500-event window, then resumes new events',async t=>{
  const {pack}=await import('../dist/infrastructure/d1/d1-codec.js');
  const f=await fixture(t),old=await f.repository.readEventCursor();
  const source=f.h.repository.state.events.find(event=>event.type==='contact_requested');assert.ok(source);
  for(let i=0;i<510;i++)f.h.repository.state.events.push({...structuredClone(source),id:`restore-${i}`,operationId:`restore-op-${i}`,recipients:['admin'],recipientRoles:{admin:'admin'}});
  await f.sync('replacement-window');
  const tail=await f.repository.readEventCursor();assert.ok(tail>old+500);
  const target='c'.repeat(32);
  f.db.sqlite.prepare("INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES('transfer:admission',?,1)").run(pack({state:'active',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:target}));
  const restored=await f.read('admin',{type:'addressed_updates',after:`g1.initial.${old}`});
  assert.deepEqual(restored,{ok:true,value:{type:'addressed_updates',after:`g1.${target}.${tail}`,events:[]}});
  await f.h.ok('client:client',{type:'message',chatId:'support-one',id:'post-restore',original:'Synthetic',photoIds:[],sender:'user'});await f.sync('post-restore');
  const next=await f.read('admin',{type:'addressed_updates',after:restored.value.after});
  assert.equal(next.ok,true);assert.ok(next.value.events.some(event=>event.id.endsWith('post-restore')));
});

test('P01 R5 individual threshold invalidates entitled financial views, not other roles',async t=>{
  const f=await fixture(t);f.h.repository.state.users.master.clientActive=true;await f.sync('threshold-dual-role');
  const cursor=await f.repository.readEventCursor(),input={type:'addressed_updates',after:`g1.initial.${cursor}`};
  await f.h.ok('admin',{type:'threshold',masterId:'master',amount:1500n},'r5-threshold-set');
  await f.h.ok('admin',{type:'threshold',masterId:'master',amount:null},'r5-threshold-remove');
  await f.sync('r5-threshold-sync');
  const revision=f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  const cases=[['master:master',[{kind:'account',id:'master'},{kind:'account',id:'master'}]],['master:client',[]],['master2:master',[]],['client:client',[]],['stranger:client',[]],['admin',[null,null]]];
  for(const [session,expected] of cases){
    const result=await f.measure(()=>f.read(session,input));assert.equal(result.value.ok,true,session);
    const full=await f.read(session,{...input,after:String(cursor)},{read:()=>f.repository.read()});assert.equal(full.ok,true,session);
    assert.deepEqual(result.value.value.events,full.value.events,session);
    assert.deepEqual(result.value.value.events.filter(e=>e.type==='operation:threshold').map(e=>e.resource),expected,session);
    assert.equal(result.statements,session==='admin'?2:5);
  }
  for(const [permissions,expected] of [[['finance'],[null,null]],[['policy'],[]],[['support'],[]],[['audit'],[]]]){
    const auth={async authenticate(){return {ok:true,value:{userId:'other-admin',role:'admin',permissions}};}};
    const result=await query(f.repository,auth,f.h.clock,'staff',input,f.h.ports);assert.equal(result.ok,true);
    assert.deepEqual(result.value.events.filter(e=>e.type==='operation:threshold').map(e=>e.resource),expected);
  }
  const actor={role:'master',userId:'master',permissions:[]};
  const source=f.h.repository.state.events.find(e=>e.type==='operation:threshold'&&e.operationId==='r5-threshold-set');
  assert.ok(source);assert.deepEqual(addressedLifecycleResource(source,actor),{kind:'account',id:'master'});
  for(const forged of [{...source,actorRole:'client'},{...source,context:{kind:'account',userId:'master'}},{...source,proof:{...source.proof,masterId:'master2'}},{...source,proof:{...source.proof,amount:-1n}},{...source,proof:{...source.proof,amount:'1500'}}])assert.equal(addressedLifecycleResource(forged,actor),undefined);
  assert.equal(f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision,revision);
  const sound=await f.read('admin',{type:'notification_updates',after:String(cursor)});assert.equal(sound.ok,true);assert.ok(!sound.value.events.some(e=>e.id.includes('r5-threshold')));
});

test('P01 R5 direct inbox invalidation follows account ownership across its active roles',async t=>{
  const f=await fixture(t);f.h.repository.state.users.client.masterActive=true;await f.sync('inbox-dual-role');
  const cursor=await f.repository.readEventCursor(),input={type:'addressed_updates',after:`g1.initial.${cursor}`};
  await f.h.ok('admin',{type:'inbox',id:'r5-dual-inbox',recipientId:'client',original:'Synthetic account inbox message'},'r5-inbox-send');
  await f.sync('r5-inbox-sync');
  const revision=f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  for(const [session,expected] of [['client:client',true],['client:master',true],['master:master',false],['stranger:client',false],['admin',false]]){
    const result=await f.measure(()=>f.read(session,input));assert.equal(result.value.ok,true,session);
    const full=await f.read(session,{...input,after:String(cursor)},{read:()=>f.repository.read()});assert.equal(full.ok,true,session);
    assert.deepEqual(result.value.value.events,full.value.events,session);
    const events=result.value.value.events.filter(e=>e.type==='inbox_message');
    assert.equal(events.length,expected?1:0,session);
    if(expected){
      assert.equal(events[0].resource,null);assert.ok(events[0].id.endsWith('r5-dual-inbox'));
      const inbox=await f.read(session,{type:'platform_inbox',cursor:null,limit:20});assert.equal(inbox.ok,true,session);assert.ok(inbox.value.messages.some(m=>m.id==='r5-dual-inbox'),session);
    }
    assert.equal(result.statements,session==='admin'?2:5);
  }
  assert.equal(f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision,revision);
});
