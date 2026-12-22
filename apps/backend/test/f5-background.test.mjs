import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1BackgroundProgress } from '../dist/infrastructure/d1/d1-background-progress.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';
import { handleHttp } from '../dist/transport/http-handler.js';
import { persistentNotifications } from './f5-persistent-notifications.mjs';
import { createHash } from 'node:crypto';
import { Diagnostics } from '../dist/application/diagnostics.js';
import { D1Diagnostics } from '../dist/infrastructure/d1/d1-diagnostics.js';

test('F5 BG-05 financial pending checkpoints survive reopen; malformed outcomes cannot poison the durable cursor', async t => {
  const f = await fixture(t, harness()), progress = new D1BackgroundProgress(f.db), id = 'a'.repeat(64);
  assert.equal(await progress.advance(0, id, 100, [{ id, code: 'financial_pending' }]), true);
  f.db.close();
  const reopened = f.open(), restored = new D1BackgroundProgress(reopened.db);
  assert.deepEqual(await restored.read(), { revision: 1, cursor: id });
  for (const outcomes of [[{ id, code: 'fake_success' }], [{ id: 1, code: 'applied' }], [{ id, code: 'applied', original: 'PRIVATE' }], null]) {
    await assert.rejects(restored.advance(1, id, 101, outcomes));
    assert.deepEqual(await restored.read(), { revision: 1, cursor: id });
  }
});

