import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { performance } from 'node:perf_hooks';
import { harness, user } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readJobState, readHistoryState } from '../dist/infrastructure/d1/d1-job-reader.js';
import { query } from '../dist/application/queries.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';

const show = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? String(v) : v);

async function completedCardFor(h, jobId, masterId) {
  await h.reserved(jobId, masterId);
  await h.ok('client:client', { type: 'initiate_payment', jobId, id: `payment:${jobId}`, route: 'card' });
  h.outcomes.set(`success:${jobId}`, { operationId: `payment:${jobId}`, amount: h.repository.state.jobs[jobId].financial.fap, currency: 'THB', status: 'success' });
  await h.ok('admin', { type: 'payment_outcome', jobId, proof: `success:${jobId}` });
  await h.ok('client:client', { type: 'accept_work', jobId, accepted: true, explanation: '' });
  await h.ok(`${masterId}:master`, { type: 'complete', jobId });
}

function remapPhotos(items, prefix) {
  const copy = structuredClone(items);
  for (const item of copy) for (const slot of Object.keys(item.photos)) item.photos[slot] = item.photos[slot].map((_, index) => `${prefix}:${slot}:${index}`);
  return copy;
}

async function buildState(h, { extra = 0 } = {}) {
  h.clock.value = 1000;
  await h.published('published');
  const template = h.repository.state.jobs.published.snapshot.items;
  const draft = { items: remapPhotos(template, 'draft'), cep: 1000n, publicAddress: 'PUBLIC DISTRICT STREET', address: 'PRIVATE EXACT ADDRESS', point: { latitude: 13.7, longitude: 100.5 }, details: { building: 'SYNTHETIC BUILDING' } };
  await h.ok('client:client', { type: 'new_job', id: 'draft', draft });
  const geo = { ...draft, items: remapPhotos(template, 'geo'), point: { latitude: 13.75, longitude: 100.5 } };
  await h.ok('client:client', { type: 'new_job', id: 'geo', draft: geo });
  await h.ok('client:client', { type: 'publish_job', jobId: 'geo' });
  await h.offer('geo', 'master');
  await h.offer('published', 'master');
  await h.offer('published', 'master2');
  await h.bilateral('published', 'master');
  await h.bilateral('published', 'master2');
  await h.published('linked-a', 'kitchen', 'assemble');
  await h.published('linked-b', 'bi-sink', 'install_connect');
  await h.ok('client:client', { type: 'link_jobs', jobId: 'linked-a', linkedJobId: 'linked-b' });
  await h.reserved('reserved', 'master');
  await h.assigned('cash', 'assigned');
  await h.assigned('cash', 'working');
  await h.ok('master:master', { type: 'submit_result', jobId: 'working', explanation: 'Synthetic partial work', photoIds: [] });
  await h.assigned('cash', 'accepted');
  await h.ok('client:client', { type: 'accept_work', jobId: 'accepted', accepted: true, explanation: '' });
  await h.completed('cash', 'completed-cash');
  await h.completed('card', 'completed-card');
  await h.assigned('card', 'cancelled');
  await h.ok('master:master', { type: 'cancel', jobId: 'cancelled', id: 'cancel:cancelled', reason: 'false_call', explanation: 'Synthetic circumstances', evidence: ['master-evidence'], confirmed: true, classification: 'false_call', remainingWork: '' });
  await h.ok('admin', { type: 'decide_resolution', caseId: 'case:cancel:cancelled', decision: { id: 'decision:cancelled', type: 'false_call', reason: 'Synthetic verified circumstances', evidence: ['master-evidence'], facts: { arrived: true, partialWork: false, voluntaryRefusalProven: false, acceptanceReviewed: true, historyReviewed: true } } });
  await h.completed('cash', 'hidden');
  await h.ok('client:client', { type: 'hide_history', jobId: 'hidden' });
  await h.completed('cash', 'reviewed');
  await h.ok('client:client', { type: 'review', jobId: 'reviewed', id: 'review:reviewed', stars: 5, marks: [], comment: '' });
  await h.ok('admin', { type: 'hide_review', reviewId: 'review:reviewed', reason: 'Synthetic reason' });
  await h.published('purged');
  await h.offer('purged', 'master');
  await h.offer('purged', 'master2');
  await h.bilateral('purged', 'master');
  await h.bilateral('purged', 'master2');
  await h.reserved('purged', 'master');
  await h.ok('client:client', { type: 'cash', jobId: 'purged' });
  await h.ok('admin', { type: 'purge_chat_content', jobId: 'purged' });
  await h.published('expired');
  h.clock.value = h.repository.state.jobs.expired.cycles[0].countdown.deadline;
  await h.ok('admin', { type: 'publication_deadline', jobId: 'expired', cycleIndex: 0 });
  await h.published('late-published');
  await h.offer('late-published', 'master');
  h.repository.state.users['inactive-master'] = { ...user('inactive-master', 'master'), masterActive: false };
  for (let i = 0; i < extra; i++) {
    await completedCardFor(h, `extra-${i}`, 'master2');
    h.repository.state.users[`other-${i}`] = user(`other-${i}`, 'client');
  }
  return h;
}

