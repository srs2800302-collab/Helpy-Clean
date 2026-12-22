import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readPublicState } from '../dist/infrastructure/d1/d1-public-reader.js';
import { query } from '../dist/application/queries.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { harness } from './f2-harness.mjs';

const presentTables = ['support_attachment_sets', 'support_requests', 'saved_translations', 'chat_content_purges'];

async function completedFor(h, jobId, masterId) {
  await h.published(jobId); await h.offer(jobId, masterId);
  const amount = h.repository.state.jobs[jobId].offers[masterId].initialPrice;
  await h.ok(`${masterId}:master`, { type: 'final_application', jobId, masterId, confirmed: true, amount, recipientId: 'client' });
  await h.ok('client:client', { type: 'select_master', jobId, masterId, confirmed: true, amount });
  await h.ok('client:client', { type: 'cash', jobId });
  await h.ok('client:client', { type: 'accept_work', jobId, accepted: true, explanation: '' });
  await h.ok(`${masterId}:master`, { type: 'complete', jobId });
}

/** A rich repository: accepting, expired and linked publications, completed
 * history with closed chats, support, repayment, feedback, Inbox and preferences. */
export async function publicFixture({ extraPublished = 0, extraHistory = 0 } = {}) {
  const h = harness();
  h.clock.value = 1000;
  await h.ok('admin', { type: 'threshold', masterId: 'master', amount: 10_000_000n });
  await h.ok('admin', { type: 'threshold', masterId: 'master2', amount: 10_000_000n });
  await h.published('open-a'); await h.offer('open-a', 'master'); await h.offer('open-a', 'master2');
  await h.message('master:master', 'Synthetic open reply', 'open-a', 'master');
  await h.bilateral('open-a', 'master2');
  await h.published('open-b'); await h.offer('open-b', 'master2');
  await h.completed('cash', 'done');
  await h.published('expired'); await h.offer('expired', 'master');
  h.clock.value += h.config.initialDuration + 1;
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
    await h.message('master2:master', `Synthetic extra ${i}`, `extra-${i}`, 'master2');
  }
  for (let i = 0; i < extraHistory; i++) await completedFor(h, `history-${i}`, 'master2');
  return h;
}