async function fixture(t, h) {
  // Deadline qualification explicitly disables unrelated external delivery.
  // Effective defaults themselves are qualified by the R79 notification tests.
  for(const user of Object.values(h.repository.state.users))for(const role of ['client','master'])if(user[`${role}Active`]&&!h.repository.state.preferences[`${user.id}:${role}`])await h.ok(`${user.id}:${role}`,{type:'preferences',preference:{userId:user.id,role,eventTypes:[],channels:[],soundRequested:false}});
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-background-')), file = path.join(directory, 'state.sqlite'), opened = [];
  t.after(async () => { for (const db of opened) if (db.sqlite.isOpen) db.close(); await rm(directory, { recursive: true, force: true }); });
  function open(existing = true) {
    const db = new LocalDatabase(file, { openExisting: existing }); opened.push(db);
    const repository = new D1AtomicRepository(db), ports = { ...h.ports, repository };
    return { db, repository, ports, runner: maximum => composeBackground(ports, db, maximum) };
  }
  const first = open(false);
  assert.equal((await first.repository.transact('seed-background', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  return { ...first, open };
}

test('F5 BG-02/04/05/06 durable bounded traversal resumes after reopen and concurrent triggers execute one transition per deadline', async t => {
  const h = harness({ initialDuration: 10 });
  for (const id of ['first', 'second', 'third']) await h.published(id);
  const f = await fixture(t, h);
  const idle = await new D1BackgroundProgress(f.db).read();
  assert.equal((await f.runner(1).tick()).outcomes.length, 0);
  assert.deepEqual(await new D1BackgroundProgress(f.db).read(), idle, 'An idle tick must not rewrite the checkpoint');
  h.clock.value += 11;
  const [a, b] = await Promise.all([f.runner(1).tick(), f.runner(1).tick()]);
  assert.equal(a.outcomes.length, 1); assert.equal(b.outcomes.length, 1);
  assert.equal((await f.repository.read()).events.filter(event => event.type === 'publication_closed').length, 1);
  f.db.close();
  const reopened = f.open();
  for (let index = 0; index < 4; index++) {
    const result = await reopened.runner(1).tick(); assert.equal(result.status, 'completed'); assert.ok(result.outcomes.length <= 1);
  }
  const state = await reopened.repository.read();
  assert.ok(Object.values(state.jobs).every(job => job.state === 'expired'));
  assert.equal(state.events.filter(event => event.type === 'publication_closed').length, 3);
  assert.equal((await new D1BackgroundProgress(reopened.db).read()).revision > 0, true);
  assert.deepEqual(reopened.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('F5 BG-02 reminders retain the waiting party, deadlines and subsequent-cycle identities without catching up every missed reminder', async t => {
  const h = harness({ initialDuration: 10000, negotiationFirstReminder: 10, negotiationRepeatReminder: 20 });
  await h.published(); await h.offer(); await h.message('client:client');
  const f = await fixture(t, h), initial = (await f.repository.read()).threads['chat:job:master'].reminder.deadline;
  h.clock.value = initial + 100;
  assert.equal((await f.runner(8).tick()).status, 'completed');
  let state = await f.repository.read(), events = state.events.filter(event => event.type === 'negotiation_reminder');
  assert.equal(events.length, 1); assert.deepEqual(events[0].recipients, ['master']);
  const next = state.threads['chat:job:master'].reminder.deadline;
  assert.equal(next, h.clock.value + 20);
  assert.equal((await f.runner(8).tick()).outcomes.length, 0);
  h.clock.value = next;
  await f.runner(8).tick(); state = await f.repository.read();
  events = state.events.filter(event => event.type === 'negotiation_reminder'); assert.equal(events.length, 2);
  assert.notEqual(events[0].operationId, events[1].operationId);
});

test('F5 BG-03 pending provider outcome after reservation deadline never releases a reservation and does not block independent work', async t => {
  const h = harness({ initialDuration: 100000, paymentSelectionTimeout: 10 });
  await h.reserved(); await h.ok('client:client', { type: 'initiate_payment', jobId: 'job', id: 'pending-payment', route: 'card' });
  const f = await fixture(t, h); h.clock.value = (await f.repository.read()).jobs.job.reservation.countdown.deadline + 100;
  const sink = new D1Diagnostics(f.db), diagnostics = new Diagnostics(sink, () => h.clock.now()*1000, () => crypto.randomUUID().replaceAll('-',''), async value => createHash('sha256').update(value).digest('hex'));
  f.ports.diagnostics = diagnostics;
  const result = await f.runner(8).tick();
  assert.equal(result.outcomes[0].code, 'PaymentOutcomeUnknown');
  assert.equal((await f.repository.read()).jobs.job.state, 'reserved');
  assert.equal((await f.runner(8).tick()).outcomes[0].code, 'PaymentOutcomeUnknown');
  await diagnostics.settled();
  const page = await sink.read({from:0,to:h.clock.now(),category:'background',outcome:null,identifier:null,cursor:null,limit:50});
  assert.equal(page.ok,true);
  const entries = page.value.entries.map(row => row.entry).filter(entry => entry.code === 'PaymentOutcomeUnknown');
  assert.equal(entries.length,2);
  assert.ok(entries.every(entry => entry.outcome === 'unknown'));
  assert.equal((await f.repository.read()).jobs.job.state, 'reserved');
});

test('F5 BG-07 configuration/checkpoint failure and public scheduler impersonation cannot grant background authority', async t => {
  const h = harness(), f = await fixture(t, h);
  assert.equal((await f.runner(NaN).tick()).code, 'configuration');
  assert.equal((await f.runner(129).tick()).code, 'configuration');
  f.db.fail = true; assert.equal((await f.runner(1).tick()).code, 'repository'); f.db.fail = false;
  const response = await handleHttp({ method: 'POST', path: '/api/v1/background', headers: { authorization: 'Bearer hel-py-background', 'content-type': 'application/json' }, body: new TextEncoder().encode('{}') }, { ...f, core: h.core, photos: {} });
  assert.equal(response.status, 404);
});

test('F5 NOT-06/INT-10 the same runner delivers a committed addressed event once and never blindly repeats a pending external outcome', async t => {
  const h = harness();
  await h.ok('master:master', { type: 'preferences', preference: { userId: 'master', role: 'master', channels: ['test-channel'], eventTypes: ['job_published'], soundRequested: false } });
  await h.published();
  const f = await fixture(t, h), directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-channel-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const channel = await persistentNotifications(directory); let external = 0;
  f.ports.notifications = { ...channel, async deliver(...args) { external++; return channel.deliver(...args); } };
  await f.runner(16).tick();
  assert.equal(external, 1); assert.equal(Object.values((await f.repository.read()).deliveries)[0].status, 'delivered');
  await f.runner(16).tick(); assert.equal(external, 1);
  const reopened = f.open(); reopened.ports.notifications = f.ports.notifications;
  await reopened.runner(16).tick(); assert.equal(external, 1);
  const files = await readdir(directory); assert.equal(files.length, 1);
  const object = JSON.parse(await readFile(path.join(directory, files[0]), 'utf8'));
  assert.equal(object.contentType, 'application/json');
  const transmitted = JSON.parse(Buffer.from(object.bytes, 'base64').toString('utf8'));
  assert.equal(transmitted.message.locale, 'en'); assert.equal(transmitted.message.sender, 'helpy');
  for (const privateField of ['original', 'proof', 'facts', 'PRIVATE EXACT ADDRESS', 'photoIds']) assert.ok(!JSON.stringify(transmitted).includes(privateField));
  const delivery = { id: transmitted.deliveryId, eventId: transmitted.message.id, recipientId: transmitted.message.recipientId, recipientRole: transmitted.message.recipientRole };
  assert.equal((await channel.deliver(delivery, { ...transmitted.message, resource: { kind: 'job', id: 'job', original: 'PRIVATE' } })).ok, false);
  assert.equal((await channel.deliver(delivery, { ...transmitted.message, locale: 'th' })).ok, false);
  assert.equal((await readdir(directory)).length, 1);
  const current = await reopened.repository.read();
  assert.equal(current.events.filter(event => event.type === 'job_published').length, 1);
  const uncertain = harness();
  await uncertain.ok('master:master', { type: 'preferences', preference: { userId: 'master', role: 'master', channels: ['test-channel'], eventTypes: ['job_published'], soundRequested: false } });
  await uncertain.published();
  const pending = await fixture(t, uncertain); let attempts = 0;
  pending.ports.notifications = { ...uncertain.ports.notifications,supportedChannels: ['test-channel'], async deliver() { attempts++; return { ok: false, error: { code: 'RepositoryOutcomeUnknown', detail: 'RepositoryOutcomeUnknown' } }; } };
  await pending.runner(16).tick();
  assert.equal(Object.values((await pending.repository.read()).deliveries)[0].status, 'pending');
  await pending.runner(16).tick();
  const restored = pending.open(); restored.ports.notifications = pending.ports.notifications;
  await restored.runner(16).tick(); assert.equal(attempts, 1);
});
