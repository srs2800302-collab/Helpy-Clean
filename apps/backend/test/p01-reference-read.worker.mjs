import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness, user } from './f2-harness.mjs';
import { catalog } from './f2-fixtures.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { D1Diagnostics } from '../dist/infrastructure/d1/d1-diagnostics.js';
import { Diagnostics } from '../dist/application/diagnostics.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';
import { query } from '../dist/application/queries.js';
import { isApiQueryValue } from '@helpy/contracts';

test('P01 actual workerd/D1 scoped reference reads preserve results and do not write', async t => {
  const platform=await getPlatformProxy({configPath:new URL('../wrangler.jsonc',import.meta.url).pathname,persist:false,remoteBindings:false,envFiles:[]});
  t.after(()=>platform.dispose());
  const db=platform.env.DB;
  for(const name of ['0001_f3_base.sql','0002_f5_support_requests.sql','0003_f5_contact_support_basis.sql','0004_f5_saved_translations.sql','0005_f5_chat_content_purges.sql','0006_f5_repayment_methods.sql','0007_f5_device_push.sql']) {
    const sql=await readFile(new URL(`../migrations/${name}`,import.meta.url),'utf8');
    await db.batch(unstable_splitSqlQuery(sql).map(statement=>db.prepare(statement)));
  }
  const h=harness({supportRequestPhotoLimit:5});
  await h.completed('card');
  await h.assigned('card','pending-job');
  await h.ok('client:client',{type:'open_resolution',jobId:'pending-job',id:'pending-case',evidence:[]});
  await h.ok('client:client',{type:'request_support',id:'pending-support',reason:'Synthetic',photoIds:[],attachmentSetId:null});
  await h.ok('client:client',{type:'locale',locale:'ru'});
  await h.ok('client:client',{type:'preferences',preference:{userId:'client',role:'client',eventTypes:['chat_message'],channels:['test-channel'],soundRequested:false}});
  await h.ok('admin',{type:'publish_policy',expectedVersion:h.config.version,policy:{...h.config,version:'future',effectiveAt:101,supportRequestPhotoLimit:3}});
  for(let i=0;i<128;i++)h.repository.state.users[`p01-${i}`]=user(`p01-${i}`,'client');
  const authority={...h.ports.auth,async authenticate(token){return token==='root'?{ok:true,value:{userId:'root',role:'admin',administrativeLevel:'superadmin',permissions:[]}}:token==='auditor'?{ok:true,value:{userId:'auditor',role:'admin',permissions:['audit']}}:h.ports.auth.authenticate(token);}};
  const core=new DomainCore({...h.ports,auth:authority});
  const old=h.ports.repaymentMethods.find(method=>method.method==='cash');
  assert.equal((await core.execute('root','p01-config',{type:'configure_repayment_method',configuration:{...old,revision:'p01-cash',instruction:'SYNTHETIC TEST'},expectedRevision:old.revision})).ok,true);
  const seed=new D1AtomicRepository(db);
  assert.equal((await seed.transact('seed-reference','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  const batches=[];
  const instrumented={prepare:sql=>db.prepare(sql),async batch(statements){const result=await db.batch(statements);batches.push(result);return result;}};
  const repository=new D1AtomicRepository(instrumented);
  await repository.read();
  const full={read:()=>repository.read()};
  const measure=async(repo,type,session,details={},ports=h.ports)=>{
    batches.length=0;
    const value=await query(repo,authority,h.clock,session,{type,...details},ports);
    const rows=batches.flat();
    const metric=key=>rows.every(r=>Number.isFinite(r.meta?.[key]))?rows.reduce((sum,r)=>sum+r.meta[key],0):null;
    return {value,statements:rows.length,returnedRows:rows.reduce((sum,r)=>sum+r.results.length,0),rowsRead:metric('rows_read'),rowsWritten:metric('rows_written')};
  };
  const revision=async()=>await db.prepare("SELECT revision FROM repository_meta WHERE id='core'").first('revision');
  const beforeRevision=await revision();
  for(const [type,session] of [['public_catalog',''],['admin_catalog','admin'],['configuration',''],['configuration','client:client'],['admin_policy','admin'],['session','client:client'],['session','master:master'],['notification_settings','client:client'],['notification_settings','master:master'],['notification_settings','admin']]){
    const {value:expected,...before}=await measure(full,type,session);
    const {value:actual,...after}=await measure(repository,type,session);
    assert.equal(expected.ok,true);assert.deepEqual(actual,expected);
    assert.ok(after.statements<before.statements);assert.ok(after.returnedRows<before.returnedRows);
    if(after.rowsWritten!==null)assert.equal(after.rowsWritten,0);
    console.log(JSON.stringify({type,session,before,after,remoteD1Certified:false}));
  }
  {
    const {value:expected,...before}=await measure(full,'session','admin');
    const {value:actual,...after}=await measure(repository,'session','admin');
    assert.deepEqual(actual,expected);assert.equal(actual.ok,true);
    assert.deepEqual(actual.value.work,{support:1,finance:0,inbox:1});
    assert.equal(after.statements,5);assert.ok(after.returnedRows<before.returnedRows);
    if(after.rowsRead!==null)assert.ok(after.rowsRead<before.rowsRead);
    if(after.rowsWritten!==null)assert.equal(after.rowsWritten,0);
    console.log(JSON.stringify({type:'session',session:'admin',before,after,remoteD1Certified:false}));
  }
  {
    const {value:expected,...before}=await measure(full,'repayment_methods','root');
    const {value:actual,...after}=await measure(repository,'repayment_methods','root');
    assert.deepEqual(actual,expected);assert.equal(actual.ok,true);
    assert.equal(actual.value.methods.find(method=>method.method==='cash').revision,'p01-cash');
    assert.equal(after.statements,3);assert.ok(after.returnedRows<before.returnedRows);
    if(after.rowsRead!==null)assert.ok(after.rowsRead<before.rowsRead);
    if(after.rowsWritten!==null)assert.equal(after.rowsWritten,0);
    console.log(JSON.stringify({type:'repayment_methods',session:'root',before,after,remoteD1Certified:false}));
  }
  const tail=String(h.repository.state.events.length);
  for(const cursor of [null,tail]){
    const {value:expected,...before}=await measure(full,'notification_updates','admin',{after:cursor});
    const {value:actual,...after}=await measure(repository,'notification_updates','admin',{after:cursor});
    assert.deepEqual(actual,expected);assert.deepEqual(actual,{ok:true,value:{type:'notification_updates',after:tail,events:[]}});
    assert.equal(after.statements,2);assert.equal(after.returnedRows,2);
    if(after.rowsRead!==null)assert.ok(after.rowsRead<before.rowsRead);
    if(after.rowsWritten!==null)assert.equal(after.rowsWritten,0);
    console.log(JSON.stringify({type:'notification_updates',cursor,before,after,remoteD1Certified:false}));
  }
  for(const session of ['admin','client:client','master:master'])for(const cursor of [null,tail,String(Math.max(0,Number(tail)-20))]){
    const {value:expected,...before}=await measure(full,'addressed_updates',session,{after:cursor});
    const {value:actual,...after}=await measure(repository,'addressed_updates',session,{after:cursor});
    assert.deepEqual(actual,expected);assert.equal(actual.ok,true);
    assert.equal(after.statements,session==='admin'?2:5);
    if(after.rowsWritten!==null)assert.equal(after.rowsWritten,0);
    console.log(JSON.stringify({type:'addressed_updates',session,cursor,before,after,remoteD1Certified:false}));
  }
  await db.prepare("UPDATE users SET client_active=0 WHERE user_id='client'").run();
  assert.equal((await measure(repository,'addressed_updates','client:client',{after:tail})).value.error.code,'RoleInactive');
  await db.prepare("UPDATE users SET client_active=1 WHERE user_id='client'").run();
  {
    const sink=new D1Diagnostics(instrumented,16);
    const sample={correlationId:'a'.repeat(32),at:100,category:'database',operation:'read',outcome:'unavailable',code:'RepositoryUnavailable',durationMs:7,operationRef:null,eventRef:null,attemptRef:null};
    for(let i=0;i<12;i++)assert.equal((await sink.write({...sample,at:100+i})).ok,true);
    for(let i=0;i<64;i+=16)await db.batch(Array.from({length:16},(_,offset)=>db.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)').bind(`p01-unrelated:${i+offset}`,pack(i+offset))));
    const diagnostics=new Diagnostics(sink,()=>100000,()=>sample.correlationId,async()=> 'b'.repeat(64));
    const ports={...h.ports,diagnostics};
    const filter={from:0,to:1000,category:null,outcome:null,identifier:null,cursor:null,limit:5};
    const {value:expected,...before}=await measure(full,'admin_diagnostics','auditor',filter,ports);
    const {value:actual,...after}=await measure(repository,'admin_diagnostics','auditor',filter,ports);
    assert.deepEqual(actual,expected);assert.equal(actual.ok,true);assert.equal(actual.value.nextCursor,8);
    assert.equal(after.statements,2);assert.equal(after.returnedRows,13);
    if(after.rowsRead!==null)assert.ok(after.rowsRead<before.rowsRead);
    if(after.rowsWritten!==null)assert.equal(after.rowsWritten,0);
    const oldSlots=await db.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key LIKE 'diagnostics:slot:%'").all();
    const newSlots=await db.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key GLOB 'diagnostics:slot:*'").all();
    assert.deepEqual(newSlots.results.map(row=>row.value_payload).sort(),oldSlots.results.map(row=>row.value_payload).sort());
    console.log(JSON.stringify({type:'admin_diagnostics',before,after,slotRowsRead:{like:oldSlots.meta?.rows_read??null,glob:newSlots.meta?.rows_read??null},remoteD1Certified:false}));
  }
  assert.equal(await revision(),beforeRevision);
  h.clock.value=101;
  assert.equal((await query(repository,h.ports.auth,h.clock,'client:client',{type:'configuration'},h.ports)).value.supportRequestPhotoLimit,3);
  // Qualify proof-preserving scoped support reads with an opened request and
  // real messages, without disturbing the earlier reference measurements.
  await h.ok('admin',{type:'support',id:'p01-support-chat',userId:'client',userRole:'client',basis:'contact',basisId:'pending-support'});
  await h.ok('admin',{type:'message',chatId:'p01-support-chat',id:'p01-support-message',original:'Synthetic',photoIds:[],sender:'helpy'});
  const source=h.repository.state.events.find(e=>e.type==='chat_message'&&e.subjectId==='p01-support-message');assert.ok(source);
  h.repository.state.deliveries['p01-delivery']={id:'p01-delivery',eventId:source.id,recipientId:'client',recipientRole:'client',channel:'p01-channel',attempt:1,status:'requested'};
  assert.equal((await seed.transact('seed-provenance','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  for(const session of ['client:client','master:master','admin']){
    const {value:expected,...before}=await measure(full,'support_requests',session);
    const {value:actual,...after}=await measure(repository,'support_requests',session);
    assert.equal(expected.ok,true);assert.deepEqual(actual,expected);
    assert.equal(after.statements,8);assert.ok(after.returnedRows<before.returnedRows);
    if(after.rowsWritten!==null)assert.equal(after.rowsWritten,0);
    console.log(JSON.stringify({type:'support_requests',session,before,after,remoteD1Certified:false}));
  }
  await db.prepare("UPDATE support_requests SET user_id='stranger' WHERE request_id='pending-support'").run();
  assert.equal((await measure(repository,'support_requests','stranger:client')).value.error.code,'InvalidReference');
  await db.prepare("UPDATE support_requests SET user_id='client' WHERE request_id='pending-support'").run();
  // Support lifecycle signals use immutable operation context, not preferences.
  const lifecycleCursor=String(await repository.readEventCursor());
  await h.ok('admin',{type:'close_support',chatId:'p01-support-chat'});
  await h.ok('master:master',{type:'request_support',id:'p01-withdraw',reason:'Synthetic',photoIds:[],attachmentSetId:null});
  await h.ok('master:master',{type:'withdraw_support_request',requestId:'p01-withdraw'});
  await h.published('p01-wire-job');await h.offer('p01-wire-job');
  await h.message('client:client','Synthetic','p01-wire-job','master',{id:'p01-wire-message'});
  await h.message('master:master','Synthetic reply','p01-wire-job','master',{id:'p01-wire-reply'});
  await h.ok('client:client',{type:'mark_chat_read',chatId:'chat:p01-wire-job:master',messageIds:['p01-wire-reply']});
  await h.ok('master:master',{type:'mark_chat_read',chatId:'chat:p01-wire-job:master',messageIds:['p01-wire-message']});
  assert.equal((await seed.transact('seed-addressed-lifecycle','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  for(const session of ['client:client','master:master','admin','stranger:client','auditor']){
    const {value:expected,...before}=await measure(full,'addressed_updates',session,{after:lifecycleCursor});
    const {value:actual,...metrics}=await measure(repository,'addressed_updates',session,{after:lifecycleCursor});
    assert.deepEqual(actual,expected);assert.equal(actual.ok,true);assert.equal(isApiQueryValue(actual.value),true);
    const contains=(type,id)=>actual.value.events.some(event=>event.type===type&&event.resource?.id===id);
    assert.equal(contains('operation:close_support','p01-support-chat'),session==='admin'||session==='client:client');
    assert.equal(contains('operation:withdraw_support_request','p01-withdraw'),session==='admin'||session==='master:master');
    const jobParty=session==='client:client'||session==='master:master';
    assert.equal(contains('chat_message','chat:p01-wire-job:master'),jobParty);
    assert.equal(contains('operation:message','chat:p01-wire-job:master'),jobParty);
    assert.equal(contains('operation:mark_chat_read','chat:p01-wire-job:master'),jobParty);
    assert.equal(actual.value.events.filter(event=>event.type==='operation:mark_chat_read').length,jobParty?1:0);
    if(session==='stranger:client'||session==='auditor')assert.deepEqual(actual.value.events,[]);
    assert.equal(metrics.statements,session==='admin'||session==='auditor'?2:5);
    if(metrics.rowsWritten!==null)assert.equal(metrics.rowsWritten,0);
    console.log(JSON.stringify({type:'addressed_lifecycle',session,before,after:metrics,remoteD1Certified:false}));
  }
  const financialCursor=String(await repository.readEventCursor());
  await h.ok('admin',{type:'start_payout',jobId:'job',attemptId:'p01-addressed-payout'});
  const attempt=h.repository.state.payouts.job.attempts.at(-1);
  h.outcomes.set('p01-addressed-payout-proof',{operationId:attempt.id,amount:attempt.amount,currency:'THB',status:'success'});
  await h.ok('admin',{type:'payout_outcome',jobId:'job',proof:'p01-addressed-payout-proof'});
  await h.completed('cash','p01-financial-cash');
  await h.ok('master:master',{type:'request_repayment',id:'p01-addressed-repayment',amount:10n,confirmed:true});
  await h.ok('admin',{type:'support',id:'p01-addressed-repayment-chat',userId:'master',userRole:'master',basis:'repayment',basisId:'p01-addressed-repayment'});
  await h.ok('admin',{type:'agree_repayment',requestId:'p01-addressed-repayment',amount:10n,method:'cash',agreementId:'p01-addressed-agreement'});
  await h.ok('admin',{type:'receive_repayment',requestId:'p01-addressed-repayment',masterId:'master',amount:10n,receiptId:'p01-addressed-receipt',agreementId:'p01-addressed-agreement',actuallyReceived:true,evidence:''});
  assert.equal((await seed.transact('seed-addressed-financial','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  const financialRevision=await revision();
  for(const session of ['client:client','master:master','admin','stranger:client','auditor']){
    const {value:expected,...before}=await measure(full,'addressed_updates',session,{after:financialCursor});
    const {value:actual,...metrics}=await measure(repository,'addressed_updates',session,{after:financialCursor});
    assert.deepEqual(actual,expected);assert.equal(actual.ok,true);assert.equal(isApiQueryValue(actual.value),true);
    const contains=(type,id)=>actual.value.events.some(event=>event.type===type&&event.resource?.id===id);
    const jobParty=session==='client:client'||session==='master:master';
    assert.equal(contains('operation:complete','p01-financial-cash'),jobParty);
    assert.equal(contains('operation:payout_outcome','job'),session==='master:master'||session==='admin');
    assert.equal(contains('operation:receive_repayment','p01-addressed-repayment'),session==='master:master'||session==='admin');
    if(session==='stranger:client'||session==='auditor')assert.deepEqual(actual.value.events,[]);
    assert.equal(metrics.statements,session==='admin'||session==='auditor'?2:5);
    if(metrics.rowsWritten!==null)assert.equal(metrics.rowsWritten,0);
    console.log(JSON.stringify({type:'addressed_financial',session,before,after:metrics,remoteD1Certified:false}));
  }
  assert.equal(await revision(),financialRevision);
  await h.published('p01-link-primary','kitchen','assemble');await h.published('p01-link-secondary','bi-oven');
  assert.equal((await seed.transact('seed-personal-link','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  const personalCursor=String(await repository.readEventCursor());
  await h.ok('client:client',{type:'preferences',preference:{userId:'client',role:'client',channels:[],eventTypes:[],soundRequested:false}});
  await h.ok('master:master',{type:'preferences',preference:{userId:'master',role:'master',channels:[],eventTypes:[],soundRequested:false}});
  await h.ok('admin',{type:'preferences',preference:{userId:'admin',role:'admin',channels:[],eventTypes:[],soundRequested:false}});
  await h.ok('client:client',{type:'link_jobs',jobId:'p01-link-primary',linkedJobId:'p01-link-secondary'});
  await h.ok('client:client',{type:'hide_history',jobId:'job'});
  assert.equal((await seed.transact('seed-addressed-personal','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  const personalRevision=await revision();
  for(const [session,userId] of [['client:client','client'],['master:master','master'],['admin','admin'],['stranger:client',null],['auditor',null]]){
    const {value:expected,...before}=await measure(full,'addressed_updates',session,{after:personalCursor});
    const {value:actual,...metrics}=await measure(repository,'addressed_updates',session,{after:personalCursor});
    assert.deepEqual(actual,expected);assert.equal(actual.ok,true);assert.equal(isApiQueryValue(actual.value),true);
    const events=actual.value.events;
    assert.deepEqual(events.filter(e=>e.type==='operation:preferences').map(e=>e.resource),userId?[{kind:'account',id:userId}]:[]);
    assert.deepEqual(events.filter(e=>e.type==='operation:link_jobs').map(e=>e.resource),session==='client:client'?[null]:[]);
    assert.deepEqual(events.filter(e=>e.type==='operation:hide_history').map(e=>e.resource),session==='client:client'?[{kind:'job',id:'job'}]:[]);
    if(userId===null)assert.deepEqual(events,[]);
    assert.equal(metrics.statements,session==='admin'||session==='auditor'?2:5);
    if(metrics.rowsWritten!==null)assert.equal(metrics.rowsWritten,0);
    console.log(JSON.stringify({type:'addressed_personal_lifecycle',session,before,after:metrics,remoteD1Certified:false}));
  }
  assert.equal(await revision(),personalRevision);

  const configurationCursor=String(await repository.readEventCursor());
  await h.ok('client:client',{type:'locale',locale:'en'});
  const draft=catalog({approved:false,version:2}),key='test-catalog:2';
  await h.ok('admin',{type:'save_catalog',draft,expectedSequence:null});
  await h.ok('admin',{type:'approve_text',key,textId:'category:air',locale:'ru',sequence:1,revision:1});
  await h.ok('admin',{type:'approve_content_set',key,sequence:2,confirmed:true,revisions:draft.texts.map(text=>({textId:text.id,revision:text.revision}))});
  await h.ok('admin',{type:'publish_catalog',key,sequence:3});
  await h.ok('admin',{type:'translation_correction',oldCatalogKey:'test-catalog:1',newCatalogKey:key,textId:'category:air',sameMeaningConfirmed:true});
  await h.ok('admin',{type:'publish_policy',expectedVersion:'future',policy:{...h.config,version:'addressed-future',effectiveAt:102,supportRequestPhotoLimit:4}});
  assert.equal((await core.execute('root','p01-config-next',{type:'configure_repayment_method',configuration:{...old,revision:'p01-cash-next',instruction:'SYNTHETIC TEST NEXT'},expectedRevision:'p01-cash'})).ok,true);
  assert.equal((await seed.transact('seed-addressed-configuration','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  const configurationRevision=await revision();
  for(const [session,expected] of [
    ['client:client',['locale','publish_catalog','translation_correction','publish_policy']],
    ['master:master',['publish_catalog','translation_correction','publish_policy']],
    ['stranger:client',['publish_catalog','translation_correction','publish_policy']],
    ['admin',['save_catalog','approve_text','approve_content_set','publish_catalog','translation_correction','publish_policy']],
    ['root',['configure_repayment_method']],['auditor',[]],
  ]){
    const {value:reference,...before}=await measure(full,'addressed_updates',session,{after:configurationCursor});
    const {value:actual,...metrics}=await measure(repository,'addressed_updates',session,{after:configurationCursor});
    assert.deepEqual(actual,reference);assert.equal(actual.ok,true);assert.equal(isApiQueryValue(actual.value),true);
    assert.deepEqual(actual.value.events.map(e=>e.type),expected.map(type=>`operation:${type}`));
    assert.deepEqual(actual.value.events.map(e=>e.resource),expected.map(type=>type==='locale'?{kind:'account',id:'client'}:null));
    assert.equal(metrics.statements,session.includes(':')?5:2);
    if(metrics.rowsWritten!==null)assert.equal(metrics.rowsWritten,0);
    console.log(JSON.stringify({type:'addressed_configuration',session,before,after:metrics,remoteD1Certified:false}));
  }
  assert.equal(await revision(),configurationRevision);

  await db.prepare("UPDATE deliveries SET channel='fcm' WHERE delivery_id='p01-delivery'").run();
  const denied=await repository.claimDelivery('p01-delivery');assert.equal(denied.error.code,'RepositoryUnavailable');
  await db.prepare("UPDATE deliveries SET channel='p01-channel' WHERE delivery_id='p01-delivery'").run();
  batches.length=0;assert.deepEqual(await repository.claimDelivery('p01-delivery'),{ok:true,value:true});
  const claimRows=batches.flat(),claimMetric=key=>claimRows.every(row=>Number.isFinite(row.meta?.[key]))?claimRows.reduce((sum,row)=>sum+row.meta[key],0):null;
  assert.equal(claimRows.length,7);assert.deepEqual(await repository.claimDelivery('p01-delivery'),{ok:true,value:false});
  console.log(JSON.stringify({type:'claimDelivery',statements:claimRows.length,returnedRows:claimRows.reduce((sum,row)=>sum+row.results.length,0),rowsRead:claimMetric('rows_read'),rowsWritten:claimMetric('rows_written'),remoteD1Certified:false}));

});
