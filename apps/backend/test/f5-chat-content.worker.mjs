import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness } from './f2-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';

test('F5 CHAT-16 actual workerd/D1 enforces the narrow immutable-event exception and scrubs legacy raw message receipt/signature in the assignment batch', async t => {
  const platform=await getPlatformProxy({configPath:new URL('../wrangler.jsonc',import.meta.url).pathname,persist:false,remoteBindings:false,envFiles:[]});t.after(()=>platform.dispose());const db=platform.env.DB;
  for(const name of ['0001_f3_base.sql','0002_f5_support_requests.sql','0003_f5_contact_support_basis.sql','0004_f5_saved_translations.sql','0005_f5_chat_content_purges.sql']) {
    const sql=await readFile(new URL(`../migrations/${name}`,import.meta.url),'utf8');await db.batch(unstable_splitSqlQuery(sql).map(statement=>db.prepare(statement)));
  }
  const h=harness(),marker='WORKER PRIVATE MUST DISAPPEAR';await h.published();await h.offer();await h.offer('job','master2');
  await h.message('client:client',marker,'job','master2');await h.message('client:client','WORKER SELECTED HISTORY');await h.reserved();
  const repository=new D1AtomicRepository(db);assert.equal((await repository.transact('seed-worker-purge','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  const source=h.repository.state.events.find(event=>event.proof?.kind==='message'&&event.proof.message.original===marker),receipt=h.repository.receipts.get(source.operationId);
  await db.batch([db.prepare('INSERT INTO operation_receipts VALUES(?,?,?,?,?,?,?)').bind(source.operationId,0,receipt.actorId,receipt.signature,1,pack(receipt.result),1)]);
  const core=new DomainCore({...h.ports,repository});const assigned=await core.execute('client:client','worker-cash-purge',{type:'cash',jobId:'job'});assert.equal(assigned.ok,true,assigned.ok?'':assigned.error.code);
  const state=await new D1AtomicRepository(db).read();assert.equal(state.messages[source.proof.message.id].original,null);assert.equal(state.messages[Object.values(state.messages).find(message=>message.original==='WORKER SELECTED HISTORY').id].original,'WORKER SELECTED HISTORY');
  const rows=(await db.prepare('SELECT * FROM operation_receipts WHERE operation_id=? ORDER BY chunk_index').bind(source.operationId).all()).results;
  assert.ok(!JSON.stringify(rows).includes(marker));assert.match(rows[0].signature,/^sha256:/);assert.equal(unpack(rows.map(row=>row.payload_chunk).join('')).value.outcome.message.original,null);
  await assert.rejects(()=>db.batch([db.prepare("UPDATE domain_events SET actor_id='forged'")]));
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});
