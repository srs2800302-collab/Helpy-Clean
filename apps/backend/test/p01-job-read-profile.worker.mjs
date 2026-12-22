import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness, user } from './f2-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';

const configPath = new URL('../wrangler.jsonc', import.meta.url).pathname;
const migrations = new URL('../migrations/', import.meta.url);

function remapPhotos(items, prefix) {
  const copy = structuredClone(items);
  for (const item of copy) for (const slot of Object.keys(item.photos)) item.photos[slot] = item.photos[slot].map((_, index) => `${prefix}:${slot}:${index}`);
  return copy;
}

async function completedCardFor(h, jobId, masterId) {
  await h.reserved(jobId, masterId);
  await h.ok('client:client', { type: 'initiate_payment', jobId, id: `payment:${jobId}`, route: 'card' });
  h.outcomes.set(`success:${jobId}`, { operationId: `payment:${jobId}`, amount: h.repository.state.jobs[jobId].financial.fap, currency: 'THB', status: 'success' });
  await h.ok('admin', { type: 'payment_outcome', jobId, proof: `success:${jobId}` });
  await h.ok('client:client', { type: 'accept_work', jobId, accepted: true, explanation: '' });
  await h.ok(`${masterId}:master`, { type: 'complete', jobId });
}

async function buildState(h, history, extra) {
  h.clock.value = 1000;
  await h.published('published');
  const draft = { items: remapPhotos(h.repository.state.jobs.published.snapshot.items, 'draft'), cep: 1000n, publicAddress: 'PUBLIC DISTRICT STREET', address: 'PRIVATE EXACT ADDRESS', point: { latitude: 13.7, longitude: 100.5 }, details: { building: 'SYNTHETIC BUILDING' } };
  await h.ok('client:client', { type: 'new_job', id: 'draft', draft });
  await h.offer('published', 'master');
  await h.offer('published', 'master2');
  await h.bilateral('published', 'master');
  await h.bilateral('published', 'master2');
  await h.assigned('cash', 'assigned');
  await h.completed('card', 'completed-card');
  await h.published('purged');
  await h.offer('purged', 'master');
  await h.offer('purged', 'master2');
  await h.bilateral('purged', 'master');
  await h.bilateral('purged', 'master2');
  await h.reserved('purged', 'master');
  await h.ok('client:client', { type: 'cash', jobId: 'purged' });
  await h.ok('admin', { type: 'purge_chat_content', jobId: 'purged' });
  h.repository.state.users['inactive-master'] = { ...user('inactive-master', 'master'), masterActive: false };
  for (let i = 0; i < extra; i++) {
    if (history === 'own') { await completedCardFor(h, `extra-${i}`, 'master'); continue; }
    const source = h.repository.state.jobs.assigned.snapshot;
    const items = remapPhotos(source.items, `stranger-${i}`);
    await h.ok('stranger:client', { type: 'new_job', id: `extra-${i}`, draft: { items, cep: source.cep, publicAddress: source.publicAddress, address: source.address, point: source.point, details: source.details } });
    await h.ok('stranger:client', { type: 'publish_job', jobId: `extra-${i}` });
    await h.offer(`extra-${i}`, 'master2');
    const amount = h.repository.state.jobs[`extra-${i}`].offers.master2.initialPrice;
    await h.ok('master2:master', { type: 'final_application', jobId: `extra-${i}`, masterId: 'master2', confirmed: true, amount, recipientId: 'stranger' });
    await h.ok('stranger:client', { type: 'select_master', jobId: `extra-${i}`, masterId: 'master2', confirmed: true, amount });
    await h.ok('stranger:client', { type: 'initiate_payment', jobId: `extra-${i}`, id: `payment:extra-${i}`, route: 'card' });
    h.outcomes.set(`success:extra-${i}`, { operationId: `payment:extra-${i}`, amount: h.repository.state.jobs[`extra-${i}`].financial.fap, currency: 'THB', status: 'success' });
    await h.ok('admin', { type: 'payment_outcome', jobId: `extra-${i}`, proof: `success:extra-${i}` });
    await h.ok('stranger:client', { type: 'accept_work', jobId: `extra-${i}`, accepted: true, explanation: '' });
    await h.ok('master2:master', { type: 'complete', jobId: `extra-${i}` });
  }
  return h;
}

