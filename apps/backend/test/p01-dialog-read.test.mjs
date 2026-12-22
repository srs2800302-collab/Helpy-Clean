import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { dialogFixture, dialogQueries, measureQueries, compareDialogs, sessions } from './p01-dialog-read-fixture.mjs';

async function setup(t,extra=0){
  const h=await dialogFixture(extra),db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  for(const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])db.sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  const f=await dialogQueries(db,h),entries=[],batch=db.batch.bind(db);
  const ctl={mutate:null};
  db.batch=async statements=>{
    const results=await batch(statements);
    statements.forEach((s,i)=>{if(ctl.mutate)ctl.mutate(s.sql,results[i].results);entries.push({sql:s.sql,result:results[i]});});
    return results;
  };
  return {...f,h,db,ctl,measure:measureQueries(entries,()=>{entries.length=0;})};
}

test('R6 dialogs exact API equivalence and smaller SQLite projection, small and grown',async t=>{
  for(const extra of [0,6]){
    const f=await setup(t,extra),rev=await f.repo.admittedRevision();
    assert.equal(await compareDialogs(f,f.measure,extra,'sqlite-dialogs'),6);
    // Time-dependent sendability is recomputed by the existing projection.
    f.h.clock.value+=100000;
    for(const session of sessions)assert.deepEqual(await f.read(session),await f.read(session,f.full));
    assert.equal(await f.repo.admittedRevision(),rev);
  }
});

test('R6 dialogs rechecks identity and support permissions after reading',async t=>{
  const f=await setup(t);let calls=0;
  const denied={async authenticate(token){return ++calls===1?f.auth.authenticate(token):{ok:false,error:{code:'Unauthorized',detail:'revoked'}};}};
  assert.equal((await f.read('client:client',f.repo,denied)).error.code,'Unauthorized');assert.equal(calls,2);
  calls=0;const changed={async authenticate(token){return ++calls===1?f.auth.authenticate(token):{ok:true,value:{userId:'admin',role:'admin',permissions:[]}};}};
  const result=await f.read('admin',f.repo,changed);assert.ok(result.ok);assert.deepEqual(result.value.dialogs,[]);assert.equal(calls,2);
});

test('R6 dialogs preserves failures for corrupted selected evidence and global ordering',async t=>{
  const f=await setup(t);
  const faults=[
    ['offer', 'client:client',(sql,rows)=>{if(sql==='SELECT * FROM offers'){const row=rows.find(r=>r.job_id==='temporary');row.initial_price='777';}}],
    ['support basis','client:client',(sql,rows)=>{if(sql==='SELECT * FROM support_requests'){const row=rows.find(r=>r.request_id==='contact-request');row.request_payload=pack({...unpack(row.request_payload),reason:'Contradictory reason'});}}],
    ['event sequence','client:client',(sql,rows)=>{if(sql.startsWith('SELECT * FROM domain_events'))rows[0].event_sequence+=100000;}],
    ['purged content','client:client',(sql,rows)=>{if(sql==='SELECT * FROM chat_content_purges')rows.splice(0);}],
    ['catalog','client:client',(sql,rows)=>{if(sql==='SELECT * FROM catalog_texts'){rows.splice(0,1);}}],
  ];
  for(const [name,session,mutate] of faults){
    f.ctl.mutate=mutate;
    const expected=await f.read(session,f.full),actual=await f.read(session);
    assert.equal(expected.ok,false,name);assert.deepEqual(actual,expected,name);
  }
  f.ctl.mutate=null;
  f.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)').run('transfer:admission',pack({state:'staged',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)}));
  const expected=await f.read('client:client',f.full);assert.equal(expected.error.code,'RepositoryUnavailable');assert.deepEqual(await f.read('client:client'),expected);
});
