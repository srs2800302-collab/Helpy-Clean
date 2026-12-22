import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1ReadStateReader } from '../dist/infrastructure/d1/d1-read-state-reader.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { query } from '../dist/application/queries.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { readStateFixture, readStateInputs } from './p01-r6-read-state-fixture.mjs';

async function seeded(t, options = {}) {
  const fixture = await readStateFixture(options);
  const db = new LocalDatabase(':memory:', { f5: true });
  t.after(() => db.close());
  const repository = new D1AtomicRepository(db);
  const seeded = await repository.transact('seed-r6-read-state', 'fixture', 'seed', 'return', state => {
    Object.assign(state, fixture.h.repository.state);
    return { ok: true, value: null };
  });
  assert.equal(seeded.ok, true);

  const stats = { statements: 0, returnedRows: 0, bytes: 0, queries: [] };
  const batch = db.batch.bind(db);
  db.batch = async statements => {
    const result = await batch(statements);
    stats.statements += statements.length;
    stats.returnedRows += result.reduce((sum, entry) => sum + entry.results.length, 0);
    stats.bytes += Buffer.byteLength(JSON.stringify(result));
    stats.queries.push(...statements.map(statement => statement.sql));
    return result;
  };
  const reader = new D1ReadStateReader(db);
  const measure = async action => {
    Object.assign(stats, { statements: 0, returnedRows: 0, bytes: 0, queries: [] });
    const started = performance.now();
    const value = await action();
    return { value, elapsedMs: performance.now() - started, statements: stats.statements, returnedRows: stats.returnedRows, bytes: stats.bytes, queries: stats.queries };
  };
  const read = (adapter, auth, session, input) => query(adapter, auth, fixture.h.clock, session, input, fixture.h.ports);
  const actor = async (auth, session) => {
    const result = await auth.authenticate(session);
    assert.equal(result.ok, true);
    return result.value;
  };
  return { fixture, db, repository, reader, measure, read, actor };
}

function changedRows(db) {
  return db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes;
}

test('R6 read_state matches the canonical response for every actor and scope', async t => {
  const f = await seeded(t, { ownJobs: 2, unrelatedJobs: 3, unrelatedSupport: 3 });
  const { h, support, readSource, published } = f.fixture;
  const defaultAuth = h.ports.auth;
  const limitedAuth = {
    ...defaultAuth,
    authenticate: session => session === 'admin-limited'
      ? Promise.resolve({ ok: true, value: { userId: 'admin', role: 'admin', permissions: ['support'] } })
      : defaultAuth.authenticate(session),
  };
  const inputs = [
    ...readStateInputs(support),
    { type: 'read_state', eventIds: [readSource, published], inboxIds: ['notice-client'] },
  ];
  const summary = [];
  const changes = changedRows(f.db), revision = await f.repository.admittedRevision();
  for (const [session, auth] of [['client:client', defaultAuth], ['master:master', defaultAuth], ['admin', defaultAuth], ['admin-limited', limitedAuth]]) {
    const actor = await f.actor(auth, session);
    for (const input of inputs) {
      const label = `${session} ${input.chatId ?? 'global'}`;
      const full = await f.measure(() => f.read({read:()=>f.repository.read()}, auth, session, input));
      const scoped = await f.measure(() => f.read({ read: () => f.reader.readReadState(actor, input) }, auth, session, input));
      assert.deepEqual(scoped.value, full.value, label);
      assert.ok(scoped.statements < full.statements, `${label} statements ${scoped.statements}/${full.statements}`);
      assert.ok(scoped.returnedRows <= full.returnedRows, `${label} rows ${scoped.returnedRows}/${full.returnedRows}`);
      assert.ok(scoped.bytes < full.bytes, `${label} bytes ${scoped.bytes}/${full.bytes}`);
      assert.ok(
        scoped.queries.every(sql => !/(?:FROM|JOIN) (?:catalog_revisions|catalog_items|catalog_texts|translation_corrections|refusal_records|refusal_streaks|feedback|master_finance|threshold_history|reviews|hidden_history|notification_preferences|deliveries|retention_records)\b/i.test(sql)),
        `${label} read an unrelated table`,
      );
      if (input.chatId === undefined && input.eventIds.length === 0) {
        summary.push({ session, full: { statements: full.statements, rows: full.returnedRows, bytes: full.bytes, elapsedMs: full.elapsedMs }, scoped: { statements: scoped.statements, rows: scoped.returnedRows, bytes: scoped.bytes, elapsedMs: scoped.elapsedMs } });
      }
    }
  }
  assert.equal(changedRows(f.db), changes, 'read_state performed a write');
  assert.equal(await f.repository.admittedRevision(), revision, 'read_state changed the revision');
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  for (const row of summary) console.log(JSON.stringify({ type: 'p01-r6-read-state', ...row }));
});