async function buildFile(t, options = {}) {
  const h = harness(options.historyLimit ? { historyLimit: options.historyLimit } : {});
  await buildState(h, options);
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-p01-job-'));
  const file = path.join(directory, 'state.sqlite');
  const db = new LocalDatabase(file, { f5: true });
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-job', 'fixture', 'seed', 'return', state => { Object.assign(state, structuredClone(h.repository.state)); return { ok: true, value: null }; })).ok, true);
  db.sqlite.exec(readFileSync(new URL('../migrations/0008_p01_transaction_background_indexes.sql', import.meta.url), 'utf8'));
  db.sqlite.exec(readFileSync(new URL('../migrations/0009_p01_addressed_work.sql', import.meta.url), 'utf8'));
  await repository.read();
  db.close();
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });
  return { h, file, directory };
}

async function openCopy(t, built) {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-p01-job-copy-'));
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });
  const file = path.join(directory, 'state.sqlite');
  copyFileSync(built.file, file);
  const db = new LocalDatabase(file, { openExisting: true, f5: true });
  const repository = new D1AtomicRepository(db);
  await repository.read();
  const present = new Set(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => String(row.name)));
  const auth = built.h.ports.auth, clock = built.h.clock, ports = { ...built.h.ports, repository };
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
  const full = (session, jobId) => query({ read: () => repository.read() }, auth, clock, session, { type: 'job', jobId }, ports);
  const scoped = (session, jobId, actorId) => query({ read: () => readJobState(db, present, { jobId, ...(actorId === undefined ? {} : { actorId }) }) }, auth, clock, session, { type: 'job', jobId }, ports);
  const fullHistory = session => query({ read: () => repository.read() }, auth, clock, session, { type: 'history' }, ports);
  const scopedHistory = (session, role) => query({ read: () => readHistoryState(db, present, { actorId: session.split(':')[0], role }) }, auth, clock, session, { type: 'history' }, ports);
  const live = (session, jobId, currentAuth = auth) => query(repository, currentAuth, clock, session, {type:'job', jobId}, ports);
  const liveHistory = session => query(repository, auth, clock, session, {type:'history'}, ports);
  return { h: built.h, db, repository, auth, ports, present, measure, full, scoped, fullHistory, scopedHistory, live, liveHistory };
}

function assertSame(before, after, label = '') {
  assert.equal(after.ok, before.ok, `${label} ${show({ before, after })}`);
  if (!before.ok) {
    assert.equal(after.error.code, before.error.code, label);
    if (before.error.code !== 'RepositoryUnavailable') assert.deepEqual(after, before, label);
    return;
  }
  assert.deepEqual(after, before, label);
}

