import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { persistentBucket } from './f5-persistent-media.mjs';
import { R2PhotoStore } from '../dist/infrastructure/media/r2-photo-store.js';

test('F5 INT-07 independent processes reopen the same versioned SQLite and R2-contract objects without seed or duplicate operations', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-persistence-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const args = [path.join(directory, 'state.sqlite'), path.join(directory, 'objects')];
  const run = mode => JSON.parse(execFileSync(process.execPath, [new URL('./f5-persistence-child.mjs', import.meta.url).pathname, mode, ...args], {
    encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' },
  }));
  const first = run('create'), second = run('open');
  assert.deepEqual(second, first);
  assert.equal(second.locale, 'ru');
  assert.equal(second.revision, 2);
  assert.deepEqual(second.foreignKeys, []);
  const db = new LocalDatabase(args[0], { openExisting: true });
  assert.equal(db.sqlite.prepare('PRAGMA user_version').get().user_version, 1);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM operation_receipts WHERE operation_id='seed'").get().n, 1);
  db.close();
  assert.throws(() => new LocalDatabase(path.join(directory, 'absent.sqlite'), { openExisting: true }), /Existing database required/);
});

test('F5 INT-08 persistent object conditional writes are atomic across adapters and verify the saved signature after restart', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-objects-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const stores = await Promise.all(Array.from({ length: 8 }, async () => new R2PhotoStore(await persistentBucket(directory))));
  const results = await Promise.all(stores.map((store, index) => store.create('same/id', new Uint8Array([index]), `source-${index}`)));
  assert.equal(results.filter(result => result.ok).length, 1);
  assert.ok(results.filter(result => !result.ok).every(result => result.error.code === 'Conflict'));
  const winner = results.findIndex(result => result.ok);
  const reopened = new R2PhotoStore(await persistentBucket(directory));
  assert.deepEqual(await reopened.read('same/id'), new Uint8Array([winner]));
  assert.equal((await reopened.create('same/id', new Uint8Array([winner]), `source-${winner}`)).ok, true);
  assert.equal(await reopened.head('other'), false);
});
