import {repaymentFormats} from '../dist/infrastructure/payment-formats.js';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {startStand} from './f5-stand.mjs';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {persistentBucket} from './f5-persistent-media.mjs';
import {TestLegalRetention} from './f5-legal-retention.mjs';
import {TestAdministrativeAuthority} from './f5-administrative-authority.mjs';
import {PersistentAdministrativeState} from './f5-persistent-admin-state.mjs';
import {PersistentFixtureSessions} from './f5-persistent-sessions.mjs';
import {BrowserApi} from '../../admin/src/infrastructure/browser-api.ts';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1LogicalTransfer,logicalHash,validateLogicalContent} from '../dist/infrastructure/d1/d1-logical-transfer.js';
import {R2PhotoStore,photoMetadataLookup} from '../dist/infrastructure/media/r2-photo-store.js';
import {D1PhotoMetadataStore} from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import {WorkerClock} from '../dist/infrastructure/clock/worker-clock.js';
import {LogicalTransfer,validateLogicalState} from '../dist/application/logical-transfer.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {pack,unpack} from '../dist/infrastructure/d1/d1-codec.js';
import {harness} from './f2-harness.mjs';
import {D1FinancialDispatch} from '../dist/infrastructure/d1/d1-financial-dispatch.js';
import {D1BackgroundProgress} from '../dist/infrastructure/d1/d1-background-progress.js';
import {FileAtomicRepository,FileFinancialDispatch,FilePhotoMetadata} from './f5-file-repository.mjs';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {PhotoApplicationService} from '../dist/application/photo-service.js';
import {CloudflareImageProcessor} from '../dist/infrastructure/media/cloudflare-image-processor.js';
import {LocalImages} from './f5-local-images.mjs';
import {syntheticPng} from './f5-image-fixture.mjs';
import {D1RecipientLocales} from '../dist/infrastructure/d1/d1-recipient-locales.js';
import {receiptNumbers} from '../dist/application/repayment-instructions.js';

const configuration={superadminId:'super',seats:2,sessionSeconds:3600,admissionSeconds:300,attemptLimit:3,attemptWindow:60};
async function setup(t){
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-logical-')),sourceDirectory=path.join(directory,'source'),stand=await startStand(sourceDirectory),clock=new WorkerClock();
  const sourceDb=new LocalDatabase(path.join(sourceDirectory,'state.sqlite'),{openExisting:true,f5:true}),repository=new D1AtomicRepository(sourceDb),legal=new TestLegalRetention(sourceDb,clock),source=new D1LogicalTransfer(sourceDb,clock,legal),objects=new R2PhotoStore(await persistentBucket(path.join(sourceDirectory,'objects')));
  const auth=new TestAdministrativeAuthority({...configuration,repository,clock,users:Object.keys((await repository.read()).users),sessionStore:new PersistentFixtureSessions(sourceDb,'address-stand-v1',3600),administrativeStore:new PersistentAdministrativeState(sourceDb,'integration-admin-v1',configuration,clock)});
  let validationError;
  const validate=content=>{try{validateLogicalContent(content);validateLogicalState(content.state,clock,content.receipts,repaymentFormats);}catch(error){validationError=error;throw error;}};
  const operator=(await stand.control('session',{fixture:'superadmin'})).token,transfer=new LogicalTransfer(auth,clock,logicalHash,validate,repaymentFormats),targets=[];
  t.after(async()=>{await stand.stop();for(const target of targets)if(target.db.sqlite.isOpen)target.db.close();if(sourceDb.sqlite.isOpen)sourceDb.close();await rm(directory,{recursive:true,force:true});});
  async function target(name){const db=new LocalDatabase(path.join(directory,`${name}.sqlite`),{f5:true}),store=new D1LogicalTransfer(db,clock,new TestLegalRetention(db,clock),'0007'),objects=new R2PhotoStore(await persistentBucket(path.join(directory,`${name}-objects`))),repository=new D1AtomicRepository(db);const value={db,store,objects,repository};targets.push(value);return value;}
  async function api(fixture){const value=new BrowserApi((url,options)=>fetch(`${stand.origin}${url}`,options));value.open((await stand.control('session',{fixture})).token);return value;}
  return {directory,stand,clock,sourceDb,repository,source,objects,operator,auth,transfer,target,api,get validationError(){return validationError?.stack;}};
}
const send=(api,id,command)=>api.command({operationId:id,command});
const diagnostic=result=>result.ok?'':JSON.stringify(result);

