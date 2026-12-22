import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { prepare } from './f3-operation-fixtures.generated.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { LogicalTransfer } from '../dist/application/logical-transfer.js';
import { MediaRetentionExecution } from '../dist/application/media-retention.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1BackgroundProgress } from '../dist/infrastructure/d1/d1-background-progress.js';
import { D1PhotoMetadataStore } from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import { readBackgroundReadiness } from '../dist/infrastructure/d1/d1-background-readiness.js';
import { D1LogicalTransfer, logicalHash, validateLogicalContent } from '../dist/infrastructure/d1/d1-logical-transfer.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';

const ok=value=>({ok:true,value});
const client='client:client',master='master:master';
const migrations=['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'].map(name=>readFileSync(new URL(`../migrations/${name}`,import.meta.url),'utf8'));
function database(t){
  const db=new LocalDatabase(':memory:',{f5:true});
  for(const sql of migrations)db.sqlite.exec(sql);
  t.after(()=>db.close());
  return db;
}
async function seeded(t,h){
  const db=database(t),repository=new D1AtomicRepository(db);
  assert.equal((await repository.transact('fixture','fixture','fixture','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok,true);
  return {db,repository,core:new DomainCore({...h.ports,repository})};
}
const selectedCommands=['cancel','cancellation_response','open_resolution','decide_resolution','terminate_negotiation','review','hide_review','hide_history',
  'publish_policy','threshold','save_catalog','approve_text','approve_content_set','publish_catalog','translation_correction','profile','activate','switch_role','locale','inbox','feedback','support'];
for(const name of selectedCommands)test(`R3 D1 0009 command parity: ${name}`,async t=>{
  const f=await prepare('command',name);
  f.h.registerPhotos(f.session,f.input);
  const {db,repository,core}=await seeded(t,f.h);
  const full=new DomainCore({...f.h.ports,repository:{read:repository.read.bind(repository),receiptHint:repository.receiptHint.bind(repository),
    replay:repository.replay.bind(repository),transact:repository.transact.bind(repository)}});
  db.loseAck=true;
  const actual=await core.execute(f.session,'r3-command',f.input);
  assert.equal(actual.ok,true,JSON.stringify(actual,(_,value)=>typeof value==='bigint'?String(value):value));
  const expected=await f.h.core.execute(f.session,'r3-command',f.input);
  assert.deepEqual(actual,expected);
  assert.deepEqual(await full.replayCommand(f.session,'r3-command',f.input),actual);
  assert.deepEqual(await core.replayCommand(f.session,'r3-command',f.input),actual);
  assert.deepEqual(await repository.read(),await f.h.repository.read());
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('R3 cancellation and decision reserve keys across orders, including retired mutable rows',async t=>{
  const h=harness();
  await h.assigned('cash','prior');await h.assigned('cash','next');await h.assigned('cash','third');
  const cancel=(jobId,id)=>({type:'cancel',jobId,id,reason:'change',explanation:'no work',remainingWork:'',classification:'ordinary',evidence:[],confirmed:true});
  const response=jobId=>({type:'cancellation_response',jobId,workStopped:true,financialConsent:true,explanation:'no work'});
  const decision=(caseId,id,ref)=>({type:'decide_resolution',caseId,decision:{id,type:'mutual',reason:'confirmed',evidence:[ref],facts:{arrived:false,partialWork:false,voluntaryRefusalProven:false,acceptanceReviewed:false,historyReviewed:false}}});
  await h.ok(client,cancel('prior','historical'));
  await h.ok(master,response('prior'));
  await h.ok('admin',decision('case:historical','historical-decision','historical'));
  const {db,repository,core}=await seeded(t,h);
  assert.equal((await core.execute(client,'duplicate-cancel',cancel('next','historical'))).error.code,'Conflict');
  // Preserve the immutable birth/decision while removing the mutable case.
  db.sqlite.exec("BEGIN; UPDATE jobs SET resolution_id=NULL WHERE job_id='prior'; DELETE FROM resolution_cases WHERE case_id='case:historical'; COMMIT;");
  assert.equal((await core.execute(client,'duplicate-case',{type:'open_resolution',jobId:'third',id:'case:historical',evidence:[]})).error.code,'Conflict');
  assert.equal((await core.execute(client,'next-cancel',cancel('next','fresh'))).ok,true);
  assert.equal((await core.execute(master,'next-response',response('next'))).ok,true);
  const before=await repository.readEventCursor();
  assert.equal((await core.execute('admin','duplicate-decision',decision('case:fresh','historical-decision','fresh'))).error.code,'Conflict');
  assert.equal(await repository.readEventCursor(),before);
  assert.equal((await core.execute('admin','fresh-decision',decision('case:fresh','fresh-decision','fresh'))).ok,true);
});

test('R3 termination uses refusals and completion resets from other orders of the same master',async t=>{
  const h=harness();
  const terminate=jobId=>({type:'terminate_negotiation',jobId,masterId:'master',confirmed:true,reason:'change'});
  await h.published('prior-refusal');await h.offer('prior-refusal');await h.ok(master,terminate('prior-refusal'));
  await h.completed('cash','prior-reset');
  await h.published('target-refusal');await h.offer('target-refusal');
  const damaged=structuredClone(h.repository.state);delete damaged.refusals['withdraw:offer:prior-refusal:master'];
  const {core,repository}=await seeded(t,{...h,repository:{state:damaged}});
  assert.equal((await core.execute(master,'blocked-refusal',terminate('target-refusal'))).error.code,'InvalidReference');
  assert.equal((await repository.read()).refusalStreak.master,0);
  const clean=await seeded(t,h),actual=await clean.core.execute(master,'valid-refusal',terminate('target-refusal'));
  assert.deepEqual(actual,await h.execute(master,terminate('target-refusal'),'valid-refusal'));
  assert.equal((await clean.repository.read()).refusalStreak.master,1);
});

test('R3 exceptional completion keeps the master ledger and refusal reset in the same commit',async t=>{
  const h=harness();await h.completed('cash','own-history');await h.assigned('card','exceptional');
  await h.ok(client,{type:'accept_work',jobId:'exceptional',accepted:true,explanation:''});
  await h.ok(client,{type:'open_resolution',jobId:'exceptional',id:'exceptional-case',evidence:[]});
  h.clock.value=h.repository.state.jobs.exceptional.inactivityThreshold.deadline;
  const evidence=await h.reviewedCompletion('exceptional-case');
  const {core,repository,db}=await seeded(t,h);
  const decide={type:'decide_resolution',caseId:'exceptional-case',decision:{id:'exceptional-decision',type:'exceptional_completion',reason:'inspected',evidence,
    facts:{arrived:false,partialWork:false,voluntaryRefusalProven:false,acceptanceReviewed:true,historyReviewed:true}}};
  db.loseAck=true;
  const actual=await core.execute('admin','exceptional-op',decide);
  assert.equal(actual.ok,true);
  assert.deepEqual(actual,await h.execute('admin',decide,'exceptional-op'));
  assert.deepEqual(await repository.read(),await h.repository.read());
});

test('R3 support scopes keep the active lane, attachment proof and contact thread dependency',async t=>{
  const h=harness(),{core,repository}=await seeded(t,h);
  const send=(actor,id,command)=>core.execute(actor,id,command);
  assert.equal((await send(client,'prepare',{type:'prepare_support_attachments',id:'set'})).ok,true);
  const request={type:'request_support',id:'request',reason:'help',photoIds:[],attachmentSetId:'set'};
  assert.equal((await send(client,'submit',request)).ok,true);
  assert.equal((await send(client,'second',{...request,id:'second',attachmentSetId:null})).error.code,'Conflict');
  assert.equal((await send(client,'cancel-set',{type:'cancel_support_attachments',setId:'set'})).error.code,'InvalidTransition');
  assert.equal((await send('admin','open',{type:'support',id:'contact',basis:'contact',basisId:'request',userId:'client',userRole:'client'})).ok,true);
  assert.equal((await send(client,'withdraw',{type:'withdraw_support_request',requestId:'request'})).error.code,'InvalidTransition');
  assert.equal((await send(client,'third',{...request,id:'third',attachmentSetId:null})).error.code,'Conflict');
  assert.equal((await repository.read()).supportRequests.request.chatId,'contact');
});

test('R3 financial retention uses the target origin, preserves legal hold and never duplicates audit on replay',async t=>{
  const h=harness();await h.completed('cash','retained');
  const {repository}=await seeded(t,h),factId='financial:ledger:commission:retained';
  const fact=h.repository.state.retention[factId];h.clock.value=fact.deadline;
  let hold=true;
  const core=new DomainCore({...h.ports,repository,legalRetention:{...h.ports.legalRetention,restrictions:()=>ok({hold,notBefore:null})}});
  const command={type:'evaluate_retention',factId},initial=await core.execute('admin','retention',command);
  assert.equal(initial.value.outcome.assessment.eligibleForRetentionAction,false);
  const revision=await repository.admittedRevision();hold=false;
  const current=await core.execute('admin','retention',command);
  assert.deepEqual(current.value.events,initial.value.events);
  assert.equal(current.value.outcome.assessment.eligibleForRetentionAction,true);
  assert.equal(await repository.admittedRevision(),revision);
});

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
test('R3 media preflight never replaces the global negative proof before freeze or object erasure',async t=>{
  const h=harness();await h.completed('cash','media-job');
  h.repository.state.users.stranger.photoId='cross-resource-link';
  const {repository}=await seeded(t,h),metadata=new D1PhotoMetadataStore(repository,h.clock);
  for(const id of ['cross-resource-link','orphan-media']){
    const photo={id,ownerId:'client',format:'image/webp',businessRef:{kind:'job',id:'media-job'},present:true};
    assert.equal((await metadata.prepareUpload(`upload:${id}`,'client',id,photo,()=>ok(undefined),'client')).ok,true);
  }
  h.clock.value=h.repository.state.retention['evidence:media-job'].deadline;
  const erased=[];
  const runner=new MediaRetentionExecution(repository,metadata,{async erase(id){erased.push(id);return ok(undefined);},async head(){return null;},async read(){return null;}},
    {...h.ports.legalRetention,async withDeletion(_scope,run){return run();}},h.clock,async value=>digest(value),
    async({photo})=>repository.operationTransaction({kind:'retention',jobId:photo.businessRef.id,mediaId:photo.id}));
  assert.equal((await runner.run('cross-resource-link')).error.code,'RetentionBlocked');
  assert.equal((await metadata.lifecycle('cross-resource-link')).state,'uploading');
  assert.deepEqual(erased,[]);
  assert.deepEqual(await runner.run('orphan-media'),ok('applied'));
  assert.equal((await metadata.lifecycle('orphan-media')).state,'erased');
  assert.deepEqual(erased,['orphan-media']);
});

test('R3 overflow never reads a snapshot and rotates into financial work while blocked deadlines remain',async t=>{
  const h=harness({initialDuration:20,paymentSelectionTimeout:10});
  await h.published('due-seed');await h.reserved('pending');
  await h.ok(client,{type:'initiate_payment',jobId:'pending',id:'pending-operation',route:'card'});
  h.outcomes.set('unknown',{operationId:'pending-operation',amount:h.repository.state.jobs.pending.financial.fap,currency:'THB',status:'unknown'});
  // Clone an admitted candidate's canonical fixture; avoid O(n^2) setup work.
  const state=h.repository.state,seed=state.jobs['due-seed'];
  for(let n=0;n<514;n++){
    const id=`due-${String(n).padStart(4,'0')}`;
    state.jobs[id]={...structuredClone(seed),id};
    for(const event of state.events.filter(event=>event.context.jobId==='due-seed')){
      const replace=value=>typeof value==='string'?value.replaceAll('due-seed',id):Array.isArray(value)?value.map(replace):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,replace(v)])):value;
      const record=replace(event);
      record.id=`fixture:${n}:${event.id}`;record.operationId=`fixture:${n}:${event.operationId}`;
      record.timers=record.timers.map(timer=>({...timer,id:timer.id.replace('8:'+id,`${id.length}:${id}`)}));
      record.retentions=[];state.events.push(record);
    }
  }
  const {db,repository}=await seeded(t,h);h.clock.value=121;
  const options={media:false,translations:false,pushNotBefore:null,traversal:{capacity:2}};
  const first=await readBackgroundReadiness(repository,121,[],options);
  assert.equal(first.deadlines.length,2);
  assert.ok(first.window);
  const progress=new D1BackgroundProgress(db);
  // Leave the due reservation pending, and skip expensive validation of the
  // synthetic cloned candidates: here we assert discovery and durable rotation.
  const checkpoint=await progress.readForTick();
  assert.equal(await progress.advance(checkpoint.revision,null,121,[],{admission:checkpoint.admission,window:first.window}),true);
  let dispatches=0;
  const payments={...h.ports.payments,async capabilities(){return ok({providerId:'fixture',route:'card',kinds:['payment'],idempotentCreate:true,lookupByKey:true,authenticatedOutcomes:true,requestSeconds:5});},
    async reconcile(){return ok({state:'found',proof:'unknown',reference:'fixture',anomaly:null});},async dispatch(){dispatches++;throw new Error('Already observed');}};
  const runner=()=>composeBackground({...h.ports,repository,payments,notifications:{...h.ports.notifications,supportedChannels:[]}},db,2,'ab'.repeat(32));
  repository.read=()=>{throw new Error('No full snapshot on overflow');};
  const report=await runner().tick();
  assert.deepEqual(report,{status:'completed',code:'ok',outcomes:[{id:digest(['financial',{type:'operation',id:'pending-operation'}]),code:'financial_pending'}]});
  assert.equal(dispatches,0);
  assert.deepEqual((await progress.read()).window.after.deadlines,first.window.after.deadlines);
});

test('R3 notification overflow resumes by sequence and reaches the tail within its captured sweep',async t=>{
  const h=harness(),source=(await h.ok(client,{type:'feedback',id:'notification-seed',original:'hello'})).events[0];
  for(let n=0;n<133;n++)h.repository.state.events.push({...source,id:`event:${n}`,subjectId:`subject:${n}`,operationId:`notice:${n}`});
  const {core,repository}=await seeded(t,h),capacity=16;
  let window;
  const seen=new Set();
  for(let page=0;page<9;page++){
    const readiness=await readBackgroundReadiness(repository,h.clock.now(),['test-channel'],{
      media:false,translations:false,pushNotBefore:null,traversal:{capacity,window}});
    window=readiness.window;
    assert.ok(readiness.notifications.length<=capacity);
    for(const notification of readiness.notifications){assert.equal(seen.has(notification.eventId),false);seen.add(notification.eventId);}
    if(page===0){
      assert.equal(window.after.notifications.length,3);
      assert.equal((await core.execute(client,'arrived-during-sweep',{type:'feedback',id:'after-tail',original:'after'})).ok,true);
    }
  }
  assert.equal(seen.size,134);
  assert.ok(seen.has('event:132'));
  assert.equal(window.after.notifications,undefined);
});

test('R3 financial discovery excludes backoff, then admits the same retry generation',async t=>{
  const h=harness();await h.completed('card','retry-payout');
  const attemptId='first-payout-attempt',jobId='retry-payout';
  await h.ok('admin',{type:'start_payout',jobId,attemptId});
  h.outcomes.set('failed-payout',{operationId:attemptId,amount:h.repository.state.payouts[jobId].amount,currency:'THB',status:'failed'});
  await h.ok('admin',{type:'payout_outcome',jobId,proof:'failed-payout'});
  const {repository}=await seeded(t,h),options={media:false,translations:false,pushNotBefore:null};
  assert.deepEqual((await readBackgroundReadiness(repository,h.clock.now()+59,[],options)).financial,[]);
  assert.deepEqual((await readBackgroundReadiness(repository,h.clock.now()+60,[],options)).financial,[{type:'payout',id:jobId,index:1}]);
});

for(const format of ['legacy','r4-window','r5-window'])test(`${format} checkpoint round-trips through logical transfer and rejects a different admission`,async t=>{
  const h=harness();for(const user of Object.values(h.repository.state.users))user.photoId=null;
  const {db}=await seeded(t,h),targetDb=database(t);
  const legal={...h.ports.legalRetention,async withRestoreAdmission(_snapshot,_target,run){return run();}};
  const actor={userId:'transfer-admin',role:'admin',permissions:['portability']};
  const service=new LogicalTransfer({...h.ports.auth,async authenticate(){return ok(actor);}},h.clock,logicalHash,validateLogicalContent,h.ports.repaymentFormats);
  const source=new D1LogicalTransfer(db,h.clock,legal),target=new D1LogicalTransfer(targetDb,h.clock,legal);
  const objects={async identity(){return null;},async read(){return null;},async restore(){throw new Error('No media');}};
  const progress=new D1BackgroundProgress(db),targetProgress=new D1BackgroundProgress(targetDb);
  const window=format==='legacy'?undefined:{next:'financial',after:format==='r4-window'?
    {deadlines:[121,'due-0100'],notifications:[43,'["client","test-channel"]']}:
    {deadlines:[0,'due-0100',121,144],financial:[2,'["payout","job"]',140],retention:[0,'audit:old',121,141],media:[0,'old-m',142],reminders:[0,'old-job',143]}};
  const traversal=window?{window}:{};
  assert.equal(await progress.advance(0,null,100,[],traversal),true);
  const stale=await progress.readForTick(),archive=await service.export('admin','r3-port',source,objects);
  assert.equal(archive.ok,true);
  assert.equal((await service.restore('admin',archive.value,target,objects,source)).ok,true);
  assert.deepEqual(await targetProgress.read(),{revision:1,cursor:null,...traversal});
  assert.equal(await targetProgress.advance(stale.revision,null,100,[],{admission:stale.admission,...traversal}),false);
  const live=await targetProgress.readForTick();
  assert.equal(await targetProgress.advance(live.revision,null,100,[],{admission:live.admission,...traversal}),true);
  assert.throws(()=>validateLogicalContent({...archive.value.content,transport:{...archive.value.content.transport,background:{...archive.value.content.transport.background,window:{next:'unknown',after:{}}}}}));
  assert.throws(()=>validateLogicalContent({...archive.value.content,transport:{...archive.value.content.transport,background:{...archive.value.content.transport.background,window:{next:'media',after:{media:[0,'old',121,144]}}}}}));
});

test('R4 aggregate overflow rotates across lanes and survives a restart under sustained inserts',async t=>{
  const h=harness({initialDuration:20});await h.published('due');
  const source=(await h.ok(client,{type:'feedback',id:'notice',original:'hello'})).events[0];
  h.repository.state.events.push({...source,id:'old-notice',subjectId:'old-feedback',operationId:'old-operation'});
  const {db,core,repository}=await seeded(t,h),capacity=2;
  const pages=[];
  for(let n=0;n<6;n++){
    const progress=new D1BackgroundProgress(db),checkpoint=await progress.readForTick();
    const page=await readBackgroundReadiness(new D1AtomicRepository(db),121,['test-channel'],{
      media:false,translations:false,pushNotBefore:null,traversal:{capacity,window:checkpoint.window,admission:checkpoint.admission}});
    pages.push(page);
    assert.ok(page.window);
    assert.ok(page.deadlines.length+page.notifications.length<=capacity);
    assert.equal(await progress.advance(checkpoint.revision,null,121,[],{admission:checkpoint.admission,window:page.window}),true);
    assert.equal((await core.execute(client,`notice-op-${n}`,{type:'feedback',id:`notice-${n}`,original:'new'})).ok,true);
  }
  assert.equal(pages[0].deadlines[0].jobId,'due');
  assert.equal(pages[0].window.after.deadlines,undefined);
  assert.ok(pages[1].notifications.length);
  assert.ok(pages.slice(1).some(page=>page.notifications.some(item=>item.eventId==='old-notice')));
  assert.equal(await repository.admittedRevision(),7);
});

test('R5 bounded lanes drain the original pass with backdated arrivals ahead of the persisted cursor',async t=>{
  const h=harness({initialDuration:20,paymentSelectionTimeout:10});
  async function add(id){
    await h.published(`${id}-due`);
    await h.reserved(`${id}-reserved`);
    await h.ok(client,{type:'initiate_payment',jobId:`${id}-reserved`,id:`${id}-payment`,route:'card'});
    if(id==='z'){
      h.outcomes.set('z-unknown',{operationId:'z-payment',amount:h.repository.state.jobs[`${id}-reserved`].financial.fap,currency:'THB',status:'unknown'});
      await h.ok('admin',{type:'payment_outcome',jobId:`${id}-reserved`,proof:'z-unknown'});
    }
    await h.assigned('cash',`${id}-reminder`);
  }
  await add('a');await add('z');await h.completed('cash','media-origin');
  const mediaAt=h.repository.state.retention['evidence:media-origin'].deadline;
  const {db,repository}=await seeded(t,h),metadata=new D1PhotoMetadataStore(repository,h.clock);
  async function photo(id){
    const descriptor={id,ownerId:'client',format:'image/webp',businessRef:{kind:'job',id:'media-origin'},present:true};
    assert.equal((await metadata.prepareUpload(`upload:${id}`,'client',id,descriptor,()=>ok(undefined),'client')).ok,true);
  }
  await photo('a-photo');await photo('z-photo');
  const options={media:true,mediaLifecycleIndex:true,translations:false,pushNotBefore:null};
  const lanes=['deadlines','financial','retention','media','reminders'];
  async function read(lane,window,now=mediaAt){
    const progress=new D1BackgroundProgress(db),checkpoint=await progress.readForTick();
    const page=await readBackgroundReadiness(new D1AtomicRepository(db),now,[],{...options,traversal:{capacity:1,window,admission:checkpoint.admission}});
    assert.equal(await progress.advance(checkpoint.revision,null,now,[],{admission:checkpoint.admission,window:page.window}),true);
    assert.deepEqual((await new D1BackgroundProgress(db).readForTick()).window,page.window);
    return page;
  }
  const ids=(lane,page)=>page[lane].map(row=>typeof row==='string'?row:row.id??row.jobId);
  const windows={},first={};
  for(const lane of lanes){
    const page=await read(lane,{next:lane,after:{}});
    assert.ok(page.window.after[lane],lane);
    first[lane]=ids(lane,page);
    windows[lane]=page.window.after[lane];
  }
  const rolledBack=await read('financial',{next:'financial',after:{deadlines:windows.deadlines,retention:windows.retention}},100);
  assert.deepEqual(rolledBack.deadlines,[]);
  assert.deepEqual(rolledBack.window.after.deadlines,windows.deadlines);
  assert.deepEqual(rolledBack.window.after.retention,windows.retention);
  // Keep the durable photo audits while appending the new fixture jobs and their
  // exact provenance. The jobs and media arrive later with older wall time.
  const oldEvents=h.repository.state.events.length,oldKeys=new Set(Object.keys(h.repository.state.retention));
  h.clock.value=90;await add('b');await photo('b-photo');await photo('c-photo');
  assert.equal((await repository.transact('append-r5','fixture','append','return',state=>{
    for(const table of ['jobs','threads','messages'])for(const [id,value] of Object.entries(h.repository.state[table]))if(id.startsWith('b-')||id.includes(':b-'))state[table][id]=value;
    for(const [id,value] of Object.entries(h.repository.state.retention))if(!oldKeys.has(id)){state.retention[id]=value;state.retentionOrigins[id]=h.repository.state.retentionOrigins[id];}
    state.events.push(...h.repository.state.events.slice(oldEvents));return ok(null);
  })).ok,true);
  for(const lane of lanes){
    let after=windows[lane];const seen=new Set(first[lane]);
    for(let page=0;after&&page<256;page++){
      const current=await read(lane,{next:lane,after:{[lane]:after}},mediaAt+page%2);
      for(const id of ids(lane,current)){
        assert.ok(!seen.has(id),`${lane}: duplicate ${id}`);
        assert.ok(!id.startsWith('b-')&&!id.startsWith('c-')&&!id.includes('b-photo')&&!id.includes('c-photo'),`${lane}: admitted ${id} after tail`);
        seen.add(id);
      }
      after=current.window?.after[lane];
    }
    assert.equal(after,undefined,`${lane} never wrapped`);
    assert.ok(seen.size>1,lane);
    if(lane==='financial')assert.ok(seen.has('z-payment'));
    if(lane==='media')assert.deepEqual([...seen],['a-photo','z-photo']);
  }
});

test('R5 purge and translation windows resume at the same event tail after new work',async t=>{
  const h=harness();
  for(const id of ['a','z','late']){
    await h.published(id);await h.offer(id,'master2');
    await h.ok(client,{type:'message',id:`losing-${id}`,chatId:`chat:${id}:master2`,original:'old losing content',photoIds:[],sender:'user'});
    await h.reserved(id);
    if(id==='late')continue;
    await h.ok(client,{type:'cash',jobId:id});
    await h.ok(client,{type:'message',id:`selected-${id}`,chatId:`chat:${id}:master`,original:'selected original',photoIds:[],sender:'user'});
  }
  const {db,core}=await seeded(t,h);
  const retained=(id)=>db.sqlite.prepare('UPDATE chat_messages SET original=?,photo_ids_payload=? WHERE message_id=?').run('legacy losing content',pack([]),`losing-${id}`);
  // Model an older assigned database awaiting purge. Only discovery is in
  // scope here; it cannot authorize retention or object deletion.
  retained('a');retained('z');
  const options={media:false,translations:true,pushNotBefore:null};
  const page=(window)=>readBackgroundReadiness(new D1AtomicRepository(db),h.clock.now(),[],{...options,traversal:{capacity:1,window}});
  const firstPurge=await page({next:'purge',after:{}});assert.equal(firstPurge.purge[0].jobId,'a');
  const firstTranslation=await page({next:'translations',after:{}});assert.equal(firstTranslation.translations[0].messageId,'selected-a');
  assert.ok(firstPurge.window.after.purge);assert.ok(firstTranslation.window.after.translations);
  db.sqlite.prepare("UPDATE chat_messages SET original='',photo_ids_payload=? WHERE message_id IN ('losing-a','losing-z')").run(pack(null));
  h.clock.value+=1;
  assert.equal((await core.execute(client,'assign-after-tail',{type:'cash',jobId:'late'})).ok,true);
  assert.equal((await core.execute(client,'send-after-tail',{type:'message',id:'selected-late',chatId:'chat:late:master',original:'new original',photoIds:[],sender:'user'})).ok,true);
  retained('a');retained('z');retained('late');
  const purge=await page({next:'purge',after:firstPurge.window.after});
  const translations=await page({next:'translations',after:firstTranslation.window.after});
  assert.deepEqual(purge.purge.map(value=>value.jobId),['z']);assert.equal(purge.window.after.purge,undefined);
  assert.deepEqual(translations.translations.map(value=>value.messageId),['selected-z']);assert.equal(translations.window.after.translations,undefined);
});
