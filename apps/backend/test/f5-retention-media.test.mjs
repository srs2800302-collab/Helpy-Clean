import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { persistentBucket } from './f5-persistent-media.mjs';
import { TestLegalRetention } from './f5-legal-retention.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1PhotoMetadataStore } from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import { R2PhotoStore,photoMetadataLookup } from '../dist/infrastructure/media/r2-photo-store.js';
import { MediaRetentionExecution,retentionAssessment,mediaFrozen } from '../dist/application/media-retention.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';
import { PhotoApplicationService } from '../dist/application/photo-service.js';
import { Diagnostics } from '../dist/application/diagnostics.js';
import { D1Diagnostics } from '../dist/infrastructure/d1/d1-diagnostics.js';

const ok=value=>({ok:true,value}),identify=async text=>createHash('sha256').update(text).digest('hex');
async function setup(t){
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-retention-')),file=path.join(directory,'state.sqlite'),h=harness();await h.completed('cash');
  let db=new LocalDatabase(file,{f5:true}),repository=new D1AtomicRepository(db),metadata=new D1PhotoMetadataStore(repository,h.clock),objects=new R2PhotoStore(await persistentBucket(path.join(directory,'objects'))),legal=new TestLegalRetention(db,h.clock);
  assert.equal((await repository.transact('seed-retention','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok,true);
  const ports={...h.ports,repository,legalRetention:legal,photos:photoMetadataLookup(metadata,objects)};let core=new DomainCore(ports);
  const engine=()=>new MediaRetentionExecution(repository,metadata,objects,legal,h.clock,identify);
  t.after(async()=>{if(db.sqlite.isOpen)db.close();await rm(directory,{recursive:true,force:true});});
  async function upload(id='orphan',ref={kind:'job',id:'job'},register=true){
    const photo={id,ownerId:'client',format:'image/webp',businessRef:ref,present:true},operationId=`upload:${id}`,signature=`synthetic-signature:${id}`;
    assert.equal((await metadata.prepareUpload(operationId,'client',signature,photo,()=>ok(undefined))).ok,true);
    assert.equal((await objects.create(id,new Uint8Array([1,2,3]),signature)).ok,true);
    if(register)assert.equal((await metadata.register(operationId,'client',signature,photo,()=>ok(undefined))).ok,true);
    return {photo,operationId,signature};
  }
  return {h,ports,engine,upload,get db(){return db;},get repository(){return repository;},get metadata(){return metadata;},get objects(){return objects;},get legal(){return legal;},get core(){return core;},async reopen(){db.close();db=new LocalDatabase(file,{openExisting:true,f5:true});repository=new D1AtomicRepository(db);metadata=new D1PhotoMetadataStore(repository,h.clock);objects=new R2PhotoStore(await persistentBucket(path.join(directory,'objects')));legal=new TestLegalRetention(db,h.clock);Object.assign(ports,{repository,legalRetention:legal,photos:photoMetadataLookup(metadata,objects)});core=new DomainCore(ports);}};
}

test('F5 RET-01/03/05 before/at/after confirmed evidence deadline, explicit legal scope and canonical/financial preservation',async t=>{
  const f=await setup(t);await f.upload();const before=await f.repository.read(),fact=before.retention['evidence:job'];f.legal.grant('orphan','completed_evidence');
  f.h.clock.value=fact.deadline-1;assert.equal((await f.engine().run('orphan')).error.code,'RetentionBlocked');assert.equal(await f.objects.head('orphan'),true);
  f.h.clock.value=fact.deadline;assert.equal((await f.engine().run('orphan')).ok,true);assert.equal(await f.objects.head('orphan'),false);assert.equal(await f.objects.read('orphan'),null);
  const after=await f.repository.read();for(const key of ['jobs','ledger','debt','payouts','obligations','messages'])assert.deepEqual(after[key],before[key]);
  for(const [id,fact] of Object.entries(before.retentionOrigins))assert.deepEqual(after.retentionOrigins[id],fact);
  assert.equal(after.events.filter(value=>value.type==='operation:retention_media_freeze').length,1);assert.equal(after.events.filter(value=>value.type==='operation:retention_media_erased').length,1);
  f.h.clock.value++;assert.equal((await f.engine().run('orphan')).ok,true);assert.equal((await f.metadata.lifecycle('orphan')).state,'erased');assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('F5 RET-02/08 legal hold/notBefore, revoked approval after assessment, unknown object and absent legal capability all preserve data',async t=>{
  const f=await setup(t);await f.upload();f.h.clock.value=(await f.repository.read()).retention['evidence:job'].deadline;f.legal.grant('orphan','completed_evidence');
  f.legal.setRestrictions('evidence:job',true);assert.equal((await f.engine().run('orphan')).error.code,'RetentionBlocked');
  f.legal.setRestrictions('evidence:job',false,f.h.clock.now()+10);assert.equal((await f.engine().run('orphan')).error.code,'RetentionBlocked');
  f.legal.setRestrictions('evidence:job',false);f.legal.beforeLock=async()=>{f.legal.setRestrictions('evidence:job',true);};assert.equal((await f.engine().run('orphan')).error.code,'RetentionBlocked');
  assert.equal(mediaFrozen(await f.repository.read(),'orphan'),false);assert.equal(await f.objects.head('orphan'),true);
  assert.equal((await f.engine().run('unknown')).error.code,'RetentionBlocked');
  const unavailable=new MediaRetentionExecution(f.repository,f.metadata,f.objects,{validate:()=>ok(undefined),restrictions:()=>ok({hold:false,notBefore:null})},f.h.clock,identify);
  assert.equal((await unavailable.run('orphan')).error.code,'RetentionBlocked');assert.equal(await f.objects.head('orphan'),true);
});

test('F5 RET-05/06 known abandoned upload uses an immutable object barrier; a late create and registration cannot resurrect its bytes',async t=>{
  const f=await setup(t);await f.core.execute('client:client','prepare-support',{type:'prepare_support_attachments',id:'set'});
  const upload=await f.upload('abandoned',{kind:'support_draft',id:'set'},false);await f.core.execute('client:client','cancel-support',{type:'cancel_support_attachments',setId:'set'});f.legal.grant('abandoned','abandoned_upload');
  assert.equal((await f.engine().run('abandoned')).ok,true);assert.equal((await f.objects.create('abandoned',new Uint8Array([9]),upload.signature)).error.code,'Conflict');
  assert.equal((await f.metadata.register(upload.operationId,'client',upload.signature,upload.photo,state=>mediaFrozen(state,'abandoned')?{ok:false,error:{code:'InvalidPhoto',detail:'InvalidPhoto'}}:ok(undefined))).error.code,'InvalidPhoto');
  assert.equal((await f.metadata.find('abandoned')).present,false);assert.equal(await f.objects.read('abandoned'),null);
});

test('F5 RET-02/06 parallel hold after irreversible scope acquisition is refused; unknown object-erase reply survives reopen under the same scope',async t=>{
  const f=await setup(t);await f.upload();f.h.clock.value=(await f.repository.read()).retention['evidence:job'].deadline;f.legal.grant('orphan','completed_evidence');
  const erase=f.objects.erase.bind(f.objects);let hold;
  f.objects.erase=async(...args)=>{hold=f.legal.setRestrictions('evidence:job',true);const result=await erase(...args);assert.equal(result.ok,true);return {ok:false,error:{code:'RepositoryOutcomeUnknown',detail:'RepositoryOutcomeUnknown'}};};
  assert.equal((await f.engine().run('orphan')).error.code,'RepositoryOutcomeUnknown');assert.equal(hold.error.code,'Conflict');assert.equal((await f.metadata.lifecycle('orphan')).state,'frozen');
  await f.reopen();assert.equal(f.legal.setRestrictions('evidence:job',true).error.code,'Conflict');assert.equal((await f.engine().run('orphan')).ok,true);assert.equal((await f.metadata.lifecycle('orphan')).state,'erased');assert.equal(f.legal.setRestrictions('evidence:job',true).ok,true);
});

test('F5 RET-03/05 durable business/proof references protect media and bytes captured before freeze cannot escape the final read guard',async t=>{
  const f=await setup(t);await f.upload();f.h.clock.value=(await f.repository.read()).retention['evidence:job'].deadline;f.legal.grant('orphan','completed_evidence');
  let release,started,waited=false;const began=new Promise(resolve=>{started=resolve;}),read=f.objects.read.bind(f.objects);
  f.objects.read=async id=>{const bytes=await read(id);if(!waited){waited=true;started();await new Promise(resolve=>{release=resolve;});}return bytes;};
  const service=new PhotoApplicationService(f.repository,f.ports.auth,f.metadata,f.objects,{process(){assert.fail('A private read must not process an image');}},async()=>'',f.h.clock);
  const pending=service.read('client:client','orphan');await began;
  assert.equal((await f.engine().run('orphan')).ok,true);release();assert.equal((await pending).error.code,'InvalidPhoto');
  const linked=await setup(t),photoId=(await linked.repository.read()).jobs.job.snapshot.photoIds[0];await linked.upload(photoId);
  linked.h.clock.value=(await linked.repository.read()).retention['evidence:job'].deadline;linked.legal.grant(photoId,'completed_evidence');assert.equal((await linked.engine().run(photoId)).error.code,'RetentionBlocked');assert.equal(await linked.objects.head(photoId),true);
});

test('F5 RET-09 explicitly applicable longer Policy is an additional restriction, never a rewrite of origin or an automatic erasure permission',async t=>{
  const f=await setup(t),before=await f.repository.read(),factId=Object.keys(before.retention).find(id=>id.startsWith('financial:'));
  const extension={...f.h.config,version:'extended-financial',effectiveAt:101,financialRetention:{value:2,unit:'years'}};assert.equal((await f.core.execute('admin','extend-policy',{type:'publish_policy',policy:extension})).ok,true);
  f.h.clock.value=before.retention[factId].deadline;assert.equal(f.legal.extend(factId,extension.version).ok,true);
  const state=await f.repository.read(),assessment=retentionAssessment(state,factId,f.h.clock,f.legal);assert.equal(assessment.assessment.reason,'legal_restriction');assert.deepEqual(state.retentionOrigins[factId],before.retentionOrigins[factId]);
  f.h.clock.value=f.h.clock.add(before.retention[factId].anchor,extension.financialRetention);assert.equal(retentionAssessment(await f.repository.read(),factId,f.h.clock,f.legal).assessment.eligibleForRetentionAction,true);
});

test('F5 BG-01/06 RET-01 the common runner discovers due retention and known media without recursive evaluation-audit growth',async t=>{
  const f=await setup(t);await f.upload();f.h.clock.value=(await f.repository.read()).retention['evidence:job'].deadline;f.legal.grant('orphan','completed_evidence');
  for(let index=0;index<8;index++)await composeBackground(f.ports,f.db,32,undefined,{metadata:f.metadata,objects:f.objects}).tick();
  assert.equal((await f.metadata.lifecycle('orphan')).state,'erased');const after=await f.repository.read(),count=after.events.length;
  for(let index=0;index<3;index++)await composeBackground(f.ports,f.db,32,undefined,{metadata:f.metadata,objects:f.objects}).tick();
  assert.equal((await f.repository.read()).events.length,count);assert.ok(after.events.some(value=>value.type==='operation:evaluate_retention'&&typeof value.facts.eligible==='boolean'));
});


test('PASS5 RES-10 legal retention block and successful release have distinct durable diagnostic results',async t=>{
  const f=await setup(t);await f.upload();const factId='evidence:job',before=await f.repository.read();
  f.h.clock.value=before.retention[factId].deadline;
  assert.equal(f.legal.grant('orphan','completed_evidence').ok,true);
  assert.equal(f.legal.setRestrictions(factId,true).ok,true);
  const sink=new D1Diagnostics(f.db),diagnostics=new Diagnostics(sink,()=>f.h.clock.now()*1000,()=>crypto.randomUUID().replaceAll('-',''),identify);
  f.ports.diagnostics=diagnostics;
  const runner=()=>composeBackground(f.ports,f.db,32,undefined,{metadata:f.metadata,objects:f.objects});
  const ids=await Promise.all([['retention-candidate',factId],['media-retention','orphan']].map(scope=>identify(JSON.stringify(scope))));
  async function check(report,code,outcome,diagnosticCode){
    assert.equal(report.status,'completed');assert.equal(report.code,'ok');
    await diagnostics.settled();
    for(const id of ids){
      assert.deepEqual(report.outcomes.find(item=>item.id===id),{id,code});
      const page=await sink.read({from:0,to:f.h.clock.now(),category:'background',outcome:null,identifier:await identify(id),cursor:null,limit:50});
      assert.equal(page.ok,true);
      assert.equal(page.value.entries[0]?.entry.outcome,outcome);
      assert.equal(page.value.entries[0]?.entry.code,diagnosticCode);
    }
  }
  await check(await runner().tick(),'RetentionBlocked','denied','RetentionBlocked');
  assert.equal(await f.objects.head('orphan'),true);
  assert.equal(mediaFrozen(await f.repository.read(),'orphan'),false);
  assert.equal(f.legal.setRestrictions(factId,false).ok,true);
  await check(await runner().tick(),'applied','ok',null);
  assert.equal(await f.objects.head('orphan'),false);
  const after=await f.repository.read();
  for(const key of ['jobs','ledger','debt','payouts','obligations','messages'])assert.deepEqual(after[key],before[key]);
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