async function setup(t, options = {}) {
  const h = await publicFixture(options);
  const db = new LocalDatabase(':memory:', { f5: true });
  t.after(() => db.close());
  for (const name of ['0008_p01_transaction_background_indexes.sql', '0009_p01_addressed_work.sql']) {
    db.sqlite.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  }
  const repo = new D1AtomicRepository(db);
  assert.equal((await repo.transact('seed-public', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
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
  const scoped = (session, input) => read({ read: () => readPublicState(db, present, input.type === 'public_jobs' ? { catalog: true } : { catalog: false, actorId: session.split(':')[0] }) }, session, input);
  const compare = async (session, input) => {
    sql.length = 0;
    const actual = await scoped(session, input);
    const scopedSql = [...sql];
    const expected = await read(full, session, input);
    assert.deepEqual(actual, expected, `${session || 'guest'}/${input.type}`);
    assert.ok(scopedSql.every(statement => /^(SELECT|WITH)\b/i.test(statement.trim())), 'non-read SQL');
    return { actual, scopedSql };
  };
  return { h, db, repo, full, read, scoped, compare, sql };
}

const inputs = [['', { type: 'public_jobs' }], ['master:master', { type: 'feed' }], ['master2:master', { type: 'feed' }],
  ['stranger:client', { type: 'feed' }], ['admin', { type: 'feed' }]];

test('R7 public/feed reads preserve the canonical answer for every session and no unrelated aggregate is loaded', async t => {
  const f = await setup(t, { extraPublished: 2, extraHistory: 4 });
  const changes = f.db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes;
  const revision = await f.repo.admittedRevision();
  for (const [session, input] of inputs) {
    const { actual, scopedSql } = await f.compare(session, input);
    assert.equal(actual.ok, input.type === 'public_jobs' || session.endsWith(':master'), `${session} ${input.type}`);
    assert.ok(!scopedSql.some(statement => /FROM (notification_preferences|deliveries|retention_records|inbox_messages|feedback|reviews|hidden_history|master_finance|threshold_history|refusal_records|refusal_streaks)\b/.test(statement)), `${session}/${input.type} read an unrelated table`);
    assert.ok(scopedSql.some(statement => statement === 'SELECT * FROM domain_events ORDER BY event_sequence'), 'complete journal preserved');
  }
  assert.equal(f.db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes, changes, 'public reads wrote');
  assert.equal(await f.repo.admittedRevision(), revision, 'public reads changed the revision');
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('R7 public/feed privacy: guest listing exposes only the public card, never answers, offers or private address', async t => {
  const f = await setup(t, { extraPublished: 1 });
  const { actual } = await f.compare('', { type: 'public_jobs' });
  assert.equal(actual.ok, true);
  const keys = new Set(actual.value.jobs.flatMap(job => Object.keys(job)));
  for (const privateKey of ['address', 'details', 'chatId', 'offers', 'answers', 'items']) assert.ok(!keys.has(privateKey), privateKey);
  assert.ok(actual.value.jobs.every(job => job.services.length > 0 && job.publicAddress));
  const expired = f.h.repository.state.jobs.expired;
  assert.ok(expired.state === 'published');
  assert.ok(!actual.value.jobs.some(job => job.id === 'expired'), 'expired publication must not be listed');
});

test('R7 public/feed linked-order partner row is loaded without depending on unrelated jobs', async t => {
  const f = await setup(t);
  const { h } = f;
  await h.published('link-a', 'kitchen', 'assemble'); await h.published('link-b', 'bi-oven');
  await h.ok('client:client', { type: 'link_jobs', jobId: 'link-a', linkedJobId: 'link-b' });
  h.repository.state.users.master.specialization = { categoryIds: ['appliance', 'built-in'], entityIds: [] };
  await h.offer('link-b', 'master');
  const amount = h.repository.state.jobs['link-b'].offers.master.initialPrice;
  await h.ok('master:master', { type: 'final_application', jobId: 'link-b', masterId: 'master', confirmed: true, amount, recipientId: 'client' });
  await h.ok('client:client', { type: 'select_master', jobId: 'link-b', masterId: 'master', confirmed: true, amount });
  await h.ok('client:client', { type: 'cash', jobId: 'link-b' });
  assert.equal(h.repository.state.jobs['link-b'].state, 'assigned');
  assert.equal(h.repository.state.jobs['link-a'].state, 'published');
  // The linked partner is no longer published; the pair must still reconcile.
  assert.equal((await f.repo.transact('reseed-linked', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  await f.compare('', { type: 'public_jobs' });
  assert.equal(h.repository.state.jobs['link-b'].state, 'assigned');
});

test('R7 public/feed unrelated damage does not block, related damage fails closed like the full path', async t => {
  const f = await setup(t, { extraPublished: 1 });
  const baseline = [];
  for (const [session, input] of inputs) baseline.push(await f.compare(session, input));
  // Unrelated aggregates: preferences, master finance, support and Inbox are
  // not consumed by a public listing.
  f.db.sqlite.prepare('INSERT OR REPLACE INTO notification_preferences(user_id,role,events_payload,channels_payload,sound_requested) VALUES(?,?,?,?,?)')
    .run('stranger', 'client', 'not-a-versioned-json-codec', pack([]), 0);
  const event = f.db.sqlite.prepare('SELECT event_id FROM domain_events LIMIT 1').get();
  f.db.sqlite.prepare('INSERT INTO deliveries(delivery_id,event_id,recipient_id,recipient_role,channel,attempt,status) VALUES(?,?,?,?,?,?,?)')
    .run('unrelated-delivery', event.event_id, 'stranger', 'client', 'fcm', 1, 'requested');
  const supportStatus = f.db.sqlite.prepare('SELECT status FROM support_requests WHERE request_id=?').get('req').status;
  f.db.sqlite.prepare('UPDATE support_requests SET status=? WHERE request_id=?').run('opened', 'req');
  for (const [index, [session, input]] of inputs.entries()) {
    const full = await f.read(f.full, session, input);
    assert.equal(full.ok, false, `${session}/${input.type} full`);
    assert.equal(full.error.code, 'RepositoryUnavailable', `${session}/${input.type} full`);
    const scoped = await f.scoped(session, input);
    assert.deepEqual(scoped, baseline[index].actual, `${session}/${input.type} scoped`);
  }
  await assert.rejects(() => f.repo.read(), error => error.code === 'RepositoryUnavailable');
  f.db.sqlite.prepare("DELETE FROM notification_preferences WHERE user_id='stranger' AND role='client'").run();
  f.db.sqlite.prepare("DELETE FROM deliveries WHERE delivery_id='unrelated-delivery'").run();
  f.db.sqlite.prepare('UPDATE support_requests SET status=? WHERE request_id=?').run(supportStatus, 'req');

  // Related evidence: the published offer's message proof is contradictory.
  const acceptingChat = f.h.repository.state.jobs['extra-0'].offers.master2.chatId;
  const source = f.db.sqlite.prepare("SELECT event_id,proof_payload FROM domain_events WHERE type='operation:message' AND proof_payload LIKE ? LIMIT 1").get(`%${acceptingChat}%`);
  assert.ok(source);
  f.db.sqlite.exec('DROP TRIGGER events_no_update');
  f.db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE event_id=?').run(pack({ ...unpack(source.proof_payload), message: { ...unpack(source.proof_payload).message, original: 'Tampered proof' } }), source.event_id);
  for (const [session, input] of [['', { type: 'public_jobs' }], ['master:master', { type: 'feed' }]]) {
    const full = await f.read(f.full, session, input);
    const scoped = await f.scoped(session, input);
    assert.equal(full.ok, false, `${session}/${input.type} related full`);
    assert.deepEqual(scoped, full, `${session}/${input.type} related scoped`);
  }
  f.db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE event_id=?').run(source.proof_payload, source.event_id);
  // A physically inconsistent message of a published offer chat is refused by both paths.
  const tamperedMessage = f.h.repository.state.messages[Object.keys(f.h.repository.state.messages).find(id => f.h.repository.state.messages[id].chatId === acceptingChat)];
  assert.ok(tamperedMessage);
  f.db.sqlite.prepare("UPDATE chat_messages SET original=? WHERE message_id=?").run('Tampered', tamperedMessage.id);
  for (const [session, input] of [['', { type: 'public_jobs' }], ['master:master', { type: 'feed' }]]) {
    const full = await f.read(f.full, session, input);
    const scoped = await f.scoped(session, input);
    assert.equal(full.ok, false, `${session}/${input.type} message full`);
    assert.deepEqual(scoped, full, `${session}/${input.type} message scoped`);
  }
});

test('R7 public/feed current authority: inactive master and non-master roles keep the canonical refusal', async t => {
  const f = await setup(t);
  f.db.sqlite.prepare("UPDATE users SET master_active=0 WHERE user_id='master'").run();
  const deactivated = await f.compare('master:master', { type: 'feed' });
  assert.equal(deactivated.actual.ok, false);
  assert.equal(deactivated.actual.error.code, 'RoleInactive');
  f.db.sqlite.prepare("UPDATE users SET master_active=1 WHERE user_id='master'").run();
  // Authorization is re-checked after the repository read: revoke it mid-read.
  let calls = 0;
  const auth = { ...f.h.ports.auth, async authenticate(token) { return ++calls === 1 ? f.h.ports.auth.authenticate(token) : { ok: false, error: { code: 'Unauthorized', detail: 'Unauthorized' } }; } };
  const revoked = await query({ read: () => readPublicState(f.db, new Set(presentTables), { catalog: false, actorId: 'master' }) }, auth, f.h.clock, 'master:master', { type: 'feed' }, f.h.ports);
  assert.equal(revoked.ok, false); assert.equal(revoked.error.code, 'Unauthorized'); assert.equal(calls, 2);
});
