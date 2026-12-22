import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness, user } from './f2-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { D1AtomicRepository, RepositoryError } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { financialOverview } from '../dist/application/financial-overview.js';
import { query } from '../dist/application/queries.js';
import { checked, own } from '../dist/domain/core.js';
import { accountById, requireActive } from '../dist/domain/accounts.js';
import { effectivePolicy } from '../dist/domain/policy.js';

const configPath = new URL('../wrangler.jsonc', import.meta.url).pathname;
const migrations = new URL('../migrations/', import.meta.url);

async function completedFor(h, jobId, masterId) {
  await h.reserved(jobId, masterId);
  await h.ok('client:client', { type: 'cash', jobId });
  await h.ok('client:client', { type: 'accept_work', jobId, accepted: true, explanation: '' });
  await h.ok(`${masterId}:master`, { type: 'complete', jobId });
}

async function completedCardFor(h, jobId, masterId) {
  await h.reserved(jobId, masterId);
  await h.ok('client:client', { type: 'initiate_payment', jobId, id: `payment:${jobId}`, route: 'card' });
  h.outcomes.set(`success:${jobId}`, { operationId: `payment:${jobId}`, amount: h.repository.state.jobs[jobId].financial.fap, currency: 'THB', status: 'success' });
  await h.ok('admin', { type: 'payment_outcome', jobId, proof: `success:${jobId}` });
  await h.ok('client:client', { type: 'accept_work', jobId, accepted: true, explanation: '' });
  await h.ok(`${masterId}:master`, { type: 'complete', jobId });
}

async function buildState(h, extra) {
  h.clock.value = Date.UTC(2026, 11, 10) / 1000;
  await h.completed('card', 'card');
  await h.completed('cash', 'cash');
  await h.ok('master:master', { type: 'locale', locale: 'ru' });
  await h.ok('admin', { type: 'start_payout', jobId: 'card', attemptId: 'payout-attempt' });
  const payoutAttempt = h.repository.state.payouts.card.attempts[0];
  h.outcomes.set('payout-success', { operationId: payoutAttempt.id, amount: payoutAttempt.amount, currency: 'THB', status: 'success' });
  await h.ok('admin', { type: 'payout_outcome', jobId: 'card', proof: 'payout-success' });
  await h.assigned('card', 'settle');
  await h.bilateral('settle', 'master');
  await h.ok('master:master', { type: 'cancel', jobId: 'settle', id: 'cancel-settle', reason: 'false_call', explanation: 'Synthetic circumstances', evidence: ['master-evidence'], confirmed: true, classification: 'false_call', remainingWork: '' });
  await h.ok('admin', { type: 'decide_resolution', caseId: 'case:cancel-settle', decision: { id: 'decision-settle', type: 'false_call', reason: 'Synthetic verified circumstances', evidence: ['master-evidence'], facts: { arrived: true, partialWork: false, voluntaryRefusalProven: false, acceptanceReviewed: true, historyReviewed: true } } });
  const refund = Object.values(h.repository.state.obligations).find(value => value.kind === 'refund');
  await h.ok('admin', { type: 'start_settlement', obligationId: refund.id, attemptId: 'refund-attempt' });
  const refundAttempt = h.repository.state.obligations[refund.id].attempts[0];
  h.outcomes.set('refund-success', { operationId: refundAttempt.id, amount: refundAttempt.amount, currency: 'THB', status: 'success' });
  await h.ok('admin', { type: 'settlement_outcome', obligationId: refund.id, proof: 'refund-success' });
  await h.ok('admin', { type: 'threshold', masterId: 'master', amount: 150n }, 'threshold-master-op');
  await completedFor(h, 'other', 'master2');
  const rootAuth = { ...h.ports.auth, async authenticate(token) { return token === 'root' ? { ok: true, value: { userId: 'root', role: 'admin', permissions: ['finance', 'support', 'policy'], administrativeLevel: 'superadmin' } } : h.ports.auth.authenticate(token); } };
  const rootCore = new DomainCore({ ...h.ports, auth: rootAuth });
  const bank = (revision, account) => ({ method: 'bank_transfer', revision, recipient: 'TEST RECIPIENT', bank: 'TEST BANK', account, instruction: 'TEST ONLY.' });
  assert.equal((await rootCore.execute('root', 'cfg-v1', { type: 'configure_repayment_method', configuration: bank('v1', 'TEST-ONE'), expectedRevision: 'controlled-bank-v1' })).ok, true);
  await h.ok('master:master', { type: 'request_repayment', id: 'r1', amount: 100n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'r1-chat', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'r1' });
  await h.ok('admin', { type: 'agree_repayment', requestId: 'r1', amount: 100n, method: 'bank_transfer', agreementId: 'a1' });
  assert.equal((await rootCore.execute('root', 'cfg-v2', { type: 'configure_repayment_method', configuration: bank('v2', 'TEST-TWO'), expectedRevision: 'v1' })).ok, true);
  await h.ok('admin', { type: 'agree_repayment', requestId: 'r1', amount: 80n, method: 'bank_transfer', agreementId: 'a2' });
  await h.ok('admin', { type: 'receive_repayment', requestId: 'r1', masterId: 'master', amount: 80n, receiptId: 'receipt-1', agreementId: 'a2', actuallyReceived: true, evidence: 'Synthetic receipt 1' });
  await h.ok('master:master', { type: 'request_repayment', id: 'r2', amount: 50n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'r2-chat', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'r2' });
  await h.ok('admin', { type: 'agree_repayment', requestId: 'r2', amount: 50n, method: 'cash', agreementId: 'a3' });
  await h.ok('master2:master', { type: 'request_repayment', id: 'other-r', amount: 40n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'other-r-chat', userId: 'master2', userRole: 'master', basis: 'repayment', basisId: 'other-r' });
  await h.ok('admin', { type: 'agree_repayment', requestId: 'other-r', amount: 40n, method: 'cash', agreementId: 'a-other' });
  await h.ok('admin', { type: 'receive_repayment', requestId: 'other-r', masterId: 'master2', amount: 40n, receiptId: 'receipt-2', agreementId: 'a-other', actuallyReceived: true, evidence: 'Synthetic receipt 2' });
  await completedCardFor(h, 'other-card', 'master2');
  h.repository.state.users['inactive-master'] = { ...user('inactive-master', 'master'), masterActive: false };
  for (let i = 0; i < extra; i++) {
    await completedCardFor(h, `extra-${i}`, 'master2');
    h.repository.state.users[`other-${i}`] = user(`other-${i}`, 'client');
  }
}

