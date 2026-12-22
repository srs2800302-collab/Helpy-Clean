import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readBackgroundDeadlines,readBackgroundReadiness } from '../dist/infrastructure/d1/d1-background-readiness.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';
import { receiptNumbers } from '../dist/application/repayment-instructions.js';
import { D1BackgroundProgress } from '../dist/infrastructure/d1/d1-background-progress.js';
import { D1LogicalTransfer,logicalHash,validateLogicalContent } from '../dist/infrastructure/d1/d1-logical-transfer.js';
import { LogicalTransfer } from '../dist/application/logical-transfer.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';
import { withinRequest } from '../dist/infrastructure/request-execution-context.js';

const migration=readFileSync(new URL('../migrations/0008_p01_transaction_background_indexes.sql',import.meta.url),'utf8');
const addressedMigration=readFileSync(new URL('../migrations/0009_p01_addressed_work.sql',import.meta.url),'utf8');
const preference={type:'preferences',preference:{userId:'client',eventTypes:['chat_message'],channels:['test-channel'],soundRequested:false}};
const mobile='client:client';
const readinessOptions={media:true,translations:true,pushNotBefore:null};

async function fixture(t,h=harness()){
  const db=new LocalDatabase(':memory:',{f5:true}),repository=new D1AtomicRepository(db);
  t.after(()=>db.close());
  assert.equal((await repository.transact('seed','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  db.sqlite.exec(migration); // Upgrade populated v7 rather than requiring a clean install.
  db.sqlite.exec(addressedMigration);
  const core=new DomainCore({...h.ports,repository});
  const setting=(key,value)=>db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)').run(key,pack(value));
  return {db,repository,core,h,setting};
}

test('message and displayed chat read keep the global sequence, replay and lost acknowledgement',async t=>{
  const h=harness();await h.assigned('cash','addressed');
  const chatId=h.repository.state.jobs.addressed.chatId;
  const {db,core,repository}=await fixture(t,h);
  const full=new DomainCore({...h.ports,repository:{read:repository.read.bind(repository),receiptHint:repository.receiptHint.bind(repository),replay:repository.replay.bind(repository),transact:repository.transact.bind(repository)}});
  const tail=await repository.readEventCursor(),command={type:'message',chatId,id:'fresh-message',original:'hello there',photoIds:[],sender:'user'};
  db.loseAck=true;
  const sent=await core.execute(mobile,'message-addressed',command);
  assert.equal(sent.ok,true,JSON.stringify(sent));
  assert.deepEqual(await full.replayCommand(mobile,'message-addressed',command),sent);
  assert.deepEqual(await core.replayCommand(mobile,'message-addressed',command),sent);
  assert.equal((await core.execute(mobile,'duplicate-message',command)).error.code,'Conflict');
  const mark={type:'mark_chat_read',chatId,messageIds:[command.id]};
  const results=await Promise.all(['mark-a','mark-b'].map(id=>core.execute('master:master',id,mark)));
  assert.ok(results.every(x=>x.ok),JSON.stringify(results));
  assert.equal(results.flatMap(x=>x.value.events).length,1);
  assert.equal(await repository.readEventCursor(),tail+3);
  assert.equal((await repository.read()).events.filter(event=>event.type==='operation:mark_chat_read').length,1);
  db.sqlite.prepare("UPDATE users SET master_active=0 WHERE user_id='master'").run();
  assert.equal((await core.replayCommand('master:master','mark-a',mark)).error.code,'RoleInactive');
});

test('read targets use the displayed IDs and a historical message identity survives a missing projection',async t=>{
  const h=harness();await h.assigned('cash','working');await h.assigned('cash','different-chat');
  await h.ok('admin',{type:'inbox',id:'notice',recipientId:'client',original:'hello'});
  await h.message(mobile,'hello','working');
  const {db,core,repository}=await fixture(t,h);
  const notice={type:'mark_inbox_read',inboxIds:['notice'],eventIds:[]};
  const mark=await core.execute(mobile,'mark-inbox',notice);
  assert.equal(mark.ok,true,JSON.stringify(mark));
  assert.deepEqual(await core.replayCommand(mobile,'mark-inbox',notice),mark);
  assert.equal((await core.execute('stranger:client','wrong-user',notice)).error.code,'Unauthorized');
  const messageId=Object.keys(h.repository.state.messages)[0];
  db.sqlite.prepare('DELETE FROM chat_messages WHERE message_id=?').run(messageId);
  assert.equal((await core.execute(mobile,'old-id',{type:'message',chatId:'chat:different-chat:master',id:messageId,original:'hello',photoIds:[],sender:'user'})).error.code,'Conflict');
  const saved=await repository.read();assert.equal(saved.messages[messageId],undefined);
});

test('message admission observes revocation after external inspection and performs no write',async t=>{
  const h=harness();await h.assigned('cash','working');
  const {db,repository}=await fixture(t,h);
  const textSafety={async inspect(input){
    db.sqlite.prepare("UPDATE users SET client_active=0 WHERE user_id='client'").run();
    return h.ports.textSafety.inspect(input);
  }};
  const core=new DomainCore({...h.ports,repository,textSafety}),tail=await repository.readEventCursor();
  const result=await core.execute(mobile,'revoked-message',{type:'message',chatId:'chat:working:master',id:'revoked-id',original:'hello',photoIds:[],sender:'user'});
  assert.equal(result.error.code,'RoleInactive');assert.equal(await repository.readEventCursor(),tail);assert.equal((await repository.receiptHint('revoked-message')).value,false);
});

test('logical transfer rebuilds lookup proofs, preserves checkpoint, and gates addressed replay',async t=>{
  const h=harness(),success=value=>({ok:true,value});
  for(const user of Object.values(h.repository.state.users))user.photoId=null;
  const {core,db,repository}=await fixture(t,h),targetDb=new LocalDatabase(':memory:',{f5:true});
  t.after(()=>targetDb.close());targetDb.sqlite.exec(migration);targetDb.sqlite.exec(addressedMigration);
  const target=new D1AtomicRepository(targetDb);
  const legal={...h.ports.legalRetention,async withRestoreAdmission(_snapshot,_target,run){return run();}};
  const actor={userId:'transfer-admin',role:'admin',permissions:['portability']};
  const system=new LogicalTransfer({...h.ports.auth,async authenticate(){return success(actor);}},h.clock,logicalHash,validateLogicalContent,h.ports.repaymentFormats);
  const sourceStore=new D1LogicalTransfer(db,h.clock,legal),targetStore=new D1LogicalTransfer(targetDb,h.clock,legal);
  const objects={async identity(){return null;},async read(){return null;},async restore(){throw new Error('Empty media expected');}};
  const notice={type:'inbox',id:'ported-notice',recipientId:'client',original:'hello'};
  const read={type:'mark_inbox_read',inboxIds:[notice.id],eventIds:[]};
  assert.equal((await core.execute('admin','notice',notice)).ok,true);
  const receipt=await core.execute(mobile,'ported-read',read);assert.equal(receipt.ok,true);
  const hash='a'.repeat(64);assert.equal(await new D1BackgroundProgress(db).advance(0,hash,h.clock.now(),[]),true);
  const archive=await system.export('portability','export-r2',sourceStore,objects);assert.equal(archive.ok,true,JSON.stringify(archive.ok?null:archive));
  assert.equal((await targetStore.stage(archive.value,actor)).ok,true);
  const targetCore=new DomainCore({...h.ports,repository:target});
  assert.equal((await targetCore.replayCommand(mobile,'ported-read',read)).error.code,'RepositoryUnavailable');
  assert.equal((await system.restore('portability',archive.value,targetStore,objects,sourceStore)).ok,true);
  assert.deepEqual(await targetCore.replayCommand(mobile,'ported-read',read),receipt);
  assert.deepEqual((await targetCore.execute(mobile,'new-key-same-read',read)).value.events,[]);
  assert.deepEqual(await new D1BackgroundProgress(targetDb).read(),{revision:1,cursor:hash});
  assert.equal((await core.replayCommand(mobile,'ported-read',read)).error.code,'RepositoryUnavailable');
  assert.deepEqual(targetDb.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('R2 mixed deadlines, financial unknown verification and checkpoint retain independent work',async t=>{
  const h=harness({initialDuration:20,paymentSelectionTimeout:10});
  await h.reserved('pending');await h.ok(mobile,{type:'initiate_payment',jobId:'pending',id:'pending-operation',route:'card'});
  await h.published('due');
  h.outcomes.set('unknown-proof',{operationId:'pending-operation',amount:h.repository.state.jobs.pending.financial.fap,currency:'THB',status:'unknown'});
  const {db,repository}=await fixture(t,h);
  h.clock.value=121;
  const candidates=await readBackgroundReadiness(repository,h.clock.now(),[],readinessOptions);
  assert.deepEqual(candidates.financial,[{type:'operation',id:'pending-operation'}]);
  assert.deepEqual(candidates.deadlines.map(row=>row.jobId).sort(),['due','pending']);
  let dispatches=0;
  const payments={...h.ports.payments,async capabilities(){return {ok:true,value:{providerId:'synthetic-fixture',route:'card',kinds:['payment'],idempotentCreate:true,lookupByKey:true,authenticatedOutcomes:true,requestSeconds:5}};},async reconcile(){return {ok:true,value:{state:'found',proof:'unknown-proof',reference:'fixture-reference',anomaly:null}};},async dispatch(){dispatches++;throw new Error('Already observed');}};
  const runner=composeBackground({...h.ports,repository,payments,notifications:{...h.ports.notifications,supportedChannels:[]}},db,8,'ab'.repeat(32));
  const report=await runner.tick();
  assert.equal(report.status,'completed',JSON.stringify(report));
  assert.deepEqual(report.outcomes.map(row=>row.code).sort(),['PaymentOutcomeUnknown','applied','financial_pending']);
  assert.equal(dispatches,0);
  const state=await repository.read();assert.equal(state.jobs.due.state,'expired');assert.equal(state.jobs.pending.state,'reserved');
  assert.equal(state.jobs.pending.reservation.operations[0].status,'unknown');
  assert.equal((await new D1BackgroundProgress(db).read()).revision,1);
});

test('R2 reads 130 due generations without the R1 overflow fallback and resumes its cursor',async t=>{
  const h=harness({initialDuration:20});
  for(let n=0;n<130;n++)await h.published(`due-${n}`);
  const {db,repository}=await fixture(t,h);
  h.clock.value=121;
  assert.equal(await readBackgroundDeadlines(repository,121,[],{...readinessOptions,media:false,translations:false}),null);
  assert.equal((await readBackgroundReadiness(repository,121,[],readinessOptions)).deadlines.length,130);
  const runner=()=>composeBackground({...h.ports,repository,notifications:{...h.ports.notifications,supportedChannels:[]}},db,1);
  const first=await runner().tick(),next=await runner().tick();
  assert.equal(first.status,'completed');assert.equal(next.status,'completed');
  assert.notEqual(first.outcomes[0].id,next.outcomes[0].id);
  const checkpoint=await new D1BackgroundProgress(db).read();
  assert.equal(checkpoint.revision,2);assert.equal(checkpoint.cursor,next.outcomes[0].id);
  assert.equal(checkpoint.window.next,'financial');assert.equal(checkpoint.window.after.deadlines[2],121);
  assert.equal((await readBackgroundReadiness(repository,121,[],readinessOptions)).deadlines.length,128);
});

test('R2 numbers legacy receipts using the exact chronological proof and no unrelated orders',async t=>{
  const h=harness();await h.completed();
  const id='legacy-number';
  await h.ok('master:master',{type:'request_repayment',id,amount:1n,confirmed:true});
  await h.ok('admin',{type:'support',id:'repayment-chat',userId:'master',userRole:'master',basis:'repayment',basisId:id});
  await h.ok('admin',{type:'agree_repayment',requestId:id,amount:1n,method:'cash',agreementId:'agree'});
  await h.ok('admin',{type:'receive_repayment',requestId:id,masterId:'master',amount:1n,receiptId:'legacy-receipt',agreementId:'agree',actuallyReceived:true,evidence:''});
  const {events,retention,retentionOrigins}=h.repository.state,oldNumber=events.find(event=>event.type==='operation:receipt_number');
  events.splice(events.indexOf(oldNumber),1);delete retention['audit:'+oldNumber.id];delete retentionOrigins['audit:'+oldNumber.id];
  const {db,repository}=await fixture(t,h),runner=composeBackground({...h.ports,repository,notifications:{...h.ports.notifications,supportedChannels:[]}},db,4);
  assert.deepEqual((await readBackgroundReadiness(repository,h.clock.now(),[],readinessOptions)).legacyReceipts,['legacy-receipt']);
  const result=await runner.tick();assert.equal(result.status,'completed');assert.deepEqual(result.outcomes.map(row=>row.code),['applied']);
  assert.equal(receiptNumbers(await repository.read()).get('legacy-receipt'),oldNumber.facts.publicNumber);
  assert.deepEqual((await runner.tick()).outcomes,[]);
});

test('R2 repayment writes preserve receipt series, exact replay and owner ledger',async t=>{
  const h=harness();await h.completed();
  const {db,core,repository}=await fixture(t,h);
  for(const [index,id] of ['first-repayment','second-repayment'].entries()){
    const request={type:'request_repayment',id,amount:1n,confirmed:true};
    assert.equal((await core.execute('master:master',`request:${id}`,request)).ok,true);
    assert.equal((await core.execute('master:master',`overlap:${id}`,{...request,id:`conflict:${id}`})).error.code,'Conflict');
    assert.equal((await core.execute('admin',`support:${id}`,{type:'support',id:`chat:${id}`,userId:'master',userRole:'master',basis:'repayment',basisId:id})).ok,true);
    const agree={type:'agree_repayment',requestId:id,amount:1n,method:'cash',agreementId:`agree:${id}`};
    assert.equal((await core.execute('admin',`agree:${id}`,agree)).ok,true);
    const receive={type:'receive_repayment',requestId:id,masterId:'master',amount:1n,receiptId:`receipt:${id}`,agreementId:agree.agreementId,actuallyReceived:true,evidence:''};
    db.loseAck=true;
    const result=await core.execute('admin',`receive:${id}`,receive);
    assert.equal(result.ok,true,result.ok?'':JSON.stringify(result));
    assert.deepEqual(await core.replayCommand('admin',`receive:${id}`,receive),result);
    const state=await repository.read();assert.equal(receiptNumbers(state).get(receive.receiptId),`HP-70-0000000${index+1}`);
    assert.equal(state.debt.master,h.repository.state.debt.master-BigInt(index+1));
  }
});

test('R2 retention follows the original anchor and rechecks legal hold on replay',async t=>{
  const h=harness();
  const submitted=await h.ok('admin',{type:'inbox',id:'retained-notice',recipientId:'client',original:'hello'});
  const factId=`audit:${submitted.events[0].id}`;
  const {repository}=await fixture(t,h);
  h.clock.value=h.repository.state.retention[factId].deadline+1;
  let hold=true;
  const core=new DomainCore({...h.ports,repository,legalRetention:{...h.ports.legalRetention,restrictions(){return {ok:true,value:{hold,notBefore:null}};}}});
  const command={type:'evaluate_retention',factId},first=await core.execute('admin','evaluate-once',command);
  assert.equal(first.ok,true,first.ok?'':JSON.stringify(first));
  assert.equal(first.value.outcome.assessment.eligibleForRetentionAction,false);
  const cursor=await repository.readEventCursor();
  hold=false;
  const replay=await core.execute('admin','evaluate-once',command);
  assert.equal(replay.ok,true);
  assert.equal(replay.value.outcome.assessment.eligibleForRetentionAction,true);
  assert.deepEqual(replay.value.events,first.value.events);
  assert.equal(await repository.readEventCursor(),cursor);
});

test('settings preserve one ordered fact and original receipt under contention and lost acknowledgment',async t=>{
  const h=harness();await h.ok(mobile,{type:'locale',locale:'ru'});
  const {db,repository,core}=await fixture(t,h),initial=await repository.readEventCursor();
  db.loseAck=true;
  const responses=await Promise.all([
    core.execute(mobile,'same',preference),core.execute(mobile,'same',preference),core.execute(mobile,'other',preference),
  ]);
  assert.ok(responses.every(result=>result.ok),JSON.stringify(responses));
  assert.deepEqual(responses[0],responses[1]);
  assert.equal(await repository.readEventCursor(),initial+2);
  const state=await repository.read(),events=state.events.slice(initial);
  assert.deepEqual(new Set(events.map(event=>event.operationId)),new Set(['same','other']));
  for(const event of events){
    const [{id,fact}]=event.retentions;
    assert.deepEqual(state.retention[id],fact);
    assert.deepEqual(state.retentionOrigins[id],fact);
  }
  assert.deepEqual(await new DomainCore({...h.ports,repository:new D1AtomicRepository(db)}).replayCommand(mobile,'same',preference),responses[0]);
  assert.equal((await core.replayCommand(mobile,'same',{...preference,preference:{...preference.preference,soundRequested:true}})).error.code,'Conflict');
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('settings recheck revocation after external authentication and fail closed for bad provenance and receipts',async t=>{
  const h=harness();await h.ok(mobile,{type:'locale',locale:'ru'});
  const {core,db,repository}=await fixture(t,h),deactivate=()=>db.sqlite.prepare("UPDATE users SET client_active=0 WHERE user_id='client'").run();
  assert.equal((await core.execute(mobile,'preference',preference)).ok,true);
  const cursor=await repository.readEventCursor(),revision=await repository.admittedRevision();
  let calls=0;
  const guarded=new DomainCore({...h.ports,repository,auth:{...h.ports.auth,async authenticate(token){
    const auth=await h.ports.auth.authenticate(token);
    if(++calls===2)deactivate();
    return auth;
  }}});
  assert.equal((await guarded.replayCommand(mobile,'preference',preference)).error.code,'RoleInactive');
  assert.equal((await core.execute(mobile,'new-preference',preference)).error.code,'RoleInactive');
  db.sqlite.prepare("UPDATE users SET client_active=1 WHERE user_id='client'").run();
  db.sqlite.prepare("UPDATE notification_preferences SET sound_requested=1 WHERE user_id='client'").run();
  assert.equal((await core.execute(mobile,'bad-provenance',preference)).error.code,'RepositoryUnavailable');
  db.sqlite.prepare("UPDATE operation_receipts SET payload_chunk='broken' WHERE operation_id='preference'").run();
  assert.equal((await core.replayCommand(mobile,'preference',preference)).error.code,'RepositoryUnavailable');
  assert.equal(await repository.readEventCursor(),cursor);
  assert.equal(await repository.admittedRevision(),revision);
});

test('settings cannot bypass source pin, retirement, or the durable request commit fence',async t=>{
  const {core,db,repository,setting}=await fixture(t),revision=await repository.admittedRevision();
  const staleFence={async check(){return {key:'request:missing',claimId:'missing',now:1};}};
  assert.equal((await withinRequest(staleFence,()=>core.execute(mobile,'stale-request',preference))).error.code,'RepositoryUnavailable');
  setting('transfer:source-pin',{id:'frozen'});
  assert.equal((await core.execute(mobile,'pinned-write',preference)).error.code,'RepositoryUnavailable');
  assert.equal(await repository.admittedRevision(),revision);
  db.sqlite.prepare("DELETE FROM infrastructure_settings WHERE setting_key='transfer:source-pin'").run();
  setting('transfer:retired',{id:'retired'});
  assert.equal((await core.execute(mobile,'retired-write',preference)).error.code,'RepositoryUnavailable');
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM operation_receipts WHERE operation_id<>'seed'").get().n,0);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM notification_preferences').get().n,0);
});

test('deadline page retains timer generation, defers mixed work and refuses unavailable policy',async t=>{
  const h=harness({effectiveAt:1,initialDuration:20,paymentSelectionTimeout:10});
  await h.reserved('reserved');await h.published('published');
  const {db,repository}=await fixture(t,h),options={media:false,translations:false,pushNotBefore:null};
  const read=(now,channels=[])=>readBackgroundDeadlines(repository,now,channels,options);
  assert.deepEqual(await read(109),[]);
  assert.deepEqual(await read(110),[{kind:'reservation',jobId:'reserved',deadline:110,masterId:'master'}]);
  assert.deepEqual(await read(120),[
    {kind:'publication',jobId:'published',deadline:120,cycleIndex:0,policyVersion:h.config.version},
    {kind:'reservation',jobId:'reserved',deadline:110,masterId:'master'},
  ]);
  assert.equal(await read(120,['test-channel']),null);
  assert.equal(await readBackgroundDeadlines(repository,120,['fcm'],{...options,pushNotBefore:90}),null);
  assert.deepEqual(await readBackgroundDeadlines(repository,109,['fcm'],{...options,pushNotBefore:100}),[]);
  await assert.rejects(read(0),{message:'No effective policy'});
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
