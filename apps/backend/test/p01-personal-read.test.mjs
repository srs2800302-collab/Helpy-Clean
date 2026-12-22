import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, user } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';

const queries=[['session','client:client'],['session','master:master'],['notification_settings','client:client'],['notification_settings','master:master'],['notification_settings','admin']];
async function fixture(t, extra=0){
  const h=harness();await h.completed('card');
  await h.ok('client:client',{type:'locale',locale:'ru'});
  await h.ok('master:master',{type:'preferences',preference:{userId:'master',role:'master',eventTypes:['payment_status'],channels:[],soundRequested:false}});
  await h.ok('client:client',{type:'preferences',preference:{userId:'client',role:'client',eventTypes:['chat_message'],channels:['test-channel'],soundRequested:true}});
  for(let i=0;i<extra;i++)h.repository.state.users[`other-${i}`]=user(`other-${i}`,'client');
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-personal','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  await repository.read();
  const stats={statements:0,returnedRows:0,bytes:0,queries:[]},batch=db.batch.bind(db);
  db.batch=async statements=>{const result=await batch(statements);stats.statements+=statements.length;stats.returnedRows+=result.reduce((sum,row)=>sum+row.results.length,0);stats.bytes+=Buffer.byteLength(JSON.stringify(result));stats.queries.push(...statements.map(s=>s.sql));return result;};
  const full={read:()=>repository.read()};
  const read=(type,session,repo=repository,auth=h.ports.auth,ports=h.ports)=>query(repo,auth,h.clock,session,{type},ports);
  const measure=async fn=>{Object.assign(stats,{statements:0,returnedRows:0,bytes:0,queries:[]});const value=await fn();return {value,...stats};};
  return {h,db,repository,full,read,measure};
}

test('P01 scoped personal reads preserve responses and exclude unrelated operational data',async t=>{
  const f=await fixture(t,1000);
  const revision=()=>f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  const initial=revision();
  for(const [type,session] of queries){
    const before=await f.measure(()=>f.read(type,session,f.full));
    const after=await f.measure(()=>f.read(type,session));
    assert.equal(before.value.ok,true);assert.deepEqual(after.value,before.value,`${type}/${session}`);
    assert.equal(after.statements,type==='session'?5:10);
    assert.ok(after.returnedRows<before.returnedRows/10);
    assert.ok(after.bytes<before.bytes/10);
    assert.ok(after.queries.every(sql=>!/(?:FROM|JOIN) (?:jobs|offers|chat_messages|chat_threads|job_financials|payment_operations|deliveries|retention_records|operation_receipts|catalog_items|catalog_revisions)\b/i.test(sql)));
    console.log(JSON.stringify({type,session,before:{statements:before.statements,returnedRows:before.returnedRows,bytes:before.bytes},after:{statements:after.statements,returnedRows:after.returnedRows,bytes:after.bytes}}));
  }
  assert.equal(revision(),initial);
  assert.deepEqual(await f.read('session','admin'),await f.read('session','admin',f.full));
  assert.equal((await f.read('notification_settings','master:master')).value.preference.soundRequested,false);
});

test('P01 personal reads retain post-read authorization and preflight checks',async t=>{
  const f=await fixture(t);
  for(const [type,session] of queries){
    let calls=0;
    const auth={async authenticate(token){return ++calls===1?f.h.ports.auth.authenticate(token):{ok:false,error:{code:'Unauthorized',detail:'revoked'}};}};
    assert.equal((await f.read(type,session,f.repository,auth)).error.code,'Unauthorized');assert.equal(calls,2);
    assert.equal((await f.read(type,'invalid')).error.code,'Unauthorized');
  }
  let calls=0;
  const auth={async authenticate(token){return ++calls<3?f.h.ports.auth.authenticate(token):{ok:false,error:{code:'Unauthorized',detail:'revoked'}};}};
  assert.equal((await f.read('notification_settings','client:client',f.repository,auth)).error.code,'Unauthorized');assert.equal(calls,3);
  f.db.sqlite.prepare("UPDATE users SET client_active=0 WHERE user_id='client'").run();
  let external=0;
  const ports={...f.h.ports,notifications:{...f.h.ports.notifications,async capability(){external++;throw new Error('must not call');}}};
  assert.equal((await f.read('session','client:client')).error.code,'RoleInactive');
  assert.equal((await f.read('notification_settings','client:client',f.repository,f.h.ports.auth,ports)).error.code,'RoleInactive');assert.equal(external,0);
});

test('P01 preferences reload latest values after asynchronous capability and preserve role isolation',async t=>{
  const f=await fixture(t);
  const old=await f.read('notification_settings','client:client');assert.equal(old.value.preference.soundRequested,true);
  let invoked=false;
  const ports={...f.h.ports,notifications:{...f.h.ports.notifications,async capability(channel){
    if(!invoked){invoked=true;await f.h.ok('client:client',{type:'preferences',preference:{userId:'client',role:'client',eventTypes:[],channels:[],soundRequested:false}});
      assert.equal((await f.repository.transact('change-preference','fixture','change','return',s=>{Object.assign(s,f.h.repository.state);return {ok:true,value:null};})).ok,true);}
    return f.h.ports.notifications.capability(channel);
  }}};
  const actual=await f.read('notification_settings','client:client',f.repository,f.h.ports.auth,ports);
  assert.equal(actual.ok,true);assert.equal(invoked,true);assert.equal(actual.value.preference.soundRequested,false);assert.deepEqual(actual.value.preference.eventTypes,[]);
  assert.deepEqual(await f.read('notification_settings','master:master'),await f.read('notification_settings','master:master',f.full));
});

test('P01 personal reads preserve relevant provenance and transfer admission',async t=>{
  const f=await fixture(t);
  f.db.sqlite.prepare("UPDATE notification_preferences SET sound_requested=0 WHERE user_id='client' AND role='client'").run();
  assert.equal((await f.read('notification_settings','client:client')).error.code,'InvalidReference');
  assert.equal((await f.read('notification_settings','master:master')).ok,true);
  f.db.sqlite.prepare("UPDATE users SET email='forged@example.invalid' WHERE user_id='client'").run();
  assert.equal((await f.read('session','client:client')).error.code,'InvalidReference');
  const put=(key,value)=>f.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload').run(key,pack(value));
  const active={state:'active',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)};
  put('transfer:admission',{...active,state:'staged'});
  for(const [type,session] of queries)assert.equal((await f.read(type,session)).error.code,'RepositoryUnavailable');
  put('transfer:admission',active);
  assert.equal((await f.read('session','master:master')).ok,true);assert.equal((await f.read('notification_settings','admin')).ok,true);
  put('transfer:retired',{});
  for(const [type,session] of queries)assert.equal((await f.read(type,session)).error.code,'RepositoryUnavailable');
});