async function setup(t, extra) {
  const h = harness();
  await buildState(h, extra);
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
    prepare(sql) { const stmt = raw.prepare(sql); return { sql, stmt, bind(...args) { return { sql, stmt: stmt.bind(...args) }; } }; },
    async batch(statements) {
      const results = await raw.batch(statements.map(x => x.stmt));
      entries.push(...results.map((result, i) => ({ sql: statements[i].sql, result })));
      return results;
    },
  });
  const db = makeDb();
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-financial-profile', 'fixture', 'seed', 'return', state => { Object.assign(state, structuredClone(h.repository.state)); return { ok: true, value: null }; })).ok, true);
  await apply('0009_p01_addressed_work.sql');
  await repository.read();
  const auth = { ...h.ports.auth, async authenticate(token) {
    if (token === 'finance') return { ok: true, value: { userId: 'employee-finance', role: 'admin', permissions: ['finance'] } };
    if (token === 'support-admin') return { ok: true, value: { userId: 'employee-support', role: 'admin', permissions: ['support'] } };
    return h.ports.auth.authenticate(token);
  } };
  const ports = { ...h.ports, auth, repository };
  const measure = async action => {
    entries.length = 0;
    const start = performance.now();
    const value = await action();
    const metric = name => entries.every(row => Number.isSafeInteger(row.result.meta?.[name])) ? entries.reduce((sum, row) => sum + row.result.meta[name], 0) : null;
    return { value, metrics: { statements: entries.length, returnedRows: entries.reduce((sum, row) => sum + row.result.results.length, 0), rowsRead: metric('rows_read'), rowsWritten: metric('rows_written'), payloadBytes: entries.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.result.results)), 0), elapsedMs: Math.round((performance.now() - start) * 100) / 100 } };
  };
  const readWith = (target,session,input) => query(target,auth,h.clock,session,{type:'financial_overview',...input},ports);
  const readScoped = (session, input) => readWith(repository, session, input);
  const readCold = (session, input) => readWith(new D1AtomicRepository(makeDb()), session, input);
  return { h, db, repository, auth, ports, measure, readScoped, readCold, entries };
}

