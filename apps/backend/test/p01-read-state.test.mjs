import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';

async function fixture(t){
  const h=harness();await h.completed('card');
  await h.ok('client:client',{type:'request_support',id:'request-one',reason:'Synthetic request',photoIds:[],attachmentSetId:null});
  await h.ok('admin',{type:'support',id:'support-one',userId:'client',userRole:'client',basis:'contact',basisId:'request-one'});
  await h.ok('admin',{type:'message',chatId:'support-one',id:'support-message',original:'Synthetic support reply',photoIds:[],sender:'helpy'});
  await h.ok('client:client',{type:'message',chatId:'support-one',id:'support-own',original:'Synthetic support answer',photoIds:[],sender:'user'});
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db);
  const seeded=await repository.transact('seed-read-state','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};});
  assert.equal(seeded.ok,true);
  const stats={statements:0,returnedRows:0,bytes:0,queries:[]},batch=db.batch.bind(db);
  db.batch=async statements=>{const result=await batch(statements);stats.statements+=statements.length;stats.returnedRows+=result.reduce((sum,row)=>sum+row.results.length,0);stats.bytes+=Buffer.byteLength(JSON.stringify(result));stats.queries.push(...statements.map(s=>s.sql));return result;};
  const read=(session,input,repo=repository)=>query(repo,h.ports.auth,h.clock,session,input,h.ports);
  const measure=async fn=>{Object.assign(stats,{statements:0,returnedRows:0,bytes:0,queries:[]});const value=await fn();return {value,...stats};};
  return {h,db,repository,read,measure};
}

test('P01 read_state retains canonical provenance and reduces unrelated reads',async t=>{
  const f=await fixture(t);
  const input={type:'read_state',eventIds:[],inboxIds:[]};
  for(const session of ['client:client','master:master','admin']){
    const before=await f.measure(()=>f.read(session,input,{read:()=>f.repository.read()}));
    const after=await f.measure(()=>f.read(session,input));
    assert.deepEqual(after.value,before.value,`${session} response`);
    // R6 keeps the entire journal in its physical order. The independently
    // profiled reader no longer has to materialize unrelated aggregates.
    assert.ok(after.statements<before.statements,`${session} statements`);
    assert.ok(after.returnedRows<before.returnedRows,`${session} returned rows`);
    assert.ok(after.bytes<before.bytes,`${session} payload`);
    assert.deepEqual(after.queries.filter(sql=>/\bFROM domain_events\b/.test(sql)),['SELECT * FROM domain_events ORDER BY event_sequence']);
    assert.ok(after.queries.every(sql=>/^SELECT\b/i.test(sql.trim())));
    console.log(JSON.stringify({type:'read_state',session,status:'QUERY_PROJECTION',statements:after.statements,returnedRows:after.returnedRows,bytes:after.bytes}));
  }
  const chat=await f.measure(()=>f.read('client:client',{type:'read_state',eventIds:[],inboxIds:[],chatId:'support-one'}));
  const full=await f.read('client:client',{type:'read_state',eventIds:[],inboxIds:[],chatId:'support-one'},{read:()=>f.repository.read()});
  assert.deepEqual(chat.value,full);
  assert.deepEqual(chat.value.value.chatMessages.map(value=>value.id),['support-message']);
});

test('P01 read_state retains current admission, participation and exact unread counts',async t=>{
  const f=await fixture(t);
  const initial=await f.read('client:client',{type:'read_state',eventIds:[],inboxIds:[]});
  assert.equal(initial.ok,true);
  assert.equal(initial.value.dialogs.some(dialog=>dialog.chatId==='support-one'),true);
  f.db.sqlite.prepare("UPDATE users SET client_active=0 WHERE user_id='client'").run();
  const denied=await f.read('client:client',{type:'read_state',eventIds:[],inboxIds:[]});
  assert.equal(denied.ok,false);
  assert.equal(denied.error.code,'RoleInactive');
  const foreign=await f.read('stranger:client',{type:'read_state',eventIds:[],inboxIds:[],chatId:'support-one'});
  assert.equal(foreign.ok,false);
  assert.equal(foreign.error.code,'Unauthorized');
  const admin=await f.read('admin',{type:'read_state',eventIds:[],inboxIds:[],chatId:'support-one'});
  assert.equal(admin.ok,true);
  assert.deepEqual(admin.value.chatMessages.map(value=>({id:value.id,read:value.read})),[{id:'support-own',read:false}]);
});

test('P01 chat_history preserves canonical results with qualified contact scope and full job fallback',async t=>{
  const f=await fixture(t);
  for(const [session,chatId] of [['client:client','support-one'],['master:master','support-one'],['admin','support-one'],['client:client','chat:job:master'],['master:master','chat:job:master']]){
    const before=await f.measure(()=>f.read(session,{type:'chat_history',chatId},{read:()=>f.repository.read()}));
    const after=await f.measure(()=>f.read(session,{type:'chat_history',chatId}));
    assert.deepEqual(after.value,before.value,`${session} ${chatId}`);
    if(before.value.ok){
      if(chatId==='support-one'){
        assert.ok(after.statements<before.statements);
        assert.ok(after.returnedRows<before.returnedRows);
        assert.ok(after.bytes<before.bytes);
      }else{
        assert.equal(after.statements,before.statements+1); // scope discriminator + canonical fallback
        assert.equal(after.returnedRows,before.returnedRows+1);
      }
      assert.ok(after.value.value.messages.every(message=>message.chatId===chatId));
      console.log(JSON.stringify({type:'chat_history',session,chatId,status:chatId==='support-one'?'CONTACT_SCOPED':'UNOPTIMIZED_PROVENANCE_REQUIRED',statements:after.statements,returnedRows:after.returnedRows,bytes:after.bytes}));
    }else assert.equal(after.value.error.code,before.value.error.code);
  }
  const discarded=await f.read('client:client',{type:'chat_history',chatId:'missing-chat'});
  assert.equal(discarded.ok,false);assert.equal(discarded.error.code,'NotFound');
});

test('P01 support_requests preserves global inventory and complete accessible proof with scoped reads',async t=>{
  const f=await fixture(t);
  for(const session of ['client:client','master:master','admin']){
    const before=await f.measure(()=>f.read(session,{type:'support_requests'},{read:()=>f.repository.read()}));
    const after=await f.measure(()=>f.read(session,{type:'support_requests'}));
    assert.deepEqual(after.value,before.value,session);
    assert.ok(after.statements<before.statements,`${session} statements ${after.statements}/${before.statements}`);
    assert.ok(after.returnedRows<before.returnedRows,`${session} rows ${after.returnedRows}/${before.returnedRows}`);
    assert.ok(after.queries.every(sql=>!/(?:FROM|JOIN) (?:jobs|offers|payment_operations|job_financials|ledger_entries|financial_obligations|catalog_revisions|deliveries|retention_records)\b/i.test(sql)));
    console.log(JSON.stringify({type:'support_requests',session,before:{statements:before.statements,returnedRows:before.returnedRows,bytes:before.bytes},after:{statements:after.statements,returnedRows:after.returnedRows,bytes:after.bytes}}));
  }
  assert.deepEqual((await f.read('stranger:client',{type:'support_requests'})).value,{type:'support_requests',requests:[]});
});
