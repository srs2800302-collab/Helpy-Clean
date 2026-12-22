import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readOrdinaryState } from '../dist/infrastructure/d1/d1-ordinary-reader.js';
import { query } from '../dist/application/queries.js';
import { readStateFixture } from './p01-r6-read-state-fixture.mjs';

const configPath = new URL('../wrangler.jsonc', import.meta.url).pathname;
const migrations = new URL('../migrations/', import.meta.url);

async function setup(t, options) {
  const fixture = await readStateFixture(options);
  const { h } = fixture;
  await h.reserved('pay', 'master');
  await h.completed('card', 'paid-job');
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
  assert.equal((await repository.transact('seed-ordinary-profile', 'fixture', 'seed', 'return', state => { Object.assign(state, structuredClone(h.repository.state)); return { ok: true, value: null }; })).ok, true);
  await apply('0009_p01_addressed_work.sql');
  await repository.read();
  const ports = { ...h.ports, repository };
  const measure = async action => {
    entries.length = 0;
    const start = performance.now();
    const value = await action();
    const metric = name => entries.every(row => Number.isSafeInteger(row.result.meta?.[name])) ? entries.reduce((sum, row) => sum + row.result.meta[name], 0) : null;
    return { value, metrics: { statements: entries.length, returnedRows: entries.reduce((sum, row) => sum + row.result.results.length, 0), rowsRead: metric('rows_read'), rowsWritten: metric('rows_written'), payloadBytes: entries.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.result.results)), 0), elapsedMs: Math.round((performance.now() - start) * 100) / 100 } };
  };
  return { h, repository, db, ports, measure };
}

const cases = [
  ['client:client', { type: 'payment', jobId: 'pay' }],
  ['master:master', { type: 'payout', jobId: 'paid-job' }],
  ['admin', { type: 'payout', jobId: 'paid-job' }],
  ['master:master', { type: 'debt', masterId: 'master' }],
  ['admin', { type: 'debt', masterId: 'master' }],
  ['client:client', { type: 'cash_availability', masterId: 'master' }],
  ['master:master', { type: 'repayment', requestId: 'repay' }],
  ['admin', { type: 'repayment', requestId: 'repay' }],
  ['master:master', { type: 'reputation', masterId: 'master' }],
];

for (const [history, options] of [['small', {}], ['expanded', { ownJobs: 3, unrelatedJobs: 3, unrelatedSupport: 3 }]]) {
  test(`R7 A1 ordinary resources workerd D1 profile ${history}: equal results, zero written`, async t => {
    const f = await setup(t, options);
    const revision = await f.repository.admittedRevision();
    for (const [session, input] of cases) {
      const actor = (await f.h.ports.auth.authenticate(session)).value;
      const request = input.type === 'payment' || input.type === 'payout' ? { type: input.type, jobId: input.jobId, actorId: actor.userId }
        : input.type === 'repayment' ? { type: 'repayment', requestId: input.requestId, actor }
        : input.type === 'debt' || input.type === 'cash_availability' ? { type: input.type, masterId: input.masterId, actor } : null;
      const before = await f.measure(() => query({ read: () => f.repository.read() }, f.h.ports.auth, f.h.clock, session, input, f.ports));
      if (request === null) {
        console.log(JSON.stringify({ profile: 'r7-ordinary', history, options, session, type: input.type, decision: 'keep-full-path', reason: 'needs global job inventory and every completed job aggregate', before: before.metrics, remoteD1Certified: false }));
        continue;
      }
      const after = await f.measure(() => query({ read: () => readOrdinaryState(f.db, request, f.repository) }, f.h.ports.auth, f.h.clock, session, input, f.ports));
      assert.deepEqual(after.value, before.value, `${history}/${session}/${input.type}`);
      assert.equal(before.metrics.rowsWritten, 0, `${history}/${session}/${input.type} before written`);
      assert.equal(after.metrics.rowsWritten, 0, `${history}/${session}/${input.type} after written`);
      assert.ok(Number.isSafeInteger(after.metrics.rowsRead), `${history}/${session}/${input.type} missing rows_read`);
      console.log(JSON.stringify({ profile: 'r7-ordinary', history, options, session, type: input.type, id: input.jobId ?? input.masterId ?? input.requestId,
        before: before.metrics, after: after.metrics, win: after.metrics.rowsRead < before.metrics.rowsRead, remoteD1Certified: false }));
    }
    assert.equal(await f.repository.admittedRevision(), revision);
  });
}