const cases = [
  ['published', ['client:client', 'master:master', 'master2:master', 'stranger:client', 'admin', '']],
  ['geo', ['master:master', 'client:client', 'admin', '']],
  ['draft', ['client:client', 'master:master', 'stranger:client', 'admin', '']],
  ['reserved', ['client:client', 'master:master', 'master2:master', 'admin']],
  ['assigned', ['client:client', 'master:master', 'master2:master', 'stranger:client', 'admin']],
  ['working', ['client:client', 'master:master', 'admin']],
  ['accepted', ['client:client', 'master:master', 'admin']],
  ['completed-cash', ['client:client', 'master:master', 'master2:master', 'admin', '']],
  ['completed-card', ['client:client', 'master:master', 'admin']],
  ['cancelled', ['client:client', 'master:master', 'admin']],
  ['hidden', ['client:client', 'master:master', 'admin']],
  ['reviewed', ['client:client', 'master:master', 'admin']],
  ['purged', ['client:client', 'master:master', 'master2:master', 'admin']],
  ['expired', ['client:client', 'master:master', 'stranger:client', 'admin', '']],
  ['linked-a', ['client:client', 'admin']],
  ['ghost', ['client:client', 'master:master', 'admin', '']],
];

test('P01 job scoped read matches the full projection for every role and order state', async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  const revision = await f.repository.admittedRevision();
  for (const [jobId, sessions] of cases) {
    for (const session of sessions) {
      const actorId = session.includes(':') ? session.split(':')[0] : undefined;
      const before = await f.full(session, jobId);
      const after = await f.scoped(session, jobId, actorId);
      assertSame(before, after, `${jobId}/${session}`);
      assertSame(before, await f.live(session, jobId), `actual/${jobId}/${session}`);
    }
  }
  // Role mismatch and inactive identities keep the query-level refusal.
  for (const [session, jobId] of [['master:client', 'assigned'], ['client:master', 'published'], ['inactive-master:master', 'published'], ['invalid', 'published']]) {
    const actorId = session.split(':')[0];
    assertSame(await f.full(session, jobId), await f.scoped(session, jobId, actorId), `${jobId}/${session}`);
  }
  const inactive = await f.full('inactive-master:master', 'published');
  assert.equal(inactive.error.code, 'RoleInactive');
  assert.equal((await f.full('master:client', 'assigned')).error.code, 'RoleInactive');
  assert.equal((await f.full('client:client', 'ghost')).error.code, 'NotFound');
  assert.equal(await f.repository.admittedRevision(), revision);
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('P01 job scoped read preserves address privacy, drafts, chat ownership and public lookup shape', async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  const job = async (session, jobId, actorId) => (await f.scoped(session, jobId, actorId)).value.job;
  const own = await job('client:client', 'assigned');
  assert.equal(own.address, 'PRIVATE EXACT ADDRESS');
  assert.deepEqual(own.details, { building: 'SYNTHETIC BUILDING' });
  assert.equal(own.chatId, f.h.repository.state.jobs.assigned.chatId);
  const selected = await job('master:master', 'assigned');
  assert.equal(selected.address, 'PRIVATE EXACT ADDRESS');
  assert.deepEqual(selected.details, { building: 'SYNTHETIC BUILDING' });
  const offered = await job('master:master', 'geo');
  assert.equal(offered.address, null);
  assert.equal(offered.details, undefined);
  assert.deepEqual(offered.point, { latitude: 13.75, longitude: 100.5 });
  assert.equal(offered.building, 'SYNTHETIC BUILDING');
  assert.equal(offered.chatId, 'chat:geo:master');
  const admin = await job('admin', 'geo');
  assert.equal(admin.address, null);
  assert.equal(admin.details, undefined);
  assert.equal(admin.point, undefined);
  assert.equal(admin.building, undefined);
  assert.equal(admin.chatId, null);
  const guest = await job('', 'late-published');
  assert.equal(guest.address, null);
  assert.equal(guest.chatId, null);
  assert.equal(guest.fap, null);
  assert.deepEqual(guest.items, []);
  assert.deepEqual(guest.point, { latitude: 13.7, longitude: 100.5 });
  const draft = await job('client:client', 'draft');
  assert.equal(draft.state, 'draft');
  assert.match(draft.draftRevision, /^op/);
  assert.equal(draft.address, 'PRIVATE EXACT ADDRESS');
});

