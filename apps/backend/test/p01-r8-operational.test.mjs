import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { handleHttp } from '../dist/transport/http-handler.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { readStateFixture } from './p01-r6-read-state-fixture.mjs';

async function station(t) {
  const {h} = await readStateFixture({unrelatedJobs:1});
  await h.ok('client:client',{type:'feedback',id:'r8-card',original:'Synthetic feedback'});
  const db = new LocalDatabase(':memory:',{f5:true});
  t.after(()=>db.close());
  for (const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])
    db.sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  const repo = new D1AtomicRepository(db);
  assert.ok((await repo.transact('seed-operational','fixture','fixture','return',state => {
    Object.assign(state,h.repository.state); return {ok:true,value:null};
  })).ok);
  const http = (query, auth = h.ports.auth, token = 'admin', repository = repo) => handleHttp({
    method:'POST',path:'/api/v1/queries',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
    body:new TextEncoder().encode(JSON.stringify({query})),
  },{ports:{...h.ports,repository,auth}});
  return {h,db,repo,http};
}
const feedback = {type:'administrative_resource',kind:'feedback',id:'r8-card'};

test('HTTP feedback reads only its source; loss or contradiction of that source fails closed',async t=>{
  const {h,db,repo,http} = await station(t);
  const full = {read:()=>repo.read()};
  const expected = await http(feedback);
  assert.equal(expected.status,200);
  assert.deepEqual(expected,await http(feedback,undefined,'admin',full));
  assert.deepEqual((await http({...feedback,id:'unknown'})).body,{ok:false,error:{code:'NotFound'}});
  assert.deepEqual((await http(feedback,undefined,'stranger:client')).body,{ok:false,error:{code:'Forbidden'}});
  db.sqlite.exec('DROP TRIGGER events_no_update; DROP TRIGGER p01_event_keys_update');
  const unrelated = h.repository.state.events.find(e=>e.type==='operation:new_job'&&e.context.kind==='job'&&e.context.jobId==='unrelated-0');
  assert.ok(unrelated);
  assert.equal(Number(db.sqlite.prepare("UPDATE domain_events SET proof_payload='broken' WHERE event_id=?").run(unrelated.id).changes),1);
  assert.deepEqual(await http(feedback),expected);
  assert.deepEqual((await http(feedback,undefined,'admin',full)).body,{ok:false,error:{code:'RepositoryUnavailable'}});
  db.sqlite.prepare("UPDATE domain_events SET at=at+1 WHERE type='feedback_received' AND subject_id='r8-card'").run();
  assert.deepEqual((await http(feedback)).body,{ok:false,error:{code:'InvalidReference'}});
  db.sqlite.exec('DROP TRIGGER events_no_delete');
  db.sqlite.prepare("DELETE FROM domain_events WHERE type='feedback_received' AND subject_id='r8-card'").run();
  const changes = db.sqlite.prepare('SELECT total_changes() AS n').get().n;
  assert.deepEqual((await http(feedback)).body,{ok:false,error:{code:'InvalidReference'}});
  assert.equal(db.sqlite.prepare('SELECT total_changes() AS n').get().n,changes);
});

test('HTTP feedback and dialogs apply the current permissions after the repository read',async t=>{
  const {h,http}=await station(t);
  const limited={ok:true,value:{userId:'admin',role:'admin',permissions:['finance']}};
  const denied={ok:false,error:{code:'Unauthorized',detail:'Unauthorized'}};
  let calls=0;
  const revoked={...h.ports.auth,async authenticate(token){return ++calls===1?h.ports.auth.authenticate(token):denied;}};
  assert.deepEqual((await http(feedback,revoked)).body,{ok:false,error:{code:'Unauthorized'}});
  const expected=await http({type:'dialogs'});
  assert.ok(expected.body.value.dialogs.some(dialog=>dialog.context==='support'));
  calls=0;
  const elevated={...h.ports.auth,async authenticate(token){return ++calls===1?limited:h.ports.auth.authenticate(token);}};
  assert.deepEqual(await http({type:'dialogs'},elevated),expected);
});

test('HTTP dialogs and a different inbox ignore a delivery with missing proof',async t=>{
  const {h,db,http}=await station(t);
  const dialogs={type:'dialogs'},inbox={type:'platform_inbox',cursor:null,limit:10};
  const before=await http(dialogs),beforeInbox=await http(inbox);
  assert.equal(before.status,200);
  assert.equal(beforeInbox.status,200);
  assert.equal((await http(inbox,undefined,'master:master')).status,200);
  const event=h.repository.state.events.find(e=>e.type==='job_published'&&e.recipients.includes('master'));
  assert.ok(event);
  db.sqlite.prepare("INSERT INTO deliveries VALUES('missing-binding',?,'master','master','fcm',1,'requested')").run(event.id);
  const changes=db.sqlite.prepare('SELECT total_changes() AS n').get().n;
  assert.deepEqual(await http(dialogs),before);
  assert.deepEqual(await http(inbox),beforeInbox);
  assert.deepEqual((await http(inbox,undefined,'master:master')).body,{ok:false,error:{code:'RepositoryUnavailable'}});
  assert.equal(db.sqlite.prepare('SELECT total_changes() AS n').get().n,changes);
});
