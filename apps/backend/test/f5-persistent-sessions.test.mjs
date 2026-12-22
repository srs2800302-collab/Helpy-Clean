import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { TestAdministrativeAuthority } from './f5-administrative-authority.mjs';
import { PersistentFixtureSessions } from './f5-persistent-sessions.mjs';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const options = h => ({ repository: h.repository, clock: h.clock, users: Object.keys(h.repository.state.users),
  superadminId: 'super', sessionSeconds: 3600, admissionSeconds: 300, attemptLimit: 3, attemptWindow: 60 });

test('F5 R60 ENV-01 manual Client/Master sessions have explicit null expiry, survive reopen and remain revocable',async t=>{
  const db=new LocalDatabase();t.after(()=>db.close());const h=harness();
  const build=()=>new TestAdministrativeAuthority({...options(h),sessionSeconds:null,sessionStore:new PersistentFixtureSessions(db,'manual-stand',null)});
  const first=build(),tokens=[await first.issueSession('client','client'),await first.issueSession('master','master')];
  const stored=new PersistentFixtureSessions(db,'manual-stand',null);
  for(const token of tokens){assert.equal((await stored.read(hash(token))).expiresAt,null);assert.equal(JSON.stringify(db.sqlite.prepare('SELECT * FROM infrastructure_settings').all()).includes(token),false);}
  h.clock.value+=86400*400;
  const next=build();for(const token of tokens)assert.equal((await next.authenticate(token)).ok,true);
  await next.revokeSession(tokens[0]);assert.equal((await first.authenticate(tokens[0])).ok,false);assert.equal((await first.authenticate(tokens[1])).ok,true);
  const standard=new TestAdministrativeAuthority({...options(h),sessionStore:new PersistentFixtureSessions(db,'manual-stand',3600)});
  assert.equal((await standard.authenticate(tokens[1])).ok,false);
});