test('R6 read_state preserves revocation and damaged read receipt failures', async t => {
  const f = await seeded(t);
  const auth = f.fixture.h.ports.auth;
  const client = await f.actor(auth, 'client:client');
  const master = await f.actor(auth, 'master:master');
  const changes = changedRows(f.db), revision = await f.repository.admittedRevision();

  const deniedInputs = [
    { type: 'read_state', eventIds: [], inboxIds: [] },
    { type: 'read_state', eventIds: [], inboxIds: [], chatId: 'support-one' },
  ];
  f.db.sqlite.prepare("UPDATE users SET client_active=0 WHERE user_id='client'").run();
  for (const input of deniedInputs) {
    const full = await f.read({read:()=>f.repository.read()}, auth, 'client:client', input);
    const scoped = await f.read({ read: () => f.reader.readReadState(client, input) }, auth, 'client:client', input);
    assert.deepEqual(scoped, full);
    assert.equal(full.ok, false);
    assert.equal(full.error.code, 'RoleInactive');
  }

  const noPermissions = {
    ...auth,
    authenticate: session => session === 'admin-limited'
      ? Promise.resolve({ ok: true, value: { userId: 'admin', role: 'admin', permissions: [] } })
      : auth.authenticate(session),
  };
  const adminLimited = await f.actor(noPermissions, 'admin-limited');
  const adminInputs = [
    { type: 'read_state', eventIds: [], inboxIds: [] },
    { type: 'read_state', eventIds: [], inboxIds: [], chatId: 'support-one' },
  ];
  for (const input of adminInputs) {
    const full = await f.read({read:()=>f.repository.read()}, noPermissions, 'admin-limited', input);
    const scoped = await f.read({ read: () => f.reader.readReadState(adminLimited, input) }, noPermissions, 'admin-limited', input);
    assert.deepEqual(scoped, full);
    if (input.chatId === undefined) {
      assert.equal(full.ok, true);
      assert.deepEqual(full.value.dialogs, []);
    } else {
      assert.equal(full.ok, false);
      assert.equal(full.error.code, 'Unauthorized');
    }
  }
  const deniedChat = await f.read({read:()=>f.repository.read()}, noPermissions, 'admin-limited', adminInputs[1]);
  assert.equal(deniedChat.ok, false);
  assert.equal(deniedChat.error.code, 'Unauthorized');
  assert.equal(changedRows(f.db), changes + 1, 'only the deliberate revocation wrote');
  assert.equal(await f.repository.admittedRevision(), revision);

  const row = f.db.sqlite.prepare("SELECT event_id, proof_payload FROM domain_events WHERE type='operation:mark_chat_read'").get();
  assert.ok(row);
  f.db.sqlite.exec('DROP TRIGGER events_no_update');
  const proof = unpack(row.proof_payload);
  f.db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE event_id=?').run(pack({ ...proof, eventIds: ['missing-event'] }), row.event_id);
  for (const input of adminInputs) {
    const full = await f.read({read:()=>f.repository.read()}, auth, 'master:master', input);
    const scoped = await f.read({ read: () => f.reader.readReadState(master, input) }, auth, 'master:master', input);
    assert.deepEqual(scoped, full);
    assert.equal(full.ok, false);
    assert.equal(full.error.code, 'InvalidReference');
  }

  f.db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE event_id=?').run('not-a-codec-payload', row.event_id);
  const malformedFull = await f.read({read:()=>f.repository.read()}, auth, 'master:master', adminInputs[0]);
  const malformedScoped = await f.read({ read: () => f.reader.readReadState(master, adminInputs[0]) }, auth, 'master:master', adminInputs[0]);
  assert.deepEqual(malformedScoped, malformedFull);
  assert.equal(malformedFull.ok, false);
  assert.equal(malformedFull.error.code, 'RepositoryUnavailable');
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});
