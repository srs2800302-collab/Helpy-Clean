import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { readStateFixture, readStateInputs } from './p01-r6-read-state-fixture.mjs';

async function setup(t) {
  const fixture = await readStateFixture();
  const {h} = fixture;
  const db = new LocalDatabase(':memory:', {f5:true});
  t.after(() => db.close());
  for (const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql']) {
    db.sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  }
  const repo = new D1AtomicRepository(db);
  assert.equal((await repo.transact('seed-r6-integrated','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  await repo.read();
  const sql=[];
  const batch=db.batch.bind(db);
  db.batch=async statements=>{sql.push(...statements.map(s=>s.sql));return batch(statements);};
  const full={read:()=>repo.read()};
  const read=(session,input,repository=repo,auth=h.ports.auth)=>query(repository,auth,h.clock,session,input,h.ports);
  return { ...fixture,db,repo,full,read,sql };
}

const globalRead={type:'read_state',eventIds:[],inboxIds:[]};
const resources=[globalRead,{type:'dialogs'},{type:'platform_inbox',cursor:null,limit:50},{type:'financial_overview',masterId:null,cursor:null,limit:50}];

test('R6 actual repository query dispatch: read_state matches the full reference and performs no full snapshot or writes',async t=>{
  const f=await setup(t),{repo,db,sql}=f;
  const changes=db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes;
  const revision=await repo.admittedRevision();
  const inputs=[...readStateInputs(f.support),{...globalRead,eventIds:[f.readSource,f.published],inboxIds:['notice-client']}];
  const sessions=['client:client','master:master','master2:master','stranger:client','admin','admin-limited'];
  const auth={...f.h.ports.auth,async authenticate(token){return token==='admin-limited'?{ok:true,value:{userId:'admin',role:'admin',permissions:['finance']}}:f.h.ports.auth.authenticate(token);}};
  let comparisons=0;
  for(const session of sessions)for(const input of inputs){
    const expected=await f.read(session,input,f.full,auth);
    sql.length=0;
    assert.deepEqual(await f.read(session,input,repo,auth),expected,`${session}/${input.chatId??'global'}`);
    assert.ok(sql.some(s=>s==='SELECT * FROM domain_events ORDER BY event_sequence'));
    assert.ok(!sql.some(s=>/\bFROM notification_preferences\b/.test(s)), 'read_state fell back to full read');
    assert.ok(sql.every(s=>/^SELECT\b/i.test(s.trim())));
    comparisons++;
  }
  assert.equal(comparisons,54);
  assert.equal(db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes,changes);
  assert.equal(await repo.admittedRevision(),revision);
  console.log('ACTUAL_API_COMPARISONS',comparisons);
});

test('R6 read_state actual API uses latest authorization, not permissions at discovery',async t=>{
  const f=await setup(t);
  for(const [first,last] of [[[],['support']],[['support'],[]],[['support'],['support']],[[],[]]]){
    const read=repository=>{
      let calls=0;
      const auth={...f.h.ports.auth,async authenticate(){return {ok:true,value:{userId:'admin',role:'admin',permissions:++calls===1?first:last}};}};
      return f.read('admin',globalRead,repository,auth).then(result=>{assert.equal(calls,2);return result;});
    };
    assert.deepEqual(await read(f.repo),await read(f.full));
  }
  let calls=0;
  const revoked={...f.h.ports.auth,async authenticate(token){return ++calls===1?f.h.ports.auth.authenticate(token):{ok:false,error:{code:'Unauthorized',detail:'Unauthorized'}};}};
  const denied=await f.read('client:client',globalRead,f.repo,revoked);
  assert.equal(denied.ok,false);assert.equal(denied.error.code,'Unauthorized');assert.equal(calls,2);
});

test('R6 approved integrity boundary: unrelated corruption does not block independent reads; required evidence and full state fail closed',async t=>{
  const f=await setup(t),session='master:master';
  const before=[];
  for(const input of resources){const result=await f.read(session,input,f.full);assert.equal(result.ok,true,input.type);assert.deepEqual(await f.read(session,input),result,input.type);before.push(result);}
  f.db.sqlite.prepare('INSERT OR REPLACE INTO notification_preferences(user_id,role,events_payload,channels_payload,sound_requested) VALUES(?,?,?,?,?)').run('stranger','client','not-a-versioned-json-codec',pack([]),0);
  for(const [i,input] of resources.entries()){
    const full=await f.read(session,input,f.full);assert.equal(full.ok,false,input.type);assert.equal(full.error.code,'RepositoryUnavailable',input.type);
    assert.deepEqual(await f.read(session,input),before[i],input.type);
  }
  await assert.rejects(()=>f.repo.read(),error=>error.code==='RepositoryUnavailable');
  f.db.sqlite.prepare("DELETE FROM notification_preferences WHERE user_id='stranger' AND role='client'").run();
  const receipt=f.db.sqlite.prepare("SELECT event_id,proof_payload FROM domain_events WHERE type='operation:mark_chat_read'").get();
  assert.ok(receipt);
  f.db.sqlite.exec('DROP TRIGGER events_no_update');
  f.db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE event_id=?').run(pack({...unpack(receipt.proof_payload),eventIds:['missing-event']}),receipt.event_id);
  const failed=await f.read(session,globalRead);assert.equal(failed.ok,false);assert.equal(failed.error.code,'InvalidReference');
  f.db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE event_id=?').run(receipt.proof_payload,receipt.event_id);
  const tail=f.db.sqlite.prepare('SELECT event_id FROM domain_events ORDER BY event_sequence DESC LIMIT 1').get();
  f.db.sqlite.prepare('UPDATE domain_events SET event_sequence=event_sequence+1000 WHERE event_id=?').run(tail.event_id);
  for(const input of resources){const result=await f.read(session,input);assert.equal(result.ok,false,input.type);assert.equal(result.error.code,'RepositoryUnavailable',input.type);}
});
