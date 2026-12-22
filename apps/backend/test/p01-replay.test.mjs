import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';

async function fixture(t){
  const h=harness();await h.completed('card');
  await h.ok('client:client',{type:'request_support',id:'request-one',reason:'Synthetic request',photoIds:[],attachmentSetId:null});
  await h.ok('admin',{type:'support',id:'support-one',userId:'client',userRole:'client',basis:'contact',basisId:'request-one'});
  await h.ok('admin',{type:'message',chatId:'support-one',id:'support-message',original:'Synthetic support reply',photoIds:[],sender:'helpy'});
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db);
  const source=h.repository.state.events.find(event=>event.type==='chat_message'&&event.recipients.includes('client'));
  h.repository.state.deliveries['delivery-test']={id:'delivery-test',eventId:source.id,recipientId:'client',recipientRole:'client',channel:'test-channel',attempt:1,status:'requested'};
  assert.equal((await repository.transact('seed-replay','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  const core=new DomainCore({...h.ports,repository});
  const stats={statements:0,returnedRows:0,bytes:0,queries:[]},batch=db.batch.bind(db);
  db.batch=async statements=>{const result=await batch(statements);stats.statements+=statements.length;stats.returnedRows+=result.reduce((sum,row)=>sum+row.results.length,0);stats.bytes+=Buffer.byteLength(JSON.stringify(result));stats.queries.push(...statements.map(s=>s.sql));return result;};
  const measure=async fn=>{Object.assign(stats,{statements:0,returnedRows:0,bytes:0,queries:[]});const value=await fn();return {value,...stats};};
  return {h,db,repository,core,measure};
}

test('P01 confirmed read replay retains canonical access checks until bounded replay is qualified',async t=>{
  const f=await fixture(t),command={type:'mark_chat_read',chatId:'support-one',messageIds:['support-message']};
  const original=await f.core.execute('client:client','read-replay-op',command);assert.equal(original.ok,true);
  const replay=await f.measure(()=>f.core.replayCommand('client:client','read-replay-op',command));
  assert.equal(replay.value.ok,true);assert.deepEqual(replay.value,original);
  assert.ok(replay.queries.some(sql=>/SELECT \* FROM domain_events\b/.test(sql)));
  console.log(JSON.stringify({type:'replay',command:'mark_chat_read',status:'UNOPTIMIZED_PROVENANCE_REQUIRED',statements:replay.statements,returnedRows:replay.returnedRows,bytes:replay.bytes}));
  const absent=await f.measure(()=>f.core.replayCommand('client:client','absent-op',command));
  assert.equal(absent.value,null);assert.equal(absent.statements,1);
});

test('P01 delivery claim reads the exact row and source proof and keeps the one-send guarantee',async t=>{
  const f=await fixture(t),delivery=Object.values(f.h.repository.state.deliveries).find(value=>value.status==='requested');
  assert.ok(delivery);
  const claimed=await f.measure(()=>f.repository.claimDelivery(delivery.id));
  assert.equal(claimed.value.ok,true);assert.equal(claimed.value.value,true);
  assert.ok(claimed.statements<=8,`statements ${claimed.statements}`);
  assert.ok(claimed.returnedRows<=4,`rows ${claimed.returnedRows}`);
  assert.equal(f.db.sqlite.prepare('SELECT status FROM deliveries WHERE delivery_id=?').get(delivery.id).status,'pending');
  assert.deepEqual(await f.repository.claimDelivery(delivery.id),{ok:true,value:false});
  console.log(JSON.stringify({type:'claimDelivery',statements:claimed.statements,returnedRows:claimed.returnedRows,bytes:claimed.bytes}));
});


test('P01 delivery claim rejects a substituted FCM channel without immutable binding',async t=>{
  const f=await fixture(t);
  f.db.sqlite.prepare("UPDATE deliveries SET channel='fcm' WHERE delivery_id='delivery-test'").run();
  await assert.rejects(()=>f.repository.read(),{code:'RepositoryUnavailable'});
  const result=await f.repository.claimDelivery('delivery-test');
  assert.equal(result.ok,false);assert.equal(result.error.code,'RepositoryUnavailable');
  assert.equal(f.db.sqlite.prepare("SELECT status FROM deliveries WHERE delivery_id='delivery-test'").get().status,'requested');
});
test('P01 delivery claim has one winner and lost acknowledgement cannot send twice',async t=>{
  const f=await fixture(t);
  const results=await Promise.all([f.repository.claimDelivery('delivery-test'),f.repository.claimDelivery('delivery-test')]);
  assert.equal(results.filter(r=>r.ok&&r.value===true).length,1);
  assert.equal(results.filter(r=>r.ok&&r.value===false).length,1);
  // Use a distinct fixture operation and restore only a synthetic row here.
  const event=f.db.sqlite.prepare("SELECT event_id FROM deliveries WHERE delivery_id='delivery-test'").get().event_id;
  f.db.sqlite.prepare("INSERT INTO deliveries(delivery_id,event_id,recipient_id,recipient_role,channel,attempt,status) VALUES(?,?,?,?,?,1,'requested')").run('delivery-lost',event,'client','client','lost-channel');
  f.db.loseAck=true;
  const lost=await f.repository.claimDelivery('delivery-lost');
  assert.equal(lost.ok,false);assert.equal(lost.error.code,'RepositoryOutcomeUnknown');
  assert.deepEqual(await f.repository.claimDelivery('delivery-lost'),{ok:true,value:false});
});
