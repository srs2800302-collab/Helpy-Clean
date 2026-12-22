import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { harness } from './f2-harness.mjs';

const configPath = new URL('../wrangler.jsonc', import.meta.url).pathname;
const migrations = new URL('../migrations/', import.meta.url);

async function completedFor(h, jobId, masterId) {
  await h.published(jobId); await h.offer(jobId, masterId);
  const amount = h.repository.state.jobs[jobId].offers[masterId].initialPrice;
  await h.ok(`${masterId}:master`, { type: 'final_application', jobId, masterId, confirmed: true, amount, recipientId: 'client' });
  await h.ok('client:client', { type: 'select_master', jobId, masterId, confirmed: true, amount });
  await h.ok('client:client', { type: 'cash', jobId });
  await h.ok('client:client', { type: 'accept_work', jobId, accepted: true, explanation: '' });
  await h.ok(`${masterId}:master`, { type: 'complete', jobId });
}

async function fixture({ extraPublished = 0, extraHistory = 0 } = {}) {
  const h = harness();
  h.clock.value = 1000;
  await h.published('open-a'); await h.offer('open-a', 'master'); await h.offer('open-a', 'master2');
  await h.message('master:master', 'hi a', 'open-a', 'master');
  await h.bilateral('open-a', 'master2');
  await h.published('open-b'); await h.offer('open-b', 'master2');
  await h.completed('cash', 'done');
  await h.published('expired'); await h.offer('expired', 'master');
  h.clock.value += h.config.initialDuration + 1;
  await h.ok('admin', { type: 'threshold', masterId: 'master', amount: 10_000_000n });
  await h.ok('admin', { type: 'threshold', masterId: 'master2', amount: 10_000_000n });
  await h.ok('client:client', { type: 'request_support', id: 'req', reason: 'Synthetic', photoIds: [], attachmentSetId: null });
  await h.ok('admin', { type: 'support', id: 'support-req', userId: 'client', userRole: 'client', basis: 'contact', basisId: 'req' });
  await h.ok('admin', { type: 'message', chatId: 'support-req', id: 'support-answer', original: 'Synthetic reply', photoIds: [], sender: 'helpy' });
  await h.ok('master:master', { type: 'request_repayment', id: 'repay', amount: 100n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'support-repay', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'repay' });
  await h.ok('admin', { type: 'agree_repayment', requestId: 'repay', amount: 100n, method: 'bank_transfer', agreementId: 'agreement' });
  await h.ok('admin', { type: 'feedback', id: 'fb', original: 'Synthetic feedback' });
  await h.ok('admin', { type: 'inbox', id: 'notice', recipientId: 'client', original: 'Synthetic notice' });
  await h.ok('master:master', { type: 'preferences', preference: { userId: 'master', role: 'master', eventTypes: [], channels: [], soundRequested: false } });
  for (let i = 0; i < extraPublished; i++) {
    await h.published(`extra-${i}`); await h.offer(`extra-${i}`, 'master2');
    await h.message('master2:master', `extra ${i}`, `extra-${i}`, 'master2');
  }
  for (let i = 0; i < extraHistory; i++) await completedFor(h, `history-${i}`, 'master2');
  return h;
}

async function setup(t, options) {
  const h = await fixture(options);
  const platform = await getPlatformProxy({ configPath, persist: false, remoteBindings: false, envFiles: [] });
  t.after(async () => { await platform.dispose(); });
  const raw = platform.env.DB;
  const apply = async name => {
    const statements = unstable_splitSqlQuery(await readFile(new URL(name, migrations), 'utf8'));
    assert.ok((await raw.batch(statements.map(sql => raw.prepare(sql)))).every(row => row.success), name);
  };
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql') && name < '0009_p01_addressed_work.sql').sort()) await apply(name);
  const entries = [];
  const makeDb = () => ({
    prepare(sql) { const stmt = raw.prepare(sql); return { sql, stmt, bind(...args) { return { sql, stmt: stmt.bind(...args) }; } }; },
    async batch(statements) {
      const results = await raw.batch(statements.map(x => x.stmt));
      entries.push(...results.map((result, i) => ({ sql: statements[i].sql, result })));
      return results;
    },
  });
  const db = makeDb();
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-public-profile', 'fixture', 'seed', 'return', state => { Object.assign(state, structuredClone(h.repository.state)); return { ok: true, value: null }; })).ok, true);
  await apply('0009_p01_addressed_work.sql');
  await repository.read();
  const present = new Set(['support_attachment_sets', 'support_requests', 'saved_translations', 'chat_content_purges']);
  const ports = { ...h.ports, repository };
  const measure = async action => {
    entries.length = 0;
    const start = performance.now();
    const value = await action();
    const metric = name => entries.every(row => Number.isSafeInteger(row.result.meta?.[name])) ? entries.reduce((sum, row) => sum + row.result.meta[name], 0) : null;
    if (process.env.PUBLIC_SQL_TRACE === '1') console.log(JSON.stringify({ trace: entries.map(row => ({ sql: row.sql.slice(0, 140), rowsRead: row.result.meta?.rows_read, rowsReturned: row.result.results.length })) }));
    return { value, metrics: { statements: entries.length, returnedRows: entries.reduce((sum, row) => sum + row.result.results.length, 0), rowsRead: metric('rows_read'), rowsWritten: metric('rows_written'), payloadBytes: entries.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.result.results)), 0), elapsedMs: Math.round((performance.now() - start) * 100) / 100 } };
  };
  const read = (repositoryImpl, session, input) => query(repositoryImpl, h.ports.auth, h.clock, session, input, ports);
  return { h, repository, db, present, measure, read };
}

