import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';

const input={type:'chat_history',chatId:'contact-chat'};
const migration=readFileSync(new URL('../migrations/0008_p01_transaction_background_indexes.sql',import.meta.url),'utf8');
async function fixture(t,extra=0){
  const h=harness({globalDebtThreshold:100000n});
  await h.ok('client:client',{type:'locale',locale:'ru'});
  await h.ok('client:client',{type:'prepare_support_attachments',id:'contact-set'});
  await h.ok('client:client',{type:'request_support',id:'contact-request',reason:'Synthetic',photoIds:[],attachmentSetId:'contact-set'});
  await h.ok('admin',{type:'support',id:'contact-chat',userId:'client',userRole:'client',basis:'contact',basisId:'contact-request'});
  await h.ok('admin',{type:'message',chatId:'contact-chat',id:'contact-reply',original:'Synthetic reply',photoIds:[],sender:'helpy'});
  await h.ok('client:client',{type:'message',chatId:'contact-chat',id:'contact-own',original:'Synthetic answer',photoIds:[],sender:'user'});
  await h.ok('client:client',{type:'close_support',chatId:'contact-chat'});
  for(let i=0;i<extra;i++){
    await h.completed('cash',`historical-${i}`);
    await h.ok('master:master',{type:'request_support',id:`foreign-request-${i}`,reason:'Other request',photoIds:[],attachmentSetId:null});
    await h.ok('admin',{type:'support',id:`foreign-chat-${i}`,userId:'master',userRole:'master',basis:'contact',basisId:`foreign-request-${i}`});
    await h.ok('master:master',{type:'message',chatId:`foreign-chat-${i}`,id:`foreign-message-${i}`,original:'Other message',photoIds:[],sender:'user'});
    await h.ok('master:master',{type:'close_support',chatId:`foreign-chat-${i}`});
  }
  const db=new LocalDatabase(':memory:',{f5:true}),repository=new D1AtomicRepository(db);t.after(()=>db.close());
  db.sqlite.exec(migration);
  assert.equal((await repository.transact('seed-contact','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  await repository.read(); // prime schema discovery identically for both paths
  const full={read:()=>repository.read()};
  const read=(session,repo=repository,auth=h.ports.auth,request=input)=>query(repo,auth,h.clock,session,request,h.ports);
  const stats={statements:0,returnedRows:0,bytes:0,queries:[]},batch=db.batch.bind(db);
  db.batch=async statements=>{const result=await batch(statements);stats.statements+=statements.length;stats.returnedRows+=result.reduce((sum,row)=>sum+row.results.length,0);stats.bytes+=Buffer.byteLength(JSON.stringify(result));stats.queries.push(...statements);return result;};
  const measure=async fn=>{Object.assign(stats,{statements:0,returnedRows:0,bytes:0,queries:[]});const value=await fn();return {value,...stats};};
  return {h,db,repository,full,read,measure};
}

const metrics=({statements,returnedRows,bytes})=>({statements,returnedRows,bytes});
test('contact history returns identical complete proof across unrelated jobs and contact chats',async t=>{
  const profiles=[];
  for(const extra of [0,10]){
    const f=await fixture(t,extra),revision=await f.repository.admittedRevision();
    const profile={};
    for(const session of ['client:client','admin','master:master','stranger:client']){
      const before=await f.measure(()=>f.read(session,f.full)),after=await f.measure(()=>f.read(session));
      assert.deepEqual(after.value,before.value,session);
      if(session==='admin'||session==='client:client'){
        assert.equal(after.value.ok,true);assert.equal(after.value.value.messages.length,2);
        assert.equal(after.value.value.messages[0].authorId,session==='admin'?'admin':'helpy');
      }else assert.equal(after.value.error.code,'Unauthorized');
      assert.equal(after.statements,10);
      assert.ok(after.returnedRows<before.returnedRows);
      assert.ok(after.bytes<before.bytes);
      assert.ok(after.queries.every(statement=>!/(?:FROM|JOIN) (?:jobs|offers|payment_operations|job_financials|ledger_entries|financial_obligations|catalog_revisions|deliveries|retention_records)\b/i.test(statement.sql)));
      profile[session]=metrics(after);
      console.log(JSON.stringify({profile:'sqlite-contact-history',extra,session,before:metrics(before),after:metrics(after),remoteD1Certified:false}));
      if(extra===10&&session==='client:client'){
        const statement=after.queries.find(s=>s.sql.startsWith('SELECT * FROM domain_events'));
        const plan=f.db.sqlite.prepare('EXPLAIN QUERY PLAN '+statement.sql).all(...statement.values);
        console.log(JSON.stringify({profile:'contact-history-query-plan',plan:plan.map(row=>row.detail)}));
      }
    }
    assert.equal(await f.repository.admittedRevision(),revision);
    profiles.push(profile);
  }
  assert.deepEqual(profiles[0],profiles[1]);
});

const corruptions=[
  ['owner','UPDATE chat_threads SET user_id=\'stranger\' WHERE chat_id=\'contact-chat\'','stranger:client'],
  ['request','UPDATE support_requests SET user_id=\'stranger\' WHERE request_id=\'contact-request\'','client:client'],
  ['attachment','UPDATE support_attachment_sets SET status=\'open\',request_id=NULL WHERE set_id=\'contact-set\'','client:client'],
  ['message','UPDATE chat_messages SET original=\'Forged\' WHERE message_id=\'contact-reply\'','client:client'],
  ['position','UPDATE chat_messages SET position=5 WHERE message_id=\'contact-own\'','client:client'],
  ['account','UPDATE users SET email=\'forged@example.invalid\' WHERE user_id=\'client\'','client:client'],
  ['role','UPDATE users SET client_active=0 WHERE user_id=\'client\'','client:client'],
];
for(const [name,sql,session] of corruptions)test(`contact history rejects ${name} corruption like full path`,async t=>{
  const f=await fixture(t);f.db.sqlite.exec(sql);
  const expected=await f.read(session,f.full),actual=await f.read(session);
  assert.equal(expected.ok,false);assert.deepEqual(actual,expected);
});

test('contact history catches duplicate immutable message proof with a different chat/subject',async t=>{
  const f=await fixture(t);
  const events=f.db.sqlite.prepare("SELECT * FROM domain_events WHERE type='operation:message' ORDER BY event_sequence").all();
  const row=events.find(value=>unpack(value.proof_payload).message.id==='contact-reply');assert.ok(row);
  const proof=unpack(row.proof_payload);proof.message.chatId='another-chat';
  const sequence=f.db.sqlite.prepare('SELECT MAX(event_sequence)+1 AS next FROM domain_events').get().next;
  const duplicate={...row,event_sequence:sequence,event_id:'duplicate-proof',operation_id:'different-operation',subject_id:'different-operation',proof_payload:pack(proof)};
  const keys=Object.keys(duplicate);
  f.db.sqlite.prepare(`INSERT INTO domain_events(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...keys.map(k=>duplicate[k]));
  const expected=await f.read('client:client',f.full),actual=await f.read('client:client');
  assert.equal(expected.ok,false);assert.deepEqual(actual,expected);
});

test('contact history retains current identity, role permissions, and transfer admission',async t=>{
  const f=await fixture(t);
  let calls=0;
  const revoked={async authenticate(token){return ++calls===1?f.h.ports.auth.authenticate(token):{ok:false,error:{code:'Unauthorized',detail:'revoked'}};}};
  assert.equal((await f.read('client:client',f.repository,revoked)).error.code,'Unauthorized');assert.equal(calls,2);
  const noSupport={async authenticate(){return {ok:true,value:{userId:'admin',role:'admin',permissions:[]}};}};
  assert.deepEqual(await f.read('admin',f.repository,noSupport),await f.read('admin',f.full,noSupport));
  assert.equal((await f.read('admin',f.repository,noSupport)).error.code,'Unauthorized');
  const insert=f.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)');
  insert.run('transfer:admission',pack({state:'staged',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)}));
  assert.equal((await f.read('client:client')).error.code,'RepositoryUnavailable');
});

test('repayment support history preserves authorized history and receipt provenance',async t=>{
  const h=harness({globalDebtThreshold:100000n});
  await h.completed('cash');
  await h.ok('master:master',{type:'request_repayment',id:'repayment',amount:100n,confirmed:true});
  await h.ok('admin',{type:'support',id:'repayment-chat',userId:'master',userRole:'master',basis:'repayment',basisId:'repayment'});
  await h.ok('admin',{type:'message',chatId:'repayment-chat',id:'repayment-message',original:'Synthetic',photoIds:[],sender:'helpy'});
  await h.ok('admin',{type:'agree_repayment',requestId:'repayment',amount:100n,method:'bank_transfer',agreementId:'agreement'});
  await h.ok('admin',{type:'receive_repayment',requestId:'repayment',masterId:'master',amount:100n,receiptId:'receipt',agreementId:'agreement',actuallyReceived:true,evidence:'Synthetic receipt'});
  await h.ok('master:master',{type:'close_support',chatId:'repayment-chat'});
  const db=new LocalDatabase(':memory:',{f5:true}),repository=new D1AtomicRepository(db);t.after(()=>db.close());
  db.sqlite.exec(migration);
  assert.equal((await repository.transact('seed-repayment','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  const request={type:'chat_history',chatId:'repayment-chat'},full={read:()=>repository.read()};
  const read=(session,repo=repository)=>query(repo,h.ports.auth,h.clock,session,request,h.ports);
  for(const session of ['master:master','admin','client:client','master2:master']){
    const expected=await read(session,full),actual=await read(session);
    assert.deepEqual(actual,expected);
    if(session==='admin'||session==='master:master')assert.equal(actual.ok,true);
    else assert.equal(actual.error.code,'Unauthorized');
  }
  const scoped=await repository.readChatHistory('repayment-chat','master','master');
  const canonical=await repository.read();
  assert.deepEqual(scoped.repayments.repayment,canonical.repayments.repayment);
  assert.deepEqual(scoped.receipts.receipt,canonical.receipts.receipt);
  db.sqlite.prepare("UPDATE chat_threads SET user_id='master2' WHERE chat_id='repayment-chat'").run();
  const denied=await read('master2:master');assert.equal(denied.ok,false);assert.deepEqual(denied,await read('master2:master',full));
});

test('missing history preserves canonical errors without loading unrelated state',async t=>{
  const f=await fixture(t,10),request={type:'chat_history',chatId:'missing-chat'};
  for(const session of ['admin','client:client','master:master','stranger:client']){
    const before=await f.measure(()=>f.read(session,f.full,f.h.ports.auth,request));
    const after=await f.measure(()=>f.read(session,f.repository,f.h.ports.auth,request));
    assert.deepEqual(after.value,before.value);
    assert.equal(after.value.ok,false);
    assert.equal(after.statements,7);
    assert.ok(after.returnedRows<before.returnedRows);
  }
});
