import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readAdministrativeState } from '../dist/infrastructure/d1/d1-administrative-reader.js';
import { query } from '../dist/application/queries.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { readStateFixture } from './p01-r6-read-state-fixture.mjs';

const presentTables = ['support_attachment_sets', 'support_requests', 'saved_translations', 'chat_content_purges'];

async function setup(t, options = {}) {
  const fixture = await readStateFixture(options);
  const { h, caseId } = fixture;
  await h.ok('admin', { type: 'feedback', id: 'fb', original: 'Synthetic feedback' });
  await h.ok('admin', { type: 'inspect_resolution', caseId });
  const db = new LocalDatabase(':memory:', { f5: true });
  t.after(() => db.close());
  for (const name of ['0008_p01_transaction_background_indexes.sql', '0009_p01_addressed_work.sql']) {
    db.sqlite.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  }
  const repo = new D1AtomicRepository(db);
  assert.equal((await repo.transact('seed-administrative', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  await repo.read();
  const present = new Set(presentTables);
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
    const authenticated = await h.ports.auth.authenticate(session);
    assert.equal(authenticated.ok, true, session);
    return { read: () => readAdministrativeState(db, present, { kind: input.kind, id: input.id, actor: authenticated.value }, repo) };
  };
  const compare = async (session, input) => {
    sql.length = 0;
    const actual = await read(await scopedRepository(session, input), session, input);
    const scopedSql = [...sql];
    const expected = await read(full, session, input);
    assert.deepEqual(actual, expected, `${session}/${input.kind}/${input.id}`);
    assert.ok(scopedSql.every(statement => /^(SELECT|WITH)\b/i.test(statement.trim())), 'non-read SQL');
    return { actual, scopedSql, expected };
  };
  return { h, db, repo, full, read, compare, sql, caseId, fixture };
}

const cases = (f) => [
  ['admin', { type: 'administrative_resource', kind: 'job', id: 'resjob' }],
  ['admin', { type: 'administrative_resource', kind: 'feedback', id: 'fb' }],
  ['admin', { type: 'administrative_resource', kind: 'support', id: 'support-one' }],
  ['admin', { type: 'administrative_resource', kind: 'support', id: 'support-foreign' }],
  ['admin', { type: 'administrative_resource', kind: 'contact', id: 'request-one' }],
  ['admin', { type: 'administrative_resource', kind: 'repayment', id: 'repay' }],
  ['admin', { type: 'administrative_resource', kind: 'resolution', id: f.caseId }],
  ['admin', { type: 'administrative_resource', kind: 'unknown', id: 'x' }],
  ['master:master', { type: 'administrative_resource', kind: 'job', id: 'resjob' }],
  ['master:master', { type: 'administrative_resource', kind: 'support', id: 'support-repay' }],
  ['master:master', { type: 'administrative_resource', kind: 'repayment', id: 'repay' }],
  ['master:master', { type: 'administrative_resource', kind: 'feedback', id: 'fb' }],
  ['client:client', { type: 'administrative_resource', kind: 'support', id: 'support-one' }],
  ['client:client', { type: 'administrative_resource', kind: 'job', id: 'job' }],
  ['stranger:client', { type: 'administrative_resource', kind: 'support', id: 'support-foreign' }],
  ['stranger:client', { type: 'administrative_resource', kind: 'job', id: 'resjob' }],
];

test('R7 administrative_resource keeps the canonical answer or refusal for every card and session', async t => {
  const f = await setup(t, { ownJobs: 2, unrelatedJobs: 2, unrelatedSupport: 2 });
  const changes = f.db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes;
  const revision = await f.repo.admittedRevision();
  const summary = [];
  for (const [session, input] of cases(f)) {
    const { actual, scopedSql, expected } = await f.compare(session, input);
    summary.push({ session, kind: input.kind, ok: actual.ok, code: actual.ok ? null : actual.error.code, statements: scopedSql.length });
    assert.ok(scopedSql.some(statement => /^SELECT \* FROM domain_events( WHERE .*)? ORDER BY event_sequence$/.test(statement)), `${session}/${input.kind} ordered journal`);
    assert.ok(!scopedSql.some(statement => /FROM (reviews|hidden_history|deliveries|retention_records)\b/.test(statement)), `${session}/${input.kind} unrelated table`);
    if (expected.ok) assert.equal(actual.ok, true, `${session}/${input.kind}`);
  }
  assert.equal(f.db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes, changes, 'administrative read wrote');
  assert.equal(await f.repo.admittedRevision(), revision, 'administrative read changed the revision');
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  for (const row of summary) console.log(JSON.stringify({ type: 'p01-r7-administrative', ...row }));
});

test('R7 administrative_resource preserves refusals for unknown ids, revoked access and inactive accounts', async t => {
  const f = await setup(t);
  for (const [session, input] of [
    ['admin', { type: 'administrative_resource', kind: 'job', id: 'missing-job' }],
    ['admin', { type: 'administrative_resource', kind: 'support', id: 'missing-chat' }],
    ['admin', { type: 'administrative_resource', kind: 'contact', id: 'missing-request' }],
    ['admin', { type: 'administrative_resource', kind: 'repayment', id: 'missing-repayment' }],
    ['admin', { type: 'administrative_resource', kind: 'resolution', id: 'missing-case' }],
    ['admin', { type: 'administrative_resource', kind: 'feedback', id: 'missing-feedback' }],
    ['client:client', { type: 'administrative_resource', kind: 'support', id: 'support-foreign' }],
  ]) {
    const { actual, expected } = await f.compare(session, input);
    assert.equal(expected.ok, false, `${session}/${input.kind}/${input.id}`);
    assert.equal(actual.ok, false, `${session}/${input.kind}/${input.id}`);
  }
  f.db.sqlite.prepare("UPDATE users SET master_active=0 WHERE user_id='master'").run();
  const inactive = await f.compare('master:master', { type: 'administrative_resource', kind: 'job', id: 'resjob' });
  assert.equal(inactive.actual.ok, false); assert.equal(inactive.expected.ok, false);
  f.db.sqlite.prepare("UPDATE users SET master_active=1 WHERE user_id='master'").run();
  const noSupport = { ...f.h.ports.auth, authenticate: session => session === 'admin-limited'
    ? Promise.resolve({ ok: true, value: { userId: 'admin', role: 'admin', permissions: [] } })
    : f.h.ports.auth.authenticate(session) };
  for (const kind of ['support', 'contact', 'feedback']) {
    const id = kind === 'support' ? 'support-one' : kind === 'contact' ? 'request-one' : 'fb';
    const input = { type: 'administrative_resource', kind, id };
    const full = await query(f.full, noSupport, f.h.clock, 'admin-limited', input, f.h.ports);
    const scoped = await query(await (async () => { const actor = (await noSupport.authenticate('admin-limited')).value; return { read: () => readAdministrativeState(f.db, new Set(presentTables), { kind, id, actor }, f.repo) }; })(), noSupport, f.h.clock, 'admin-limited', input, f.h.ports);
    assert.deepEqual(scoped, full, kind);
    assert.equal(full.ok, false, kind);
  }
});

test('R7 administrative_resource unrelated damage does not block, related damage fails closed like the full path', async t => {
  const f = await setup(t);
  const baseline = new Map();
  for (const [session, input] of cases(f)) baseline.set(`${session}/${input.kind}/${input.id}`, (await f.compare(session, input)).actual);
  // Unrelated: a malformed preference, delivery and review are not consumed by any card.
  f.db.sqlite.prepare('INSERT OR REPLACE INTO notification_preferences(user_id,role,events_payload,channels_payload,sound_requested) VALUES(?,?,?,?,?)')
    .run('stranger', 'client', 'not-a-versioned-json-codec', pack([]), 0);
  const event = f.db.sqlite.prepare('SELECT event_id FROM domain_events LIMIT 1').get();
  f.db.sqlite.prepare('INSERT INTO deliveries(delivery_id,event_id,recipient_id,recipient_role,channel,attempt,status) VALUES(?,?,?,?,?,?,?)')
    .run('unrelated-delivery', event.event_id, 'stranger', 'client', 'fcm', 1, 'requested');
  for (const [session, input] of cases(f)) {
    const full = await f.read(f.full, session, input);
    if (full.ok) continue;
    assert.equal(full.error.code, 'RepositoryUnavailable', `${session}/${input.kind}/${input.id}`);
    assert.deepEqual(await f.read(await (async () => { const actor = (await f.h.ports.auth.authenticate(session)).value; return { read: () => readAdministrativeState(f.db, new Set(presentTables), { kind: input.kind, id: input.id, actor }, f.repo) }; })(), session, input),
      baseline.get(`${session}/${input.kind}/${input.id}`), `${session}/${input.kind}/${input.id}`);
  }
  f.db.sqlite.prepare("DELETE FROM notification_preferences WHERE user_id='stranger' AND role='client'").run();
  f.db.sqlite.prepare("DELETE FROM deliveries WHERE delivery_id='unrelated-delivery'").run();
  // Related: the resolution inspection proof no longer matches the job history.
  const inspection = f.db.sqlite.prepare("SELECT event_id,facts_payload FROM domain_events WHERE type='resolution_inspected'").get();
  assert.ok(inspection);
  f.db.sqlite.exec('DROP TRIGGER events_no_update');
  f.db.sqlite.prepare('UPDATE domain_events SET facts_payload=? WHERE event_id=?').run(pack({ ...unpack(inspection.facts_payload), messageCount: 999 }), inspection.event_id);
  const input = { type: 'administrative_resource', kind: 'resolution', id: f.caseId };
  const full = await f.read(f.full, 'admin', input);
  const scoped = await f.read({ read: () => readAdministrativeState(f.db, new Set(presentTables), { kind: 'resolution', id: f.caseId, actor: { userId: 'admin', role: 'admin', permissions: ['resolution'] } }, f.repo) }, 'admin', input);
  assert.equal(full.ok, false);
  assert.deepEqual(scoped, full);
});
