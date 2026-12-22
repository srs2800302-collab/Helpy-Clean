import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readOrdinaryState } from '../dist/infrastructure/d1/d1-ordinary-reader.js';
import { query } from '../dist/application/queries.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { readStateFixture } from './p01-r6-read-state-fixture.mjs';

const presentTables = ['support_attachment_sets', 'support_requests', 'saved_translations', 'chat_content_purges'];

async function setup(t, options = {}) {
  const fixture = await readStateFixture(options);
  const { h } = fixture;
  await h.reserved('pay', 'master');
  await h.completed('card', 'paid-job');
  const db = new LocalDatabase(':memory:', { f5: true });
  t.after(() => db.close());
  for (const name of ['0008_p01_transaction_background_indexes.sql', '0009_p01_addressed_work.sql']) {
    db.sqlite.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  }
  const repo = new D1AtomicRepository(db);
  assert.equal((await repo.transact('seed-ordinary', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  await repo.read();
  const full = { read: () => repo.read() };
  const sql = [];
  const batch = db.batch.bind(db);
  db.batch = async statements => {
    // node:sqlite silently substitutes NULL for missing bindings; D1 rejects
    // the statement. Keep the local harness as strict as the real database.
    for (const statement of statements) assert.equal((statement.sql.match(/\?/g) ?? []).length, statement.values.length, statement.sql.slice(0, 120));
    sql.push(...statements.map(statement => statement.sql));
    return batch(statements);
  };
  const read = (repository, session, input) => query(repository, h.ports.auth, h.clock, session, input, h.ports);
  const scopedRepository = async (session, input) => {
    const actor = (await h.ports.auth.authenticate(session)).value;
    const request = input.type === 'payment' || input.type === 'payout' ? { type: input.type, jobId: input.jobId, actorId: actor.userId }
      : input.type === 'debt' || input.type === 'cash_availability' ? { type: input.type, masterId: input.masterId, actor }
      : { type: 'repayment', requestId: input.requestId, actor };
    return { read: () => readOrdinaryState(db, request, repo) };
  };
  const compare = async (session, input) => {
    sql.length = 0;
    const actual = await read(await scopedRepository(session, input), session, input);
    const scopedSql = [...sql];
    const expected = await read(full, session, input);
    assert.deepEqual(actual, expected, `${session}/${input.type}`);
    assert.ok(scopedSql.every(statement => /^(SELECT|WITH)\b/i.test(statement.trim())), 'non-read SQL');
    return { actual, expected, scopedSql };
  };
  return { h, db, repo, full, read, compare, sql };
}

const cases = [
  ['client:client', { type: 'payment', jobId: 'pay' }],
  ['master:master', { type: 'payment', jobId: 'pay' }],
  ['master:master', { type: 'payout', jobId: 'paid-job' }],
  ['admin', { type: 'payout', jobId: 'paid-job' }],
  ['master:master', { type: 'debt', masterId: 'master' }],
  ['admin', { type: 'debt', masterId: 'master' }],
  ['client:client', { type: 'cash_availability', masterId: 'master' }],
  ['master:master', { type: 'repayment', requestId: 'repay' }],
  ['admin', { type: 'repayment', requestId: 'repay' }],
  ['stranger:client', { type: 'repayment', requestId: 'repay' }],
];

test('R7 ordinary resources keep the canonical answer or refusal and load only their own evidence', async t => {
  const f = await setup(t, { ownJobs: 2, unrelatedJobs: 2, unrelatedSupport: 2 });
  const changes = f.db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes;
  const revision = await f.repo.admittedRevision();
  const summary = [];
  for (const [session, input] of cases) {
    const { actual, scopedSql } = await f.compare(session, input);
    summary.push({ session, type: input.type, ok: actual.ok, code: actual.ok ? null : actual.error.code, statements: scopedSql.length });
    if (input.type === 'debt' || input.type === 'cash_availability' || input.type === 'repayment') {
      assert.ok(!scopedSql.some(statement => /FROM (reviews|hiddenHistory|hidden_history|deliveries|retention_records|catalog_texts)\b/.test(statement)), `${session}/${input.type} unrelated table`);
    }
  }
  assert.equal(f.db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes, changes, 'ordinary read wrote');
  assert.equal(await f.repo.admittedRevision(), revision, 'ordinary read changed the revision');
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  for (const row of summary) console.log(JSON.stringify({ type: 'p01-r7-ordinary', ...row }));
});

test('R7 ordinary reads preserve refusals for unknown ids, foreign actors and inactive accounts', async t => {
  const f = await setup(t);
  for (const [session, input] of [
    ['client:client', { type: 'payment', jobId: 'missing-job' }],
    ['master:master', { type: 'payout', jobId: 'missing-job' }],
    ['master:master', { type: 'debt', masterId: 'missing-master' }],
    ['client:client', { type: 'cash_availability', masterId: 'missing-master' }],
    ['master:master', { type: 'repayment', requestId: 'missing-repayment' }],
  ]) {
    const { actual, expected } = await f.compare(session, input);
    assert.equal(expected.ok, false, `${session}/${input.type}`);
    assert.equal(actual.ok, false, `${session}/${input.type}`);
  }
  f.db.sqlite.prepare("UPDATE users SET master_active=0 WHERE user_id='master'").run();
  for (const input of [{ type: 'debt', masterId: 'master' }, { type: 'repayment', requestId: 'repay' }, { type: 'payment', jobId: 'pay' }]) {
    const { actual, expected } = await f.compare('master:master', input);
    assert.equal(expected.ok, false, input.type);
    assert.equal(actual.ok, false, input.type);
  }
  f.db.sqlite.prepare("UPDATE users SET master_active=1 WHERE user_id='master'").run();
  // Revocation after the repository read is still observed by the final authentication.
  let calls = 0;
  const auth = { ...f.h.ports.auth, async authenticate(token) { return ++calls === 1 ? f.h.ports.auth.authenticate(token) : { ok: false, error: { code: 'Unauthorized', detail: 'Unauthorized' } }; } };
  const revoked = await query({ read: () => readOrdinaryState(f.db, { type: 'debt', masterId: 'master', actor: { userId: 'master', role: 'master', permissions: [] } }, f.repo) }, auth, f.h.clock, 'master:master', { type: 'debt', masterId: 'master' }, f.h.ports);
  assert.equal(revoked.ok, false); assert.equal(revoked.error.code, 'Unauthorized'); assert.equal(calls, 2);
});

test('R7 independent: financial readers reject corrupted related ledger and balance', async t => {
  const f = await setup(t);
  const cases = [
    ['master:master', { type: 'debt', masterId: 'master' }],
    ['client:client', { type: 'cash_availability', masterId: 'master' }],
    ['master:master', { type: 'repayment', requestId: 'repay' }],
  ];
  for (const [session, input] of cases) assert.equal((await f.compare(session, input)).actual.ok, true);
  const original = f.db.sqlite.prepare("SELECT change_amount FROM ledger_entries WHERE ledger_id='receipt'").get();
  assert.ok(original);
  f.db.sqlite.exec("DROP TRIGGER ledger_no_update"); // isolated corruption fixture only
  f.db.sqlite.prepare("UPDATE ledger_entries SET change_amount='-1' WHERE ledger_id='receipt'").run();
  for (const [session, input] of cases) {
    const { actual } = await f.compare(session, input);
    assert.equal(actual.ok, false, input.type);
  }
  f.db.sqlite.prepare("UPDATE ledger_entries SET change_amount=? WHERE ledger_id='receipt'").run(original.change_amount);
  const originalBalance = f.db.sqlite.prepare("SELECT debt_amount FROM master_finance WHERE master_id='master'").get();
  assert.ok(originalBalance && originalBalance.debt_amount !== null);
  f.db.sqlite.prepare("UPDATE master_finance SET debt_amount=? WHERE master_id='master'").run(String(BigInt(originalBalance.debt_amount) + 1n));
  for (const [session, input] of cases.slice(0, 2)) {
    const { actual } = await f.compare(session, input);
    assert.equal(actual.ok, false, input.type);
  }
});
