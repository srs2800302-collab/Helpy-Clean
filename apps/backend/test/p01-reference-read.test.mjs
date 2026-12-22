import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, admin, user } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';

const readTypes = [
  ['public_catalog', ''], ['admin_catalog', 'admin'], ['configuration', ''],
  ['configuration', 'client:client'], ['configuration', 'master:master'], ['admin_policy', 'admin'],
];
async function fixture(t, extra = 0) {
  const h = harness({supportRequestPhotoLimit:5});
  await h.completed('card');
  await h.ok('client:client', {type:'locale',locale:'ru'});
  await h.ok('admin', {type:'publish_policy',expectedVersion:h.config.version,policy:{...h.config,version:'future',effectiveAt:101,supportRequestPhotoLimit:3}});
  const draft={...structuredClone(h.fixture),version:2,sequence:1,status:'draft',texts:h.fixture.texts.map(text=>({...text,editions:Object.fromEntries(Object.entries(text.editions).map(([locale,edition])=>[locale,{...edition,approvedBy:null}]))}))};
  await h.ok('admin',{type:'save_catalog',draft,expectedSequence:null});
  if(extra) {
    for(let i=0;i<extra;i++)h.repository.state.users[`p01-${i}`]=user(`p01-${i}`,'client');
    for(let i=0;i<8;i++)await h.published(`p01-job-${i}`);
  }
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  await repository.read(); // Exclude the one-time schema discovery from both measurements.
  const stats={statements:0,returnedRows:0,bytes:0,queries:[]};
  const batch=db.batch.bind(db);
  db.batch=async statements=>{
    const result=await batch(statements);
    stats.statements+=statements.length;
    stats.returnedRows+=result.reduce((sum,item)=>sum+item.results.length,0);
    stats.bytes+=Buffer.byteLength(JSON.stringify(result));
    stats.queries.push(...statements.map(s=>s.sql));
    return result;
  };
  const full={read:()=>repository.read()};
  const read=(type,session,repo=repository,auth=h.ports.auth)=>query(repo,auth,h.clock,session,{type},h.ports);
  const measure=async fn=>{Object.assign(stats,{statements:0,returnedRows:0,bytes:0,queries:[]});const value=await fn();return {value,...stats};};
  return {h,db,repository,full,read,measure};
}

test('P01 scoped reference reads return identical DTOs, with no operational tables read',async t=>{
  const f=await fixture(t,1000);
  for(const [type,session] of readTypes){
    const before=await f.measure(()=>f.read(type,session,f.full));
    const after=await f.measure(()=>f.read(type,session));
    assert.equal(before.value.ok,true,JSON.stringify(before.value,(_,value)=>typeof value==='bigint'?String(value):value));
    assert.deepEqual(after.value,before.value,`${type}/${session}`);
    assert.ok(after.statements<=7,`${type}/${session}`);
    assert.ok(before.returnedRows-after.returnedRows>=1000,`${type}/${session}`);
    assert.ok(after.bytes<before.bytes,`${type}/${session}`);
    assert.ok(after.queries.every(sql=>!/(?:FROM|JOIN) (?:jobs|offers|chat_messages|chat_threads|job_financials|payment_operations|deliveries|retention_records|operation_receipts)\b/i.test(sql)));
    console.log(JSON.stringify({type,session,before:{statements:before.statements,returnedRows:before.returnedRows,bytes:before.bytes},after:{statements:after.statements,returnedRows:after.returnedRows,bytes:after.bytes}}));
  }
  f.h.clock.value=101;
  assert.equal((await f.read('configuration','client:client')).value.supportRequestPhotoLimit,3);
  assert.deepEqual(await f.read('admin_policy','admin'),await f.read('admin_policy','admin',f.full));
});

test('P01 scoped reads keep public catalogue privacy and authenticated access checks',async t=>{
  const f=await fixture(t);
  assert.equal((await f.read('public_catalog','invalid')).ok,true);
  for(const [type,session] of [['admin_catalog','client:client'],['admin_policy','client:client'],['admin_catalog','invalid'],['configuration','invalid'],['configuration','admin']]){
    const expected=await f.read(type,session,f.full);assert.equal(expected.ok,false);
    assert.deepEqual(await f.read(type,session),expected);
  }
  for(const type of ['admin_catalog','admin_policy']){
    let calls=0;
    const auth={async authenticate(){return {ok:true,value:{...admin,permissions:++calls===1?admin.permissions:[]}};}};
    assert.equal((await f.read(type,'admin',f.repository,auth)).error.code,'Unauthorized');assert.equal(calls,2);
  }
  let calls=0;
  const auth={async authenticate(session){return ++calls===1?f.h.ports.auth.authenticate(session):{ok:false,error:{code:'Unauthorized',detail:'revoked'}};}};
  assert.equal((await f.read('configuration','client:client',f.repository,auth)).error.code,'Unauthorized');assert.equal(calls,2);
  f.db.sqlite.prepare("UPDATE users SET client_active=0 WHERE user_id='client'").run();
  assert.equal((await f.read('configuration','client:client')).error.code,'RoleInactive');
});

test('P01 scoped reads retain policy/catalogue/account provenance, not just current rows',async t=>{
  const f=await fixture(t);
  const db=f.db.sqlite;
  // Simulate a corrupted read result without weakening the immutable SQL triggers.
  const batch=f.db.batch;
  f.db.batch=async statements=>{
    const result=await batch(statements);
    for(const item of result)for(const row of item.results)if(row.version==='future'&&row.policy_payload)
      row.policy_payload=pack({...unpack(row.policy_payload),supportRequestPhotoLimit:99});
    return result;
  };
  assert.equal((await f.read('configuration','')).error.code,'InvalidReference');
  assert.equal((await f.read('admin_policy','admin')).error.code,'InvalidReference');
  f.db.batch=batch;
  // The domain account proof must survive filtering to just the active account.
  db.prepare("UPDATE users SET email='forged@example.invalid' WHERE user_id='client'").run();
  assert.equal((await f.read('configuration','client:client')).error.code,'InvalidReference');
  const row=db.prepare("SELECT catalog_key,text_id,editions_payload FROM catalog_texts WHERE catalog_key='test-catalog:1' LIMIT 1").get();
  const editions=unpack(row.editions_payload);editions.ru={...editions.ru,text:'forged'};
  db.prepare('UPDATE catalog_texts SET editions_payload=? WHERE catalog_key=? AND text_id=?').run(pack(editions),row.catalog_key,row.text_id);
  assert.equal((await f.read('public_catalog','')).error.code,'InvalidReference');
  assert.equal((await f.read('admin_catalog','admin')).error.code,'InvalidReference');
});

test('P01 scoped reference reads retain repository restore admission and failure semantics',async t=>{
  const f=await fixture(t);
  const put=(key,value)=>f.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload').run(key,pack(value));
  const active={state:'active',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)};
  put('transfer:admission',{...active,state:'staged'});
  for(const [type,session] of readTypes)assert.equal((await f.read(type,session)).error.code,'RepositoryUnavailable');
  put('transfer:admission',active);
  for(const [type,session] of readTypes)assert.equal((await f.read(type,session)).ok,true);
  put('transfer:retired',{});
  for(const [type,session] of readTypes)assert.equal((await f.read(type,session)).error.code,'RepositoryUnavailable');
  f.db.fail=true;
  assert.equal((await f.read('public_catalog','')).error.code,'RepositoryUnavailable');
});