const cases = [
  ['', { type: 'public_jobs' }, 'public'],
  ['master:master', { type: 'feed' }, 'feed-master'],
  ['master2:master', { type: 'feed' }, 'feed-master2'],
];

for (const [history, options] of [['small', {}], ['published-growth', { extraPublished: 6 }], ['history-growth', { extraHistory: 6 }], ['expanded', { extraPublished: 2, extraHistory: 6 }]]) {
  test(`R7 integrated dispatch public/feed workerd D1 profile ${history}: equal results, fewer rows read, zero written`, async t => {
    const f = await setup(t, options);
    const revision = await f.repository.admittedRevision();
    const regressions=[];
    for (const [session, input, label] of cases) {
      const before = await f.measure(() => f.read({ read: () => f.repository.read() }, session, input));
      const after = await f.measure(() => f.read(f.repository, session, input));
      const coldBefore=await f.measure(()=>f.read({read:()=>new D1AtomicRepository(f.db).read()},session,input));
      const coldAfter=await f.measure(()=>f.read(new D1AtomicRepository(f.db),session,input));
      assert.deepEqual(coldAfter.value,coldBefore.value);
      assert.equal(coldBefore.metrics.rowsWritten,0); assert.equal(coldAfter.metrics.rowsWritten,0);
      assert.ok(Number.isSafeInteger(coldBefore.metrics.rowsRead)&&Number.isSafeInteger(coldAfter.metrics.rowsRead));
      if(coldAfter.metrics.rowsRead>coldBefore.metrics.rowsRead)regressions.push({phase:"cold",session,input,before:coldBefore.metrics.rowsRead,after:coldAfter.metrics.rowsRead});
      console.log(JSON.stringify({profile:'r7-integrated-public-cold',history,session,input,before:coldBefore.metrics,after:coldAfter.metrics,remoteD1Certified:false}));
      assert.deepEqual(after.value, before.value, `${history}/${label}`);
      assert.equal(before.metrics.rowsWritten, 0, `${history}/${label} before written`);
      assert.equal(after.metrics.rowsWritten, 0, `${history}/${label} after written`);
      assert.ok(Number.isSafeInteger(after.metrics.rowsRead), `${history}/${label} missing rows_read`);
      assert.ok(Number.isSafeInteger(before.metrics.rowsRead), `${history}/${label} missing full rows_read`);
      if(after.metrics.rowsRead>=before.metrics.rowsRead)regressions.push({phase:"warm",session,input,before:before.metrics.rowsRead,after:after.metrics.rowsRead});
      assert.ok(after.metrics.returnedRows < before.metrics.returnedRows, `${history}/${label} returnedRows ${after.metrics.returnedRows} !< ${before.metrics.returnedRows}`);
      assert.ok(after.metrics.payloadBytes < before.metrics.payloadBytes, `${history}/${label} payload ${after.metrics.payloadBytes} !< ${before.metrics.payloadBytes}`);
      console.log(JSON.stringify({ profile: 'r7-integrated-public-feed', history, options, label, session, before: before.metrics, after: after.metrics, remoteD1Certified: false }));
    }
    assert.equal(await f.repository.admittedRevision(), revision);
    assert.deepEqual(regressions,[],`${history}: selected read-cost regressions`);
  });
}
