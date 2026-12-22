import assert from 'node:assert/strict';
import test from 'node:test';
import { harness, admin, user } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';
import { isApiQueryValue } from '@helpy/contracts';

async function fixture(t, extra=0, f5=true) {
  const h=harness({supportRequestPhotoLimit:5});
  if(f5){
    await h.completed();
    await h.ok('master:master',{type:'request_repayment',id:'repayment',amount:50n,confirmed:true});
    await h.assigned('card','other');
    await h.ok('client:client',{type:'open_resolution',jobId:'other',id:'case',evidence:[]});
    await h.ok('client:client',{type:'request_support',id:'opened',reason:'Synthetic',photoIds:[],attachmentSetId:null});
    await h.ok('admin',{type:'support',id:'support',userId:'client',userRole:'client',basis:'contact',basisId:'opened'});
    await h.ok('master2:master',{type:'request_support',id:'pending',reason:'Synthetic',photoIds:[],attachmentSetId:null});
  }
  await h.ok('admin',{type:'publish_policy',expectedVersion:h.config.version,policy:{...h.config,version:'future',effectiveAt:101}});
  h.repository.state.users.admin={...user('admin','client'),displayName:'Synthetic Administrator'};
  for(let i=0;i<extra;i++)h.repository.state.users[`other-user-${i}`]=user(`other-user-${i}`,'client');
  const db=new LocalDatabase(':memory:',{f5});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db);
  const save=async id=>assert.equal((await repository.transact(id,'fixture',id,'return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  await save('seed');await repository.read();
  const stats={statements:0,returnedRows:0,bytes:0,queries:[]},batch=db.batch.bind(db);
  db.batch=async statements=>{const result=await batch(statements);stats.statements+=statements.length;stats.returnedRows+=result.reduce((sum,row)=>sum+row.results.length,0);stats.bytes+=Buffer.byteLength(JSON.stringify(result));stats.queries.push(...statements.map(s=>s.sql));return result;};
  const full={read:()=>repository.read()};
  const read=(repo=repository,auth=h.ports.auth,session='admin')=>query(repo,auth,h.clock,session,{type:'session'},h.ports);
  const measure=async fn=>{Object.assign(stats,{statements:0,returnedRows:0,bytes:0,queries:[]});const value=await fn();return {value,...stats};};
  return {h,db,repository,full,read,measure,save};
}

test('P01 Admin session reads canonical work counts without restoring unrelated aggregates',async t=>{
  const f=await fixture(t,1000);
  const initial=f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  const before=await f.measure(()=>f.read(f.full));
  const after=await f.measure(()=>f.read());
  assert.equal(after.value.ok,true);assert.ok(isApiQueryValue(after.value.value));
  assert.deepEqual(after.value,before.value);
  assert.deepEqual(after.value.value.work,{support:3,finance:1,inbox:1});
  assert.equal(after.value.value.displayName,'Synthetic Administrator');
  assert.equal(after.statements,5);assert.ok(after.returnedRows<=7);
  assert.ok(after.bytes<before.bytes/10);
  assert.ok(after.queries.every(sql=>!/(?:FROM|JOIN) (?:jobs|offers|job_financials|payment_operations|deliveries|retention_records|operation_receipts|catalog_items|catalog_revisions)\b/i.test(sql)));
  assert.equal(f.db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision,initial);
  const plan=f.db.sqlite.prepare('EXPLAIN QUERY PLAN SELECT sender FROM chat_messages WHERE chat_id=? ORDER BY position DESC LIMIT 1').all('support');
  assert.ok(plan.some(row=>/USING INDEX.*chat_messages/.test(row.detail)),JSON.stringify(plan));
  console.log(JSON.stringify({type:'session',session:'admin',before:{statements:before.statements,returnedRows:before.returnedRows,bytes:before.bytes},after:{statements:after.statements,returnedRows:after.returnedRows,bytes:after.bytes}}));
});

test('P01 Admin work counts distinguish unread from unanswered, support and finance',async t=>{
  const f=await fixture(t);const h=f.h;
  const verify=async(expected)=>{assert.deepEqual(await f.read(),await f.read(f.full));assert.deepEqual((await f.read()).value.work,expected);};
  await verify({support:3,finance:1,inbox:1});
  const send=(actor,id)=>h.ok(actor,{type:'message',id,chatId:'support',original:'Synthetic',photoIds:[],sender:actor==='admin'?'helpy':'user'});
  await send('admin','answer');await f.save('answer');await verify({support:2,finance:1,inbox:1});
  await send('client:client','followup');await f.save('followup');await verify({support:3,finance:1,inbox:1});
  await h.ok('admin',{type:'mark_chat_read',chatId:'support',messageIds:['followup']});await f.save('read');await verify({support:3,finance:1,inbox:1});
  await h.ok('admin',{type:'close_support',chatId:'support'});await f.save('close');await verify({support:2,finance:1,inbox:1});
  await h.ok('admin',{type:'close_repayment',requestId:'repayment',reason:'Synthetic closed'});await f.save('repayment-closed');await verify({support:1,finance:0,inbox:1});
  await h.ok('master:master',{type:'submit_result',jobId:'other',explanation:'Completed work',photoIds:[]});
  await h.ok('client:client',{type:'accept_work',jobId:'other',accepted:true,explanation:''});
  await h.ok('master:master',{type:'complete',jobId:'other'});await f.save('case-closed');await verify({support:1,finance:0,inbox:0});
});

test('P01 Admin session checks current authority and masks all work outside its role',async t=>{
  const f=await fixture(t);
  for(const permissions of [[],['support'],['finance'],['resolution'],['finance','support','resolution']]){
    const auth={authenticate:async()=>({ok:true,value:{...admin,permissions}})};
    assert.deepEqual(await f.read(f.repository,auth),await f.read(f.full,auth));
    const staff={authenticate:async()=>({ok:true,value:{...admin,userId:'staff',permissions}})};
    const actual=await f.read(f.repository,staff,'staff');
    assert.deepEqual(actual,await f.read(f.full,staff,'staff'));
    assert.equal(actual.value.work.inbox,permissions.includes('resolution')?0:null);
    assert.equal(actual.value.displayName,'staff');
  }
  let calls=0;
  const changed={authenticate:async()=>({ok:true,value:{...admin,permissions:++calls===1?admin.permissions:[]}})};
  const restricted=await f.read(f.repository,changed);assert.deepEqual(restricted.value.work,{support:null,finance:null,inbox:null});assert.equal(calls,2);
  calls=0;
  const revoked={authenticate:async()=>++calls===1?{ok:true,value:admin}:{ok:false,error:{code:'Unauthorized',detail:'revoked'}}};
  assert.equal((await f.read(f.repository,revoked)).error.code,'Unauthorized');assert.equal(calls,2);
  calls=0;
  const switched={authenticate:async()=>({ok:true,value:{...admin,userId:++calls===1?'admin':'staff'}})};
  assert.equal((await f.read(f.repository,switched)).error.code,'Unauthorized');
  const badPort={readAdminSession:async()=>({...await f.repository.readAdminSession('admin'),work:{support:-1,finance:1,inbox:1}})};
  assert.equal((await f.read(badPort)).ok,false);
});

test('P01 Admin session preserves repository admission, policy provenance and legacy F3 schema',async t=>{
  const legacy=await fixture(t,0,false);
  assert.deepEqual(await legacy.read(),await legacy.read(legacy.full));
  assert.deepEqual((await legacy.read()).value.work,{support:0,finance:0,inbox:0});
  const f=await fixture(t);
  const put=(key,value)=>f.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload').run(key,pack(value));
  const active={state:'active',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)};
  put('transfer:admission',{...active,state:'staged'});assert.equal((await f.read()).error.code,'RepositoryUnavailable');
  put('transfer:admission',active);assert.deepEqual(await f.read(),await f.read(f.full));
  f.h.clock.value=101;assert.deepEqual(await f.read(),await f.read(f.full));
  const corrupted={readAdminSession:async()=>{const state=await f.repository.readAdminSession('admin');return {...state,policies:state.policies.map(policy=>policy.version==='future'?{...policy,locales:['en']}:policy)};}};
  assert.equal((await f.read(corrupted)).error.code,'InvalidReference');
  put('transfer:retired',{});assert.equal((await f.read()).error.code,'RepositoryUnavailable');
});
