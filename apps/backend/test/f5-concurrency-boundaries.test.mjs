import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { catalog, scope } from './f2-fixtures.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';

const C = 'client:client', M = 'master:master', A = 'admin';
const select = masterId => ({ type: 'select_master', jobId: 'job', masterId, amount: 1000n, confirmed: true });
const financial = state => pack([state.ledger, state.debt, state.payouts, state.obligations]);
async function fixture(t, h) {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-race-'));
  const db = new LocalDatabase(path.join(directory, 'state.sqlite'), { f5: true }), repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-race', 'fixture', 'initial-fixtures', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  const core = () => new DomainCore({ ...h.ports, repository: new D1AtomicRepository(db) });
  const execute = (actor, id, command) => core().execute(actor, id, command);
  t.after(async () => { db.close(); await rm(directory, { recursive: true, force: true }); });
  async function race(name, held, contender) {
    const before = await repository.read(), batch = db.batch.bind(db);
    let release, reached, used = false;
    const arrived = new Promise(resolve => { reached = resolve; }), gate = new Promise(resolve => { release = resolve; });
    db.batch = async statements => {
      if (!used && statements.some(s => s.sql.startsWith('INSERT INTO operation_receipts') && s.values[0] === held.id)) {
        used = true; reached(); await gate;
      }
      return batch(statements);
    };
    let first, second;
    try {
      first = execute(held.actor, held.id, held.command);
      await Promise.race([arrived, first.then(value => { throw new Error('Held operation never reached its CAS batch: ' + pack(value)); })]);
      second = await contender(execute);
    } finally { release(); db.batch = batch; }
    const result = await first, after = await repository.read();
    assert.equal(db.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    const receipts = db.sqlite.prepare('SELECT operation_id,chunk_count FROM operation_receipts ORDER BY operation_id').all();
    if (process.env.HELPY_F5_RACE_EVIDENCE) {
      await mkdir(process.env.HELPY_F5_RACE_EVIDENCE, { recursive: true });
      await writeFile(path.join(process.env.HELPY_F5_RACE_EVIDENCE, name + '.json'), pack({ before, after, held, first: result, contender: second, receipts }) + '\n');
    }
    console.log(JSON.stringify({ race: name, resource: 'job', heldOperation: held.id, held: result.ok ? 'committed' : result.error.code, contender: second.ok ? 'committed' : second.error.code, revision: db.sqlite.prepare('SELECT revision FROM repository_meta').get().revision, integrity: 'ok', foreignKeys: 'PASS' }));
    return { before, after, result, second };
  }
  return { db, repository, execute, race };
}
async function offers(h) {
  await h.published();
  for (const masterId of ['master', 'master2']) {
    await h.offer('job', masterId); await h.bilateral('job', masterId);
    await h.ok(masterId + ':master', { type: 'final_application', jobId: 'job', masterId, confirmed: true, amount: 1000n, recipientId: 'client' });
  }
}
for (const publicationFirst of [true, false]) {
  for (const kind of ['policy', 'catalog']) test(`F5 INT-06 ${kind}/snapshot: forced CAS overlap, publication first=${publicationFirst}`, { timeout: 60000 }, async t => {
    const h = harness(), draft = { items: [scope(h.fixture)], cep: 1000n, publicAddress: 'Synthetic public street', address: 'Synthetic private address', point: { latitude: 13.7, longitude: 100.5 }, details: { building: 'SYNTHETIC BUILDING' } };
    await h.ok(C, { type: 'new_job', id: 'job', draft });
    let publication;
    if (kind === 'catalog') {
      const next = catalog({ version: 2, approved: false });
      await h.ok(A, { type: 'save_catalog', draft: next, expectedSequence: null });
      await h.ok(A, { type: 'approve_content_set', key: 'test-catalog:2', sequence: 1, revisions: next.texts.map(text => ({ textId: text.id, revision: text.revision })), confirmed: true });
      publication = { type: 'publish_catalog', key: 'test-catalog:2', sequence: 2 };
    } else publication = { type: 'publish_policy', expectedVersion: h.config.version, policy: { ...h.config, version: 'race-policy-2', effectiveAt: 100, initialDuration: 1200 } };
    const f = await fixture(t, h), publish = { actor: A, id: 'publication', command: publication }, snapshot = { actor: C, id: 'snapshot', command: { type: 'publish_job', jobId: 'job' } };
    const held = publicationFirst ? snapshot : publish, contender = publicationFirst ? publish : snapshot;
    const result = await f.race(`${kind}-snapshot-${publicationFirst}`, held, run => run(contender.actor, contender.id, contender.command));
    assert.equal(result.result.ok, true); assert.equal(result.second.ok, true);
    const saved = result.after.jobs.job;
    assert.equal(saved.snapshot.catalogKey, kind === 'catalog' && publicationFirst ? 'test-catalog:2' : 'test-catalog:1');
    assert.equal(saved.cycles[0].countdown.policyVersion, kind === 'policy' && publicationFirst ? 'race-policy-2' : h.config.version);
    assert.equal(financial(result.before), financial(result.after));
  });
  test(`F5 INT-06 different offers: one selection under forced CAS overlap, master first=${publicationFirst}`, { timeout: 60000 }, async t => {
    const h = harness(); await offers(h); const f = await fixture(t, h), winner = publicationFirst ? 'master' : 'master2', loser = publicationFirst ? 'master2' : 'master';
    const result = await f.race('offers-' + publicationFirst, { actor: C, id: 'select-loser', command: select(loser) }, run => run(C, 'select-winner', select(winner)));
    assert.equal(result.second.ok, true); assert.equal(result.result.ok, false); assert.equal(result.result.error.code, 'InvalidTransition');
    assert.equal(result.after.jobs.job.selectedMasterId, winner); assert.equal(result.after.jobs.job.financial.fap, 1000n);
    assert.equal(result.after.events.filter(event => event.type === 'operation:select_master').length, 1);
  });
  test(`F5 INT-06 acceptance/cancellation: forced CAS overlap, acceptance first=${publicationFirst}`, { timeout: 60000 }, async t => {
    const h = harness(); await h.assigned(); const f = await fixture(t, h);
    const acceptance = { actor: C, id: 'acceptance', command: { type: 'accept_work', jobId: 'job', accepted: true, explanation: '' } };
    const cancellation = { actor: C, id: 'cancellation', command: { type: 'cancel', jobId: 'job', id: 'cancel-request', reason: 'Synthetic cancellation', explanation: 'Synthetic explanation', evidence: [], confirmed: true, classification: 'ordinary', remainingWork: '' } };
    const held = publicationFirst ? cancellation : acceptance, contender = publicationFirst ? acceptance : cancellation;
    const result = await f.race('accept-cancel-' + publicationFirst, held, run => run(contender.actor, contender.id, contender.command));
    assert.equal(result.second.ok, true); assert.equal(result.result.ok, false);
    assert.equal(result.result.error.code, publicationFirst ? 'InvalidTransition' : 'ResolutionRequired');
    assert.equal(result.after.jobs.job.state, publicationFirst ? 'client_accepted' : 'assigned');
    assert.equal(result.after.jobs.job.cancellation !== null, !publicationFirst);
    assert.equal(financial(result.before), financial(result.after));
  });
  test(`F5 INT-06 message/selection/assignment purge: message committed first=${publicationFirst}`, { timeout: 60000 }, async t => {
    const h = harness(); await offers(h); const f = await fixture(t, h);
    const message = { actor: 'master2:master', id: 'racing-message', command: { type: 'message', chatId: 'chat:job:master2', id: 'racing-message-id', original: 'SYNTHETIC RACING CONTENT', photoIds: [], sender: 'user' } };
    let result;
    if (!publicationFirst) result = await f.race('message-purge-false', message, async run => {
      assert.equal((await run(C, 'select-winner', select('master'))).ok, true);
      return run(C, 'assignment', { type: 'cash', jobId: 'job' });
    });
    else {
      result = await f.race('message-purge-true', { actor: C, id: 'select-winner', command: select('master') }, run => run(message.actor, message.id, message.command));
      assert.equal((await f.execute(C, 'assignment', { type: 'cash', jobId: 'job' })).ok, true);
    }
    assert.equal(result.second.ok, true); assert.equal(result.result.ok, publicationFirst);
    const after = await f.repository.read(); assert.equal(after.jobs.job.state, 'assigned');
    assert.equal(after.threads['chat:job:master'].mode, 'working'); assert.ok(after.chatPurges['chat:job:master2']);
    assert.equal(after.messages['racing-message-id']?.original ?? null, null);
    const text = f.db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().flatMap(({ name }) => f.db.sqlite.prepare(`SELECT * FROM ${name}`).all().flatMap(Object.values)).join('\n');
    assert.ok(!text.includes(message.command.original)); assert.equal(financial(after), financial(result.before));
  });
  test(`F5 INT-06 selection cannot revise an immutable JobRevision, invocation order=${publicationFirst}`, { timeout: 60000 }, async t => {
    const h = harness(); await offers(h); const f = await fixture(t, h), before = await f.repository.read();
    const revision = () => f.execute(C, 'edit-revision', { type: 'edit_draft', jobId: 'job', draft: { items: [scope(h.fixture)], cep: 1100n, publicAddress: 'Changed public', address: 'Changed private', point: { latitude: 13.7, longitude: 100.5 }, details: { building: 'SYNTHETIC BUILDING' } } });
    const selection = () => f.execute(C, 'select-revision', select('master'));
    const results = await Promise.all(publicationFirst ? [revision(), selection()] : [selection(), revision()]);
    assert.equal(results.filter(result => result.ok).length, 1);
    assert.equal(results.find(result => !result.ok).error.code, 'PublishedSnapshotImmutable');
    const after = await f.repository.read(); assert.deepEqual(after.jobs.job.snapshot, before.jobs.job.snapshot); assert.equal(after.jobs.job.state, 'reserved');
  });
  test(`F5 INT-06 protected selection/publication expiration: deadline first=${publicationFirst}`, { timeout: 60000 }, async t => {
    const h = harness(); await offers(h); h.clock.value = h.repository.state.jobs.job.cycles[0].countdown.deadline;
    const f = await fixture(t, h), selection = { actor: C, id: 'selection', command: select('master') };
    const deadline = { actor: A, id: 'publication-expiration', command: { type: 'publication_deadline', jobId: 'job', cycleIndex: 0 } };
    const held = publicationFirst ? selection : deadline, contender = publicationFirst ? deadline : selection;
    const result = await f.race('selection-expiration-' + publicationFirst, held, run => run(contender.actor, contender.id, contender.command));
    assert.equal(result.result.ok, true); assert.equal(result.second.ok, true); assert.equal(result.after.jobs.job.state, 'reserved');
    assert.deepEqual(result.after.jobs.job.snapshot, result.before.jobs.job.snapshot);
    assert.equal(result.after.events.filter(event => event.type === 'operation:select_master').length, 1);
    assert.equal(result.after.events.filter(event => event.type === 'publication_closed').length, 0);
  });
  test(`F5 INT-06 selected message/assignment keeps the same history: message first=${publicationFirst}`, { timeout: 60000 }, async t => {
    const h = harness(); await offers(h); const f = await fixture(t, h);
    const message = { actor: M, id: 'selected-message', command: { type: 'message', chatId: 'chat:job:master', id: 'selected-message-id', original: 'SYNTHETIC SELECTED CONTENT', photoIds: [], sender: 'user' } };
    let result;
    if (publicationFirst) {
      result = await f.race('selected-message-assignment-true', { actor: C, id: 'selection', command: select('master') }, run => run(message.actor, message.id, message.command));
      assert.equal((await f.execute(C, 'assignment', { type: 'cash', jobId: 'job' })).ok, true);
    } else result = await f.race('selected-message-assignment-false', message, async run => {
      assert.equal((await run(C, 'selection', select('master'))).ok, true);
      return run(C, 'assignment', { type: 'cash', jobId: 'job' });
    });
    assert.equal(result.result.ok, true); assert.equal(result.second.ok, true);
    const after = await f.repository.read(); assert.equal(after.jobs.job.state, 'assigned');
    assert.equal(after.jobs.job.chatId, 'chat:job:master'); assert.equal(after.threads['chat:job:master'].mode, 'working');
    assert.equal(after.messages['selected-message-id'].original, message.command.original);
    assert.equal(after.events.filter(event => event.type === 'master_assigned').length, 1);
    assert.equal(financial(result.before), financial(after));
  });
}

test('F5 INT-06 payment result after deadline and concurrent authority retirement cannot be acknowledged or applied with revoked provider access', { timeout: 60000 }, async t => {
  const h = harness(); await h.reserved(); await h.ok(C, { type: 'initiate_payment', jobId: 'job', id: 'incoming', route: 'card' });
  h.clock.value = h.repository.state.jobs.job.reservation.countdown.deadline + 1;
  h.outcomes.set('success', { operationId: 'incoming', amount: 1000n, currency: 'THB', status: 'success' });
  let release, reached, allowed = true;
  const ready = new Promise(resolve => { reached = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const authenticate = h.ports.auth.authenticate.bind(h.ports.auth), verify = h.ports.payments.verifyOutcome.bind(h.ports.payments);
  h.ports.auth.authenticate = session => allowed || session !== A ? authenticate(session) : Promise.resolve({ ok: false, error: { code: 'Unauthorized', detail: 'Unauthorized' } });
  h.ports.payments.verifyOutcome = async proof => { const result = await verify(proof); reached(); await gate; return result; };
  const f = await fixture(t, h), before = await f.repository.read();
  const pending = f.execute(A, 'provider-retired', { type: 'payment_outcome', jobId: 'job', proof: 'success' });
  await ready;
  const deadline = await f.execute(A, 'deadline-pending', { type: 'reservation_deadline', jobId: 'job' });
  assert.equal(deadline.error.code, 'PaymentOutcomeUnknown');
  allowed = false; release(); assert.equal((await pending).error.code, 'Unauthorized');
  assert.deepEqual(await f.repository.read(), before);
  allowed = true; assert.equal((await f.execute(A, 'provider-retired', { type: 'payment_outcome', jobId: 'job', proof: 'success' })).ok, true);
  const after = await f.repository.read(); assert.equal(after.jobs.job.state, 'assigned');
  assert.equal(after.events.filter(event => event.type === 'master_assigned').length, 1);
  assert.equal(financial(after), financial(before));
  assert.equal((await f.execute(A, 'deadline-after-result', { type: 'reservation_deadline', jobId: 'job' })).error.code, 'InvalidTransition');
  assert.deepEqual(await f.repository.read(), after);
});
