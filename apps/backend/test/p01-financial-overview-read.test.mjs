import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { harness, user } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository, RepositoryError } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { financialOverview } from '../dist/application/financial-overview.js';
import { query } from '../dist/application/queries.js';
import { checked, own } from '../dist/domain/core.js';
import { accountById, requireActive } from '../dist/domain/accounts.js';
import { effectivePolicy } from '../dist/domain/policy.js';
import { requireThat } from '../dist/domain/core.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { DomainCore } from '../dist/application/domain-core.js';

const admin8 = { userId: 'admin', role: 'admin', permissions: ['policy', 'system_settings', 'catalog', 'content_approval', 'finance', 'support', 'scheduler', 'provider', 'resolution', 'reviews', 'accounts', 'negotiation', 'retention'] };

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

async function buildState(h, { extra = 0, legacy = false, numbering = true } = {}) {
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
  // Repayment configuration changes are superadmin operations in production.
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
  let retainedLegacy = null;
  if (legacy) {
    await h.ok('master:master', { type: 'request_repayment', id: 'legacy-x', amount: 10n, confirmed: true });
    retainedLegacy = structuredClone(h.repository.state.repayments['legacy-x']);
    delete h.repository.state.repayments['legacy-x'];
  }
  await h.ok('master:master', { type: 'request_repayment', id: 'r2', amount: 50n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'r2-chat', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'r2' });
  await h.ok('admin', { type: 'agree_repayment', requestId: 'r2', amount: 50n, method: 'cash', agreementId: 'a3' });
  if (retainedLegacy) h.repository.state.repayments['legacy-x'] = retainedLegacy;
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
  if (!numbering) {
    const numbers = h.repository.state.events.filter(event => event.type === 'operation:receipt_number' && event.facts.receiptId === 'receipt-1');
    h.repository.state.events = h.repository.state.events.filter(event => !numbers.includes(event));
    for (const event of numbers) { delete h.repository.state.retention[`audit:${event.id}`]; delete h.repository.state.retentionOrigins[`audit:${event.id}`]; }
  }
  return h;
}

async function buildFile(t, options = {}) {
  const h = harness();
  await buildState(h, options);
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-p01-financial-'));
  const file = path.join(directory, 'state.sqlite');
  const db = new LocalDatabase(file, { f5: true });
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-financial', 'fixture', 'seed', 'return', state => { Object.assign(state, structuredClone(h.repository.state)); return { ok: true, value: null }; })).ok, true);
  db.sqlite.exec(readFileSync(new URL('../migrations/0008_p01_transaction_background_indexes.sql', import.meta.url), 'utf8'));
  if (options.withKeys !== false) db.sqlite.exec(readFileSync(new URL('../migrations/0009_p01_addressed_work.sql', import.meta.url), 'utf8'));
  await repository.read();
  db.close();
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });
  return { h, file, directory };
}

