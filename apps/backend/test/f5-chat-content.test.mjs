import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { harness } from './f2-harness.mjs';
import { LocalDatabase, supportMigration, contactBasisMigration, savedTranslationMigration } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { query } from '../dist/application/queries.js';
import { translationWork } from '../dist/infrastructure/translation/translation-work.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { R2CommunicationArchive } from '../dist/infrastructure/media/r2-communication-archive.js';
import { persistentBucket } from './f5-persistent-media.mjs';
import { R2PhotoStore } from '../dist/infrastructure/media/r2-photo-store.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';

const erased = 'SYNTHETIC PRIVATE ERASE Z987', kept = 'SYNTHETIC SELECTED ORIGINAL K765';
async function fixture(t, changes = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-chat-purge-')), file = path.join(directory, 'state.sqlite'), h = harness();
  await h.published(); await h.offer(); await h.offer('job','master2');
  let db = new LocalDatabase(file, { f5: true }), repository = new D1AtomicRepository(db);
  const ports = { ...h.ports, repository, translationWork: translationWork('purge-test-v1'), ...changes };
  let core = new DomainCore(ports), sequence = 0;
  const command = (actor, input, id = `purge-op:${++sequence}`) => core.execute(actor, id, input);
  const ok = async (actor, input, id) => { const result = await command(actor,input,id); assert.equal(result.ok,true,result.ok?'':result.error.code); return result.value; };
  assert.equal((await repository.transact('seed-purge','fixture','seed','return',state => { Object.assign(state,h.repository.state); return { ok:true,value:null }; })).ok,true);
  const losing = { type:'message',id:'losing-client',chatId:'chat:job:master2',original:erased,photoIds:[],sender:'user' };
  await ok('client:client',losing,'losing-message-operation');
  await ok('master2:master',{...losing,id:'losing-master',original:erased+' REPLY'});
  await ok('client:client',{...losing,id:'selected-message',chatId:'chat:job:master',original:kept});
  assert.equal((await core.translateMessage('client:client','losing-client','ru')).ok,true);
  assert.equal((await core.translateMessage('client:client','selected-message','ru')).ok,true);
  await ok('master:master',{type:'final_application',jobId:'job',masterId:'master',confirmed:true,amount:1000n,recipientId:'client'});
  await ok('client:client',{type:'select_master',jobId:'job',masterId:'master',confirmed:true,amount:1000n});
  const reopen = async () => { db.close(); db = new LocalDatabase(file,{openExisting:true,f5:true}); repository = new D1AtomicRepository(db); ports.repository=repository; core=new DomainCore(ports); };
  t.after(async () => { if(db.sqlite.isOpen)db.close(); await rm(directory,{recursive:true,force:true}); });
  const allText = () => db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().flatMap(({name}) => db.sqlite.prepare(`SELECT * FROM ${name}`).all().flatMap(Object.values)).filter(value=>typeof value==='string').join('\n');
  return { h, ports, directory, command, ok, reopen, allText, losing, get db(){return db;}, get repository(){return repository;}, get core(){return core;} };
}

