import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { translationWork } from '../dist/infrastructure/translation/translation-work.js';
import { unpack } from '../dist/infrastructure/d1/d1-codec.js';

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-translations-')), file = path.join(directory, 'state.sqlite'), h = harness(), databases = [];
  await h.published(); await h.offer(); const sent = await h.message('client:client', 'SYNTHETIC SAVED ORIGINAL');
  const open = async (version = 'controlled-v1', existing = true, overrides = {}) => {
    const db = new LocalDatabase(file, { openExisting: existing, f5: true }); databases.push(db);
    const repository = new D1AtomicRepository(db), ports = { ...h.ports, repository, translationWork: translationWork(version), ...overrides };
    return { db, repository, ports, core: new DomainCore(ports) };
  };
  const first = await open('controlled-v1', false);
  assert.equal((await first.repository.transact('seed-translations', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  t.after(async () => { for (const db of databases) if (db.sqlite.isOpen) db.close(); await rm(directory, { recursive: true, force: true }); });
  return { ...first, h, open, messageId: sent.outcome.message.id };
}

test('F5 TR-01/02 persisted authorized translation survives reopen/outage; locale/provider version separate results and receipts contain no original/translated copies', async t => {
  const f = await fixture(t), before = await f.repository.read();
  const first = await f.core.translateMessage('master:master', f.messageId, 'ru'); assert.equal(first.ok, true);
  assert.equal(f.h.translationCalls, 1);
  const row = Object.values((await f.repository.read()).savedTranslations)[0]; assert.equal(row.status, 'ready'); assert.equal(row.target, 'ru'); assert.equal(row.errorCode, null);
  const receipts = f.db.sqlite.prepare("SELECT * FROM operation_receipts WHERE operation_id LIKE 'translation:%' ORDER BY operation_id,chunk_index").all();
  assert.equal(receipts.length, 2);
  for (const receipt of receipts) { const result = unpack(receipt.payload_chunk); assert.ok(['claimed', true].includes(result.value)); assert.ok(!receipt.payload_chunk.includes('SYNTHETIC')); }
  f.db.close(); f.h.setTranslatorFailure(true); const restarted = await f.open();
  assert.deepEqual(await restarted.core.translateMessage('master:master', f.messageId, 'ru'), first); assert.equal(f.h.translationCalls, 1);
  assert.equal((await restarted.core.translateMessage('stranger:client', f.messageId, 'ru')).ok, false); assert.equal(f.h.translationCalls, 1);
  assert.equal((await restarted.core.translateMessage('master:master', f.messageId, 'en')).value.translated, 'SYNTHETIC SAVED ORIGINAL'); assert.equal(f.h.translationCalls, 1);
  f.h.setTranslatorFailure(false); const next = await f.open('controlled-v2');
  assert.equal((await next.core.translateMessage('master:master', f.messageId, 'ru')).ok, true);
  assert.equal((await next.core.translateMessage('master:master', f.messageId, 'th')).ok, true); assert.equal(f.h.translationCalls, 3);
  const after = await next.repository.read(); assert.equal(Object.keys(after.savedTranslations).length, 3);
  for (const key of ['jobs','messages','threads','events','ledger','debt']) assert.deepEqual(after[key], before[key]);
  assert.deepEqual(next.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('F5 TR-02 two independent D1 callers cannot export the same pending translation twice', async t => {
  const f = await fixture(t); let finish, started; const began = new Promise(resolve => { started = resolve; }); let calls = 0;
  const translation = { ...f.h.ports.translation, async translate() { calls++; started(); return new Promise(resolve => { finish = resolve; }); } };
  const one = new DomainCore({ ...f.ports, translation }), two = await f.open('controlled-v1', true, { translation });
  const pending = one.translateMessage('master:master', f.messageId, 'ru'); await began;
  const revision = f.db.sqlite.prepare('SELECT revision FROM repository_meta').get().revision;
  const other = await two.core.translateMessage('master:master', f.messageId, 'ru'); assert.equal(other.error.code, 'TranslationPending'); assert.equal(calls, 1);
  assert.equal(f.db.sqlite.prepare('SELECT revision FROM repository_meta').get().revision, revision, 'Polling an existing live claim does not mint another receipt or state revision');
  finish({ ok: true, value: 'SHARED VERIFIED RESULT' }); assert.equal((await pending).ok, true);
  assert.equal((await two.core.translateMessage('master:master', f.messageId, 'ru')).value.translated, 'SHARED VERIFIED RESULT'); assert.equal(calls, 1);
});

test('F5 TR-03 failed translations retain only a safe code and allow explicit retry without changing the saved original', async t => {
  const f = await fixture(t); f.h.setTranslatorFailure(true);
  assert.equal((await f.core.translateMessage('master:master', f.messageId, 'ru')).error.code, 'TranslationUnavailable');
  const failed = Object.values((await f.repository.read()).savedTranslations)[0]; assert.equal(failed.status, 'failed'); assert.equal(failed.translated, null); assert.equal(failed.errorCode, 'TranslationUnavailable');
  f.h.setTranslatorFailure(false); assert.equal((await f.core.translateMessage('master:master', f.messageId, 'ru')).ok, true); assert.equal(f.h.translationCalls, 2);
});

test('F5 TR-06 permission revoked during provider I/O prevents both saving and returning private translated content', async t => {
  const f = await fixture(t); let revoked = false;
  const auth = { ...f.ports.auth, authenticate: session => revoked ? Promise.resolve({ ok: false, error: { code: 'Unauthorized', detail: 'revoked' } }) : f.ports.auth.authenticate(session) };
  const translation = { ...f.ports.translation, async translate() { revoked = true; return { ok: true, value: 'MUST NOT BE SAVED' }; } };
  const core = new DomainCore({ ...f.ports, auth, translation });
  assert.equal((await core.translateMessage('master:master', f.messageId, 'ru')).error.code, 'Unauthorized');
  assert.ok(Object.values((await f.repository.read()).savedTranslations).every(value => value.translated === null));
  assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM saved_translations WHERE translated IS NOT NULL").get().n, 0);
});

test('F5 TR-07 the same protected cache persists support reasons without a fake message or attachment export', async t => {
  const f = await fixture(t);
  assert.equal((await f.core.execute('client:client', 'contact-reason', { type: 'request_support', id: 'contact', reason: 'SYNTHETIC CONTACT REASON', photoIds: [], attachmentSetId: null })).ok, true);
  const before = await f.repository.read(), translated = await f.core.translateSupportRequest('admin', 'contact', 'th'); assert.equal(translated.ok, true);
  const fresh = await f.open(); assert.deepEqual(await fresh.core.translateSupportRequest('admin', 'contact', 'th'), translated); assert.equal(f.h.translationCalls, 1);
  assert.equal((await fresh.core.translateSupportRequest('client:client', 'contact', 'th')).error.code, 'Unauthorized');
  assert.deepEqual((await fresh.repository.read()).threads, before.threads); assert.deepEqual((await fresh.repository.read()).messages, before.messages);
});

test('F5 TR-02/03 restart may reclaim an expired bounded-provider claim, but its old completion cannot overwrite a new result', async t => {
  const f = await fixture(t); let finish, started; const began = new Promise(resolve => { started = resolve; });
  const old = new DomainCore({ ...f.ports, translation: { ...f.ports.translation, async translate() { started(); return new Promise(resolve => { finish = resolve; }); } } });
  const pending = old.translateMessage('master:master', f.messageId, 'ru'); await began;
  f.h.clock.value += f.ports.translationWork.pendingSeconds;
  const restarted = await f.open(), replacement = await restarted.core.translateMessage('master:master', f.messageId, 'ru'); assert.equal(replacement.ok, true);
  finish({ ok: true, value: 'STALE OLD COMPLETION' }); assert.equal((await pending).ok, false);
  assert.deepEqual(await restarted.core.translateMessage('master:master', f.messageId, 'ru'), replacement);
  assert.ok(!JSON.stringify((await restarted.repository.read()).savedTranslations).includes('STALE OLD COMPLETION'));
});

test('F5 TR-06 source removal during I/O cascades the derived row and prevents late result persistence or disclosure', async t => {
  const f = await fixture(t); let finish, started; const began = new Promise(resolve => { started = resolve; });
  const core = new DomainCore({ ...f.ports, translation: { ...f.ports.translation, async translate() { started(); return new Promise(resolve => { finish = resolve; }); } } });
  const pending = core.translateMessage('master:master', f.messageId, 'ru'); await began;
  assert.equal(f.db.sqlite.prepare('SELECT COUNT(*) AS n FROM saved_translations').get().n, 1);
  f.db.sqlite.prepare('DELETE FROM chat_messages WHERE message_id=?').run(f.messageId);
  assert.equal(f.db.sqlite.prepare('SELECT COUNT(*) AS n FROM saved_translations').get().n, 0);
  finish({ ok: true, value: 'DELETED SOURCE MUST NOT RETURN' }); assert.equal((await pending).ok, false);
  assert.equal(f.db.sqlite.prepare('SELECT COUNT(*) AS n FROM saved_translations').get().n, 0);
});

test('F5 TR/PORT lost claim acknowledgement reconciles before provider I/O; physical NULL checks cannot admit an unlinked or incomplete state', async t => {
  const f = await fixture(t); f.db.loseAck = true;
  assert.equal((await f.core.translateMessage('master:master', f.messageId, 'ru')).ok, true); assert.equal(f.h.translationCalls, 1);
  assert.throws(() => f.db.sqlite.exec('UPDATE saved_translations SET message_id=NULL'));
  assert.throws(() => f.db.sqlite.exec("UPDATE saved_translations SET status='pending',pending_until=NULL,translated=NULL,error_code=NULL"));
  assert.throws(() => f.db.sqlite.exec("UPDATE saved_translations SET status='failed',pending_until=NULL,translated=NULL,error_code=NULL"));
  assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('F5 TR-02 slow safety inspection cannot start provider I/O after its saved claim is reclaimed', async t => {
  const f = await fixture(t); let finish, started; const began = new Promise(resolve => { started = resolve; });
  const safety = { async inspect(input) { started(); return new Promise(resolve => { finish = () => resolve({ ok: true, value: { ...input, status: 'allowed', reason: null } }); }); } };
  const pending = new DomainCore({ ...f.ports, textSafety: safety }).translateMessage('master:master', f.messageId, 'ru'); await began;
  f.h.clock.value += f.ports.translationWork.pendingSeconds;
  const fresh = await f.open(), translated = await fresh.core.translateMessage('master:master', f.messageId, 'ru'); assert.equal(translated.ok, true);
  finish(); assert.equal((await pending).ok, false); assert.equal(f.h.translationCalls, 1);
  assert.deepEqual(await fresh.core.translateMessage('master:master', f.messageId, 'ru'), translated);
});

test('F5 TR-02 a provider call cannot start if the remaining claim window is shorter than its bounded request', async t => {
  const f = await fixture(t);
  const safety = { async inspect(input) { f.h.clock.value += f.ports.translationWork.pendingSeconds - f.ports.translationWork.requestSeconds; return { ok: true, value: { ...input, status: 'allowed', reason: null } }; } };
  const result = await new DomainCore({ ...f.ports, textSafety: safety }).translateMessage('master:master', f.messageId, 'ru');
  assert.equal(result.error.code, 'TranslationUnavailable'); assert.equal(f.h.translationCalls, 0);
});