async function openCopy(t, built) {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-p01-financial-copy-'));
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });
  const file = path.join(directory, 'state.sqlite');
  copyFileSync(built.file, file);
  const db = new LocalDatabase(file, { openExisting: true, f5: true });
  const repository = new D1AtomicRepository(db);
  await repository.read(); // prime schema discovery identically for both paths
  const auth = { ...built.h.ports.auth, async authenticate(token) {
    if (token === 'finance') return { ok: true, value: { userId: 'employee-finance', role: 'admin', permissions: ['finance'] } };
    if (token === 'support-admin') return { ok: true, value: { userId: 'employee-support', role: 'admin', permissions: ['support'] } };
    return built.h.ports.auth.authenticate(token);
  } };
  const ports = { ...built.h.ports, auth, repository };
  const stats = { statements: 0, returnedRows: 0, bytes: 0, sqls: [] };
  const batch = db.batch.bind(db);
  db.batch = async statements => {
    const result = await batch(statements);
    stats.statements += statements.length;
    stats.returnedRows += result.reduce((sum, row) => sum + row.results.length, 0);
    stats.bytes += Buffer.byteLength(JSON.stringify(result));
    stats.sqls.push(...statements.map(statement => statement.sql));
    return result;
  };
  const measure = async fn => {
    Object.assign(stats, { statements: 0, returnedRows: 0, bytes: 0, sqls: [] });
    const start = performance.now();
    const value = await fn();
    return { value, elapsedMs: Math.round((performance.now() - start) * 100) / 100, statements: stats.statements, returnedRows: stats.returnedRows, bytes: stats.bytes, sqls: [...stats.sqls] };
  };
  const full = session => query({read:()=>repository.read()}, auth, built.h.clock, session, { type: 'financial_overview', ...currentInput }, ports);
  let currentInput = null;
  const readFull = (session, input) => { currentInput = input; return full(session); };
  const readScoped = (session,input) => query(repository, auth, built.h.clock, session, {type:'financial_overview',...input}, ports);
  const direct = async (session, input) => {
    const actor = (await auth.authenticate(session)).value;
    const run = async state => checked(() => {
      const policy = effectivePolicy(state.policies, built.h.clock.now(), state.events);
      return financialOverview(state, actor, input, policy, built.h.ports.repaymentFormats);
    });
    let fullState;
    try { fullState = await repository.read(); } catch { return [{ ok: false, error: { code: 'RepositoryUnavailable' } }, { ok: false, error: { code: 'RepositoryUnavailable' } }]; }
    let scopedState;
    try { scopedState = await repository.readFinancialOverview(); }
    catch { return [run(fullState), { ok: false, error: { code: 'RepositoryUnavailable' } }]; }
    return [await run(fullState), await run(scopedState)];
  };
  return { built, h: built.h, db, repository, auth, ports, measure, readFull, readScoped, direct, admin8 };
}

function assertSame(before, after) {
  assert.equal(after.ok, before.ok, JSON.stringify({ before, after }, (k, v) => typeof v === 'bigint' ? String(v) : v));
  if (!before.ok) {
    assert.equal(after.error.code, before.error.code);
    if (before.error.code !== 'RepositoryUnavailable') assert.deepEqual(after, before);
    return;
  }
  assert.deepEqual(after, before);
}

async function compare(f, session, input) {
  const before = await f.readFull(session, input);
  const after = await f.readScoped(session, input);
  assertSame(before, after);
  return after;
}

