import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, user } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1Diagnostics } from '../dist/infrastructure/d1/d1-diagnostics.js';
import { Diagnostics } from '../dist/application/diagnostics.js';
import { query } from '../dist/application/queries.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';
import { isApiQueryValue } from '@helpy/contracts';

const input={type:'admin_diagnostics',from:0,to:1000,category:null,outcome:null,identifier:null,cursor:null,limit:5};
const sample={correlationId:'a'.repeat(32),at:100,category:'database',operation:'read',outcome:'unavailable',code:'RepositoryUnavailable',durationMs:7,operationRef:null,eventRef:null,attemptRef:null};
const auditor={userId:'auditor',role:'admin',permissions:['audit']};
const ok=value=>({ok:true,value});
const denied={ok:false,error:{code:'Unauthorized',detail:'Unauthorized'}};
async function fixture(t,extra=0){
  const h=harness();await h.assigned('cash');
  for(let i=0;i<extra;i++)h.repository.state.users[`other-${i}`]=user(`other-${i}`,'client');
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db);assert.equal((await repository.transact('seed-diag','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return ok(null);})).ok,true);
  await repository.read();
  const sink=new D1Diagnostics(db,16);
  for(let i=0;i<12;i++)assert.equal((await sink.write({...sample,at:100+i})).ok,true);
  for(let i=0;i<extra;i++)db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)').run(`synthetic:unrelated:${i}`,pack(i));
  const diagnostics=new Diagnostics(sink,()=>100000,()=>sample.correlationId,async()=> 'b'.repeat(64));
  const ports={...h.ports,diagnostics};
  const auth={authenticate:async()=>ok(auditor)};
  const full={read:()=>repository.read()};
  let stats;const batch=db.batch.bind(db);db.batch=async statements=>{const result=await batch(statements);if(stats){stats.statements+=statements.length;stats.returnedRows+=result.reduce((sum,row)=>sum+row.results.length,0);stats.bytes+=Buffer.byteLength(JSON.stringify(result));stats.queries.push(...statements.map(s=>s.sql));}return result;};
  const read=(r=repository,a=auth,filter=input,p=ports)=>query(r,a,h.clock,'auditor',filter,p);
  const measure=async fn=>{stats={statements:0,returnedRows:0,bytes:0,queries:[]};try{const value=await fn();return {value,...stats};}finally{stats=undefined;}};
  return {db,repository,sink,ports,auth,full,read,measure};
}

test('P01 diagnostics reads admission and bounded diagnostic slots, not the domain state',async t=>{
  const f=await fixture(t,1000);
  const revision=()=>f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  const beforeRevision=revision();
  const {value:expected,...before}=await f.measure(()=>f.read(f.full));
  const {value:actual,...after}=await f.measure(()=>f.read());
  assert.equal(actual.ok,true);assert.ok(isApiQueryValue(actual.value));assert.deepEqual(actual,expected);
  assert.equal(actual.value.entries.length,5);assert.equal(actual.value.nextCursor,8);
  assert.equal(after.statements,2);assert.equal(after.returnedRows,13);assert.ok(after.bytes<before.bytes/10);
  assert.ok(after.queries[0].includes('repository_meta'));assert.match(after.queries[1],/GLOB 'diagnostics:slot:\*'/);
  const plan=f.db.sqlite.prepare('EXPLAIN QUERY PLAN '+after.queries[1]).all();assert.ok(plan.some(row=>/SEARCH infrastructure_settings USING INDEX/.test(row.detail)),JSON.stringify(plan));
  for(const filter of [{...input,cursor:8},{...input,category:'payment'},{...input,identifier:sample.correlationId,limit:50},{...input,from:103,to:108}])assert.deepEqual(await f.read(f.repository,f.auth,filter),await f.read(f.full,f.auth,filter));
  assert.equal(revision(),beforeRevision);
  console.log(JSON.stringify({type:'admin_diagnostics',before:{statements:before.statements,returnedRows:before.returnedRows,bytes:before.bytes},after:{statements:after.statements,returnedRows:after.returnedRows,bytes:after.bytes},indexedSlots:true}));
});

test('P01 diagnostics preserves authority before and after the last asynchronous read',async t=>{
  const f=await fixture(t);let calls=0;
  const noAudit={authenticate:async()=>ok({...auditor,permissions:[]})};
  const blocked=await f.measure(()=>f.read(f.repository,noAudit));assert.equal(blocked.value.error.code,'Unauthorized');assert.equal(blocked.statements,0);
  const revoke={authenticate:async()=>++calls<3?ok(auditor):denied};assert.equal((await f.read(f.repository,revoke)).error.code,'Unauthorized');assert.equal(calls,3);
  calls=0;const changed={authenticate:async()=>ok(++calls<3?auditor:{...auditor,permissions:[]})};assert.equal((await f.read(f.repository,changed)).error.code,'Unauthorized');assert.equal(calls,3);
  calls=0;const switched={authenticate:async()=>ok(++calls===1?auditor:{...auditor,userId:'other'})};assert.equal((await f.read(f.repository,switched)).error.code,'Unauthorized');assert.equal(calls,2);
  const bad={admittedRevision:async()=>-1};assert.equal((await f.read(bad)).ok,false);
});

test('P01 diagnostics refuses staged, retired or unavailable database and malformed technical records',async t=>{
  const f=await fixture(t);
  const set=(key,value)=>f.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload').run(key,pack(value));
  const active={state:'active',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)};
  set('transfer:admission',{...active,state:'staged'});assert.equal((await f.read()).error.code,'RepositoryUnavailable');
  set('transfer:admission',active);assert.equal((await f.read()).ok,true);
  f.db.fail=true;assert.equal((await f.read()).error.code,'RepositoryUnavailable');f.db.fail=false;
  f.db.sqlite.prepare("UPDATE infrastructure_settings SET value_payload='invalid' WHERE setting_key GLOB 'diagnostics:slot:*'").run();assert.equal((await f.read()).error.code,'RepositoryUnavailable');
  set('transfer:retired',{});assert.equal((await f.read()).error.code,'RepositoryUnavailable');
});