test('R51 D06 INT-11 receipt numbering and instruction sources survive logical restoration; forged snapshots cannot be admitted',{timeout:120000},async t=>{
  const f=await setup(t),admin=await f.api('superadmin');
  await send(admin,'transfer-agreement',{type:'agree_repayment',requestId:'support-repayment',amount:'100',method:'bank_transfer',agreementId:'transfer-agreement'});
  await send(admin,'transfer-receive',{type:'receive_repayment',requestId:'support-repayment',masterId:'master',amount:'100',receiptId:'transfer-receipt',agreementId:'transfer-agreement',actuallyReceived:true,evidence:'TEST INCOMING',incoming:{channel:'bank_transfer',reference:'TRANSFER-TEST-100'}});
  const copied=await f.transfer.export(f.operator,'finance-source-export',f.source,f.objects);assert.equal(copied.ok,true,diagnostic(copied));const archive=copied.value;
  assert.ok(receiptNumbers(archive.content.state).get('transfer-receipt')?.match(/^HP-\d{2}-\d{8}$/));
  const corrupt=structuredClone(archive),agreement=corrupt.content.state.events.find(value=>value.type==='operation:agree_repayment');agreement.proof.instruction.configuration.account='FORGED ACCOUNT';corrupt.contentDigest=await logicalHash(corrupt.content);corrupt.id=await logicalHash([1,corrupt.capturedAt,corrupt.revision,corrupt.contentDigest,corrupt.safetyDigest]);
  const rejected=await f.target('forged-financial-snapshot');assert.equal((await f.transfer.restore(f.operator,corrupt,rejected.store,rejected.objects,f.source)).error.code,'InvalidReference');assert.equal((await rejected.repository.read()).events.length,0);
  const target=await f.target('finance-source-restore');assert.equal((await f.transfer.restore(f.operator,archive,target.store,target.objects,f.source)).ok,true);const restored=await target.repository.read();
  assert.deepEqual(restored.ledger,archive.content.state.ledger);assert.deepEqual(restored.receipts,archive.content.state.receipts);assert.deepEqual(receiptNumbers(restored),receiptNumbers(archive.content.state));assert.deepEqual(restored.events.slice(0,archive.content.state.events.length),archive.content.state.events);
});

