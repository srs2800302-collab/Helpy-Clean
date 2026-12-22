import { DomainCore } from '../dist/application/domain-core.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { R2PhotoStore } from '../dist/infrastructure/media/r2-photo-store.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { harness } from './f2-harness.mjs';
import { persistentBucket } from './f5-persistent-media.mjs';

if (process.env.NODE_ENV !== 'test') throw new Error('Test-only entrypoint');
const [mode, database, objects] = process.argv.slice(2);
if (!['create', 'open'].includes(mode) || !database || !objects) throw new Error('Invalid fixture arguments');
const db = new LocalDatabase(database, { openExisting: mode === 'open' });
try {
  const repository = new D1AtomicRepository(db), h = harness();
  if (mode === 'create') {
    const seeded = await repository.transact('seed', 'fixture', 'seed', 'return', state => {
      Object.assign(state, h.repository.state); return { ok: true, value: null };
    });
    if (!seeded.ok) throw new Error('Seed failed');
  }
  const core = new DomainCore({ ...h.ports, repository });
  const result = await core.execute('client:client', 'durable-locale', { type: 'locale', locale: 'ru' });
  if (!result.ok) throw new Error(result.error.code);
  const store = new R2PhotoStore(await persistentBucket(objects));
  const bytes = new Uint8Array([82, 73, 70, 70, 4, 0, 0, 0, 87, 69, 66, 80]);
  if (mode === 'create' && !(await store.create('persisted-photo', bytes, 'immutable-source')).ok) throw new Error('Object create failed');
  const restored = await store.read('persisted-photo');
  if (!restored || Buffer.compare(restored, bytes)) throw new Error('Object restart mismatch');
  const state = await repository.read();
  process.stdout.write(JSON.stringify({ locale: state.users.client.locale, revision: db.sqlite.prepare('SELECT revision FROM repository_meta').get().revision,
    events: state.events.length, bytes: Buffer.from(restored).toString('hex'), foreignKeys: db.sqlite.prepare('PRAGMA foreign_key_check').all() }));
} finally { db.close(); }