test('F5 CHAT-16 assignment atomically removes losing originals, translations, proof/signature/receipt copies; selected history, structural facts and replay survive reopen', async t => {
  const f = await fixture(t), reserved = await f.repository.read();
  assert.ok(f.allText().includes(erased)); assert.equal(reserved.messages['losing-client'].original,erased);
  assert.throws(()=>f.db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE operation_id=?').run(pack({kind:'message',message:{...reserved.messages['losing-client'],original:null},mode:'temporary'}),'losing-message-operation'));
  f.db.loseAck=true;
  const assigned = await f.ok('client:client',{type:'cash',jobId:'job'},'cash-purge');
  assert.equal((await f.repository.read()).jobs.job.state,'assigned');
  assert.ok(!f.allText().includes(erased)); assert.ok(f.allText().includes(kept));
  const state = await f.repository.read(); assert.equal(state.messages['losing-client'].original,null); assert.equal(state.messages['losing-master'].original,null);
  assert.equal(state.messages['selected-message'].original,kept); assert.equal(Object.keys(state.savedTranslations).length,1);
  assert.throws(()=>f.db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE operation_id=?').run(pack({kind:'message',message:{...state.messages['losing-client'],original:erased},mode:'temporary'}),'losing-message-operation'));
  assert.equal(state.chatPurges['chat:job:master2'].assignmentEventId,state.events.find(event=>event.type==='master_assigned').id);
  const revision = f.db.sqlite.prepare('SELECT revision FROM repository_meta').get().revision;
  assert.deepEqual(await f.command('client:client',{type:'cash',jobId:'job'},'cash-purge'),{ok:true,value:assigned});
  assert.equal(f.db.sqlite.prepare('SELECT revision FROM repository_meta').get().revision,revision);
  assert.equal((await f.command('client:client',f.losing,'losing-message-operation')).error.code,'NotFound');
  assert.equal((await f.core.translateMessage('client:client','losing-client','ru')).ok,false);
  assert.equal((await query(f.repository,f.ports.auth,f.ports.clock,'client:client',{type:'chat_history',chatId:'chat:job:master2'},f.ports)).ok,false);
  const dialogs = await query(f.repository,f.ports.auth,f.ports.clock,'client:client',{type:'dialogs'},f.ports); assert.equal(dialogs.ok,true); assert.deepEqual(dialogs.value.dialogs.map(dialog=>dialog.id),['chat:job:master']);
  const history = await query(f.repository,f.ports.auth,f.ports.clock,'client:client',{type:'chat_history',chatId:'chat:job:master'},f.ports); assert.equal(history.value.messages[0].original,kept);
  const receipt = f.db.sqlite.prepare('SELECT * FROM operation_receipts WHERE operation_id=? ORDER BY chunk_index').all('losing-message-operation');
  assert.match(receipt[0].signature,/^sha256:[a-f0-9]{64}$/); assert.equal(unpack(receipt.map(row=>row.payload_chunk).join('')).value.outcome.message.original,null);
  await f.reopen(); assert.ok(!f.allText().includes(erased)); assert.equal((await query(f.repository,f.ports.auth,f.ports.clock,'client:client',{type:'job',jobId:'job'},f.ports)).ok,true);
  assert.throws(()=>f.db.sqlite.exec("UPDATE domain_events SET actor_id='forged'")); assert.throws(()=>f.db.sqlite.exec('DELETE FROM chat_content_purges'));
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  await f.ok('admin',{type:'reminders',jobId:'job'},'reminders-after-purge');
});

test('F5 CHAT-16 failed batch leaves reservation, text/proofs/translations/receipts intact, then retry commits the one permitted purge', async t => {
  const f = await fixture(t), before = await f.repository.read(), batch = f.db.batch.bind(f.db);
  f.db.batch = async statements => { if(statements.some(statement=>statement.sql.startsWith('UPDATE domain_events'))) throw new Error('Injected purge commit failure'); return batch(statements); };
  assert.equal((await f.command('client:client',{type:'cash',jobId:'job'},'failed-purge')).ok,false); assert.deepEqual(await f.repository.read(),before); assert.ok(f.allText().includes(erased));
  f.db.batch=batch; await f.ok('client:client',{type:'cash',jobId:'job'},'failed-purge'); assert.ok(!f.allText().includes(erased));
});

test('F5 CHAT-16 legal hold requires a confirmed sealed archive, inaccessible to ordinary photo/history paths, before ordinary copies are removed', async t => {
  const restrictions = { hold:true,notBefore:null }, f = await fixture(t,{legalRetention:{validate(){return {ok:true,value:undefined};},restrictions(){return {ok:true,value:restrictions};}}});
  assert.equal((await f.command('client:client',{type:'cash',jobId:'job'},'held-purge')).error.code,'RetentionBlocked'); assert.equal((await f.repository.read()).jobs.job.state,'reserved');
  const bucket = await persistentBucket(path.join(f.directory,'held'),'application/json'), key='11'.repeat(32);
  f.ports.communicationArchive=new R2CommunicationArchive(bucket,key);
  await f.ok('client:client',{type:'cash',jobId:'job'},'held-purge'); assert.ok(!f.allText().includes(erased));
  const reference=(await f.repository.read()).chatPurges['chat:job:master2'].archiveReference, manifest=JSON.parse(new TextDecoder().decode(await (await bucket.get(reference)).arrayBuffer()));
  const secret=await crypto.subtle.importKey('raw',Buffer.from(key,'hex'),'AES-GCM',false,['decrypt']); const chunks=[];
  for(let index=0;index<manifest.count;index++) {
    const raw=await (await bucket.get(`${reference}/${index}`)).arrayBuffer(), sealed=JSON.parse(new TextDecoder().decode(raw)); assert.ok(!new TextDecoder().decode(raw).includes(erased));
    chunks.push(new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:Buffer.from(sealed.iv,'hex'),additionalData:new TextEncoder().encode(JSON.stringify([reference,manifest.fingerprint,index]))},secret,Buffer.from(sealed.ciphertext,'hex'))));
  }
  const evidence=unpack(new TextDecoder().decode(Buffer.concat(chunks))); assert.equal(evidence.messages[0].original,erased); assert.equal(evidence.restrictions.hold,true);
  assert.equal((await f.core.translateMessage('master2:master','losing-client','ru')).ok,false);
  assert.equal(await new R2PhotoStore(bucket).read(reference),null);
});