test('P01 history scoped read matches the full projection for participants, hidden history and slicing', async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  const revision = await f.repository.admittedRevision();
  const compareHistory = async (session, role) => {
    const before = await f.fullHistory(session), after = await f.scopedHistory(session, role);
    assertSame(before, after, `history/${session}`);
    assertSame(before, await f.liveHistory(session), `actual/history/${session}`);
    return after;
  };
  const client = await compareHistory('client:client', 'client');
  const clientIds = client.value.jobs.map(job => job.id);
  assert.ok(clientIds.includes('completed-card'));
  assert.ok(!clientIds.includes('hidden'), 'hidden history stays hidden');
  assert.deepEqual(clientIds, [...clientIds].sort((a, b) => f.h.repository.state.jobs[b].completedAt - f.h.repository.state.jobs[a].completedAt));
  const master = await compareHistory('master:master', 'master');
  assert.ok(master.value.jobs.length > 0);
  assert.deepEqual((await compareHistory('stranger:client', 'client')).value.jobs, []);
  assert.equal((await compareHistory('admin', 'client')).error.code, 'InvalidConfiguration');
  assert.equal((await compareHistory('inactive-master:master', 'master')).error.code, 'RoleInactive');
  assert.equal((await compareHistory('master:client', 'client')).error.code, 'RoleInactive');
  const limited = await openCopy(t, await buildFile(t, { historyLimit: 2 }));
  const before = await limited.fullHistory('client:client'), after = await limited.scopedHistory('client:client', 'client');
  assertSame(before, after, 'history/limited');
  assert.equal(after.value.jobs.length, 2);
  const historyRead = await f.measure(() => f.scopedHistory('client:client', 'client'));
  assert.ok(historyRead.value.ok);
  // History reads the global job inventory and journal, not unrelated aggregates.
  assert.ok(!historyRead.sqls.some(sql => /\b(?:catalog_revisions|catalog_texts|catalog_items|support_requests|support_attachment_sets|notification_preferences|deliveries|retention_records|reviews|inbox_messages|feedback)\b/i.test(sql)), historyRead.sqls.join('\n'));
  assert.equal(await f.repository.admittedRevision(), revision);
});

test('P01 job scoped read remains read-only and preserves the admitted revision', async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  const revision = await f.repository.admittedRevision();
  const measured = await f.measure(() => f.scoped('master:master', 'published', 'master'));
  assert.ok(measured.value.ok);
  assert.ok(measured.sqls.length > 0);
  assert.ok(measured.sqls.every(sql => /^(SELECT|WITH)\b/.test(sql)), measured.sqls.join('\n'));
  assert.ok(!measured.sqls.some(sql => /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)));
  // Unrelated reference, support, notification and retention aggregates are not read.
  assert.ok(!measured.sqls.some(sql => /\b(?:catalog_revisions|catalog_texts|catalog_items|support_requests|support_attachment_sets|notification_preferences|deliveries|retention_records|inbox_messages|feedback)\b/i.test(sql)), measured.sqls.join('\n'));
  assert.equal(await f.repository.admittedRevision(), revision);
});

const corruptions = [
  ['own offer price forged', db => db.sqlite.prepare("UPDATE offers SET initial_price='9999' WHERE job_id='published' AND master_id='master'").run(), ['master:master', 'published']],
  ['own chat message forged', db => db.sqlite.prepare("UPDATE chat_messages SET original='Forged' WHERE chat_id='chat:published:master'").run(), ['master:master', 'published']],
  ['own job state forged', db => db.sqlite.prepare("UPDATE jobs SET state='working' WHERE job_id='reserved'").run(), ['client:client', 'reserved']],
  ['own payout amount forged', db => db.sqlite.prepare("UPDATE financial_obligations SET amount='1' WHERE obligation_id='payout:completed-card'").run(), ['master:master', 'completed-card']],
  ['own commission ledger forged', db => { db.sqlite.exec('DROP TRIGGER IF EXISTS ledger_no_update'); db.sqlite.prepare("UPDATE ledger_entries SET change_amount='299' WHERE ledger_id='commission:completed-cash'").run(); }, ['client:client', 'completed-cash']],
  ['own resolution decision forged', db => { const row = db.sqlite.prepare("SELECT decision_payload FROM resolution_cases WHERE case_id='case:cancel:cancelled'").get(); const decision = unpack(row.decision_payload); decision.reason = 'Forged'; db.sqlite.prepare('UPDATE resolution_cases SET decision_payload=? WHERE case_id=?').run(pack(decision), 'case:cancel:cancelled'); }, ['client:client', 'cancelled']],
  ['own purge message list forged', db => { db.sqlite.exec('DROP TRIGGER chat_purges_no_update'); db.sqlite.prepare("UPDATE chat_content_purges SET message_ids_json='[]' WHERE chat_id='chat:purged:master2'").run(); }, ['admin', 'purged']],
  ['global event sequence gap', db => { db.sqlite.exec('DROP TRIGGER IF EXISTS events_no_update'); db.sqlite.exec('UPDATE domain_events SET event_sequence=event_sequence+10 WHERE event_sequence=(SELECT MAX(event_sequence) FROM domain_events)'); }, ['client:client', 'published']],
  ['global link proof forged', db => { db.sqlite.exec('DROP TRIGGER IF EXISTS events_no_update'); const target = db.sqlite.prepare("SELECT event_id FROM domain_events WHERE type='operation:link_jobs'").get(); const source = db.sqlite.prepare("SELECT proof_payload FROM domain_events WHERE type='operation:message' LIMIT 1").get(); db.sqlite.prepare('UPDATE domain_events SET proof_payload=? WHERE event_id=?').run(source.proof_payload, target.event_id); }, ['client:client', 'published']],
];

