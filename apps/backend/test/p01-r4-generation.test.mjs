import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {harness} from './f2-harness.mjs';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository,withinRepositoryAdmission} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1FinancialDispatch} from '../dist/infrastructure/d1/d1-financial-dispatch.js';
import {D1RecipientLocales} from '../dist/infrastructure/d1/d1-recipient-locales.js';
import {D1PhotoMetadataStore} from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import {pack} from '../dist/infrastructure/d1/d1-codec.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {withinRequest} from '../dist/infrastructure/request-execution-context.js';

const ok=value=>({ok:true,value});
const admission=pack({state:'active',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)});
const photo={id:'generation-photo',ownerId:'client',format:'image/webp',businessRef:{kind:'profile',id:'client'},present:true};
async function fixture(t){
  const db=new LocalDatabase(':memory:',{f5:true}),h=harness(),repository=new D1AtomicRepository(db);
  t.after(()=>db.close());
  for(const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])db.sqlite.exec(readFileSync(new URL(`../migrations/${name}`,import.meta.url),'utf8'));
  await h.assigned('cash','sample');
  const {events}=await h.ok('client:client',{type:'message',chatId:'chat:sample:master',id:'sample-message',original:'hello',photoIds:[],sender:'user'});
  const event=events.find(value=>value.type==='chat_message');
  h.repository.state.deliveries.delivery={id:'delivery',eventId:event.id,recipientId:'master',recipientRole:'master',channel:'test-channel',attempt:1,status:'requested'};
  assert.equal((await repository.transact('seed','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return ok(null);})).ok,true);
  return {db,repository,h};
}
function setFence(db,key,value){
  db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)').run(key,value);
}
function beforeWrite(db,action){
  const batch=db.batch.bind(db);
  db.batch=async statements=>{
    if(statements.some(s=>s.sql.startsWith('UPDATE repository_meta SET revision=revision+1'))){db.batch=batch;action();}
    return batch(statements);
  };
}
const cases={
  full:({repository})=>repository.transact('write','client','signature','return',()=>ok('written')),
  scoped:async({repository})=>(await repository.operationTransaction({kind:'administration',actorId:'client',role:'client'})).transact('write','client','signature','return',()=>ok('written')),
  preferences:({repository,h})=>new DomainCore({...h.ports,repository}).execute('client:client','write',{type:'preferences',preference:{userId:'client',channels:[],eventTypes:[],soundRequested:false}}),
  delivery:({repository})=>repository.claimDelivery('delivery'),
  financial:({db})=>new D1FinancialDispatch(db).claim('payment','provider','a'.repeat(64),'claim',100,110),
  locale:({db})=>new D1RecipientLocales(db).remember({userId:'client',role:'client',permissions:[]},'en'),
  media:({repository,h})=>new D1PhotoMetadataStore(repository,h.clock).register('write','client','signature',photo,()=>ok(undefined),'client'),
};
for(const [kind,run] of Object.entries(cases))test(`R4 ${kind} rejects a different admission at the same revision`,async t=>{
  const f=await fixture(t),revision=await f.repository.admittedRevision();let injected=false;
  beforeWrite(f.db,()=>{setFence(f.db,'transfer:admission',admission);injected=true;});
  assert.equal((await run(f)).error?.code,'RepositoryOutcomeUnknown');
  assert.equal(injected,true);assert.equal(await f.repository.admittedRevision(),revision);
  assert.equal(f.db.sqlite.prepare("SELECT count(*) n FROM operation_receipts WHERE operation_id='write'").get().n,0);
  assert.equal(f.db.sqlite.prepare("SELECT status FROM deliveries WHERE delivery_id='delivery'").get().status,'requested');
  assert.equal(f.db.sqlite.prepare("SELECT count(*) n FROM infrastructure_settings WHERE setting_key GLOB 'recipient-locale:*' OR setting_key GLOB 'financial-dispatch:*'").get().n,0);
  assert.equal(await new D1PhotoMetadataStore(f.repository).find(photo.id),null);
});

test('R4 full replay acknowledges only the same generation and does not create another receipt',async t=>{
  const {db,repository}=await fixture(t);
  db.loseAck=true;
  assert.deepEqual(await repository.transact('known','client','signature','return',()=>ok(1)),ok(1));
  db.loseAck=true;
  db.afterCommit=statements=>{
    if(!statements.some(s=>s.sql.startsWith('UPDATE repository_meta SET revision=revision+1')))return;
    db.afterCommit=undefined;setFence(db,'transfer:admission',admission);
  };
  assert.equal((await repository.transact('unknown','client','signature','return',()=>ok(2))).error?.code,'RepositoryOutcomeUnknown');
  assert.equal((await repository.replay('unknown','client','signature',()=>({ok:false,error:{code:'Unauthorized'}}))).error?.code,'Unauthorized');
  const revision=await repository.admittedRevision();
  assert.deepEqual(await repository.transact('unknown','client','signature','return',()=>assert.fail('duplicate execution')),ok(2));
  assert.equal(await repository.admittedRevision(),revision);
});

for(const key of ['transfer:source-pin','transfer:retired'])test(`R4 delivery cannot claim after ${key}`,async t=>{
  const f=await fixture(t);
  beforeWrite(f.db,()=>setFence(f.db,key,pack({fixture:true})));
  assert.equal((await f.repository.claimDelivery('delivery')).ok,false);
  assert.equal(f.db.sqlite.prepare("SELECT status FROM deliveries WHERE delivery_id='delivery'").get().status,'requested');
});

test('R4 old tick cannot start a claim after admission has changed',async t=>{
  const {db,repository}=await fixture(t);
  const old=await repository.admittedVersion();setFence(db,'transfer:admission',admission);
  assert.equal((await withinRepositoryAdmission(old.admission,()=>repository.claimDelivery('delivery'))).ok,false);
  assert.deepEqual(await repository.claimDelivery('delivery'),ok(true));
});

test('R4 controlled request retains its observed admission per database',async t=>{
  const {db,repository}=await fixture(t),other=new LocalDatabase(':memory:',{f5:true});
  t.after(()=>other.close());setFence(other,'transfer:admission',admission);
  await withinRequest({async check(){return {key:'fixture-lease',claimId:'fixture',now:100};}},async()=>{
    assert.equal((await repository.admittedVersion()).admission,null);
    assert.equal((await new D1AtomicRepository(other).admittedVersion()).admission,admission);
    setFence(db,'transfer:admission',admission);
    await assert.rejects(repository.readAddressedUpdates('client','client',0,500));
    assert.equal((await repository.claimDelivery('delivery')).error?.code,'RepositoryUnavailable');
  });
  assert.deepEqual(await repository.claimDelivery('delivery'),ok(true));
});
