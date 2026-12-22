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
  await h.ok('client:client',{type:'preferences',preference:{userId:'client',role:'client',channels:[],eventTypes:[],soundRequested:false}});
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const repository=new D1AtomicRepository(db);
  const seeded=await repository.transact('seed-addressed-updates','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};});
  assert.equal(seeded.ok,true);
  const stats={statements:0,returnedRows:0,bytes:0,queries:[]},batch=db.batch.bind(db);
  db.batch=async statements=>{const result=await batch(statements);stats.statements+=statements.length;stats.returnedRows+=result.reduce((sum,row)=>sum+row.results.length,0);stats.bytes+=Buffer.byteLength(JSON.stringify(result));stats.queries.push(...statements.map(s=>s.sql));return result;};
  const read=(session,input,repo=repository)=>query(repo,h.ports.auth,h.clock,session,input,h.ports);
  const measure=async fn=>{Object.assign(stats,{statements:0,returnedRows:0,bytes:0,queries:[]});const value=await fn();return {value,...stats,queries:[...stats.queries]};};
  const sync=async id=>{const next=await repository.transact(id,'fixture','sync','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};});assert.equal(next.ok,true);};
  return {h,db,repository,read,measure,sync};
}


test('audit: support chat mutable owner cannot replace original participant',async t=>{
 const f=await fixture(t); f.db.sqlite.prepare("UPDATE chat_threads SET user_id='stranger' WHERE chat_id='support-one'").run();
 const input={type:'chat_history',chatId:'support-one'};
 const full=await f.read('stranger:client',input,{read:()=>f.repository.read()}); const scoped=await f.read('stranger:client',input);
 console.log('chat-owner',full.ok? 'OK':full.error.code,scoped.ok?'OK':scoped.error.code);
 assert.equal(full.ok,false); assert.deepEqual(scoped,full);
});
test('audit: support request mutable owner cannot replace original requester',async t=>{
 const f=await fixture(t); f.db.sqlite.prepare("UPDATE support_requests SET user_id='stranger' WHERE request_id='request-one'").run();
 const input={type:'support_requests'};
 const full=await f.read('stranger:client',input,{read:()=>f.repository.read()}); const scoped=await f.read('stranger:client',input);
 console.log('request-owner',full.ok? 'OK':full.error.code,scoped.ok?'OK':scoped.error.code);
 assert.equal(full.ok,false); assert.deepEqual(scoped,full);
});
test('audit: empty addressed window must check inactive role',async t=>{
 const f=await fixture(t); const cursor=await f.repository.readEventCursor();
 f.db.sqlite.prepare("UPDATE users SET client_active=0 WHERE user_id='client'").run();
 const input={type:'addressed_updates',after:String(cursor)};
 const full=await f.read('client:client',input,{read:()=>f.repository.read()}); const scoped=await f.read('client:client',input);
 console.log('inactive-empty',full.ok? 'OK':full.error.code,scoped.ok?'OK':scoped.error.code);
 assert.equal(full.ok,false); assert.deepEqual(scoped,full);
});

test('audit: read state rejects a substituted support participant',async t=>{
 const f=await fixture(t);f.db.sqlite.prepare("UPDATE chat_threads SET user_id='stranger' WHERE chat_id='support-one'").run();
 const input={type:'read_state',eventIds:[],inboxIds:[],chatId:'support-one'};
 const full=await f.read('stranger:client',input,{read:()=>f.repository.read()});const scoped=await f.read('stranger:client',input);
 console.log('read-owner',full.ok?'OK':full.error.code,scoped.ok?'OK':scoped.error.code);assert.equal(full.ok,false);assert.deepEqual(scoped,full);
});
test('audit: addressed changes include opening a support conversation without sound',async t=>{
 const f=await fixture(t);await f.h.ok('master:master',{type:'request_support',id:'master-request',reason:'Synthetic master request',photoIds:[],attachmentSetId:null});await f.sync('sync-master-request');const cursor=await f.repository.readEventCursor();
 await f.h.ok('admin',{type:'support',id:'master-support',userId:'master',userRole:'master',basis:'contact',basisId:'master-request'});await f.sync('sync-master-support');
 const value=await f.read('master:master',{type:'addressed_updates',after:String(cursor)});assert.equal(value.ok,true);console.log('support-open-signals',JSON.stringify(value.value.events));assert.ok(value.value.events.some(event=>event.type==='support_opened'&&event.resource?.id==='master-support'));
});
test('audit: confirmed message replay checks immutable support owner proof',async t=>{
 const f=await fixture(t);const {DomainCore}=await import('../dist/application/domain-core.js');const core=new DomainCore({...f.h.ports,repository:f.repository});
 const command={type:'message',chatId:'support-one',id:'admin-replay',original:'Synthetic reply',photoIds:[],sender:'helpy'};
 assert.equal((await core.execute('admin','audit-message-replay',command)).ok,true);
 f.db.sqlite.prepare("UPDATE chat_threads SET user_id='stranger' WHERE chat_id='support-one'").run();
 const fullCore=new DomainCore({...f.h.ports,repository:{read:()=>f.repository.read(),replay:(...args)=>f.repository.replay(...args)}});
 const full=await fullCore.replayCommand('admin','audit-message-replay',command);const scoped=await core.replayCommand('admin','audit-message-replay',command);console.log('replay-owner',full?.ok?'OK':full?.error.code,scoped?.ok?'OK':scoped?.error.code);assert.equal(full.ok,false);assert.deepEqual(scoped,full);
});


test('audit: global support inventory cannot omit a request from another role',async t=>{
 const f=await fixture(t);
 await f.h.ok('master:master',{type:'request_support',id:'missing-request',reason:'Synthetic',photoIds:[],attachmentSetId:null});await f.sync('sync-global-request');
 f.db.sqlite.prepare("DELETE FROM support_requests WHERE request_id='missing-request'").run();
 const full=await f.read('client:client',{type:'support_requests'},{read:()=>f.repository.read()});
 const scoped=await f.read('client:client',{type:'support_requests'});
 assert.equal(full.ok,false);assert.equal(full.error.code,'InvalidReference');assert.deepEqual(scoped,full);
});
test('audit: support inventory preserves attachment origin, closed mode and actor account proof',async t=>{
 const f=await fixture(t);
 await f.h.ok('master:master',{type:'prepare_support_attachments',id:'master-set'});
 await f.h.ok('master:master',{type:'request_support',id:'master-request',reason:'Synthetic',photoIds:[],attachmentSetId:'master-set'});
 await f.h.ok('admin',{type:'support',id:'master-support',userId:'master',userRole:'master',basis:'contact',basisId:'master-request'});
 await f.h.ok('master:master',{type:'close_support',chatId:'master-support'});
 await f.h.ok('master:master',{type:'locale',locale:'ru'});
 await f.sync('sync-attachments-close');
 const input={type:'support_requests'};
 for(const session of ['master:master','client:client','admin']){
   const full=await f.read(session,input,{read:()=>f.repository.read()});const scoped=await f.read(session,input);
   assert.equal(full.ok,true);assert.deepEqual(scoped,full);
 }
 assert.equal((await f.read('master:master',input)).value.requests[0].chatMode,'closed');
 f.db.sqlite.prepare("UPDATE users SET email='forged@example.invalid' WHERE user_id='master'").run();
 const denied=await f.read('master:master',input);assert.equal(denied.error.code,'InvalidReference');
});
test('audit: F3 without support tables preserves empty support inventory',async t=>{
 const h=harness();await h.completed('card');
 const db=new LocalDatabase(':memory:');t.after(()=>db.close());const repository=new D1AtomicRepository(db);
 assert.equal((await repository.transact('seed-f3','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
 for(const session of ['client:client','master:master','admin']){
   const input={type:'support_requests'};
   const full=await query({read:()=>repository.read()},h.ports.auth,h.clock,session,input,h.ports);
   const scoped=await query(repository,h.ports.auth,h.clock,session,input,h.ports);
   assert.deepEqual(scoped,full);assert.deepEqual(scoped,{ok:true,value:{type:'support_requests',requests:[]}});
 }
});
