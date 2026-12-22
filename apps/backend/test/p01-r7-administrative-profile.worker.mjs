import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readAdministrativeState } from '../dist/infrastructure/d1/d1-administrative-reader.js';
import { query } from '../dist/application/queries.js';
import { readStateFixture } from './p01-r6-read-state-fixture.mjs';

const configPath = new URL('../wrangler.jsonc', import.meta.url).pathname;
const migrations = new URL('../migrations/', import.meta.url);

async function setup(t, options) {
  const fixture = await readStateFixture(options);
  const { h, caseId } = fixture;
  await h.ok('admin', { type: 'feedback', id: 'fb', original: 'Synthetic feedback' });
  await h.ok('admin', { type: 'inspect_resolution', caseId });
  const platform = await getPlatformProxy({ configPath, persist: false, remoteBindings: false, envFiles: [] });
  t.after(async () => { await platform.dispose(); });
  const raw = platform.env.DB;
  const apply = async name => {
    const statements = unstable_splitSqlQuery(await readFile(new URL(name, migrations), 'utf8'));
    assert.ok((await raw.batch(statements.map(sql => raw.prepare(sql)))).every(row => row.success), name);
  };
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql') && name < '0009_p01_addressed_work.sql').sort()) await apply(name);
  const entries = [];
  const db = {
    prepare(sql) { const stmt = raw.prepare(sql); return { sql, stmt, bind(...args) { return { sql, stmt: stmt.bind(...args) }; } }; },
    async batch(statements) { const results = await raw.batch(statements.map(x => x.stmt)); entries.push(...results.map((result, i) => ({ sql: statements[i].sql, result }))); return results; },
  };
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-administrative-profile', 'fixture', 'seed', 'return', state => { Object.assign(state, structuredClone(h.repository.state)); return { ok: true, value: null }; })).ok, true);
  await apply('0009_p01_addressed_work.sql');
  await repository.read();
  const present = new Set(['support_attachment_sets', 'support_requests', 'saved_translations', 'chat_content_purges']);
  const ports = { ...h.ports, repository };
  const measure = async action => {
    entries.length = 0;
    const start = performance.now();
    const value = await action();
    const metric = name => entries.every(row => Number.isSafeInteger(row.result.meta?.[name])) ? entries.reduce((sum, row) => sum + row.result.meta[name], 0) : null;
    return { value, metrics: { statements: entries.length, returnedRows: entries.reduce((sum, row) => sum + row.result.results.length, 0), rowsRead: metric('rows_read'), rowsWritten: metric('rows_written'), payloadBytes: entries.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.result.results)), 0), elapsedMs: Math.round((performance.now() - start) * 100) / 100 } };
  };
  return { h, repository, db, present, ports, measure, caseId };
}

const cards = f => [
  ['admin', { kind: 'job', id: 'resjob' }],
  ['admin', { kind: 'feedback', id: 'fb' }],
  ['admin', { kind: 'support', id: 'support-one' }],
  ['admin', { kind: 'contact', id: 'request-one' }],
  ['admin', { kind: 'repayment', id: 'repay' }],
  ['admin', { kind: 'resolution', id: f.caseId }],
  ['master:master', { kind: 'job', id: 'resjob' }],
  ['master:master', { kind: 'support', id: 'support-repay' }],
  ['master:master', { kind: 'repayment', id: 'repay' }],
  ['client:client', { kind: 'support', id: 'support-one' }],
];

for (const [history, options] of [['small', {}], ['expanded', { ownJobs: 3, unrelatedJobs: 3, unrelatedSupport: 3 }]]) {
  test(`R7 A1 administrative_resource workerd D1 profile ${history}: equal results, zero written`, async t => {
    const f = await setup(t, options);
    const revision = await f.repository.admittedRevision();
    for (const [session, card] of cards(f)) {
      const input = { type: 'administrative_resource', ...card };
      const actor = (await f.h.ports.auth.authenticate(session)).value;
      const before = await f.measure(() => query({ read: () => f.repository.read() }, f.h.ports.auth, f.h.clock, session, input, f.ports));
      const after = await f.measure(() => query({ read: () => readAdministrativeState(f.db, f.present, { ...card, actor }, f.repository) }, f.h.ports.auth, f.h.clock, session, input, f.ports));
      assert.deepEqual(after.value, before.value, `${history}/${session}/${card.kind}/${card.id}`);
      assert.equal(before.metrics.rowsWritten, 0, `${history}/${session}/${card.kind} before written`);
      assert.equal(after.metrics.rowsWritten, 0, `${history}/${session}/${card.kind} after written`);
      assert.ok(Number.isSafeInteger(after.metrics.rowsRead), `${history}/${session}/${card.kind} missing rows_read`);
      assert.ok(Number.isSafeInteger(before.metrics.rowsRead), `${history}/${session}/${card.kind} missing full rows_read`);
      console.log(JSON.stringify({ profile: 'r7-administrative', history, options, session, kind: card.kind, id: card.id,
        before: before.metrics, after: after.metrics, win: after.metrics.rowsRead < before.metrics.rowsRead, remoteD1Certified: false }));
    }
    assert.equal(await f.repository.admittedRevision(), revision);
  });
}