test('F5 PORT-03 INT-07/11 logical backup keeps exact canonical state, normalized replay receipts and real WebP, excludes credentials and gates the staged target until authorized cutover',{timeout:120000},async t=>{
  const f=await setup(t),client=await f.api('client');await send(client,'before-snapshot-locale',{type:'locale',locale:'ru'});
  const progress=new D1BackgroundProgress(f.sourceDb),sourceCheckpoint=await progress.readForTick();
  const window={next:'retention',after:{deadlines:[0,'before-publication',f.clock.now(),await f.repository.readEventCursor()]}};
  assert.equal(await progress.advance(sourceCheckpoint.revision,null,f.clock.now(),[],{admission:sourceCheckpoint.admission,window}),true);
   assert.equal((await new D1RecipientLocales(f.sourceDb).remember({userId:'super',role:'admin',permissions:[]},'th')).ok,true);
   const actor={userId:'client',role:'client',permissions:[]},a='transfer_A_123456',b='transfer_B_123456',locales=new D1RecipientLocales(f.sourceDb);
   await locales.remember(actor,'ru',{source:a,revision:1});await locales.remember(actor,'en',{source:b,revision:1});
  let release,begin;const begun=new Promise(resolve=>{begin=resolve;}),read=f.objects.read.bind(f.objects);let waited=false;
  f.objects.read=async id=>{if(!waited){waited=true;begin();await new Promise(resolve=>{release=resolve;});}return read(id);};
  const exporting=f.transfer.export(f.operator,'coherent-export',f.source,f.objects);await begun;
  await assert.rejects(send(client,'blocked-during-export',{type:'locale',locale:'th'}),error=>error.code==='RepositoryUnavailable');release();const result=await exporting;assert.equal(result.ok,true,result.ok?'':JSON.stringify({result,validation:f.validationError}));const archive=result.value;
  assert.equal(archive.content.state.users.client.locale,'ru');assert.ok(archive.content.photos.length>=2);assert.ok(archive.content.photos.every(value=>value.bytesHex?.startsWith('52494646')));
  const file=path.join(f.directory,'backup.logical');await writeFile(file,pack(archive),{mode:0o600});const restored=unpack(await readFile(file,'utf8'));assert.deepEqual(restored,archive);
  const serialized=pack(archive);for(const marker of [f.operator,'fixture-admin:','fixture-session:','receiptKey','verifier','TYPHOON_API_KEY','FINANCIAL_EXECUTION_KEY','diagnostics:slot'])assert.ok(!serialized.includes(marker));
  const target=await f.target('restored');assert.equal((await target.store.stage(archive,{userId:'super',role:'admin',permissions:['portability']})).ok,true);await assert.rejects(target.repository.read());
  const admitted=await f.transfer.restore(f.operator,restored,target.store,target.objects,f.source);assert.equal(admitted.ok,true,diagnostic(admitted));const state=await target.repository.read();
  const targetProgress=new D1BackgroundProgress(target.db),live=await targetProgress.readForTick();
  assert.deepEqual(live.window,window);assert.notEqual(live.admission,sourceCheckpoint.admission);
  assert.equal(await targetProgress.advance(live.revision,null,f.clock.now(),[],{admission:sourceCheckpoint.admission,window}),false);
   assert.equal((await new D1RecipientLocales(target.db).read('super','admin')).value,'th');
   const restoredLocales=new D1RecipientLocales(target.db);assert.equal((await restoredLocales.remember(actor,'ru',{source:a,revision:1})).ok,true);assert.equal((await restoredLocales.read('client','client')).value,'en');
   assert.equal((await restoredLocales.remember(actor,'th',{source:a,revision:2})).ok,true);assert.equal((await restoredLocales.read('client','client')).value,'th');
  for(const field of ['users','jobs','ledger','debt','payouts','obligations','messages','savedTranslations','chatPurges'])assert.deepEqual(state[field],archive.content.state[field]);
  assert.deepEqual(state.events.slice(0,archive.content.state.events.length),archive.content.state.events);assert.deepEqual(target.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  const h=harness(),ports={...h.ports,repository:target.repository,clock:f.clock,photos:photoMetadataLookup(new D1PhotoMetadataStore(target.repository,f.clock),target.objects)},core=new DomainCore(ports);
  assert.equal((await core.execute('client:client','before-snapshot-locale',{type:'locale',locale:'ru'})).ok,true);assert.equal((await target.repository.read()).events.filter(event=>event.operationId==='before-snapshot-locale').length,1);
  assert.equal((await core.execute('client:client','continued-after-restore',{type:'locale',locale:'th'})).ok,true);assert.equal((await target.repository.read()).users.client.locale,'th');
  await assert.rejects(f.repository.read());await assert.rejects(client.query({type:'session'}),error=>error.code==='Unauthorized');
  for(const photo of archive.content.photos){const bytes=await target.objects.read(photo.photo.id);assert.equal(Buffer.from(bytes).toString('hex'),photo.bytesHex);}
  assert.equal(f.stand.errors(),'');
});

test('F5 RET-07 INT-12 a pre-assignment backup cannot reopen erased nonselected originals/translations/receipts; a current sealed export contains none of that content',{timeout:120000},async t=>{
  const f=await setup(t),client=await f.api('client'),master=await f.api('master'),marker='SYNTHETIC LOSING CONTENT NEVER RESTORE';
  await send(client,'losing-original',{type:'message',id:'losing-original',chatId:'chat:conversation-job:master2',original:marker,photoIds:[],sender:'user'});await client.messageTranslation('losing-original','ru');
  const copied=await f.transfer.export(f.operator,'before-assignment',f.source,f.objects);assert.equal(copied.ok,true,diagnostic(copied));assert.ok(pack(copied.value).includes(marker));
  await send(master,'final-before-delete',{type:'final_application',jobId:'conversation-job',masterId:'master',confirmed:true,amount:'1000',recipientId:'client'});await send(client,'select-before-delete',{type:'select_master',jobId:'conversation-job',masterId:'master',confirmed:true,amount:'1000'});await send(client,'cash-delete',{type:'cash',jobId:'conversation-job'});
  const old=await f.target('unsafe-old'),refused=await f.transfer.restore(f.operator,copied.value,old.store,old.objects,f.source);assert.equal(refused.ok,false);assert.equal(refused.error.code,'RetentionBlocked');assert.equal((await old.repository.read()).events.length,0);
  const current=await f.transfer.export(f.operator,'after-assignment',f.source,f.objects);assert.equal(current.ok,true,diagnostic(current));assert.ok(!pack(current.value).includes(marker));
  const target=await f.target('safe-current');assert.equal((await f.transfer.restore(f.operator,current.value,target.store,target.objects,f.source)).ok,true);assert.equal((await target.repository.read()).messages['losing-original'].original,null);
});

test('F5 INT-11 PORT-03 corrupt/incomplete data, revocation during capture and unknown media writes never admit a target',{timeout:120000},async t=>{
  const f=await setup(t),copied=await f.transfer.export(f.operator,'valid-export',f.source,f.objects);assert.equal(copied.ok,true,diagnostic(copied));
  const corrupt=structuredClone(copied.value);corrupt.content.state.users.client.locale='th';const rejected=await f.target('corrupt');assert.equal((await f.transfer.restore(f.operator,corrupt,rejected.store,rejected.objects,f.source)).ok,false);assert.equal((await rejected.repository.read()).events.length,0);
  const target=await f.target('missing-media'),restore=target.objects.restore.bind(target.objects);let lost=true;
  target.objects.restore=async(...args)=>{if(lost){lost=false;await restore(...args);return {ok:false,error:{code:'RepositoryOutcomeUnknown',detail:'RepositoryOutcomeUnknown'}};}return restore(...args);};
  assert.equal((await f.transfer.restore(f.operator,copied.value,target.store,target.objects,f.source)).error.code,'RepositoryOutcomeUnknown');await assert.rejects(target.repository.read());
  target.objects.restore=restore;assert.equal((await f.transfer.restore(f.operator,copied.value,target.store,target.objects,f.source)).ok,true);assert.ok((await target.repository.read()).users.client);
});

test('F5 PORT-02/03 alternative durable file repository continues the same domain, serializes independent writers and preserves financial quarantine after reopen',{timeout:120000},async t=>{
  const f=await setup(t),progress=new D1BackgroundProgress(f.sourceDb),checkpoint=await progress.readForTick();
  const window={next:'notifications',after:{media:[0,'held-photo',await f.repository.readEventCursor()]}};
  assert.equal(await progress.advance(checkpoint.revision,null,f.clock.now(),[],{admission:checkpoint.admission,window}),true);
  const copied=await f.transfer.export(f.operator,'file-qualification',f.source,f.objects);assert.equal(copied.ok,true,diagnostic(copied));
  const archive=copied.value,file=path.join(f.directory,'alternative.store'),actor={userId:'super',role:'admin',permissions:['portability']};
  const repository=new FileAtomicRepository(file,f.clock,new TestLegalRetention(f.sourceDb,f.clock)),metadata=new FilePhotoMetadata(repository);
  assert.equal((await repository.stage(archive,actor)).ok,true);await assert.rejects(repository.read());assert.equal((await repository.activate(archive,actor,(await f.source.current(archive.id)).value.legalFacts)).ok,true);
  assert.deepEqual((await new FileAtomicRepository(file,f.clock,new TestLegalRetention(f.sourceDb,f.clock)).raw()).transport.background.window,window);
  const h=harness(),core=new DomainCore({...h.ports,repository,clock:f.clock,photos:photoMetadataLookup(metadata,f.objects)});
  const photoService=new PhotoApplicationService(repository,h.ports.auth,metadata,f.objects,new CloudflareImageProcessor(new LocalImages()),async bytes=>createHash('sha256').update(bytes).digest('hex'),f.clock);
  const photo=await photoService.store('client:client','file-photo-operation','file-profile-photo',{kind:'profile',id:'client'},'image/png',syntheticPng);assert.equal(photo.ok,true,diagnostic(photo));
  const media=await photoService.read('client:client','file-profile-photo');assert.equal(media.ok,true);assert.equal(Buffer.from(media.value.bytes).toString('ascii',8,12),'WEBP');
  assert.equal((await photoService.store('client:client','file-photo-operation','file-profile-photo',{kind:'profile',id:'client'},'image/png',syntheticPng)).ok,true);
  assert.equal((await new FilePhotoMetadata(new FileAtomicRepository(file,f.clock)).find('file-profile-photo')).present,true);
  assert.equal((await core.execute('client:client','file-locale',{type:'locale',locale:'ru'})).ok,true);
  const independent=new FileAtomicRepository(file,f.clock);
  assert.equal((await independent.read()).users.client.locale,'ru');assert.equal((await core.execute('client:client','file-locale',{type:'locale',locale:'ru'})).ok,true);
  const concurrent=await Promise.all(Array.from({length:6},(_,index)=>new DomainCore({...h.ports,clock:f.clock,repository:new FileAtomicRepository(file,f.clock)}).execute('client:client',`file-concurrent-${index}`,{type:'locale',locale:'th'})));
  assert.ok(concurrent.every(value=>value.ok),JSON.stringify(concurrent));
  const dispatch=new FileFinancialDispatch(repository),claimed=await dispatch.claim('file-attempt','provider','a'.repeat(64),'claim',f.clock.now(),f.clock.now()+5);assert.equal(claimed.ok,true);
  const observed=await dispatch.observe(claimed.value,'reference-one',false);assert.equal(observed.ok,true);
  assert.equal((await dispatch.observe(observed.value,'reference-two',false)).error.code,'ProviderConflict');
  const reopened=new FileFinancialDispatch(independent);assert.equal((await reopened.read('file-attempt')).value.blocked,true);
  const later=await reopened.claim('file-attempt','provider','a'.repeat(64),'new-claim',f.clock.now()+10,f.clock.now()+20);assert.equal(later.value.claimId,'claim');assert.equal(later.value.reference,'reference-one');
  const child=execFileSync(process.execPath,['--input-type=module','-e',`import {FileAtomicRepository,FileFinancialDispatch} from ${JSON.stringify(new URL('./f5-file-repository.mjs',import.meta.url).href)};import {WorkerClock} from ${JSON.stringify(new URL('../dist/infrastructure/clock/worker-clock.js',import.meta.url).href)};const r=new FileAtomicRepository(process.argv[1],new WorkerClock());const state=await r.read();const claim=await new FileFinancialDispatch(r).read('file-attempt');process.stdout.write(JSON.stringify({locale:state.users.client.locale,blocked:claim.value.blocked,events:state.events.filter(e=>e.operationId==='file-locale').length}));`,file],{encoding:'utf8'});
  assert.deepEqual(JSON.parse(child),{locale:'th',blocked:true,events:1});
  const crashScript=`import {FileAtomicRepository} from ${JSON.stringify(new URL('./f5-file-repository.mjs',import.meta.url).href)};import {WorkerClock} from ${JSON.stringify(new URL('../dist/infrastructure/clock/worker-clock.js',import.meta.url).href)};import {DomainCore} from ${JSON.stringify(new URL('../dist/application/domain-core.js',import.meta.url).href)};import {harness} from ${JSON.stringify(new URL('./f2-harness.mjs',import.meta.url).href)};const r=new FileAtomicRepository(process.argv[1],new WorkerClock());r.afterCommit=async()=>{process.stdout.write('committed\\n');await new Promise(()=>{setInterval(()=>{},1000);});};await new DomainCore({...harness().ports,repository:r,clock:new WorkerClock()}).execute('client:client','file-crash-locale',{type:'locale',locale:'en'});`;
  const processChild=spawn(process.execPath,['--input-type=module','-e',crashScript,file],{stdio:['ignore','pipe','pipe']});t.after(()=>{if(processChild.exitCode===null&&processChild.signalCode===null)processChild.kill('SIGKILL');});
  let errors='';processChild.stderr.on('data',bytes=>{errors+=bytes;});await Promise.race([once(processChild.stdout,'data'),once(processChild,'exit').then(()=>{throw new Error('Crash fixture exited: '+errors);})]);
  const closed=once(processChild,'close');processChild.kill('SIGKILL');await closed;assert.equal(errors,'');
  assert.equal((await independent.read()).users.client.locale,'en');assert.equal((await repository.recoverAbandonedLock(processChild.pid)).ok,true);
  assert.equal((await core.execute('client:client','file-crash-locale',{type:'locale',locale:'en'})).ok,true);assert.equal((await repository.read()).events.filter(value=>value.operationId==='file-crash-locale').length,1);
  const pin=await repository.capture('file-pin',actor);assert.equal(pin.ok,true);assert.equal((await reopened.claim('new','provider','b'.repeat(64),'claim',f.clock.now(),f.clock.now()+5)).error.code,'RepositoryUnavailable');assert.equal((await repository.release('file-pin')).ok,true);
  const exported=await f.transfer.export(f.operator,'file-back-to-d1',repository,f.objects);assert.equal(exported.ok,true,diagnostic(exported));
  const target=await f.target('file-roundtrip');assert.equal((await f.transfer.restore(f.operator,exported.value,target.store,target.objects,repository)).ok,true);
  assert.equal((await target.repository.read()).users.client.locale,'en');assert.equal((await new D1FinancialDispatch(target.db).read('file-attempt')).value.blocked,true);await assert.rejects(repository.read());
  assert.deepEqual(await target.objects.read('file-profile-photo'),media.value.bytes);
});

test('F5 INT-11 financial and runner checkpoints respect the source export pin and reopen unchanged',{timeout:120000},async t=>{
  const f=await setup(t),dispatch=new D1FinancialDispatch(f.sourceDb),progress=new D1BackgroundProgress(f.sourceDb),now=f.clock.now(),fingerprint='c'.repeat(64);
  const claim=await dispatch.claim('pinned-financial','provider',fingerprint,'first',now,now+5);assert.equal(claim.ok,true);assert.equal(await progress.advance(0,null,now,[]),true);
  const capture=await f.source.capture('checkpoint-pin',{userId:'super',role:'admin',permissions:['portability']});assert.equal(capture.ok,true);
  assert.equal((await dispatch.observe(claim.value,'external-reference',false)).error.code,'RepositoryUnavailable');
  assert.equal((await dispatch.claim('new-pinned','provider',fingerprint,'second',now,now+5)).error.code,'RepositoryUnavailable');
  await assert.rejects(progress.advance(1,null,now+1,[]));assert.equal((await dispatch.read('pinned-financial')).value.reference,null);assert.equal((await progress.read()).revision,1);
  assert.equal((await f.source.release('checkpoint-pin')).ok,true);assert.equal((await dispatch.observe(claim.value,'external-reference',false)).ok,true);assert.equal(await progress.advance(1,null,now+1,[]),true);
});

for(const component of ['receipts','photos','transport','objects','recipientLocales'])test(`F5 INT-11 staged ${component} corruption is refused before cutover`,{timeout:120000},async t=>{
  const f=await setup(t),copied=await f.transfer.export(f.operator,`corrupt-${component}`,f.source,f.objects);assert.equal(copied.ok,true,diagnostic(copied));const archive=copied.value,target=await f.target(`staged-${component}`);
  const activate=target.store.activate.bind(target.store);
  target.store.activate=async(...args)=>{
    if(component==='receipts')target.db.sqlite.prepare('DELETE FROM operation_receipts WHERE operation_id=(SELECT operation_id FROM operation_receipts LIMIT 1)').run();
    if(component==='photos')target.db.sqlite.prepare('UPDATE photo_metadata SET present=0 WHERE photo_id=(SELECT photo_id FROM photo_metadata LIMIT 1)').run();
    if(component==='transport')target.db.sqlite.prepare("UPDATE infrastructure_settings SET value_payload=? WHERE setting_key='maxStoredPhotoBytes'").run(pack(1));
    if(component==='recipientLocales')target.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)').run(await new D1RecipientLocales(target.db).key('client','client'),pack({userId:'client',role:'client',locale:'th'}));
    return activate(...args);
  };
  if(component==='objects'){const restore=target.objects.restore.bind(target.objects);target.objects.restore=async(...args)=>{const saved=await restore(...args);if(saved.ok){const photo=archive.content.photos[0];await target.objects.erase(photo.photo.id,photo.signatureDigest,'d'.repeat(64));}return saved;};}
  const result=await f.transfer.restore(f.operator,archive,target.store,target.objects,f.source);assert.equal(result.ok,false);await assert.rejects(target.repository.read());assert.ok((await f.repository.read()).users.client);
});

