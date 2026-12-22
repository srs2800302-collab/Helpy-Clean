import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { dialogFixture, dialogQueries, measureQueries, sessions } from './p01-dialog-read-fixture.mjs';
import { query } from '../dist/application/queries.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';

async function setup(t,extra=0) {
  const h=await dialogFixture(extra);
  await h.ok('admin',{type:'inbox',id:'notice',recipientId:'master',original:'Synthetic notice'});
  await h.ok('client:client',{type:'feedback',id:'feedback-test',original:'Synthetic feedback'});
  await h.ok('master:master',{type:'mark_inbox_read',eventIds:[],inboxIds:['notice']});
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  for(const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])db.sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  const f=await dialogQueries(db,h),entries=[],batch=db.batch.bind(db),ctl={mutate:null};
  db.batch=async statements=>{const results=await batch(statements);statements.forEach((s,i)=>{ctl.mutate?.(s.sql,results[i].results);entries.push({sql:s.sql,result:results[i]});});return results;};
  const auth={async authenticate(token){if(token==='super'){const r=await f.auth.authenticate('admin');return {ok:true,value:{...r.value,administrativeLevel:'superadmin'}};}return f.auth.authenticate(token);}};
  const read=(session,input={},repository=f.repo,authentication=auth)=>query(repository,authentication,h.clock,session,{type:'platform_inbox',cursor:null,limit:50,...input},h.ports);
  return {...f,h,db,ctl,auth,read,measure:measureQueries(entries,()=>{entries.length=0;})};
}

test('R6 Inbox exact API equivalence, read-only projection, roles and paging',async t=>{
  let count=0;
  for(const extra of [0,6]){
    const f=await setup(t,extra),rev=await f.repo.admittedRevision();
    for(const session of [...sessions,'super']){
      for(const input of [{},{limit:2},{unreadOnly:true},{eventType:'inbox_message'},{eventType:'feedback_received'},{needsAction:true},{audience:'staff'},{audience:'staff',employeeId:'admin'},{from:0,to:50}]){
        const before=await f.measure(()=>f.read(session,input,f.full)),after=await f.measure(()=>f.read(session,input));
        assert.deepEqual(after.value,before.value,JSON.stringify({session,input,extra}));count++;
        assert.ok(after.sql.every(sql=>/^(SELECT|WITH)\b/i.test(sql.trim())));
        if(!Object.keys(input).length&&session==='master:master'){
          assert.ok(after.value.ok);assert.ok(after.value.value.messages.some(m=>m.id==='notice'));
          console.log(JSON.stringify({profile:'sqlite-inbox',extra,before:before.metrics,after:after.metrics,remoteD1Certified:false}));
          assert.ok(after.metrics.statements<before.metrics.statements);assert.ok(after.metrics.returnedRows<before.metrics.returnedRows);
        }
        if(after.value.ok&&after.value.value.nextCursor){const next={...input,cursor:after.value.value.nextCursor};assert.deepEqual(await f.read(session,next),await f.read(session,next,f.full));count++;}
      }
    }
    const unread=await f.read('master:master',{unreadOnly:true});assert.ok(unread.ok);assert.ok(!unread.value.messages.some(m=>m.id==='notice'));
    assert.equal(await f.repo.admittedRevision(),rev);
  }
  console.log('INBOX_COMPARISONS='+count);
});

test('R6 Inbox rechecks admission and preserves corrupt proof failures',async t=>{
  const f=await setup(t);let calls=0;
  const denied={async authenticate(token){return ++calls===1?f.auth.authenticate(token):{ok:false,error:{code:'Unauthorized',detail:'revoked'}};}};
  assert.equal((await f.read('master:master',{},f.repo,denied)).error.code,'Unauthorized');assert.equal(calls,2);
  for(const [name,input,mutate] of [
    ['message',{},(sql,rows)=>{if(sql==='SELECT * FROM inbox_messages'||sql==='SELECT * FROM inbox_messages WHERE recipient_id=?')rows.splice(0);}],
    ['sequence',{},(sql,rows)=>{if(sql.startsWith('SELECT * FROM domain_events'))rows[0].event_sequence+=100000;}],
    ['receipt',{unreadOnly:true},(sql,rows)=>{if(sql.startsWith('SELECT * FROM domain_events')){const row=rows.find(r=>r.type==='operation:mark_inbox_read');assert.ok(row);row.proof_payload=pack({...unpack(row.proof_payload),eventIds:['unrelated-event']});}}],
  ]){
    f.ctl.mutate=mutate;const full=await f.read('master:master',input,f.full),scoped=await f.read('master:master',input);assert.deepEqual(scoped,full,name);assert.equal(full.ok,false,name);
  }
  f.ctl.mutate=null;
  f.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)').run('transfer:admission',pack({state:'staged',snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)}));
  assert.equal((await f.read('master:master')).error.code,'RepositoryUnavailable');
});