async function setup(t, history, extra) {
  const h = await buildState(harness(), history, extra);
  const platform = await getPlatformProxy({ configPath, persist: false, remoteBindings: false, envFiles: [] });
  t.after(async () => { await platform.dispose(); });
  const raw = platform.env.DB;
  const apply = async name => {
    const statements = unstable_splitSqlQuery(await readFile(new URL(name, migrations), 'utf8'));
    const results = await raw.batch(statements.map(sql => raw.prepare(sql)));
    assert.ok(results.every(result => result.success), name);
  };
  for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql') && name < '0009_p01_addressed_work.sql').sort()) await apply(name);
  const entries = [];
  const makeDb = () => ({
    prepare(sql) { const stmt = raw.prepare(sql); return { sql, stmt, bind(...args) { return { sql, stmt: stmt.bind(...args), args }; } }; },
    async batch(statements) {
      const results = await raw.batch(statements.map(x => x.stmt));
      entries.push(...results.map((result, i) => ({ sql: statements[i].sql, result })));
      return results;
    },
  });
  const db = makeDb();
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-job-profile', 'fixture', 'seed', 'return', state => { Object.assign(state, structuredClone(h.repository.state)); return { ok: true, value: null }; })).ok, true);
  await apply('0009_p01_addressed_work.sql');
  await repository.read();
  const ports = { ...h.ports, repository };
  const measure = async (label, action) => {
    entries.length = 0;
    const start = performance.now();
    const value = await action();
    const metric = name => entries.every(row => Number.isSafeInteger(row.result.meta?.[name])) ? entries.reduce((sum, row) => sum + row.result.meta[name], 0) : null;
    if (process.env.JOB_SQL_TRACE === '1') console.log(JSON.stringify({ trace: label, sql: entries.map(row => ({ sql: row.sql, rowsRead: row.result.meta?.rows_read, rowsWritten: row.result.meta?.rows_written, returned: row.result.results.length })) }));
    return { value, metrics: { statements: entries.length, returnedRows: entries.reduce((sum, row) => sum + row.result.results.length, 0), rowsRead: metric('rows_read'), rowsWritten: metric('rows_written'), payloadBytes: entries.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.result.results)), 0), elapsedMs: Math.round((performance.now() - start) * 100) / 100 } };
  };
  const full = (session, jobId) => query({ read: () => repository.read() }, h.ports.auth, h.clock, session, { type: 'job', jobId }, ports);
  const scoped = (session, jobId) => query(repository, h.ports.auth, h.clock, session, {type:'job', jobId}, ports);
  const fullHistory = session => query({ read: () => repository.read() }, h.ports.auth, h.clock, session, { type: 'history' }, ports);
  const scopedHistory = session => query(repository, h.ports.auth, h.clock, session, {type:'history'}, ports);
  return { h, db, repository, ports, measure, full, scoped, fullHistory, scopedHistory };
}

const cases = [
  ['client:client', 'published'], ['master:master', 'published'], ['master2:master', 'published'],
  ['stranger:client', 'published'], ['admin', 'purged'], ['', 'published'],
];

for (const [history, extra] of [['small', 0], ['own', 6], ['unrelated', 6]]) test(`P01 job workerd D1 profile ${history}: equal results, fewer rows read, zero written`, async t => {
  if (process.env.JOB_PROFILE_HISTORY && process.env.JOB_PROFILE_HISTORY !== history) {t.skip('explicit profile filter'); return;}
  const f = await setup(t, history, extra);
  const revision = await f.repository.admittedRevision();
  for (const [session, jobId] of cases) {
    const before = await f.measure('full', () => f.full(session, jobId));
    const after = await f.measure('scoped', () => f.scoped(session, jobId));
    assert.deepEqual(after.value, before.value, `${history}/${session}/${jobId}`);
    assert.equal(before.metrics.rowsWritten, 0, `${history}/${session} before written`);
    assert.equal(after.metrics.rowsWritten, 0, `${history}/${session} after written`);
    assert.ok(Number.isSafeInteger(after.metrics.rowsRead), `${history}/${session} missing rows_read`);
    assert.ok(Number.isSafeInteger(before.metrics.rowsRead), `${history}/${session} missing full rows_read`);
    assert.ok(after.metrics.rowsRead < before.metrics.rowsRead, `${history}/${session}/${jobId} rowsRead ${after.metrics.rowsRead} !< ${before.metrics.rowsRead}`);
    assert.ok(after.metrics.returnedRows < before.metrics.returnedRows, `${history}/${session} returnedRows ${after.metrics.returnedRows} !< ${before.metrics.returnedRows}`);
    assert.ok(after.metrics.payloadBytes < before.metrics.payloadBytes, `${history}/${session} payload ${after.metrics.payloadBytes} !< ${before.metrics.payloadBytes}`);
    console.log(JSON.stringify({ profile: 'workerd-job', history, extra, session, jobId, before: before.metrics, after: after.metrics, remoteD1Certified: false }));
  }
  for (const session of ['client:client', 'master:master']) {
    const before = await f.measure('history-full', () => f.fullHistory(session));
    const after = await f.measure('history-scoped', () => f.scopedHistory(session));
    assert.deepEqual(after.value, before.value, `${history}/history/${session}`);
    assert.equal(before.metrics.rowsWritten, 0, `${history}/history/${session} before written`);
    assert.equal(after.metrics.rowsWritten, 0, `${history}/history/${session} after written`);
    assert.ok(after.metrics.rowsRead < before.metrics.rowsRead, `${history}/history/${session} rowsRead ${after.metrics.rowsRead} !< ${before.metrics.rowsRead}`);
    assert.ok(after.metrics.returnedRows < before.metrics.returnedRows, `${history}/history/${session} returnedRows ${after.metrics.returnedRows} !< ${before.metrics.returnedRows}`);
    assert.ok(after.metrics.payloadBytes < before.metrics.payloadBytes, `${history}/history/${session} payload ${after.metrics.payloadBytes} !< ${before.metrics.payloadBytes}`);
    console.log(JSON.stringify({ profile: 'workerd-history', history, extra, session, before: before.metrics, after: after.metrics, remoteD1Certified: false }));
  }
  assert.equal(await f.repository.admittedRevision(), revision);
});