test('P01 financial overview scoped read matches full projection for all roles, targets, paging and empty pages', async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  const revision = await f.repository.admittedRevision();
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
    ['admin', { masterId: 'master', cursor: null, limit: 50 }],
    ['master:master', { masterId: 'master', cursor: 'zzzz', limit: 1 }],
    ['master:master', { masterId: null, cursor: 'repayment:r1', limit: 50 }],
  ];
  const results = new Map();
  for (const [session, input] of cases) results.set(`${session}:${input.masterId}:${input.cursor}`, await compare(f, session, input));
  const master = results.get('master:master:null:null').value;
  assert.equal(master.masterId, 'master');
  assert.equal(master.activeRepaymentId, 'r2');
  assert.equal(master.debt.thresholdSource, 'individual');
  assert.equal(master.debt.individualThreshold, 150n);
  assert.equal(master.debt.outstandingDebt, 220n);
  assert.equal(master.debt.effectiveMasterDebtThreshold, 150n);
  assert.equal(master.debt.cashAvailable, false);
  assert.equal(master.debt.mode, 'noncash_only');
  const ids = master.records.map(record => record.id);
  assert.ok(ids.includes('payout:payout:card'));
  assert.ok(ids.includes('compensation:decision-settle:compensation'));
  assert.ok(!ids.some(id => id.startsWith('refund:')));
  const received = master.records.find(record => record.id === 'repayment:r1');
  assert.equal(received.receipt.publicNumber, 'HP-26-00000001');
  assert.equal(received.receipt.evidence, '');
  assert.equal(received.receipt.actorId, undefined);
  assert.equal(received.receipt.basisKind, 'manual');
  assert.equal(received.instructionHistory.length, 2);
  assert.equal(received.instruction, null);
  assert.equal(received.instructionHistory.at(-1).configuration.account, 'TEST-TWO');
  const staff = results.get('finance:master:null').value;
  assert.deepEqual(staff.debt, master.debt);
  const staffReceipt = staff.records.find(record => record.id === 'repayment:r1').receipt;
  assert.equal(staffReceipt.actorId, 'admin');
  assert.equal(staffReceipt.evidence, 'Synthetic receipt 1');
  assert.equal(staffReceipt.channel, 'bank_transfer');
  const master2 = results.get('finance:master2:null').value;
  assert.equal(master2.debt.thresholdSource, 'global');
  assert.equal(master2.debt.individualThreshold, null);
  assert.equal(master2.records.find(record => record.id === 'repayment:other-r').receipt.publicNumber, 'HP-26-00000002');
  const client = results.get('client:client:null:null').value;
  assert.deepEqual(client.records.map(record => record.id), ['refund:decision-settle:refund']);
  assert.equal(client.debt, null);
  assert.equal(client.activeRepaymentId, null);
  assert.deepEqual(results.get('stranger:client:null:null').value.records, []);
  assert.equal(results.get('master:master:master:zzzz').value.records.length, 0);
  assert.equal(results.get('master:master:master:zzzz').value.activeRepaymentId, 'r2');
  // Pagination walk: cursor pages concatenate to the single-page result.
  let cursor = null; const walked = [];
  for (let page = 0; page < 12; page++) {
    const value = (await compare(f, 'master:master', { masterId: null, cursor, limit: 1 })).value;
    walked.push(...value.records);
    cursor = value.nextCursor;
    if (!cursor) break;
  }
  assert.deepEqual(walked.map(record => record.id), ids);
  // Authorization failures and unknown/inactive targets.
  for (const [session, input, code] of [
    ['master2:master', { masterId: 'master', cursor: null, limit: 50 }, 'Unauthorized'],
    ['client:client', { masterId: 'master', cursor: null, limit: 50 }, 'Unauthorized'],
    ['support-admin', { masterId: null, cursor: null, limit: 50 }, 'Unauthorized'],
    ['finance', { masterId: 'ghost', cursor: null, limit: 50 }, 'NotFound'],
    ['finance', { masterId: 'inactive-master', cursor: null, limit: 50 }, 'NotFound'],
  ]) {
    const value = await compare(f, session, input);
    assert.equal(value.ok, false);
    assert.equal(value.error.code, code);
  }
  assert.equal(await f.repository.admittedRevision(), revision);
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('P01 financial overview scoped read preserves requestId path, legacy active history and inactive actor errors', async t => {
  const built = await buildFile(t, { legacy: true });
  const f = await openCopy(t, built);
  const actor = { userId: 'master', role: 'master', permissions: [] };
  const [before, after] = await f.direct('master:master', { masterId: null, cursor: null, limit: 1, requestId: 'r2' });
  assertSame(before.ok ? { ok: true, value: before.value } : before, after.ok ? { ok: true, value: after.value } : after);
  assert.equal(after.value.records[0].repayment.id, 'r2');
  const overview = await compare(f, 'master:master', { masterId: null, cursor: null, limit: 50 });
  assert.equal(overview.value.activeRepaymentId, 'legacy-x');
  assert.ok(overview.value.records.some(record => record.id === 'repayment:legacy-x'));
  // Inactive master actor: query-level RoleInactive, projection-level NotFound.
  f.db.sqlite.prepare("UPDATE users SET master_active=0 WHERE user_id='master2'").run();
  const full = await f.readFull('master2:master', { masterId: null, cursor: null, limit: 50 });
  const scoped = await f.readScoped('master2:master', { masterId: null, cursor: null, limit: 50 });
  assertSame(full, scoped);
  assert.equal(scoped.error.code, 'RoleInactive');
  const [directFull, directScoped] = await f.direct('master2:master', { masterId: null, cursor: null, limit: 50 });
  assertSame(directFull.ok ? { ok: true, value: directFull.value } : directFull, directScoped.ok ? { ok: true, value: directScoped.value } : directScoped);
  assert.equal(directScoped.error.code, 'NotFound');
});