test('F5 CHAT-16 verified noncash assignment applies the same one-way purge only after provider success', async t => {
  const f = await fixture(t);
  await f.ok('client:client',{type:'initiate_payment',jobId:'job',id:'incoming',route:'card'});
  assert.ok(f.allText().includes(erased));
  const operation=(await f.repository.read()).jobs.job.reservation.operations[0];
  f.ports.payments.verifyOutcome=async proof=>({ok:true,value:{operationId:operation.id,binding:operation.binding,amount:operation.amount,currency:'THB',status:proof==='confirmed-success'?'success':'pending'}});
  await f.ok('admin',{type:'payment_outcome',jobId:'job',proof:'pending'}); assert.ok(f.allText().includes(erased));
  await f.ok('admin',{type:'payment_outcome',jobId:'job',proof:'confirmed-success'},'card-purge'); assert.ok(!f.allText().includes(erased));
  assert.equal((await f.repository.read()).jobs.job.state,'assigned');
  await f.ok('admin',{type:'reminders',jobId:'job'},'card-reminders-after-purge');
});

test('F5 CHAT-16 held translations changing during archive I/O require a fresh confirmed archive rather than losing unpreserved evidence', async t => {
  const f=await fixture(t,{legalRetention:{validate(){return {ok:true,value:undefined};},restrictions(){return {ok:true,value:{hold:true,notBefore:null}};}}});
  const bucket=await persistentBucket(path.join(f.directory,'racing-archive'),'application/json'),archive=new R2CommunicationArchive(bucket,'22'.repeat(32));
  f.ports.communicationArchive={async preserve(input){const result=await archive.preserve(input);assert.equal((await f.core.translateMessage('client:client','losing-client','th')).ok,true);return result;}};
  assert.equal((await f.command('client:client',{type:'cash',jobId:'job'},'held-race')).error.code,'RetentionBlocked');
  assert.equal((await f.repository.read()).jobs.job.state,'reserved');assert.ok(f.allText().includes(erased));
  await f.ok('client:client',{type:'cash',jobId:'job'},'held-race');assert.ok(!f.allText().includes(erased));
});

