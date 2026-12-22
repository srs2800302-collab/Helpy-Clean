import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseAddressedCursor, formatAnchoredAddressedCursor } from '@helpy/contracts';
import { handleHttp } from '../dist/transport/http-handler.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { harness } from './f2-harness.mjs';

test('R7 addressed HTTP: same-tail divergence and regrowth do not continue a stale cursor', async t => {
  async function snapshot(timeOffset, administrator='admin'){
    const h=harness(),db=new LocalDatabase(':memory:',{f5:true}),repository=new D1AtomicRepository(db);
    t.after(()=>db.close());
    for(const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])db.sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
    h.clock.value+=timeOffset;
    const authenticate=h.ports.auth.authenticate.bind(h.ports.auth);
    h.ports.auth.authenticate=async session=>{const result=await authenticate(session);return session==='admin'&&result.ok?{ok:true,value:{...result.value,userId:administrator}}:result;};
    await h.ok('admin',{type:'inbox',id:'seed',recipientId:'client',original:'Synthetic'});
    assert.ok((await repository.transact('seed-profile','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok);
    return {...h.ports,repository,fixtureTail:db.sqlite.prepare('SELECT * FROM domain_events ORDER BY event_sequence DESC LIMIT 1').get()};
  }
  let ports=await snapshot(0);
  async function request(after,session='client:client'){
    const response=await handleHttp({method:'POST',path:'/api/v1/queries',headers:{authorization:`Bearer ${session}`,'content-type':'application/json'},body:new TextEncoder().encode(JSON.stringify({query:{type:'addressed_updates',after}}))},{ports});
    assert.equal(response.status,200,JSON.stringify(response.body));
    const {value}=response.body,cursor=parseAddressedCursor(value.after);
    assert.ok(cursor?.anchor,value.after);
    return {cursor,events:value.events,next:formatAnchoredAddressedCursor(cursor.generation,cursor.sequence,cursor.anchor)};
  }
  const start=await request('g2');
  assert.equal(start.cursor.reset,true);
  assert.deepEqual(start.events,[]);
  assert.deepEqual((await request(start.next)).events,[]);
  assert.equal((await request(start.next)).cursor.reset,undefined);
  assert.equal((await request(start.next,'master:master')).cursor.reset,true,'cursor does not cross roles');
  const originalTail=ports.fixtureTail;
  ports=await snapshot(0,'admin2');
  assert.notEqual(ports.fixtureTail.actor_id,originalTail.actor_id);
  assert.deepEqual({...ports.fixtureTail,actor_id:originalTail.actor_id},{...originalTail});
  const actorDivergence=await request(start.next);
  assert.equal(actorDivergence.cursor.reset,true,'same event id and timestamp with different canonical actor must invalidate the anchor');
  ports=await snapshot(1);
  const replaced=await request(start.next);
  assert.equal(replaced.cursor.generation,start.cursor.generation);
  assert.equal(replaced.cursor.sequence,start.cursor.sequence);
  assert.equal(replaced.cursor.reset,true);
  assert.deepEqual(replaced.events,[]);

  const core=new DomainCore(ports);
  for(const id of ['one','two'])assert.ok((await core.execute('admin',id,{type:'inbox',id,recipientId:'client',original:'Synthetic'})).ok);
  const old=await request(start.next),live=await request(replaced.next);
  assert.equal(old.cursor.reset,true,'an old cursor is not revived by a larger tail');
  assert.deepEqual(old.events,[]);
  assert.equal(live.cursor.reset,undefined);
  assert.deepEqual(live.events.map(event=>event.type),['inbox_message','inbox_message']);
});
