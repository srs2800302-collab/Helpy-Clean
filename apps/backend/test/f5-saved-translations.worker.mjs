import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness } from './f2-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { translationWork } from '../dist/infrastructure/translation/translation-work.js';

test('F5 TR-01/02 actual workerd/D1 persists a checked translation and a new repository serves it with the provider unavailable', async t => {
  const platform = await getPlatformProxy({ configPath: new URL('../wrangler.jsonc', import.meta.url).pathname, persist: false, remoteBindings: false, envFiles: [] });
  t.after(() => platform.dispose()); const db = platform.env.DB;
  for (const name of ['0001_f3_base.sql','0002_f5_support_requests.sql','0003_f5_contact_support_basis.sql','0004_f5_saved_translations.sql']) {
    const sql = await readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8'); await db.batch(unstable_splitSqlQuery(sql).map(statement => db.prepare(statement)));
  }
  const h = harness(); await h.published(); await h.offer(); const sent = await h.message('client:client', 'SYNTHETIC WORKER ORIGINAL');
  let repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-worker-translation', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  const make = () => new DomainCore({ ...h.ports, repository, translationWork: translationWork('worker-v1') });
  const translated = await make().translateMessage('master:master', sent.outcome.message.id, 'th'); assert.equal(translated.ok, true); assert.equal(h.translationCalls, 1);
  repository = new D1AtomicRepository(db); h.setTranslatorFailure(true);
  assert.deepEqual(await make().translateMessage('master:master', sent.outcome.message.id, 'th'), translated); assert.equal(h.translationCalls, 1);
  assert.equal((await make().translateMessage('stranger:client', sent.outcome.message.id, 'th')).ok, false);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM saved_translations').all()).results[0].n, 1);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
});
