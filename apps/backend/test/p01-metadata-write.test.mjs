import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { harness, user } from './f2-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1FinancialDispatch } from '../dist/infrastructure/d1/d1-financial-dispatch.js';
import { D1RecipientLocales } from '../dist/infrastructure/d1/d1-recipient-locales.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';
import { stateTables, project, materialize, projectionKeys } from '../dist/infrastructure/d1/d1-projection.js';
import { withinRequest } from '../dist/infrastructure/request-execution-context.js';

const actor = { userId: 'client', role: 'client', permissions: [] };
const fingerprint = 'a'.repeat(64);
const selection = { source: 'p01_device_123456', revision: 1 };
const validAdmission = { state: 'active', snapshotId: 'b'.repeat(64), safetyDigest: 'c'.repeat(64), targetId: 'd'.repeat(32) };
const result = value => ({ ok: true, value });

async function fixture(t, extraUsers = 0) {
  const h = harness();
  await h.completed('card');
  for (let i = 0; i < extraUsers; i++) h.repository.state.users[`p01-${i}`] = user(`p01-${i}`, 'client');
  const db = new LocalDatabase(':memory:', { f5: true });
  t.after(() => db.close());
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed', 'fixture', 'seed', 'return', state => {
    Object.assign(state, h.repository.state);
    return result(null);
  })).ok, true);
  const stats = { statements: 0, rows: 0, fullReads: 0 };
  const batch = db.batch.bind(db);
  db.batch = async statements => {
    stats.statements += statements.length;
    stats.fullReads += statements.filter(statement => stateTables.some(table => statement.sql === `SELECT * FROM ${table}`)).length;
    const response = await batch(statements);
    stats.rows += response.reduce((sum, item) => sum + item.results.length, 0);
    return response;
  };
  const revision = () => db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  const setting = (key, value) => db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload').run(key, pack(value));
  return { db, stats, revision, setting, locales: new D1RecipientLocales(db), dispatch: new D1FinancialDispatch(db) };
}

async function measured(f, name, fn, maxStatements) {
  const before = { ...f.stats };
  const value = await fn();
  const delta = Object.fromEntries(Object.keys(before).map(key => [key, f.stats[key] - before[key]]));
  console.log(`${name}: ${JSON.stringify(delta)}`);
  assert.equal(delta.fullReads, 0, name);
  assert.ok(delta.statements <= maxStatements, name);
  return value;
}

test('P01 metadata-only auxiliary writes retain portable revision and bounded SQL work', async t => {
  const f = await fixture(t);
  const before = f.revision();
  assert.equal((await measured(f, 'locale-write', () => f.locales.remember(actor, 'ru', selection), 7)).ok, true);
  assert.equal(f.revision(), before + 1);
  assert.equal((await measured(f, 'locale-replay', () => f.locales.remember(actor, 'ru', selection), 1)).ok, true);
  assert.equal(f.revision(), before + 1);
  assert.equal((await f.locales.read(actor.userId, actor.role)).value, 'ru');
  const claim = await measured(f, 'dispatch-claim', () => f.dispatch.claim('operation', 'provider', fingerprint, 'claim', 10, 20), 7);
  assert.equal(claim.ok, true);
  assert.equal(f.revision(), before + 2);
  const observed = await measured(f, 'dispatch-observe', () => f.dispatch.observe(claim.value, 'provider-reference', false), 7);
  assert.equal(observed.ok, true);
  assert.equal(observed.value.reference, 'provider-reference');
  assert.equal(f.revision(), before + 3);
  assert.equal((await measured(f, 'dispatch-replay', () => f.dispatch.observe(observed.value, 'provider-reference', false), 1)).ok, true);
  assert.equal(f.revision(), before + 3);
});

test('P01 auxiliary writes accept activated transfer and refuse staged, pinned and retired repositories', async t => {
  const f = await fixture(t);
  f.setting('transfer:admission', { ...validAdmission, state: 'staged' });
  const before = f.revision();
  assert.equal((await f.locales.remember(actor, 'ru', selection)).ok, false);
  assert.equal((await f.dispatch.claim('operation', 'provider', fingerprint, 'claim', 10, 20)).ok, false);
  assert.equal(f.revision(), before);
  f.setting('transfer:admission', validAdmission);
  assert.equal((await f.locales.remember(actor, 'ru', selection)).ok, true);
  const claim = await f.dispatch.claim('operation', 'provider', fingerprint, 'claim', 10, 20);
  assert.equal(claim.ok, true);
  const active = f.revision();
  for (const key of ['transfer:source-pin', 'transfer:retired']) {
    f.setting(key, { id: 'blocked' });
    assert.equal((await f.locales.remember(actor, 'th', { ...selection, revision: 2 })).ok, false);
    assert.equal((await f.dispatch.observe(claim.value, 'reference', false)).ok, false);
    assert.equal(f.revision(), active);
    assert.equal((await f.locales.read(actor.userId, actor.role)).value, 'ru');
    assert.equal((await f.dispatch.read('operation')).value.reference, null);
    f.db.sqlite.prepare('DELETE FROM infrastructure_settings WHERE setting_key=?').run(key);
  }
});