const cases = [
  ['master:master', { masterId: null, cursor: null, limit: 50 }],
  ['master:master', { masterId: 'master', cursor: null, limit: 50 }],
  ['master2:master', { masterId: null, cursor: null, limit: 50 }],
  ['master2:master', { masterId: 'master2', cursor: null, limit: 50 }],
  ['client:client', { masterId: null, cursor: null, limit: 50 }],
  ['stranger:client', { masterId: null, cursor: null, limit: 50 }],
  ['finance', { masterId: null, cursor: null, limit: 50 }],
  ['finance', { masterId: 'master', cursor: null, limit: 50 }],
  ['finance', { masterId: 'master2', cursor: null, limit: 50 }],
  ['admin', { masterId: null, cursor: null, limit: 50 }],
  ['admin', { masterId: 'master', cursor: null, limit: 50 }],
  ['admin', { masterId: 'master2', cursor: null, limit: 50 }],
  ['support-admin', { masterId: null, cursor: null, limit: 50 }],
];

for (const [fixture, extra] of [['small', 0], ['grown', 6]]) test(`P01 financial overview workerd D1 profile ${fixture}: equal results, fewer rows read, zero written`, async t => {
  const f = await setup(t, extra);
  const revision = await f.repository.admittedRevision();
  const warmed = new Map();
  for (const [session, input] of cases) {
    const before = await f.measure(() => query({read:()=>f.repository.read()}, f.auth, f.h.clock, session, { type: 'financial_overview', ...input }, f.ports));
    const after = await f.measure(() => f.readScoped(session, input));
    warmed.set(`${session}/${input.masterId}`, { before: before.value, after: after.value, fullRowsRead: before.metrics.rowsRead });
    if (process.env.FINANCIAL_TRACE === '1') console.log(JSON.stringify({ trace: session, top: [...f.entries].sort((a, b) => (b.result.meta?.rows_read ?? 0) - (a.result.meta?.rows_read ?? 0)).slice(0, 8).map(row => ({ read: row.result.meta?.rows_read, returned: row.result.results.length, sql: row.sql.slice(0, 220) })) }));
    assert.deepEqual(after.value, before.value, `${fixture}/${session}/${input.masterId}`);
    assert.equal(before.metrics.rowsWritten, 0, `${fixture}/${session} before written`);
    assert.equal(after.metrics.rowsWritten, 0, `${fixture}/${session} after written`);
    assert.ok(Number.isSafeInteger(after.metrics.rowsRead), `${fixture}/${session} missing rows_read`);
    assert.ok(Number.isSafeInteger(before.metrics.rowsRead), `${fixture}/${session} missing full rows_read`);
    assert.ok(after.metrics.rowsRead < before.metrics.rowsRead, `${fixture}/${session}/${input.masterId} rowsRead ${after.metrics.rowsRead} !< ${before.metrics.rowsRead}`);
    assert.ok(after.metrics.returnedRows < before.metrics.returnedRows, `${fixture}/${session} returnedRows ${after.metrics.returnedRows} !< ${before.metrics.returnedRows}`);
    assert.ok(after.metrics.payloadBytes < before.metrics.payloadBytes, `${fixture}/${session} payload ${after.metrics.payloadBytes} !< ${before.metrics.payloadBytes}`);
    assert.ok(f.entries.every(row => /^(SELECT|WITH)\b/.test(row.sql)));
    console.log(JSON.stringify({ profile: 'workerd-financial-overview', fixture, extra, session, masterId: input.masterId, phase: 'warm', before: before.metrics, after: after.metrics, remoteD1Certified: false }));
  }
  const masterInput = { masterId: null, cursor: null, limit: 50 };
  const cold = await f.measure(() => f.readCold('master:master', masterInput));
  const reference = warmed.get('master:master/null');
  assert.deepEqual(cold.value, reference.after, `${fixture} cold value`);
  assert.equal(cold.metrics.rowsWritten, 0, `${fixture} cold written`);
  assert.ok(cold.metrics.rowsRead < reference.fullRowsRead, `${fixture} cold rowsRead ${cold.metrics.rowsRead} !< ${reference.fullRowsRead}`);
  assert.ok(f.entries.every(row => /^(SELECT|WITH)\b/.test(row.sql)));
  console.log(JSON.stringify({ profile: 'workerd-financial-overview', fixture, extra, session: 'master:master', masterId: null, phase: 'cold', before: { rowsRead: reference.fullRowsRead }, after: cold.metrics, remoteD1Certified: false }));
  assert.equal(await f.repository.admittedRevision(), revision);
});
