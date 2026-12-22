import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { harness } from './f2-harness.mjs';
import { policy } from './f2-fixtures.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1PhotoMetadataStore } from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import { R2PhotoStore, photoMetadataLookup } from '../dist/infrastructure/media/r2-photo-store.js';
import { persistentBucket } from './f5-persistent-media.mjs';
import { PhotoApplicationService } from '../dist/application/photo-service.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { query } from '../dist/application/queries.js';
import { sameFact } from '../dist/domain/provenance.js';
import { handleHttp } from '../dist/transport/http-handler.js';
import { isApiQueryValue } from '@helpy/contracts';

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-requests-')), file = path.join(directory, 'state.sqlite'), h = harness(), databases = [];
  t.after(async () => { for (const db of databases) if (db.sqlite.isOpen) db.close(); await rm(directory, { recursive: true, force: true }); });
  const open = async (existing = true) => {
    const db = new LocalDatabase(file, { openExisting: existing, f5: true }); databases.push(db);
    const repository = new D1AtomicRepository(db), metadata = new D1PhotoMetadataStore(repository), objects = new R2PhotoStore(await persistentBucket(path.join(directory, 'objects')));
    const ports = { ...h.ports, repository, photos: photoMetadataLookup(metadata, objects) }, core = new DomainCore(ports);
    const images = { async process() { return { ok: true, value: new Uint8Array([1, 2, 3]) }; } };
    const digest = async bytes => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
    const photos = new PhotoApplicationService(repository, ports.auth, metadata, objects, images, digest, ports.clock, ports.supportAttachments);
    let sequence = 0;
    const command = async (actor, input, id = `request-op:${++sequence}`) => core.execute(actor, id, input);
    const ok = async (actor, input, id) => { const result = await command(actor, input, id); assert.equal(result.ok, true, result.ok ? '' : result.error.code); return result.value; };
    const read = (actor, input) => query(repository, ports.auth, ports.clock, actor, input, ports);
    return { db, repository, ports, core, photos, command, ok, read };
  };
  const initial = await open(false);
  assert.equal((await initial.repository.transact('seed-support-requests', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  return { ...initial, open, h };
}

for (const role of ['client', 'master']) test(`F5 CHAT-15/17/18/19 real D1 contact request and attachment lifecycle, ${role}`, async t => {
  const f = await fixture(t), actor = `${role}:${role}`, setId = `attachments:${role}`;
  const before = await f.repository.read();
  await f.ok(actor, { type: 'prepare_support_attachments', id: setId });
  assert.equal(Object.keys((await f.repository.read()).threads).length, 0);
  const ids = [];
  for (let index = 0; index < 5; index++) {
    const id = `contact-photo:${role}:${index}`; ids.push(id);
    assert.equal((await f.photos.store(actor, `upload:${id}`, id, { kind: 'support_draft', id: setId }, 'image/png', new Uint8Array([index + 1]))).ok, true);
    assert.equal((await f.photos.read('admin', id)).error.code, 'Unauthorized');
  }
  const command = { type: 'request_support', id: `request:${role}`, reason: 'SYNTHETIC REQUEST REASON', attachmentSetId: setId, photoIds: ids };
  const created = await f.ok(actor, command, 'create-contact-request');
  assert.equal(created.outcome.request.status, 'pending'); assert.equal(created.outcome.request.photoLimit, 5);
  const state = await f.repository.read();
  assert.deepEqual(await f.core.execute(actor, 'create-contact-request', command), { ok: true, value: created });
  assert.ok(sameFact(await f.repository.read(), state)); assert.equal(Object.keys(state.threads).length, 0);
  assert.equal((await f.read('stranger:client', { type: 'support_requests' })).value.requests.length, 0);
  assert.equal((await f.read('admin', { type: 'support_requests' })).value.requests[0].reason, command.reason);
  assert.equal((await f.photos.read('admin', ids[0])).ok, true);
  await f.ok('admin', { type: 'publish_policy', expectedVersion: f.h.config.version, policy: policy({ version: `reduced:${role}`, effectiveAt: 100, supportRequestPhotoLimit: 1 }) });
  const lookup = f.ports.photos.lookup; f.ports.photos.lookup = async () => { throw new Error('Replay must not repeat media lookup'); };
  assert.deepEqual(await f.core.execute(actor, 'create-contact-request', command), { ok: true, value: created });
  f.ports.photos.lookup = lookup;
  assert.equal((await f.command(actor, { type: 'message', id: 'fake-message', chatId: command.id, original: 'No chat yet', photoIds: [], sender: 'user' })).ok, false);
  assert.equal((await f.command(actor, { type: 'support', id: 'fake-chat', userId: role, userRole: role, basis: 'contact', basisId: command.id })).error.code, 'Unauthorized');
  await f.ok('admin', { type: 'support', id: 'contact-support', userId: role, userRole: role, basis: 'contact', basisId: command.id });
  assert.equal((await f.read(actor, { type: 'dialogs' })).value.dialogs[0].id, 'contact-support');
  await f.ok(actor, { type: 'message', id: 'contact-message', chatId: 'contact-support', original: 'Original contact message', photoIds: [], sender: 'user' });
  await f.ok(actor, { type: 'close_support', chatId: 'contact-support' });
  assert.equal((await f.read(actor, { type: 'chat_history', chatId: 'contact-support' })).value.messages.length, 1);
  assert.equal((await f.command(actor, { type: 'message', id: 'closed-message', chatId: 'contact-support', original: 'No', photoIds: [], sender: 'user' })).error.code, 'ChatClosed');
  const saved = await f.repository.read(); f.db.close();
  const reopened = await f.open(); assert.ok(sameFact(await reopened.repository.read(), saved));
  assert.equal((await reopened.read(actor, { type: 'support_requests' })).value.requests[0].chatId, 'contact-support');
  assert.deepEqual(saved.ledger, before.ledger); assert.deepEqual(saved.debt, before.debt);
  assert.deepEqual(reopened.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('F5 API/TR-07 support HTTP commands and nested projections use the common contract; saved reason translation never exports media or accepts caller text', async t => {
  const f = await fixture(t), app = { ports: f.ports, core: f.core, photos: f.photos }, calls = [];
  const send = (actor, path, value) => handleHttp({ method: 'POST', path, headers: { authorization: `Bearer ${actor}`, 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(value)) }, app);
  const envelope = { operationId: 'http-contact', command: { type: 'request_support', id: 'http-request', reason: 'SYNTHETIC SAVED REASON', photoIds: [], attachmentSetId: null } };
  const created = await send('client:client', '/api/v1/commands', envelope);
  assert.deepEqual(created.body, { ok: true, value: { kind: 'support_request', id: 'http-request' } });
  const listed = await send('admin', '/api/v1/queries', { query: { type: 'support_requests' } });
  assert.equal(listed.status, 200); assert.ok(isApiQueryValue(listed.body.value)); assert.equal(listed.body.value.requests[0].chatId, null);
  assert.deepEqual((await send('client:client', '/api/v1/commands', envelope)).body, created.body);
  f.ports.translation.translate = async (...args) => { calls.push(args); return { ok: true, value: 'SAFE TRANSLATION' }; };
  const path = '/api/v1/translations/support-request', input = { requestId: 'http-request', target: 'ru' };
  assert.equal((await send('master:master', path, input)).body.error.code, 'Forbidden'); assert.equal(calls.length, 0);
  assert.equal((await send('admin', path, { ...input, original: 'INJECTED TEXT' })).status, 400); assert.equal(calls.length, 0);
  assert.deepEqual((await send('admin', path, input)).body, { ok: true, value: { original: envelope.command.reason, translated: 'SAFE TRANSLATION', locale: 'ru', originalLanguage:'en' } });
  assert.deepEqual(calls, [[envelope.command.reason, 'en', 'ru']]);
  let revoked = false; const authenticate = f.ports.auth.authenticate;
  f.ports.auth.authenticate = actor => revoked && actor === 'admin' ? Promise.resolve({ ok: false, error: { code: 'Unauthorized', detail: 'revoked' } }) : authenticate(actor);
  f.ports.translation.translate = async () => { revoked = true; return { ok: true, value: 'MUST NOT LEAK' }; };
  const denied = await send('admin', path, input); assert.equal(denied.body.error.code, 'Unauthorized'); assert.ok(!JSON.stringify(denied.body).includes('MUST NOT LEAK'));
});

test('F5 CHAT-17/18 current Policy limit, duplicate/foreign photos and cancellation reject without creating a request or chat', async t => {
  const f = await fixture(t), setId = 'attachments';
  await f.ok('client:client', { type: 'prepare_support_attachments', id: setId });
  for (const id of ['photo-a', 'photo-b']) assert.equal((await f.photos.store('client:client', `upload:${id}`, id, { kind: 'support_draft', id: setId }, 'image/png', new Uint8Array([1]))).ok, true);
  const input = { type: 'request_support', id: 'contact', reason: 'Reason', photoIds: ['photo-a', 'photo-b'], attachmentSetId: setId };
  assert.equal((await f.command('client:client', { ...input, reason: '  ' })).ok, false);
  assert.equal((await f.command('client:client', { ...input, photoIds: ['photo-a', 'photo-a'] })).error.code, 'InvalidPhoto');
  assert.equal((await f.command('master:master', input)).error.code, 'Unauthorized');
  await f.ok('admin', { type: 'publish_policy', expectedVersion: f.h.config.version, policy: policy({ version: 'one-photo-policy', effectiveAt: 100, supportRequestPhotoLimit: 1 }) });
  const rejected = await f.command('client:client', input); assert.equal(rejected.error.code, 'InvalidPhoto');
  let state = await f.repository.read(); assert.equal(Object.keys(state.supportRequests ?? {}).length, 0); assert.equal(Object.keys(state.threads).length, 0);
  await f.ok('client:client', { ...input, photoIds: ['photo-a'] });
  state = await f.repository.read(); assert.equal(state.supportRequests.contact.photoLimit, 1);
  assert.equal((await f.photos.read('admin', 'photo-b')).ok, false, 'Unselected draft uploads do not become Admin request attachments');
  await f.ok('client:client', { type: 'prepare_support_attachments', id: 'cancelled' });
  await f.ok('client:client', { type: 'cancel_support_attachments', setId: 'cancelled' });
  assert.equal((await f.photos.store('client:client', 'cancelled-upload', 'cancelled-upload', { kind: 'support_draft', id: 'cancelled' }, 'image/png', new Uint8Array([1]))).ok, false);
});

test('F5 CHAT-19 concurrent withdrawal/Admin open is serialized and an unselected request never grants another participant access', async t => {
  const f = await fixture(t);
  await f.ok('client:client', { type: 'request_support', id: 'race', reason: 'No photos needed', photoIds: [], attachmentSetId: null });
  const results = await Promise.all([
    f.command('client:client', { type: 'withdraw_support_request', requestId: 'race' }, 'withdraw-race'),
    f.command('admin', { type: 'support', id: 'race-chat', userId: 'client', userRole: 'client', basis: 'contact', basisId: 'race' }, 'open-race'),
  ]);
  assert.equal(results.filter(result => result.ok).length, 1);
  const state = await f.repository.read(), request = state.supportRequests.race;
  if (request.status === 'withdrawn') { assert.equal(state.threads['race-chat'], undefined); assert.equal(request.chatId, null); }
  else { assert.equal(request.status, 'opened'); assert.equal(state.threads['race-chat'].context.userId, 'client'); }
  assert.equal((await f.command('master:master', { type: 'withdraw_support_request', requestId: 'race' })).error.code, 'Unauthorized');
});

test('F5 PORT-08/INT-07 additive migration preserves existing accepted jobs, messages, photo metadata and base schema facts', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-support-upgrade-')), file = path.join(directory, 'state.sqlite');
  let db = new LocalDatabase(file); t.after(async () => { if (db.sqlite.isOpen) db.close(); await rm(directory, { recursive: true, force: true }); });
  const h = harness(); await h.assigned(); await h.message('client:client', 'Existing immutable original');
  await h.ok('client:client', { type: 'accept_work', jobId: 'job', accepted: true, explanation: '' }); await h.ok('master:master', { type: 'complete', jobId: 'job' });
  await h.ok('master:master', { type: 'request_repayment', id: 'legacy-repayment', amount: 10n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'legacy-support', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'legacy-repayment' });
  await h.ok('admin', { type: 'message', id: 'legacy-support-message', chatId: 'legacy-support', original: 'Existing support original', photoIds: [], sender: 'helpy' });
  await h.ok('master:master', { type: 'close_support', chatId: 'legacy-support' });
  await h.published('legacy-refusal'); await h.offer('legacy-refusal', 'master2');
  await h.ok('master2:master', { type: 'terminate_negotiation', jobId: 'legacy-refusal', masterId: 'master2', confirmed: true, reason: 'Explicit legacy refusal' });
  let repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-legacy-support', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  db.sqlite.prepare('INSERT INTO photo_metadata VALUES(?,?,?,?,?,?)').run('existing-photo', 'client', 'image/webp', 'profile', 'client', 1);
  const original = await repository.read(), count = db.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n;
  db.close(); db = new LocalDatabase(file, { openExisting: true, f5: true }); repository = new D1AtomicRepository(db);
  assert.ok(sameFact(await repository.read(), original));
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n, count + 7);
  assert.equal(db.sqlite.prepare('SELECT business_ref_kind FROM photo_metadata WHERE photo_id=?').get('existing-photo').business_ref_kind, 'profile');
  assert.equal(db.sqlite.prepare('PRAGMA user_version').get().user_version, 7);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});