for (const [name, corrupt, [session, jobId]] of corruptions) test(`P01 job scoped read corruption equivalence: ${name}`, async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  corrupt(f.db);
  const actorId = session.split(':')[0];
  const before = await f.full(session, jobId);
  const after = await f.scoped(session, jobId, actorId);
  assertSame(before, after, name);
  assert.equal(before.ok, false, `${name} must be refused by the canonical path`);
  assertSame(before, await f.live(session, jobId), `actual/${name}`);
});

// Owner-approved boundary: unrelated corruption does not deny an independent
// informational operation. The full reader still detects corruption.
const globalLimitations = [
  ['unrelated job payload forged', db => db.sqlite.prepare("UPDATE jobs SET job_payload='garbage' WHERE job_id='extra-0'").run()],
  ['unrelated chat message position forged', db => db.sqlite.prepare("UPDATE chat_messages SET position=999 WHERE message_id=(SELECT message_id FROM chat_messages WHERE chat_id NOT IN (SELECT chat_id FROM offers WHERE job_id='published') LIMIT 1)").run()],
];
for (const [name, corrupt] of globalLimitations) test(`P01 job scoped read global integrity characterization (not covered): ${name}`, async t => {
  const built = await buildFile(t, { extra: 1 });
  const f = await openCopy(t, built);
  corrupt(f.db);
  const before = await f.full('client:client', 'published');
  const after = await f.scoped('client:client', 'published', 'client');
  assert.equal(before.ok, false, 'full materializer detects the unrelated corruption');
  assert.equal(after.ok, true, 'scoped aggregate does not read the unrelated table');
  assertSame(after, await f.live('client:client', 'published'), `actual/${name}`);
  await assert.rejects(() => f.repository.read(), error => error.code === 'RepositoryUnavailable');
  console.log('GLOBAL_INTEGRITY_LIMITATION', JSON.stringify({ name, full: before.ok ? 'OK' : before.error.code, scoped: after.ok ? 'OK' : after.error.code }));
});

