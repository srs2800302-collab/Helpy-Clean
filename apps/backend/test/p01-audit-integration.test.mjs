import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { auditFixture, auditFilter, auditActors, auditor } from './p01-audit-read-fixture.mjs';

const success=value=>({ok:true,value});
const request={type:'admin_audit',...auditFilter,to:200,limit:10};
async function setup(t){
  const h=await auditFixture(),raw=new LocalDatabase(':memory:',{f5:true});t.after(()=>raw.close());
  const entries=[];
  const db={prepare:sql=>raw.prepare(sql),async batch(statements){const result=await raw.batch(statements);entries.push(...statements.map(x=>x.sql));return result;}};
  const repository=new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-audit-integration','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return success(null);})).ok,true);
  await repository.read();entries.length=0;
  return {h,raw,repository,entries};
}
test('P01 A1 admin_audit uses one scoped read; fallback, role filters and output are equivalent',async t=>{
  const {h,repository,entries}=await setup(t);
  for(const actor of auditActors){
    const auth={authenticate:async()=>success(actor)};
    const baseline=await query({read:()=>repository.read()},auth,h.clock,'token',request,h.ports);
    entries.length=0;
    const scoped=await query(repository,auth,h.clock,'token',request,h.ports);
    assert.equal(scoped.ok,true);assert.deepEqual(scoped,baseline);assert.equal(entries.length,8);
    assert.ok(entries.every(sql=>sql.startsWith('SELECT')));
  }
});
test('P01 A1 rechecks identity, role and permissions after read; denial never emits a stale audit',async t=>{
  const {h,repository,entries}=await setup(t);
  for(const next of [{...auditor,permissions:[]},{...auditor,userId:'other'},{...auditor,role:'client'}]){
    let calls=0;const auth={authenticate:async()=>success(++calls===1?auditor:next)};
    entries.length=0;const denied=await query(repository,auth,h.clock,'token',request,h.ports);
    assert.equal(denied.ok,false);assert.equal(denied.error.code,'Unauthorized');assert.equal(calls,2);assert.equal(entries.length,8);
  }
  let calls=0;const limited={...auditor,permissions:['audit']};
  const late=await query(repository,{authenticate:async()=>success(++calls===1?auditor:limited)},h.clock,'token',request,h.ports);
  const baseline=await query({read:()=>repository.read()},{authenticate:async()=>success(limited)},h.clock,'token',request,h.ports);
  assert.deepEqual(late,baseline);assert.equal(late.ok,true);
  entries.length=0;
  const denied=await query(repository,{authenticate:async()=>success({...auditor,permissions:[]})},h.clock,'token',request,h.ports);
  assert.equal(denied.error.code,'Unauthorized');assert.equal(entries.length,0);
});
test('P01 A1 repository failure is not an empty or stale audit',async t=>{
  const {h,repository,raw}=await setup(t);raw.fail=true;
  const result=await query(repository,{authenticate:async()=>success(auditor)},h.clock,'token',request,h.ports);
  assert.equal(result.ok,false);assert.equal(result.error.code,'RepositoryUnavailable');
});
