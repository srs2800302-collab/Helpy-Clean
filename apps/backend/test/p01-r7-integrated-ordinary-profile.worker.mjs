import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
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

for (const [history, options] of [['small', {}], ['own', { ownJobs: 6 }], ['unrelated', { unrelatedJobs: 6, unrelatedSupport: 3 }], ['expanded', { ownJobs: 3, unrelatedJobs: 3, unrelatedSupport: 3 }]]) {
  test(`R7 integrated dispatch ordinary resources workerd D1 profile ${history}: equal results, zero written`, async t => {
    const f = await setup(t, options);
    const revision = await f.repository.admittedRevision();
    const regressions=[];
    for (const [session, input] of cases) {
      const actor = (await f.h.ports.auth.authenticate(session)).value;
      const request = input.type === 'payment' || input.type === 'payout' ? { type: input.type, jobId: input.jobId, actorId: actor.userId }
        : input.type === 'repayment' ? { type: 'repayment', requestId: input.requestId, actor }
        : input.type === 'debt' || input.type === 'cash_availability' ? { type: input.type, masterId: input.masterId, actor } : null;
      const before = await f.measure(() => query({ read: () => f.repository.read() }, f.h.ports.auth, f.h.clock, session, input, f.ports));
      if (request === null) {
        console.log(JSON.stringify({ profile: 'r7-integrated-ordinary', history, options, session, type: input.type, decision: 'keep-full-path', reason: 'needs global job inventory and every completed job aggregate', before: before.metrics, remoteD1Certified: false }));
        continue;
      }
      const after = await f.measure(() => query(f.repository, f.h.ports.auth, f.h.clock, session, input, f.ports));
      const coldBefore=await f.measure(()=>query({read:()=>new D1AtomicRepository(f.db).read()},f.h.ports.auth,f.h.clock,session,input,f.ports));
      const coldAfter=await f.measure(()=>query(new D1AtomicRepository(f.db),f.h.ports.auth,f.h.clock,session,input,f.ports));
      assert.deepEqual(coldAfter.value,coldBefore.value);
      assert.equal(coldBefore.metrics.rowsWritten,0); assert.equal(coldAfter.metrics.rowsWritten,0);
      assert.ok(Number.isSafeInteger(coldBefore.metrics.rowsRead)&&Number.isSafeInteger(coldAfter.metrics.rowsRead));
      if(coldAfter.metrics.rowsRead>coldBefore.metrics.rowsRead)regressions.push({phase:"cold",session,input,before:coldBefore.metrics.rowsRead,after:coldAfter.metrics.rowsRead});
      console.log(JSON.stringify({profile:'r7-integrated-ordinary-cold',history,session,input,before:coldBefore.metrics,after:coldAfter.metrics,remoteD1Certified:false}));
      assert.deepEqual(after.value, before.value, `${history}/${session}/${input.type}`);
      assert.equal(before.metrics.rowsWritten, 0, `${history}/${session}/${input.type} before written`);
      assert.equal(after.metrics.rowsWritten, 0, `${history}/${session}/${input.type} after written`);
      assert.ok(Number.isSafeInteger(after.metrics.rowsRead), `${history}/${session}/${input.type} missing rows_read`);
      console.log(JSON.stringify({ profile: 'r7-integrated-ordinary', history, options, session, type: input.type, id: input.jobId ?? input.masterId ?? input.requestId,
        before: before.metrics, after: after.metrics, win: after.metrics.rowsRead < before.metrics.rowsRead, remoteD1Certified: false }));
      if (false) assert.equal(after.metrics.rowsRead, before.metrics.rowsRead, 'unselected path changed');
      else if(after.metrics.rowsRead>=before.metrics.rowsRead)regressions.push({phase:"warm",session,input,before:before.metrics.rowsRead,after:after.metrics.rowsRead});
    }
    assert.equal(await f.repository.admittedRevision(), revision);
    assert.deepEqual(regressions,[],`${history}: selected read-cost regressions`);
  });
}