for (const [name, extra] of [['small', 0], ['grown', 12]]) test(`P01 financial overview profile ${name} fixture: scoped reads fewer rows and bytes, no writes`, async t => {
  const built = await buildFile(t, { extra });
  const f = await openCopy(t, built);
  const revision = await f.repository.admittedRevision();
  for (const [session, input] of [
    ['master:master', { masterId: null, cursor: null, limit: 50 }],
    ['master2:master', { masterId: null, cursor: null, limit: 50 }],
    ['client:client', { masterId: null, cursor: null, limit: 50 }],
    ['finance', { masterId: null, cursor: null, limit: 50 }],
  ]) {
    const before = await f.measure(() => f.readFull(session, input));
    const after = await f.measure(() => f.readScoped(session, input));
    assertSame(before.value, after.value);
    assert.ok(after.sqls.every(sql => /^(SELECT|WITH)\b/.test(sql)), after.sqls.join('\n'));
    assert.ok(!after.sqls.some(sql => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql)));
    assert.ok(after.returnedRows < before.returnedRows, `${session} rows ${after.returnedRows} !< ${before.returnedRows}`);
    assert.ok(after.bytes < before.bytes, `${session} bytes ${after.bytes} !< ${before.bytes}`);
    console.log(JSON.stringify({ profile: 'sqlite-financial-overview', fixture: name, extra, session, masterId: input.masterId, before: { statements: before.statements, returnedRows: before.returnedRows, bytes: before.bytes, elapsedMs: before.elapsedMs }, after: { statements: after.statements, returnedRows: after.returnedRows, bytes: after.bytes, elapsedMs: after.elapsedMs }, readOnlyStatements: true, rowsWritten: 0, remoteD1Certified: false }));
  }
  assert.equal(await f.repository.admittedRevision(), revision);
});

test('P01 financial overview scoped read works without p01_event_keys via JSON predicates', async t => {
  const built = await buildFile(t, { withKeys: false });
  const f = await openCopy(t, built);
  await compare(f, 'master:master', { masterId: null, cursor: null, limit: 50 });
  await compare(f, 'finance', { masterId: 'master2', cursor: null, limit: 50 });
  await compare(f, 'client:client', { masterId: null, cursor: null, limit: 50 });
});

test('P01 financial overview preserves missing public receipt number as absence in both paths', async t => {
  const built = await buildFile(t, { numbering: false });
  const f = await openCopy(t, built);
  const value = (await compare(f, 'master:master', { masterId: null, cursor: null, limit: 50 })).value;
  const receipt = value.records.find(record => record.id === 'repayment:r1').receipt;
  assert.equal(receipt.id, 'receipt-1');
  assert.equal(receipt.publicNumber, undefined);
});