test('F5 RET-07/08 INT-11 restore admission requires the current source hold/notBefore/extension at the target authority, not merely an available legal port',{timeout:120000},async t=>{
  const f=await setup(t),copied=await f.transfer.export(f.operator,'legal-restore',f.source,f.objects);assert.equal(copied.ok,true,diagnostic(copied));
  const archive=copied.value,id=Object.keys(archive.content.state.retention).find(value=>value.startsWith('communication:')),sourceLegal=new TestLegalRetention(f.sourceDb,f.clock),target=await f.target('legal-target'),targetLegal=new TestLegalRetention(target.db,f.clock),notBefore=f.clock.now()+86400;
  assert.ok(id);assert.equal(sourceLegal.setRestrictions(id,true,notBefore).ok,true);assert.equal(sourceLegal.extend(id,archive.content.state.policies[0].version).ok,true);
  const refused=await f.transfer.restore(f.operator,archive,target.store,target.objects,f.source);assert.equal(refused.error.code,'RetentionBlocked');await assert.rejects(target.repository.read());assert.ok((await f.repository.read()).users.client);
  assert.equal(targetLegal.setRestrictions(id,true,notBefore).ok,true);assert.equal(targetLegal.extend(id,archive.content.state.policies[0].version).ok,true);
  const activate=target.store.activate.bind(target.store);target.store.activate=async(...args)=>{assert.equal(sourceLegal.setRestrictions(id,false).error.code,'Conflict');return activate(...args);};
  const restored=await f.transfer.restore(f.operator,archive,target.store,target.objects,f.source);assert.equal(restored.ok,true,diagnostic(restored));
  assert.equal(targetLegal.restrictions(id).value.hold,true);assert.equal(targetLegal.restrictions(id).value.notBefore,notBefore);assert.ok((await target.repository.read()).users.client);
});

