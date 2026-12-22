import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startStand } from '../apps/backend/test/f5-stand.mjs';
import { LocalDatabase } from '../apps/backend/test/f3-d1-harness.mjs';
import { scope } from '../apps/backend/test/f2-fixtures.mjs';
import { syntheticPng } from '../apps/backend/test/f5-image-fixture.mjs';
import { persistentBucket } from '../apps/backend/test/f5-persistent-media.mjs';
import { TestLegalRetention } from '../apps/backend/test/f5-legal-retention.mjs';
import { TestAdministrativeAuthority } from '../apps/backend/test/f5-administrative-authority.mjs';
import { PersistentAdministrativeState } from '../apps/backend/test/f5-persistent-admin-state.mjs';
import { PersistentFixtureSessions } from '../apps/backend/test/f5-persistent-sessions.mjs';
import { BrowserApi } from '../apps/admin/src/infrastructure/browser-api.ts';
import { D1AtomicRepository } from '../apps/backend/dist/infrastructure/d1/d1-atomic-repository.js';
import { D1LogicalTransfer, logicalHash, validateLogicalContent } from '../apps/backend/dist/infrastructure/d1/d1-logical-transfer.js';
import { D1PhotoMetadataStore } from '../apps/backend/dist/infrastructure/d1/d1-photo-metadata-store.js';
import { R2PhotoStore } from '../apps/backend/dist/infrastructure/media/r2-photo-store.js';
import { WorkerClock } from '../apps/backend/dist/infrastructure/clock/worker-clock.js';
import { LogicalTransfer, validateLogicalState } from '../apps/backend/dist/application/logical-transfer.js';
import {repaymentFormats} from '../apps/backend/dist/infrastructure/payment-formats.js';
import { MediaRetentionExecution } from '../apps/backend/dist/application/media-retention.js';
import { pack, unpack } from '../apps/backend/dist/infrastructure/d1/d1-codec.js';

