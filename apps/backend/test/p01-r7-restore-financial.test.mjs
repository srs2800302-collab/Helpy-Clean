import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1FinancialDispatch} from '../dist/infrastructure/d1/d1-financial-dispatch.js';
import {D1LogicalTransfer} from '../dist/infrastructure/d1/d1-logical-transfer.js';
import {FileAtomicRepository,FileFinancialDispatch} from './f5-file-repository.mjs';
import {restoreDerivedFixture} from './p01-r7-restore-derived-fixture.mjs';
function database(t,indexed){
  const db=new LocalDatabase(':memory:',{f5:true});
  if(indexed)for(const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])db.sqlite.exec(readFileSync(new URL(`../migrations/${name}`,import.meta.url),'utf8'));
  t.after(()=>db.close());return db;
}
const id='synthetic-transfer-attempt',provider='synthetic-provider',fingerprint='b'.repeat(64);
async function record(db,now,observe=true){
  const dispatch=new D1FinancialDispatch(db);
  const claimed=await dispatch.claim(id,provider,fingerprint,'old-claim',now,now+30);
  assert.equal(claimed.ok,true,JSON.stringify(claimed));
  if(!observe)return claimed.value;
  const observed=await dispatch.observe(claimed.value,'synthetic-reference',true);
  assert.equal(observed.ok,true,JSON.stringify(observed));return observed.value;
}
async function refused(f){
  const result=await f.service.restore('admin',f.archive,f.target,f.objects,f.source);
  assert.deepEqual(result,{ok:false,error:{code:'RetentionBlocked',detail:'RetentionBlocked'}});
  await assert.rejects(new D1AtomicRepository(f.targetDb).read());
  assert.ok((await new D1AtomicRepository(f.sourceDb).read()).jobs['restore-due']);
  assert.equal((await new D1FinancialDispatch(f.sourceDb).read(id)).value.blocked,true);
}
test('R7 logical cutover refuses a provider claim and blocked reference recorded after sealing',async t=>{
  const f=await restoreDerivedFixture(t,database);
  assert.ok(!f.archive.content.transport.financialDispatch.some(row=>row.id===id));
  await record(f.sourceDb,f.archive.capturedAt);
  await refused(f);
});
test('R7 logical cutover refuses a new observation of an already exported claim',async t=>{
  let claim;
  const f=await restoreDerivedFixture(t,database,true,async(db,now)=>{claim=await record(db,now,false);});
  assert.deepEqual(f.archive.content.transport.financialDispatch,[claim]);
  assert.equal((await new D1FinancialDispatch(f.sourceDb).observe(claim,'synthetic-reference',true)).ok,true);
  await refused(f);
  assert.deepEqual((await new D1FinancialDispatch(f.targetDb).read(id)).value,claim);
});
test('R7 rechecks dispatch records under source admission after a change during object transfer',async t=>{
  const f=await restoreDerivedFixture(t,database);
  const restore=f.objects.restore.bind(f.objects);let changed=false;
  f.objects.restore=async(...args)=>{
    if(!changed){changed=true;await record(f.sourceDb,f.archive.capturedAt);}
    return restore(...args);
  };
  await refused(f);assert.equal(changed,true);
});
test('R7 unchanged blocked provider records survive the logical cutover',async t=>{
  let expected;
  const f=await restoreDerivedFixture(t,database,true,async(db,now)=>{expected=await record(db,now);});
  assert.deepEqual(f.archive.content.transport.financialDispatch,[expected]);
  assert.equal((await f.service.restore('admin',f.archive,f.target,f.objects,f.source)).ok,true);
  await assert.rejects(new D1AtomicRepository(f.sourceDb).read());
  assert.deepEqual((await new D1FinancialDispatch(f.targetDb).read(id)).value,expected);
});

test('R7 alternative file source refuses loss of a post-seal financial observation',async t=>{
  const f=await restoreDerivedFixture(t,database);
  const directory=await mkdtemp(join(tmpdir(),'helpy-r7-file-dispatch-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=new FileAtomicRepository(join(directory,'source.store'),f.clock,f.legal);
  assert.equal((await f.service.restore('admin',f.archive,file,f.objects,f.source)).ok,true);
  const exported=await f.service.export('admin','r7-file-roundtrip',file,f.objects);
  assert.equal(exported.ok,true,JSON.stringify(exported.ok?null:exported));
  const dispatch=new FileFinancialDispatch(file),now=f.clock.now();
  const claim=await dispatch.claim(id,provider,fingerprint,'file-claim',now,now+30);
  assert.equal(claim.ok,true);
  assert.equal((await dispatch.observe(claim.value,'file-reference',true)).ok,true);
  const targetDb=database(t,true),target=new D1LogicalTransfer(targetDb,f.clock,f.legal);
  assert.deepEqual(await f.service.restore('admin',exported.value,target,f.objects,file),{ok:false,error:{code:'RetentionBlocked',detail:'RetentionBlocked'}});
  assert.equal((await dispatch.read(id)).value.blocked,true);
  assert.ok((await file.read()).jobs['restore-due']);
  assert.equal((await new D1AtomicRepository(targetDb).read()).events.length,0);
});