for (const [name, extra] of [['small', 0], ['grown', 12]]) test(`P01 job scoped read profile ${name}: fewer rows and bytes, no writes`, async t => {
  const built = await buildFile(t, { extra });
  const f = await openCopy(t, built);
  const revision = await f.repository.admittedRevision();
  for (const [session, jobId] of [['client:client', 'published'], ['master:master', 'published'], ['master:master', 'completed-card'], ['admin', 'purged'], ['', 'published']]) {
    const actorId = session.includes(':') ? session.split(':')[0] : undefined;
    const before = await f.measure(() => f.full(session, jobId));
    const after = await f.measure(() => f.scoped(session, jobId, actorId));
    assertSame(before.value, after.value, `${name}/${session}`);
    assert.ok(after.sqls.every(sql => /^(SELECT|WITH)\b/.test(sql)));
    assert.ok(!after.sqls.some(sql => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql)));
    assert.ok(after.returnedRows < before.returnedRows, `${name}/${session} rows ${after.returnedRows} !< ${before.returnedRows}`);
    assert.ok(after.bytes < before.bytes, `${name}/${session} bytes ${after.bytes} !< ${before.bytes}`);
    console.log(JSON.stringify({ profile: 'sqlite-job', fixture: name, extra, session, jobId, before: { statements: before.statements, returnedRows: before.returnedRows, bytes: before.bytes, elapsedMs: before.elapsedMs }, after: { statements: after.statements, returnedRows: after.returnedRows, bytes: after.bytes, elapsedMs: after.elapsedMs }, readOnlyStatements: true, rowsWritten: 0, remoteD1Certified: false }));
  }
  for (const session of ['client:client', 'master:master']) {
    const before = await f.measure(() => f.fullHistory(session));
    const after = await f.measure(() => f.scopedHistory(session, session.split(':')[1]));
    assertSame(before.value, after.value, `${name}/history/${session}`);
    assert.ok(after.sqls.every(sql => /^(SELECT|WITH)\b/.test(sql)));
    assert.ok(!after.sqls.some(sql => /\b(INSERT|UPDATE|DELETE)\b/i.test(sql)));
    assert.ok(after.returnedRows < before.returnedRows, `${name}/history/${session} rows ${after.returnedRows} !< ${before.returnedRows}`);
    assert.ok(after.bytes < before.bytes, `${name}/history/${session} bytes ${after.bytes} !< ${before.bytes}`);
    console.log(JSON.stringify({ profile: 'sqlite-history', fixture: name, extra, session, before: { statements: before.statements, returnedRows: before.returnedRows, bytes: before.bytes, elapsedMs: before.elapsedMs }, after: { statements: after.statements, returnedRows: after.returnedRows, bytes: after.bytes, elapsedMs: after.elapsedMs }, readOnlyStatements: true, rowsWritten: 0, remoteD1Certified: false }));
  }
  assert.equal(await f.repository.admittedRevision(), revision);
});

test('P01 job scoped read preserves admission metadata failures', async t => {
  const built = await buildFile(t);
  const f = await openCopy(t, built);
  const put = (key, value) => f.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload').run(key, pack(value));
  const active = { state: 'active', snapshotId: 'a'.repeat(64), safetyDigest: 'b'.repeat(64), targetId: 'c'.repeat(32) };
  put('transfer:admission', { ...active, state: 'staged' });
  assert.equal((await f.scoped('client:client', 'published', 'client')).error.code, 'RepositoryUnavailable');
  put('transfer:admission', active);
  assert.ok((await f.scoped('client:client', 'published', 'client')).ok);
  put('transfer:retired', {});
  assert.equal((await f.scoped('client:client', 'published', 'client')).error.code, 'RepositoryUnavailable');
});


test('R6 actual job and history dispatch: no full snapshot, current authorization, and read-only state', async t => {
  const f = await openCopy(t, await buildFile(t));
  const expected = await f.full('client:client', 'published');
  const revision = await f.repository.admittedRevision();
  const measured = await f.measure(() => f.live('client:client', 'published'));
  assertSame(expected, measured.value);
  assert.ok(measured.sqls.every(sql => /^SELECT\b/i.test(sql.trim())));
  assert.ok(!measured.sqls.some(sql => /\bFROM catalog_texts\b/i.test(sql)));
  const historyExpected = await f.fullHistory('client:client');
  const history = await f.measure(() => f.liveHistory('client:client'));
  assertSame(historyExpected, history.value);
  assert.ok(!history.sqls.some(sql => /\bFROM catalog_texts\b/i.test(sql)));
  const guest = await f.measure(() => f.live('', 'late-published'));
  assertSame(await f.full('', 'late-published'), guest.value);
  assert.ok(guest.value.ok);
  assert.ok(!guest.sqls.some(sql => /\bFROM catalog_texts\b/i.test(sql)));
  let calls = 0;
  const revoked = {...f.auth, async authenticate(token) {
    if (++calls === 1) return f.auth.authenticate(token);
    return {ok:false,error:{code:'Unauthorized',detail:'Unauthorized'}};
  }};
  const denied = await f.live('client:client','published',revoked);
  assert.equal(denied.ok,false); assert.equal(denied.error.code,'Unauthorized'); assert.equal(calls,2);
  assert.equal(await f.repository.admittedRevision(), revision);
});