test('F5 PORT-03 malformed related metadata is rejected before trusting even a recomputed archive digest',{timeout:120000},async t=>{
  const f=await setup(t),copied=await f.transfer.export(f.operator,'metadata-shape',f.source,f.objects);assert.equal(copied.ok,true,diagnostic(copied));
  const mutations=[content=>{content.transport.financialDispatch=[{id:'bad'}];},content=>{content.transport.photoLifecycles[0].scope={id:'bad'};},content=>{content.transport.background={revision:1,cursor:null,at:1,outcomes:[{id:'a'.repeat(64),code:'invented_success'}]};}];
  for(const [index,mutate]of mutations.entries()){
    const archive=structuredClone(copied.value);mutate(archive.content);archive.contentDigest=await logicalHash(archive.content);archive.id=await logicalHash([1,archive.capturedAt,archive.revision,archive.contentDigest,archive.safetyDigest]);
    const target=await f.target(`malformed-${index}`),result=await f.transfer.restore(f.operator,archive,target.store,target.objects,f.source);assert.equal(result.error.code,'InvalidReference');assert.equal((await target.repository.read()).events.length,0);
  }
});

test('F5 INT-11 activation commit without acknowledgement freezes the source and reconciles the same target without reseeding or reopening two active sources',{timeout:120000},async t=>{
  const f=await setup(t),copied=await f.transfer.export(f.operator,'unknown-cutover',f.source,f.objects);assert.equal(copied.ok,true,diagnostic(copied));const archive=copied.value,target=await f.target('unknown-activation'),activate=target.store.activate.bind(target.store);let lost=true;
  target.store.activate=async(...args)=>{const saved=await activate(...args);if(saved.ok&&lost){lost=false;return {ok:false,error:{code:'RepositoryOutcomeUnknown',detail:'RepositoryOutcomeUnknown'}};}return saved;};
  assert.equal((await f.transfer.restore(f.operator,archive,target.store,target.objects,f.source)).error.code,'RepositoryOutcomeUnknown');await assert.rejects(f.repository.read());assert.ok((await target.repository.read()).users.client);
  const repeated=await f.transfer.restore(f.operator,archive,target.store,target.objects,f.source);assert.equal(repeated.ok,true,diagnostic(repeated));await assert.rejects(f.repository.read());
  assert.equal((await target.repository.read()).events.filter(value=>value.type==='operation:logical_activate').length,1);assert.deepEqual(target.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('PASS5 RES-11 the serialized content bound is inclusive and an over-64-MiB restore never stages or damages its target',{timeout:120000},async t=>{
 const f=await setup(t),copied=await f.transfer.export(f.operator,'size-bound',f.source,f.objects);assert.equal(copied.ok,true,diagnostic(copied));
 const archive=copied.value,size=Buffer.byteLength(pack(archive.content));assert.doesNotThrow(()=>validateLogicalContent(archive.content,size));assert.throws(()=>validateLogicalContent(archive.content,size-1),error=>error.failure?.code==='RepositoryUnavailable');
 const limit=64*1024*1024,hostile=structuredClone(archive);
 const receipt={operationId:'hostile-size',actorId:'synthetic',signatureDigest:'sha256:'+'a'.repeat(64),result:{ok:true,value:''}};
 hostile.content.receipts.push(receipt);
 const padding=limit-Buffer.byteLength(pack(hostile.content));
 assert.ok(padding>0);
 receipt.result.value='x'.repeat(padding);
 assert.equal(Buffer.byteLength(pack(hostile.content)),limit);
 assert.doesNotThrow(()=>validateLogicalContent(hostile.content));
 receipt.result.value+='x';
 assert.equal(Buffer.byteLength(pack(hostile.content)),limit+1);
 assert.throws(()=>validateLogicalContent(hostile.content),error=>error.failure?.code==='RepositoryUnavailable');
 const target=await f.target('size-refused');let stages=0;const stage=target.store.stage.bind(target.store);target.store.stage=(...args)=>{stages++;return stage(...args);};
 const targetBefore=await target.repository.read();
 const refused=await f.transfer.restore(f.operator,hostile,target.store,target.objects,f.source);
 assert.equal(refused.ok,false);
 assert.equal(refused.error.code,'InvalidReference');
 assert.match(f.validationError,/Error: RepositoryUnavailable/);
 assert.match(f.validationError,/validateLogicalContent/);
 assert.deepEqual(await target.repository.read(),targetBefore);
assert.equal(stages,0);assert.equal((await target.repository.read()).events.length,0);assert.ok((await f.repository.read()).users.client);assert.deepEqual(target.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