test('F5 CHAT-16 late translation cannot recreate text after assignment purges its source', async t => {
  const f = await fixture(t); let finish, started; const began=new Promise(resolve=>{started=resolve;});
  const core=new DomainCore({...f.ports,translation:{...f.ports.translation,async translate(){started();return new Promise(resolve=>{finish=resolve;});}}});
  const pending=core.translateMessage('client:client','losing-client','th'); await began;
  await f.ok('client:client',{type:'cash',jobId:'job'},'purge-during-translation');
  finish({ok:true,value:'LATE '+erased}); assert.equal((await pending).ok,false); assert.ok(!f.allText().includes(erased));
});

test('F5 CHAT-16/PORT-08 schema upgrade and the existing runner scrub an older assigned snapshot and raw receipts before ordinary history can restore discarded content', async t => {
  const f=await fixture(t), before=await f.repository.read(), rows=f.db.sqlite.prepare('SELECT * FROM operation_receipts WHERE operation_id=? ORDER BY chunk_index').all('losing-message-operation');
  await f.h.execute('client:client',f.losing,'losing-message-operation'); const rawSignature=f.h.repository.receipts.get('losing-message-operation').signature;
  await f.ok('client:client',{type:'cash',jobId:'job'},'assign-before-legacy-backup');
  const legacy=await f.repository.read(); delete legacy.chatPurges;
  legacy.messages=before.messages; legacy.savedTranslations=before.savedTranslations;
  legacy.events=legacy.events.map(event=>before.events.find(old=>old.id===event.id)??event);
  const file=path.join(f.directory,'legacy.sqlite');let db=new LocalDatabase(file);t.after(()=>{if(db.sqlite.isOpen)db.close();});
  db.sqlite.exec('BEGIN');db.sqlite.exec(supportMigration);db.sqlite.exec(contactBasisMigration);db.sqlite.exec(savedTranslationMigration);db.sqlite.exec('PRAGMA user_version=4; COMMIT');
  let repository=new D1AtomicRepository(db);assert.equal((await repository.transact('legacy-seed','fixture','seed','return',state=>{Object.assign(state,legacy);return {ok:true,value:null};})).ok,true);
  for(const row of rows)db.sqlite.prepare('INSERT INTO operation_receipts VALUES(?,?,?,?,?,?,?)').run(row.operation_id,row.chunk_index,row.actor_id,rawSignature,row.chunk_count,row.payload_chunk,row.codec_version);
  db.close();db=new LocalDatabase(file,{openExisting:true,f5:true});repository=new D1AtomicRepository(db);
  const ports={...f.ports,repository}, denied=await query(repository,ports.auth,ports.clock,'client:client',{type:'chat_history',chatId:'chat:job:master2'},ports);assert.equal(denied.ok,false);
  f.h.clock.value+=100;
  const result=await composeBackground(ports,db,32).tick();assert.equal(result.status,'completed');assert.ok(result.outcomes.some(outcome=>outcome.code==='applied'));
  assert.equal((await repository.read()).messages['losing-client'].original,null);
  assert.ok(!JSON.stringify(db.sqlite.prepare('SELECT * FROM operation_receipts').all()).includes(erased));
  assert.equal((await query(repository,ports.auth,ports.clock,'client:client',{type:'job',jobId:'job'},ports)).ok,true);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('F5 CHAT-16 inherited-property identifiers remain ordinary purge keys, not object prototype mutations', async t => {
  const h=harness();await h.published();await h.offer();
  await h.ok('master2:master',{type:'initial_offer',jobId:'job',id:'prototype-offer',chatId:'__proto__'});
  await h.message('client:client',erased,'job','master2',{chatId:'__proto__'});await h.reserved();
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());const repository=new D1AtomicRepository(db);
  assert.equal((await repository.transact('prototype-seed','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  const result=await new DomainCore({...h.ports,repository}).execute('client:client','prototype-cash',{type:'cash',jobId:'job'});assert.equal(result.ok,true,result.ok?'':result.error.code);
  const state=await repository.read();assert.equal(Object.hasOwn(state.chatPurges,'__proto__'),true);assert.equal(Object.getPrototypeOf(state.chatPurges),Object.prototype);
  assert.equal(state.messages[state.threads.__proto__.messageIds[0]].original,null);
});
