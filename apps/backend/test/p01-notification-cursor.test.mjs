import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, user } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';

async function fixture(t, extra=0){
  const h=harness();
  await h.completed('card');
  await h.ok('client:client',{type:'request_support',id:'request',reason:'Synthetic',photoIds:[],attachmentSetId:null});
  await h.ok('admin',{type:'support',id:'support',userId:'client',userRole:'client',basis:'contact',basisId:'request'});
  for(let i=0;i<extra;i++)h.repository.state.users[`other-${i}`]=user(`other-${i}`,'client');
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db);
  const save=async id=>assert.equal((await repository.transact(id,'fixture',id,'return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  await save('seed');await repository.read();
  const stats={statements:0,returnedRows:0,bytes:0,queries:[]},batch=db.batch.bind(db);
  db.batch=async statements=>{const result=await batch(statements);stats.statements+=statements.length;stats.returnedRows+=result.reduce((sum,row)=>sum+row.results.length,0);stats.bytes+=Buffer.byteLength(JSON.stringify(result));stats.queries.push(...statements.map(s=>s.sql));return result;};
  const full={read:()=>repository.read()};
  const read=(after,repo=repository,auth=h.ports.auth,session='admin')=>query(repo,auth,h.clock,session,{type:'notification_updates',after},h.ports);
  const measure=async fn=>{Object.assign(stats,{statements:0,returnedRows:0,bytes:0,queries:[]});const value=await fn();return {value,...stats};};
  return {h,db,repository,full,read,measure,save};
}

test('P01 empty notification windows use only admitted metadata and indexed event tail',async t=>{
  const f=await fixture(t,1000);
  const revision=()=>f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  const initial=revision(),tail=String(f.h.repository.state.events.length);
  for(const cursor of [null,tail,'invalid-cursor',String(Number(tail)+500),'000'+tail]){
    const before=await f.measure(()=>f.read(cursor,f.full));
    const after=await f.measure(()=>f.read(cursor));
    assert.deepEqual(before.value,{ok:true,value:{type:'notification_updates',after:tail,events:[]}});
    assert.deepEqual(after.value,before.value);
    assert.equal(after.statements,2);assert.equal(after.returnedRows,2);
    assert.ok(after.bytes<before.bytes/100);
    assert.equal(after.queries[1],'SELECT event_sequence FROM domain_events ORDER BY event_sequence DESC LIMIT 1');
    if(cursor===tail)console.log(JSON.stringify({type:'notification_updates',after:tail,before:{statements:before.statements,returnedRows:before.returnedRows,bytes:before.bytes},afterMetrics:{statements:after.statements,returnedRows:after.returnedRows,bytes:after.bytes}}));
  }
  assert.equal(revision(),initial);
  const plan=f.db.sqlite.prepare('EXPLAIN QUERY PLAN SELECT event_sequence FROM domain_events ORDER BY event_sequence DESC LIMIT 1').all();
  assert.ok(plan.some(row=>/COVERING INDEX/.test(row.detail)),JSON.stringify(plan));
});

test('P01 nonempty windows preserve recipient, mute, and cursor semantics; no message lost at idle boundary',async t=>{
  const f=await fixture(t);
  const baseline=(await f.read(null)).value.after;
  const send=async id=>{const result=await f.h.ok('client:client',{type:'message',id,chatId:'support',original:'Synthetic',photoIds:[],sender:'user'});return result;};
  await send('first');await f.save('first');
  const first=await f.read(baseline);assert.equal(first.ok,true);
  assert.deepEqual(first,await f.read(baseline,f.full));
  assert.ok(first.value.events.some(event=>event.chatId==='support'));
  assert.equal((await f.read(first.value.after)).value.events.length,0);
  const set=(eventTypes,soundRequested)=>f.h.ok('admin',{type:'preferences',preference:{userId:'admin',role:'admin',channels:[],eventTypes,soundRequested}});
  await set(['chat_message'],false);await send('muted');await set(['chat_message'],true);await f.save('muted');
  const muted=await f.read(first.value.after);
  assert.deepEqual(muted,await f.read(first.value.after,f.full));
  assert.ok(muted.value.events.some(event=>event.priority==='silent'&&event.chatId==='support'));
  // Simulate a commit after the cursor snapshot but before the final access check.
  let added=false;
  const port={read:()=>f.repository.read(),async readEventCursor(){const cursor=await f.repository.readEventCursor();await send('late');await f.save('late');added=true;return cursor;}};
  const idle=await f.read(muted.value.after,port);
  assert.equal(added,true);assert.equal(idle.value.after,muted.value.after);assert.deepEqual(idle.value.events,[]);
  const late=await f.read(idle.value.after);
  assert.deepEqual(late,await f.read(idle.value.after,f.full));
  assert.ok(late.value.events.some(event=>event.chatId==='support'));
});

test('P01 idle cursor does not bypass authentication, role or repository admission',async t=>{
  const f=await fixture(t),tail=String(f.h.repository.state.events.length);
  let calls=0;
  const revoked={async authenticate(token){return ++calls===1?f.h.ports.auth.authenticate(token):{ok:false,error:{code:'Unauthorized',detail:'revoked'}};}};
  assert.equal((await f.read(tail,f.repository,revoked)).error.code,'Unauthorized');assert.equal(calls,2);
  calls=0;
  const switched={async authenticate(token){const result=await f.h.ports.auth.authenticate(token);return ++calls===1?result:{ok:true,value:{...result.value,userId:'employee'}};}};
  assert.equal((await f.read(tail,f.repository,switched)).error.code,'Unauthorized');assert.equal(calls,2);
  assert.equal((await f.read(tail,f.repository,f.h.ports.auth,'client:client')).error.code,'Unauthorized');
  assert.equal((await f.read(tail,f.repository,f.h.ports.auth,'invalid')).error.code,'Unauthorized');
  assert.equal((await f.read(tail,{readEventCursor:async()=>-1})).ok,false);
  const put=(key,value)=>f.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload').run(key,pack(value));
  const active={state:'active',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)};
  put('transfer:admission',{...active,state:'staged'});assert.equal((await f.read(tail)).error.code,'RepositoryUnavailable');
  put('transfer:admission',active);assert.equal((await f.read(tail)).ok,true);
  put('transfer:retired',{});assert.equal((await f.read(tail)).error.code,'RepositoryUnavailable');
  f.db.fail=true;assert.equal((await f.read(null)).error.code,'RepositoryUnavailable');
});

test('P01 event tail supports an empty repository without reading aggregates',async t=>{
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db),h=harness();
  assert.equal(await repository.readEventCursor(),0);
  assert.deepEqual(await query(repository,h.ports.auth,h.clock,'admin',{type:'notification_updates',after:null},h.ports),{ok:true,value:{type:'notification_updates',after:'0',events:[]}});
});