const proofPack = row => { const value = unpack(row.proof_payload); return value; };
const corruptions = [
  ['own offer price forged', db => db.sqlite.prepare("UPDATE offers SET initial_price='9999' WHERE job_id='card'").run(), [['master:master', null, false], ['finance', 'master', false]]],
  ['own chat message forged', db => db.sqlite.prepare("UPDATE chat_messages SET original='Forged' WHERE chat_id='chat:settle:master'").run(), [['master:master', null, false], ['client:client', null, false]]],
  ['own ledger forged', db => { db.sqlite.exec('DROP TRIGGER IF EXISTS ledger_no_update'); db.sqlite.prepare("UPDATE ledger_entries SET change_amount='299' WHERE ledger_id='commission:cash'").run(); }, [['master:master', null, false], ['master2:master', null, true]]],
  ['own threshold history forged', db => db.sqlite.prepare("UPDATE threshold_history SET amount='151' WHERE master_id='master'").run(), [['master:master', null, false], ['master2:master', null, true]]],
  ['global threshold actor forged', db => { db.sqlite.exec('DROP TRIGGER IF EXISTS events_no_update'); db.sqlite.prepare("UPDATE domain_events SET actor_role='client' WHERE type='operation:threshold'").run(); }, [['master:master', null, false], ['master2:master', null, false]]],
  ['duplicate public receipt number forged', db => { db.sqlite.exec('DROP TRIGGER IF EXISTS events_no_update');
    const rows = db.sqlite.prepare("SELECT event_id,facts_payload FROM domain_events WHERE type='operation:receipt_number'").all();
    for (const row of rows) { const facts = unpack(row.facts_payload); if (facts && facts.receiptId === 'receipt-2') { facts.publicNumber = 'HP-26-00000001'; db.sqlite.prepare('UPDATE domain_events SET facts_payload=? WHERE event_id=?').run(pack(facts), row.event_id); } }
  }, [['master:master', null, false], ['stranger:client', null, false], ['master2:master', null, false]]],
  ['configure method forged', db => { db.sqlite.exec('DROP TRIGGER IF EXISTS events_no_update');
    const row = db.sqlite.prepare("SELECT event_id,proof_payload FROM domain_events WHERE type='operation:configure_repayment_method' ORDER BY event_sequence DESC LIMIT 1").get();
    const proof = proofPack(row); proof.configuration = { ...proof.configuration, account: 'FORGED' };
    db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE event_id=?').run(pack(proof), row.event_id);
  }, [['master:master', null, false], ['client:client', null, true]]],
  ['agreement instruction forged', db => { db.sqlite.exec('DROP TRIGGER IF EXISTS events_no_update');
    const rows = db.sqlite.prepare("SELECT event_id,proof_payload FROM domain_events WHERE type='operation:agree_repayment'").all();
    for (const row of rows) { const proof = proofPack(row); if (proof?.instruction?.agreementId === 'a2') { proof.instruction = { ...proof.instruction, configuration: { ...proof.instruction.configuration, account: 'FORGED' } }; db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE event_id=?').run(pack(proof), row.event_id); } }
  }, [['master:master', null, false], ['client:client', null, true]]],
  ['unrelated offer price forged', db => db.sqlite.prepare("UPDATE offers SET initial_price='9999' WHERE job_id='other-card'").run(), [['master:master', null, true], ['master2:master', null, false], ['finance', null, false]]],
  ['own receipt amount forged', db => db.sqlite.prepare("UPDATE debt_repayments SET received_amount='81' WHERE request_id='r1'").run(), [['master:master', null, false], ['finance', 'master', false]]],
  ['duplicate payout instruction proof', db => {
    const row = db.sqlite.prepare("SELECT * FROM domain_events WHERE type='operation:start_payout'").get();
    const sequence = db.sqlite.prepare('SELECT MAX(event_sequence)+1 AS next FROM domain_events').get().next;
    const duplicate = { ...row, event_sequence: sequence, event_id: 'duplicate-instruction', operation_id: 'duplicate-operation' };
    const keys = Object.keys(duplicate);
    db.sqlite.prepare(`INSERT INTO domain_events(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`).run(...keys.map(k => duplicate[k]));
  }, [['master:master', null, false], ['client:client', null, true]]],
  ['own account forged', db => db.sqlite.prepare("UPDATE users SET email='forged@example.invalid' WHERE user_id='master'").run(), [['master:master', null, false], ['client:client', null, true]]],
  ['transfer admission staged', db => db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)').run('transfer:admission', pack({ state: 'staged', snapshotId: 'a'.repeat(64), safetyDigest: 'b'.repeat(64), targetId: 'c'.repeat(32) })), [['master:master', null, false], ['finance', 'master', false]]],
];

for (const [name, corrupt, sessions] of corruptions) test(`P01 financial overview corruption equivalence: ${name}`, async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  corrupt(f.db);
  for (const [session, masterId, shouldPass] of sessions) {
    const input = { masterId, cursor: null, limit: 50 };
    const before = await f.readFull(session, input);
    const after = await f.readScoped(session, input);
    assertSame(before, after);
    assert.equal(after.ok, shouldPass, `${name}/${session} expected ok=${shouldPass}, got ${JSON.stringify(after, (k, v) => typeof v === 'bigint' ? String(v) : v)}`);
  }
});

test('P01 financial overview reader rejects corrupt admission metadata like full read', async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  const meta = f.db.sqlite.prepare("SELECT codec_version FROM repository_meta WHERE id='core'").get();
  f.db.sqlite.prepare("UPDATE repository_meta SET codec_version=? WHERE id='core'").run(meta.codec_version + 1);
  await assert.rejects(f.repository.readFinancialOverview(), { code: 'RepositoryUnavailable' });
  assert.equal((await f.readFull('master:master', { masterId: null, cursor: null, limit: 50 })).error.code, 'RepositoryUnavailable');
});