test('P01 concurrent auxiliary updates retain per-source locale fences and one financial claim', async t => {
  const f = await fixture(t);
  const parallel = await Promise.all(Array.from({ length: 8 }, (_, i) => new D1RecipientLocales(f.db).remember(actor, i === 7 ? 'th' : 'ru', { ...selection, revision: i + 1 })));
  assert.ok(parallel.every(value => value.ok));
  assert.equal((await f.locales.read(actor.userId, actor.role)).value, 'th');
  assert.equal((await f.locales.remember(actor, 'ru', { ...selection, revision: 8 })).error.code, 'Conflict');
  const claims = await Promise.all(Array.from({ length: 8 }, (_, i) => new D1FinancialDispatch(f.db).claim('operation', 'provider', fingerprint, `claim-${i}`, 10, 20)));
  assert.ok(claims.every(value => value.ok));
  assert.equal(new Set(claims.map(value => value.value.claimId)).size, 1);
  assert.equal((await f.dispatch.read('operation')).value.revision, 1);
});


test('P01 metadata work stays bounded as domain rows grow and lost acknowledgements are recovered', async t => {
  const f = await fixture(t, 1000);
  assert.ok(f.db.sqlite.prepare('SELECT COUNT(*) AS n FROM users').get().n >= 1000);
  const before = f.revision();
  f.db.loseAck = true;
  assert.equal((await measured(f, 'locale-lost-ack-1000-users', () => f.locales.remember(actor, 'ru', selection), 8)).ok, true);
  assert.equal(f.revision(), before + 1);
  f.db.loseAck = true;
  const claim = await measured(f, 'dispatch-lost-ack-1000-users', () => f.dispatch.claim('operation', 'provider', fingerprint, 'claim', 10, 20), 7);
  assert.equal(claim.ok, true);
  assert.equal(f.revision(), before + 2);
  const blocked = await withinRequest({ async check() { throw new Error('expired request'); } }, () => f.dispatch.observe(claim.value, 'late', false));
  assert.equal(blocked.ok, false);
  assert.equal(f.revision(), before + 2);
  assert.equal((await f.dispatch.read('operation')).value.reference, null);
});

test('P01 physical keys match all 35 SQLite tables; row and column order do not affect round-trip validation', async t => {
  const f = await fixture(t), repository = new D1AtomicRepository(f.db);
  const state = await repository.read(), rows = project(state);
  for (const table of stateTables) {
    const pk = f.db.sqlite.prepare(`PRAGMA table_info(${table})`).all().filter(column => column.pk > 0).sort((a,b) => a.pk-b.pk).map(column => column.name);
    assert.deepEqual(projectionKeys[table], pk, table);
  }
  const reversed = Object.fromEntries(stateTables.map(table => [table, [...rows[table]].reverse().map(row => Object.fromEntries(Object.entries(row).reverse()))]));
  assert.deepEqual(materialize(reversed), state, 'logical state must remain unchanged');
  assert.deepEqual(repository.diff(rows, reversed).map(statement => statement.sql), ['PRAGMA defer_foreign_keys=ON']);
});

test('P01 projection checks reject duplicate, missing, reordered positions and contradictory physical payloads', async t => {
  const f = await fixture(t), repository = new D1AtomicRepository(f.db), rows = project(await repository.read());
  for (const mutate of [
    value => value.users.push({ ...value.users[0] }),
    value => { value.catalog_texts[0].position += 1000; },
    value => { value.catalog_items[0].item_id = 'forged'; },
    value => { value.job_financials.pop(); },
    value => { value.users[0].unexpected = 'extra'; },
    value => { value.domain_events[0].event_sequence += 1000; },
  ]) {
    const invalid = structuredClone(rows); mutate(invalid);
    assert.throws(() => materialize(invalid));
  }
  const duplicate = structuredClone(rows); duplicate.users.push({ ...duplicate.users[0] });
  assert.throws(() => repository.diff(rows, duplicate));
  const changed = structuredClone(rows); changed.users.find(row => row.user_id === actor.userId).locale = 'ru';
  const statements = repository.diff(rows, changed);
  assert.equal(statements.length, 2);
  assert.match(statements[1].sql, /^UPDATE users SET locale=\? WHERE user_id=\?$/);
  assert.deepEqual(statements[1].values, ['ru', actor.userId]);
});