// Complementary links for INT-10/11/12 on the actual UI-created resources.
// The exhaustive background/backup/purge fault matrices remain the R7 proofs.
const [uiEvidence, evidence, resumeFlag, interruptedEvidence, ...extra] = process.argv.slice(2);
if (!uiEvidence || !evidence || extra.length || (resumeFlag !== undefined && (resumeFlag !== '--resume' || !interruptedEvidence))) {
  throw new Error('Usage: node tests/f5-shared-recovery.mjs <successful-ui-evidence> <new-evidence-directory> [--resume <interrupted-evidence-directory>]');
}
const ui = JSON.parse(await readFile(path.resolve(uiEvidence, 'report.json'), 'utf8'));
assert.equal(ui.status, 'UI_CHAIN_PASSED_NOT_F5_ACCEPTANCE');
const workingDirectory = path.resolve(process.env.HELPY_F5_RECOVERY_ROOT ?? ui.workingDirectory);
const directory = path.join(workingDirectory, 'backend'), output = path.resolve(evidence), recovered = path.join(workingDirectory, 'recovered');
await mkdir(output); await mkdir(recovered);
const hash = value => createHash('sha256').update(value).digest('hex');
const configuration = { superadminId: 'super', seats: 2, sessionSeconds: 3600, admissionSeconds: 300, attemptLimit: 3, attemptWindow: 60 };
const financial = state => pack([state.jobs, state.ledger, state.debt, state.payouts, state.obligations, state.repayments]);
const report = { status: 'RUNNING', started: new Date().toISOString(), uiEvidence: path.resolve(uiEvidence), workingDirectory, ...(interruptedEvidence ? { interruptedEvidence: path.resolve(interruptedEvidence) } : {}), resources: [ui.cash.jobId, ui.card.jobId, ui.resolution.jobId], steps: [] };
let stand, sourceDb, targetDb;
async function state() {
  const db = new LocalDatabase(path.join(directory, 'state.sqlite'), { openExisting: true, f5: true });
  try { assert.equal(db.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []); return await new D1AtomicRepository(db).read(); }
  finally { db.close(); }
}
const command = (api, operationId, command) => api.command({ operationId, command });
async function api(fixture) { const value = new BrowserApi((url, options) => fetch(stand.origin + url, options), 30000); value.open((await stand.control('session', { fixture })).token); return value; }
async function until(label, condition) {
  const attempts = [];
  for (let i = 0; i < 12; i++) {
    if (await condition()) return attempts;
    const result = await stand.control('background', {});
    assert.equal(result.status, 'completed', pack(result));
    attempts.push(result);
    console.log(`${label}: background tick ${i + 1}`);
  }
  if (await condition()) return attempts;
  throw new Error(`Required common-contour transition did not converge: ${label}`);
}
const checkpoint = async name => {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(name);
};
const money = state => [state.ledger, state.debt, state.payouts, state.obligations, state.repayments];
try {
  const initial = await state();
  const uiFinal = unpack(await readFile(path.resolve(uiEvidence, 'final.state.json'), 'utf8')).state;
  for (const id of report.resources) assert.deepEqual(initial.jobs[id], uiFinal.jobs[id]);
  assert.deepEqual(money(initial), money(uiFinal));
  assert.equal(initial.cases[ui.resolution.caseId].status, 'decided');
  await writeFile(path.join(output, 'before.state.json'), pack(initial));
  const id = 'r3-common-deadline';
  if (interruptedEvidence) {
    const prior = unpack(await readFile(path.resolve(interruptedEvidence, 'before.state.json'), 'utf8'));
    assert.ok(!prior.jobs[id], 'Interrupted run must have started before this deadline job');
    assert.equal(initial.jobs[id]?.state, 'expired');
    assert.deepEqual(money(initial), money(prior));
    for (const resource of report.resources) assert.deepEqual(initial.jobs[resource], prior.jobs[resource]);
    assert.equal(initial.events.filter(event => event.subjectId === id && event.type === 'publication_closed').length, 1);
    console.log('Resume verified: committed deadline and unchanged UI financial facts');
  } else {
    assert.ok(!initial.jobs[id], 'Existing deadline job: explicit interrupted evidence required');
    stand = await startStand(directory);
    const client = await api('client'), admin = await api('superadmin');
    const catalog = (await admin.query({ type: 'admin_catalog' })).current, item = scope(catalog, 'washer', 'install_connect', id), empty = structuredClone(item);
    for (const field of Object.keys(empty.photos)) empty.photos[field] = [];
    const draft = { items: [empty], cep: '1000', publicAddress: 'Synthetic common recovery street', address: 'Synthetic common recovery private address' };
    await command(client, id + '-new', { type: 'new_job', id, draft });
    for (const photoId of Object.values(item.photos).flat()) await client.uploadPhoto(photoId, photoId + '-upload', { kind: 'job', id }, 'image/png', syntheticPng);
    await command(client, id + '-edit', { type: 'edit_draft', jobId: id, draft: { ...draft, items: [item] }, expectedDraftRevision: (await client.query({ type: 'job', jobId: id })).job.draftRevision });
    await command(client, id + '-publish', { type: 'publish_job', jobId: id });
    await stand.stop('SIGKILL'); stand = undefined;
  }
  const published = await state(), deadline = published.jobs[id].cycles[0].countdown.deadline;
  let now = deadline + 1;
  const bucket = await persistentBucket(path.join(directory, 'notifications'), 'application/json');
  const locate = async () => {
    const current = await state();
    const closedEvent = current.events.find(event => event.subjectId === id && event.type === 'publication_closed');
    const delivery = closedEvent && Object.values(current.deliveries).find(value => value.eventId === closedEvent.id && value.recipientId === 'client' && value.recipientRole === 'client' && value.channel === 'test-channel');
    const effect = delivery && await bucket.get(hash(delivery.id));
    return { current, closedEvent, delivery, effect };
  };
  if (!interruptedEvidence) {
    stand = await startStand(directory, { now });
    await stand.control('notifications', { action: 'configure', status: 'unknown', dropNextReply: true });
    await until('deadline', async () => (await state()).jobs[id].state === 'expired');
    await until('pending notification', async () => { const { delivery, effect } = await locate(); return delivery?.status === 'pending' && !!effect; });
  }
  const { current: pendingState, closedEvent, delivery, effect } = await locate();
  assert.ok(closedEvent && delivery && effect, 'Committed deadline notification and persistent provider effect required');
  assert.equal(delivery.status, 'pending'); assert.equal(delivery.attempt, 1);
  assert.equal(pendingState.jobs[id].state, 'expired');
  assert.equal(closedEvent.at, now);
  const effectKey = hash(delivery.id), bytes = Buffer.from(await effect.arrayBuffer()), payload = JSON.parse(bytes.toString('utf8'));
  assert.equal(payload.deliveryId, delivery.id);
  assert.equal(payload.outcome, 'unknown');
  assert.equal(payload.message.id, closedEvent.id); assert.deepEqual(payload.message.resource, { kind: 'job', id });
  assert.equal(payload.message.recipientId, 'client'); assert.equal(payload.message.recipientRole, 'client');
  assert.equal(effect.customMetadata.sourceSignature, hash(bytes));
  const oldPid = stand?.child.pid ?? null;
  if (stand) await stand.stop('SIGKILL');
  stand = await startStand(directory, { now });
  const restartedPid = stand.child.pid;
  if (oldPid !== null) assert.notEqual(restartedPid, oldPid);
  await until('reconcile unknown', async () => (await state()).events.some(event => event.type === 'operation:notification_reconcile' && event.subjectId === delivery.id && event.facts.attempt === 1));
  let current = await state();
  assert.equal(current.deliveries[delivery.id].attempt, 1); assert.equal(current.deliveries[delivery.id].status, 'pending');
  assert.deepEqual(Buffer.from(await (await bucket.get(effectKey)).arrayBuffer()), bytes);
  assert.equal(await bucket.get(hash(`${delivery.id}:2`)), null);
  assert.equal(current.events.filter(event => event.subjectId === id && event.type === 'publication_closed').length, 1);
  const bound = current.events.find(event => event.type === 'operation:notification_bound' && event.subjectId === delivery.id);
  const polls = current.events.filter(event => event.type === 'operation:notification_reconcile' && event.subjectId === delivery.id && event.facts.attempt === 1);
  assert.ok(bound && Number.isSafeInteger(bound.facts.retrySeconds) && bound.facts.retrySeconds > 0);
  assert.ok(polls.length > 0 && polls.length < bound.facts.maxAttempts);
  const lastPoll = polls.at(-1);
  assert.equal(lastPoll.at, now);
  await stand.control('notifications', { action: 'confirm', deliveryId: delivery.id, status: 'delivered' });
  await stand.control('background', {});
  current = await state();
  assert.equal(current.deliveries[delivery.id].status, 'pending', 'No reconciliation before durable backoff expires');
  assert.equal(current.events.filter(event => event.type === 'operation:notification_reconcile' && event.subjectId === delivery.id && event.facts.attempt === 1).length, polls.length);
  now = lastPoll.at + bound.facts.retrySeconds;
  await stand.stop('SIGKILL'); stand = await startStand(directory, { now });
  await until('confirmed notification', async () => (await state()).deliveries[delivery.id].status === 'delivered');
  current = await state();
  assert.equal(current.deliveries[delivery.id].attempt, 1);
  assert.deepEqual(Buffer.from(await (await bucket.get(effectKey)).arrayBuffer()), bytes);
  assert.equal(await bucket.get(hash(`${delivery.id}:2`)), null);
  assert.equal(current.events.filter(event => event.type === 'operation:notification_result' && event.subjectId === delivery.id).length, 1);
  const oldClientSession = (await stand.control('session', { fixture: 'client' })).token;
  const oldAdminSession = (await stand.control('session', { fixture: 'superadmin' })).token;
  const newClient = new BrowserApi((url, options) => fetch(stand.origin + url, options), 30000); newClient.open(oldClientSession);
  assert.equal((await newClient.query({ type: 'job', jobId: id })).job.state, 'expired');
  assert.deepEqual(money(current), money(initial));
  report.steps.push({ group: 'INT-10', jobId: id, deadline, controlledNow: now, eventId: closedEvent.id, deliveryId: delivery.id, effectSha256: hash(bytes), attempts: 1, providerOutcome: 'unknown', durableUnknownState: 'pending', unknownAcrossRestart: true, restartedPid, confirmedPid: stand.child.pid, backoffSeconds: bound.facts.retrySeconds, confirmed: 'delivered' });
  await checkpoint('INT-10 PASS');
  await stand.stop('SIGKILL');
  sourceDb = new LocalDatabase(path.join(directory, 'state.sqlite'), { openExisting: true, f5: true });
  const clock = new WorkerClock(); clock.now = () => now;
  const repository = new D1AtomicRepository(sourceDb), legal = new TestLegalRetention(sourceDb, clock), source = new D1LogicalTransfer(sourceDb, clock, legal), objects = new R2PhotoStore(await persistentBucket(path.join(directory, 'objects'))), metadata = new D1PhotoMetadataStore(repository, clock);
  const before = await repository.read(), work = Object.values(before.messages).find(message => message.original === 'SYNTHETIC R3 working evidence card'); assert.ok(work?.photoIds.length);
  const retained = work.photoIds[0], media = Buffer.from(await objects.read(retained)); assert.ok(media.length);
  const blocked = await new MediaRetentionExecution(repository, metadata, objects, legal, clock, async value => hash(value)).run(retained); assert.equal(blocked.ok, false); assert.equal(blocked.error.code, 'RetentionBlocked');
  assert.deepEqual(Buffer.from(await objects.read(retained)), media);
  for (const chatId of ['r3-ui-card-master2-chat', 'r3-ui-resolution-master2-chat']) {
    assert.ok(before.chatPurges[chatId]); assert.ok(Object.values(before.messages).filter(message => message.chatId === chatId).every(message => message.original === null));
  }
  const auth = new TestAdministrativeAuthority({ ...configuration, repository, clock, users: Object.keys(before.users), sessionStore: new PersistentFixtureSessions(sourceDb, 'address-stand-v1', 3600), administrativeStore: new PersistentAdministrativeState(sourceDb, 'integration-admin-v1', configuration, clock) });
  const operator = await auth.issueSession('super', 'admin');
  const transfer = new LogicalTransfer(auth, clock, logicalHash, content => { validateLogicalContent(content); validateLogicalState(content.state, clock, content.receipts,repaymentFormats); },repaymentFormats);
  const exported = await transfer.export(operator, 'r3-common-ui-checkpoint', source, objects); assert.equal(exported.ok, true, pack(exported));
  const archive = exported.value, raw = Buffer.from(pack(archive)); await writeFile(path.join(output, 'common.logical'), raw, { mode: 0o600, flag: 'wx', flush: true }); assert.deepEqual(unpack((await readFile(path.join(output, 'common.logical'))).toString('utf8')), archive);
  targetDb = new LocalDatabase(path.join(recovered, 'state.sqlite'), { f5: true });
  const targetRepository = new D1AtomicRepository(targetDb), target = new D1LogicalTransfer(targetDb, clock, new TestLegalRetention(targetDb, clock)), targetObjects = new R2PhotoStore(await persistentBucket(path.join(recovered, 'objects')));
  const restored = await transfer.restore(operator, archive, target, targetObjects, source); assert.equal(restored.ok, true, pack(restored));
  const retired = sourceDb.sqlite.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:retired'").get();
  assert.ok(retired); const retiredFact = unpack(retired.value_payload); assert.equal(retiredFact.phase, 'retired'); assert.equal(retiredFact.snapshotId, archive.id);
  await assert.rejects(repository.read());
  assert.equal(targetDb.sqlite.prepare("SELECT count(*) AS n FROM infrastructure_settings WHERE setting_key LIKE 'fixture-admin:%' OR setting_key LIKE 'fixture-session:%'").get().n, 0);
  const after = await targetRepository.read(); assert.equal(financial(after), financial(before)); assert.deepEqual(after.messages, before.messages); assert.deepEqual(after.chatPurges, before.chatPurges);
  for (const photo of archive.content.photos) { const actual = await targetObjects.read(photo.photo.id); assert.equal(actual === null ? null : Buffer.from(actual).toString('hex'), photo.bytesHex); }
  assert.equal(targetDb.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.deepEqual(targetDb.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  await writeFile(path.join(output, 'restored.state.json'), pack(after));
  report.steps.push({ group: 'INT-11/12', archiveId: archive.id, archiveSha256: hash(raw), receipts: archive.content.receipts.length, photos: archive.content.photos.length, restoredJobs: report.resources, purges: ['r3-ui-card-master2-chat', 'r3-ui-resolution-master2-chat'], retainedPhoto: retained, retainedPhotoSha256: hash(media), retention: 'RetentionBlocked', sourceRetired: true, integrity: 'ok', foreignKeys: 'PASS', note: 'Common-resource linkage only; the R7 measured recovery window and exhaustive corruption/safety tests are retained, not repeated.' });
  await checkpoint('INT-11/12 restored state PASS');
  sourceDb.close(); sourceDb = null; targetDb.close(); targetDb = null;
  await assert.rejects(startStand(recovered, { now }), /Exact active restored test snapshot required/);
  stand = await startStand(recovered, { now, restoreSnapshotId: archive.id });
  for (const token of [oldClientSession, oldAdminSession, operator]) {
    const response = await fetch(stand.origin + '/api/v1/queries', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ query: { type: 'session' } }), signal: AbortSignal.timeout(30000) });
    assert.equal(response.status, 401, 'Old credentials must not be re-admitted');
  }
  const continued = await api('client'), freshAdmin = await api('superadmin');
  assert.equal((await freshAdmin.query({ type: 'session' })).role, 'admin');
  for (const jobId of report.resources) assert.equal((await continued.query({ type: 'job', jobId })).job.state, before.jobs[jobId].state);
  assert.equal(hash(await continued.photo(retained)), hash(media));
  await command(continued, 'r3-restored-continuation', { type: 'locale', locale: 'en' });
  const finalDb = new LocalDatabase(path.join(recovered, 'state.sqlite'), { openExisting: true, f5: true });
  try { const final = await new D1AtomicRepository(finalDb).read(); assert.equal(financial(final), financial(before)); assert.equal(final.events.filter(event => event.operationId === 'r3-restored-continuation').length, 1); assert.equal(finalDb.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok'); assert.deepEqual(finalDb.sqlite.prepare('PRAGMA foreign_key_check').all(), []); await writeFile(path.join(output, 'continued.state.json'), pack(final)); }
  finally { finalDb.close(); }
  report.freshAuthority = { oldCredentialsRejected: 3, adminReissued: true, clientReissued: true, explicitSnapshotAdmission: true };
  report.recoveredDirectory = recovered; report.status = 'COMMON_RECOVERY_LINKS_PASSED_NOT_F5_ACCEPTANCE';
} catch (error) { report.status = 'FAIL'; report.failure = error.stack; process.exitCode = 1; }
finally { await stand?.stop('SIGKILL'); if (sourceDb) sourceDb.close(); if (targetDb) targetDb.close(); report.finished = new Date().toISOString(); report.exitCode = process.exitCode ?? 0; await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n'); console.log(report.status + ': ' + output); }
