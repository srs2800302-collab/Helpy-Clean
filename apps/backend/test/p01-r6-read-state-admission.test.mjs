import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1ReadStateReader } from '../dist/infrastructure/d1/d1-read-state-reader.js';
import { query } from '../dist/application/queries.js';

// A real support conversation, with incoming messages to both participants.
async function fixture(t) {
  const h = harness();
  await h.ok('client:client', {type:'request_support', id:'r6-probe', reason:'Synthetic support request', photoIds:[], attachmentSetId:null});
  await h.ok('admin', {type:'support', id:'r6-chat', userId:'client', userRole:'client', basis:'contact', basisId:'r6-probe'});
  await h.ok('admin', {type:'message', chatId:'r6-chat', id:'r6-msg', original:'Synthetic support reply', photoIds:[], sender:'helpy'});
  await h.ok('client:client', {type:'message', chatId:'r6-chat', id:'r6-msg2', original:'Synthetic client reply', photoIds:[], sender:'user'});
  const db = new LocalDatabase(':memory:', {f5:true});
  t.after(() => db.close());
  const repo = new D1AtomicRepository(db);
  assert.equal((await repo.transact('seed-r6-admission','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  return {h,db,repo,reader:new D1ReadStateReader(db)};
}

test('R6 read_state uses current permissions for both expansion and revocation', async t => {
  const {h,db,repo,reader} = await fixture(t);
  const start = db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes;
  const input = {type:'read_state',eventIds:[],inboxIds:[]};
  for (const [before,after] of [[[],['support']],[['support'],[]],[['support'],['support']],[[],[]]]) {
    const actor = {userId:'admin',role:'admin',permissions:before};
    const read = repository => {
      let calls = 0;
      const auth = {...h.ports.auth, async authenticate(){return {ok:true,value:{...actor,permissions:++calls===1?before:after}};}};
      return query(repository,auth,h.clock,'admin',input,h.ports);
    };
    const full = await read({read:()=>repo.read()});
    const scoped = await read({read:()=>reader.readReadState(actor,input)});
    assert.equal(full.ok,true);
    assert.deepEqual(scoped,full,JSON.stringify({before,after}));
    assert.equal(full.value.dialogs.length,after.includes('support')?1:0);
    if(after.includes('support')) assert.equal(full.value.dialogs[0].firstUnreadMessageId,'r6-msg2');
  }
  assert.equal(db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes,start);
});

test('R6 read_state retains physical event sequence rejection', async t => {
  const {h,db,repo,reader} = await fixture(t);
  const session='client:client', actor=(await h.ports.auth.authenticate(session)).value;
  const input={type:'read_state',eventIds:[],inboxIds:[]};
  const read=repository=>query(repository,h.ports.auth,h.clock,session,input,h.ports);
  const scoped={read:()=>reader.readReadState(actor,input)};
  assert.deepEqual(await read(scoped),await read({read:()=>repo.read()}));
  const event=db.sqlite.prepare('SELECT event_id FROM domain_events ORDER BY event_sequence DESC LIMIT 1').get();
  db.sqlite.exec('DROP TRIGGER events_no_update');
  db.sqlite.prepare('UPDATE domain_events SET event_sequence=event_sequence+1000 WHERE event_id=?').run(event.event_id);
  const full=await read({read:()=>repo.read()}), candidate=await read(scoped);
  assert.equal(full.ok,false);assert.equal(full.error.code,'RepositoryUnavailable');assert.deepEqual(candidate,full);
});

test('R6 read_state characterizes the unresolved unrelated-table integrity boundary', async t => {
  const {h,db,repo,reader} = await fixture(t);
  const session='client:client', actor=(await h.ports.auth.authenticate(session)).value;
  const input={type:'read_state',eventIds:[],inboxIds:[]};
  const read=repository=>query(repository,h.ports.auth,h.clock,session,input,h.ports);
  const scoped={read:()=>reader.readReadState(actor,input)};
  const before=await read({read:()=>repo.read()});assert.equal(before.ok,true);assert.deepEqual(await read(scoped),before);
  const {pack}=await import('../dist/infrastructure/d1/d1-codec.js');
  db.sqlite.prepare('INSERT OR REPLACE INTO notification_preferences(user_id,role,events_payload,channels_payload,sound_requested) VALUES(?,?,?,?,?)').run('stranger','client','not-a-versioned-json-codec',pack([]),0);
  const full=await read({read:()=>repo.read()}), candidate=await read(scoped);
  console.log(JSON.stringify({profile:'read_state_integrity_boundary',full:full.ok?'OK':full.error.code,candidate:candidate.ok?'OK':candidate.error.code,qualification:'OPEN_NOT_EQUIVALENT'}));
  assert.equal(full.ok,false);assert.equal(full.error.code,'RepositoryUnavailable');assert.deepEqual(candidate,before);
});
