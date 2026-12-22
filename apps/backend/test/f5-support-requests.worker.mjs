import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness } from './f2-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { sameFact } from '../dist/domain/provenance.js';
import { query } from '../dist/application/queries.js';

test('F5 CHAT-15/19 actual workerd/D1 upgrades existing chat rows and opens contact support atomically without a second chat mechanism', async t => {
  const platform = await getPlatformProxy({ configPath: new URL('../wrangler.jsonc', import.meta.url).pathname, persist: false, remoteBindings: false, envFiles: [] });
  t.after(() => platform.dispose()); const db = platform.env.DB, h = harness();
  await h.assigned(); await h.message('client:client', 'Existing before F5 migration');
  const apply = async name => {
    const sql = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
    await db.batch(unstable_splitSqlQuery(sql).map(statement => db.prepare(statement)));
  };
  await apply('0001_f3_base.sql');
  assert.equal((await new D1AtomicRepository(db).transact('seed-worker-contact', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  await apply('0002_f5_support_requests.sql'); await apply('0003_f5_contact_support_basis.sql');
  const repository = new D1AtomicRepository(db), ports = { ...h.ports, repository }, core = new DomainCore(ports);
  assert.ok(sameFact(await repository.read(), h.repository.state));
  assert.equal((await core.execute('client:client', 'new-worker-contact', { type: 'request_support', id: 'worker-contact', reason: 'Synthetic Worker reason', photoIds: [], attachmentSetId: null })).ok, true);
  const before = await repository.read(); assert.equal(Object.keys(before.threads).length, 1);
  assert.equal((await core.execute('admin', 'open-worker-contact', { type: 'support', id: 'worker-contact-chat', userId: 'client', userRole: 'client', basis: 'contact', basisId: 'worker-contact' })).ok, true);
  assert.equal((await query(repository, ports.auth, ports.clock, 'client:client', { type: 'support_requests' }, ports)).value.requests[0].chatId, 'worker-contact-chat');
  assert.equal((await repository.read()).messages[Object.keys(h.repository.state.messages)[0]].original, 'Existing before F5 migration');
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
});
