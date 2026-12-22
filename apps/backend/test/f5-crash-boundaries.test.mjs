import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { BrowserApi } from '../../admin/src/infrastructure/browser-api.ts';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { startStand } from './f5-stand.mjs';
import { syntheticPng } from './f5-image-fixture.mjs';
import { persistentBucket } from './f5-persistent-media.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1PhotoMetadataStore } from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';

const digest = value => createHash('sha256').update(value).digest('hex');
const money = state => pack([state.ledger, state.debt, state.payouts, state.repayments, state.obligations]);
async function setup(t, name) {
  const shared = process.env.HELPY_F5_SHARED_STORAGE;
  const directory = shared ? path.resolve(shared) : await mkdtemp(path.join(tmpdir(), 'helpy-f5-crash-'));
  let stand = await startStand(directory);
  const token = (await stand.control('session', { fixture: 'client' })).token;
  const client = new BrowserApi((url, options) => fetch(stand.origin + url, options), 60000);
  client.open(token);
  const inspect = async operationId => {
    const db = new LocalDatabase(path.join(directory, 'state.sqlite'), { openExisting: true, f5: true });
    try {
      assert.equal(db.sqlite.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
      assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
      const state = await new D1AtomicRepository(db).read();
      return { state, receipts: db.sqlite.prepare('SELECT * FROM operation_receipts WHERE operation_id=? ORDER BY chunk_index').all(operationId),
        meta: db.sqlite.prepare('SELECT * FROM repository_meta').get() };
    } finally { db.close(); }
  };
  const save = async (label, value) => {
    if (!process.env.HELPY_F5_CRASH_EVIDENCE) return;
    const output = path.join(process.env.HELPY_F5_CRASH_EVIDENCE, name);
    await mkdir(output, { recursive: true });
    await writeFile(path.join(output, label + '.json'), pack(value) + '\n');
  };
  t.after(async () => { await stand.stop('SIGKILL'); if (!shared) await rm(directory, { recursive: true, force: true }); });
  if (shared) {
    const { state } = await inspect('shared-link-check');
    assert.equal(state.jobs['r3-ui-cash'].state, 'completed');
    assert.equal(state.jobs['r3-ui-card'].state, 'completed');
    assert.equal(state.jobs['r3-ui-resolution'].state, 'cancelled');
    assert.equal(state.cases['case:r3-ui-resolution-cancellation'].status, 'decided');
  }
  return { directory, client, token, inspect, save, get stand() { return stand; },
    async restart(barrier = null) {
      const port = stand.port, pid = stand.child.pid;
      await stand.stop('SIGKILL');
      stand = await startStand(directory, { port, barrier });
      assert.notEqual(stand.child.pid, pid);
    },
    async crash(pending, phase, id) {
      const deadline = Date.now() + 30000;
      let marker;
      while (Date.now() < deadline) {
        try { marker = JSON.parse(await readFile(path.join(directory, 'process-barrier.json'), 'utf8')); break; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        await delay(20);
      }
      assert.ok(marker, 'The physical checkpoint was not reached');
      assert.equal(marker.phase, phase); assert.equal(marker.id, id); assert.equal(marker.pid, stand.child.pid);
      assert.equal(marker.transactionOpen, phase === 'before-commit');
      await save('checkpoint', marker);
      await stand.stop('SIGKILL');
      assert.equal(stand.child.signalCode, 'SIGKILL');
      const result = await pending;
      assert.equal(result.ok, false, 'A stopped process must never acknowledge success');
      assert.equal(result.outcomeUnknown, true);
      await rm(path.join(directory, 'process-barrier.json'));
      return marker;
    } };
}
const uncertain = promise => promise.then(() => ({ ok: true }), error => ({ ok: false, outcomeUnknown: error.outcomeUnknown, code: error.code }));

for (const phase of ['before-commit', 'after-commit']) {
  test(`F5 INT-06/07 ${phase}: SIGKILL inside D1 batch, same files/new process, original HTTP operationId`, { timeout: 120000 }, async t => {
    const f = await setup(t, phase), operationId = 'crash-' + phase;
    const before = await f.inspect(operationId), original = before.state.users.client.locale, target = original === 'ru' ? 'th' : 'ru';
    const envelope = { operationId, command: { type: 'locale', locale: target } };
    await f.save('before', before);
    await f.restart({ phase, id: operationId });
    const marker = await f.crash(uncertain(f.client.command(envelope)), phase, operationId);
    await f.restart();
    const recovered = await f.inspect(operationId), committed = phase === 'after-commit';
    assert.equal(recovered.state.users.client.locale, committed ? target : original);
    assert.equal(recovered.receipts.length, committed ? 1 : 0);
    assert.equal(recovered.state.events.filter(event => event.operationId === operationId).length, committed ? 1 : 0);
    assert.equal(recovered.meta.revision, before.meta.revision + (committed ? 1 : 0));
    assert.equal(recovered.meta.commit_token, null);
    if (!committed) assert.deepEqual(recovered.state, before.state);
    assert.equal(money(recovered.state), money(before.state));
    await f.save('recovered', recovered);
    await f.client.command(envelope);
    const once = await f.inspect(operationId);
    await f.client.command(envelope);
    const twice = await f.inspect(operationId);
    assert.deepEqual(twice, once); assert.equal(twice.receipts.length, 1);
    assert.equal(twice.state.events.filter(event => event.operationId === operationId).length, 1);
    assert.equal(twice.state.users.client.locale, target); assert.equal(money(twice.state), money(before.state));
    await assert.rejects(f.client.command({ ...envelope, command: { type: 'locale', locale: original } }), error => error.code === 'Conflict');
    await f.save('replayed', twice);
    console.log(JSON.stringify({ phase, operationId, stoppedPid: marker.pid, reopenedPid: f.stand.child.pid, committed, receipts: twice.receipts.length, events: 1, integrity: 'ok', foreignKeys: 'PASS', financialFactsUnchanged: true }));
  });
}

for (const outcome of ['retry-present', 'retry-absent', 'cleanup']) {
  test(`F5 INT-08/09 object-created SIGKILL before metadata: ${outcome}, same signature and safe recovery`, { timeout: 180000 }, async t => {
    const f = await setup(t, outcome), id = 'crash-photo-' + outcome, operationId = id + '-upload', setId = id + '-set';
    const command = (id, command) => f.client.command({ operationId: id, command });
    await command(setId, { type: 'prepare_support_attachments', id: setId });
    const before = await f.inspect(operationId);
    await f.save('before', before);
    await f.restart({ phase: 'object-created', id });
    const upload = () => f.client.uploadPhoto(id, operationId, { kind: 'support_draft', id: setId }, 'image/png', syntheticPng);
    const marker = await f.crash(uncertain(upload()), 'object-created', id);
    await f.restart();
    const db = new LocalDatabase(path.join(f.directory, 'state.sqlite'), { openExisting: true, f5: true });
    const metadata = new D1PhotoMetadataStore(new D1AtomicRepository(db));
    let lifecycle;
    try { assert.equal(await metadata.find(id), null); lifecycle = await metadata.lifecycle(id); assert.equal(lifecycle.state, 'uploading'); }
    finally { db.close(); }
    const key = 'photos/' + encodeURIComponent(id), bucket = await persistentBucket(path.join(f.directory, 'objects'));
    const object = await bucket.get(key); assert.ok(object);
    const bytesHash = digest(Buffer.from(await object.arrayBuffer()));
    assert.equal(object.customMetadata.sourceSignature, lifecycle.signatureDigest);
    assert.equal((await f.inspect(operationId)).receipts.length, 0);
    await assert.rejects(f.client.photo(id), error => error.code === 'NotFound');
    const stranger = (await f.stand.control('session', { fixture: 'stranger' })).token;
    const response = await fetch(f.stand.origin + '/api/v1/photos/' + id, { headers: { authorization: 'Bearer ' + stranger } });
    assert.notEqual(response.status, 200);
    if (outcome === 'retry-absent') { await bucket.delete(key); assert.equal(await bucket.head(key), null); }
    if (outcome === 'cleanup') {
      await command(setId + '-cancel', { type: 'cancel_support_attachments', setId });
      await f.stand.control('retention', { action: 'grant', photoId: id, basis: 'abandoned_upload' });
      for (let index = 0; index < 64; index++) {
        await f.stand.control('background', {});
        if ((await bucket.head(key))?.customMetadata.deletionScope) break;
      }
      assert.ok((await bucket.head(key))?.customMetadata.deletionScope);
      assert.equal((await (await bucket.get(key)).arrayBuffer()).byteLength, 0);
      await assert.rejects(upload(), error => ['Unauthorized', 'InvalidPhoto'].includes(error.code));
    } else {
      assert.equal((await upload()).id, id);
      assert.equal(digest(await f.client.photo(id)), bytesHash);
      await upload();
      assert.equal((await f.inspect(operationId)).receipts.length, 1);
      const confirmed = await fetch(f.stand.origin + '/api/v1/photos/' + id, { headers: { authorization: 'Bearer ' + f.token } });
      assert.equal(confirmed.status, 200); assert.equal(confirmed.headers.get('cache-control'), 'private, no-store');
      await assert.rejects(f.client.uploadPhoto(id, operationId, { kind: 'support_draft', id: setId }, 'image/jpeg', syntheticPng), error => error.code === 'Conflict');
    }
    const after = await f.inspect(operationId); assert.equal(money(after.state), money(before.state));
    await f.save('after', { ...after, lifecycle, bytesHash });
    console.log(JSON.stringify({ phase: 'object-created', outcome, id, operationId, setId, stoppedPid: marker.pid, reopenedPid: f.stand.child.pid, bytesHash, unconfirmedRead: 'DENIED', integrity: 'ok', foreignKeys: 'PASS', financialFactsUnchanged: true }));
  });
}