test('F5 API-05/INT-07 Client/Master session hashes survive database reopen; independent authorities observe revocation without a memory fallback', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-identity-'));
  const file = path.join(directory, 'state.sqlite'), databases = [];
  t.after(async () => { for (const db of databases) if (db.sqlite.isOpen) db.close(); await rm(directory, { recursive: true, force: true }); });
  const h = harness();
  let db = new LocalDatabase(file); databases.push(db);
  let authority = new TestAdministrativeAuthority({ ...options(h), sessionStore: new PersistentFixtureSessions(db, 'test-stand', 3600) });
  const client = await authority.issueSession('client', 'client'), master = await authority.issueSession('master', 'master');
  const admin = await authority.issueSession('super', 'admin');
  const stored = JSON.stringify(db.sqlite.prepare('SELECT * FROM infrastructure_settings').all());
  for (const token of [client, master, admin]) assert.equal(stored.includes(token), false);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS count FROM infrastructure_settings WHERE setting_key LIKE 'fixture-session:test-stand:%'").get().count, 2);
  assert.equal((await authority.authenticate(client)).value.role, 'client');
  db.close();
  db = new LocalDatabase(file, { openExisting: true }); databases.push(db);
  const store = new PersistentFixtureSessions(db, 'test-stand', 3600);
  authority = new TestAdministrativeAuthority({ ...options(h), sessionStore: store });
  assert.deepEqual((await authority.authenticate(client)).value, { userId: 'client', role: 'client', permissions: [] });
  assert.deepEqual((await authority.authenticate(master)).value, { userId: 'master', role: 'master', permissions: [] });
  assert.equal((await authority.authenticate(admin)).error.code, 'Unauthorized', 'Administrative sessions are not restored by this fixture store');
  const otherDb = new LocalDatabase(file, { openExisting: true }); databases.push(otherDb);
  const other = new TestAdministrativeAuthority({ ...options(h), sessionStore: new PersistentFixtureSessions(otherDb, 'test-stand', 3600) });
  assert.equal(await other.revokeSession(client), true);
  assert.equal((await authority.authenticate(client)).error.code, 'Unauthorized');
  assert.equal((await authority.authenticate(master)).ok, true);
  assert.equal(await authority.revokeSession(client), true);
  assert.equal((await store.read(hash(client))).active, false);
  await assert.rejects(store.create(hash(client), { userId: 'client', role: 'client', issuedAt: 100, expiresAt: 3700 }));
  assert.equal((await authority.authenticate(client)).ok, false, 'A collision cannot overwrite a revoked grant');
  otherDb.close(); db.close();
  db = new LocalDatabase(file, { openExisting: true }); databases.push(db);
  const restarted = new TestAdministrativeAuthority({ ...options(h), sessionStore: new PersistentFixtureSessions(db, 'test-stand', 3600) });
  assert.equal((await restarted.authenticate(client)).error.code, 'Unauthorized');
  assert.equal((await restarted.authenticate(master)).ok, true);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('F5 API-05/09 limited fixture sessions expire, reject corrupt/foreign configuration and fail closed when their store is unavailable', async t => {
  const db = new LocalDatabase(); t.after(() => db.close());
  const h = harness(), store = new PersistentFixtureSessions(db, 'test-stand', 3600);
  const authority = new TestAdministrativeAuthority({ ...options(h), sessionStore: store });
  const token = await authority.issueSession('client', 'client');
  h.clock.value = 99; assert.equal((await authority.authenticate(token)).error.code, 'Unauthorized');
  h.clock.value = 3699; assert.equal((await authority.authenticate(token)).ok, true);
  h.clock.value = 3700; assert.equal((await authority.authenticate(token)).error.code, 'Unauthorized');
  const otherNamespace = new TestAdministrativeAuthority({ ...options(h), sessionStore: new PersistentFixtureSessions(db, 'other-stand', 3600) });
  assert.equal((await otherNamespace.authenticate(token)).error.code, 'Unauthorized');
  const otherLifetime = new TestAdministrativeAuthority({ ...options(h), sessionStore: new PersistentFixtureSessions(db, 'test-stand', 1800) });
  assert.equal((await otherLifetime.authenticate(token)).error.code, 'InfrastructureUnavailable');
  const row = await store.read(hash(token));
  for (const corrupted of [{ ...row, role: 'admin' }, { ...row, permissions: ['provider'] }, { ...row, expiresAt: row.issuedAt }, { ...row, version: 2 }]) {
    db.sqlite.prepare('UPDATE infrastructure_settings SET value_payload=? WHERE setting_key=?').run(pack(corrupted), store.key(hash(token)));
    assert.equal((await authority.authenticate(token)).error.code, 'InfrastructureUnavailable');
  }
  db.sqlite.prepare('UPDATE infrastructure_settings SET value_payload=? WHERE setting_key=?').run(pack(row), store.key(hash(token)));
  const batch = db.batch.bind(db);
  db.batch = async () => { throw new Error('SYNTHETIC PRIVATE STORAGE FAILURE'); };
  assert.equal((await authority.authenticate(token)).error.code, 'InfrastructureUnavailable');
  await assert.rejects(authority.issueSession('master', 'master'));
  db.batch = batch;
  const unknown = randomBytes(32).toString('base64url');
  assert.equal((await authority.authenticate(unknown)).error.code, 'Unauthorized');
  for (const invalid of [null, '', {}, 'x'.repeat(1025)]) assert.equal((await authority.authenticate(invalid)).error.code, 'Unauthorized');
  for (const replacement of [{ ...row, role: 'admin' }, { ...row, active: 'true' }, { ...row, expiresAt: 3700.5 }]) {
    const substituted = new TestAdministrativeAuthority({ ...options(h), sessionStore: { async read() { return replacement; } } });
    assert.equal((await substituted.authenticate(token)).error.code, 'InfrastructureUnavailable');
  }
});