test('INDEPENDENT: contradictory instruction referenced only by binding yields ProviderConflict on both paths', async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  const row = f.db.sqlite.prepare("SELECT * FROM domain_events WHERE type='operation:start_payout'").get();
  const sequence = f.db.sqlite.prepare('SELECT MAX(event_sequence)+1 AS next FROM domain_events').get().next;
  const proof=unpack(row.proof_payload);
  proof.operation.id='unrelated-instruction-id';
  const duplicate={...row,event_sequence:sequence,event_id:'contradictory-binding',operation_id:'unrelated-operation',subject_id:'unrelated-subject',context_payload:pack({kind:'job',jobId:'unrelated-job'}),facts_payload:pack({}),proof_payload:pack(proof)};
  const keys=Object.keys(duplicate);
  f.db.sqlite.prepare(`INSERT INTO domain_events(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...keys.map(k=>duplicate[k]));
  const input={masterId:null,cursor:null,limit:50};
  const before=await f.readFull('master:master',input);
  const after=await f.readScoped('master:master',input);
  console.log('INDEPENDENT_BINDING',JSON.stringify({full:before.ok?'OK':before.error.code,scoped:after.ok?'OK':after.error.code}));
  assert.equal(before.ok,false);
  assert.equal(after.ok,false);
  assert.equal(before.error.code,'ProviderConflict');
  assert.equal(after.error.code,'ProviderConflict');
});

test('P01 financial overview scoped reader issues only SELECT statements and preserves the admitted revision', async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  const revision = await f.repository.admittedRevision();
  const statements = [];
  const batch = f.db.batch.bind(f.db);
  f.db.batch = async values => { statements.push(...values.map(statement => statement.sql)); return batch(values); };
  await f.readScoped('master:master', { masterId: null, cursor: null, limit: 50 });
  assert.ok(statements.length > 0);
  assert.ok(statements.every(sql => /^(SELECT|WITH)\b/.test(sql)), statements.join('\n'));
  assert.ok(!statements.some(sql => /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)));
  assert.equal(await f.repository.admittedRevision(), revision);
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('P01 full financial journal preserves rejection of noncontiguous event sequence', async t => {
  const built=await buildFile(t), f=await openCopy(t,built);
  f.db.sqlite.exec("DROP TRIGGER events_no_update");
  f.db.sqlite.exec('UPDATE domain_events SET event_sequence=event_sequence+10 WHERE event_sequence=(SELECT MAX(event_sequence) FROM domain_events)');
  const input={masterId:null,cursor:null,limit:50};
  const before=await f.readFull('master:master',input), after=await f.readScoped('master:master',input);
  assert.equal(before.error?.code,'RepositoryUnavailable');
  assertSame(before,after);
});


test('P01 integrated financial overview reauthenticates after read and fails closed',async t=>{
  const built=await buildFile(t), f=await openCopy(t,built);
  const input={type:'financial_overview',masterId:null,cursor:null,limit:50};
  const actor=(await f.auth.authenticate('finance')).value;
  for(const next of [{...actor,permissions:[]},{...actor,userId:'other'}]){
    let calls=0;
    const denied=await query(f.repository,{authenticate:async()=>({ok:true,value:++calls===1?actor:next})},f.h.clock,'token',input,f.ports);
    assert.equal(calls,2);assert.equal(denied.error?.code,'Unauthorized');
  }
  const original=f.repository.readFinancialOverview.bind(f.repository);
  f.repository.readFinancialOverview=async()=>{throw new RepositoryError();};
  const unavailable=await f.readScoped('finance',input);
  assert.equal(unavailable.error?.code,'RepositoryUnavailable');
  f.repository.readFinancialOverview=original;
});
