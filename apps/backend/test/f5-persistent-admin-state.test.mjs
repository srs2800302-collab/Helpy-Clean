import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { TestAdministrativeAuthority } from './f5-administrative-authority.mjs';
import { PersistentAdministrativeState } from './f5-persistent-admin-state.mjs';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-admin-'));
  const file = path.join(directory, 'state.sqlite'), databases = [], h = harness();
  t.after(async () => { for (const db of databases) if (db.sqlite.isOpen) db.close(); await rm(directory, { recursive: true, force: true }); });
  const configuration = { superadminId: 'super', seats: 2, sessionSeconds: 3600, admissionSeconds: 300, attemptLimit: 3, attemptWindow: 60 };
  const open = (existing = true) => {
    const db = new LocalDatabase(file, { openExisting: existing }); databases.push(db);
    const repository = new D1AtomicRepository(db), administrativeStore = new PersistentAdministrativeState(db, 'admin-stand', configuration, h.clock);
    const authority = new TestAdministrativeAuthority({ ...configuration, repository, clock: h.clock, users: Object.keys(h.repository.state.users), administrativeStore });
    return { db, repository, authority, administrativeStore };
  };
  const first = open(false);
  assert.equal((await first.repository.transact('seed-admin', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  return { h, configuration, open, ...first };
}

test('R7 RES-06 retired generation proof survives authority reopen without adopting a new assignment',async t=>{
  const f=await fixture(t),root=await f.authority.issueSession('super','admin');await f.authority.assignEmployee(root,'employee',['support']);
  const token=await f.authority.issueSession('employee','admin'),identity=(await f.authority.authenticate(token)).value;
  await f.authority.revokeEmployee(root,'employee');await f.authority.assignEmployee(root,'employee',['support']);f.db.close();
  const reopened=f.open(),next=await reopened.authority.issueSession('employee','admin');
  assert.deepEqual((await reopened.authority.revokedJournal(token)).value,{userId:'employee',accessGeneration:identity.accessGeneration});
  assert.equal((await reopened.authority.revokedJournal(next)).value,null);assert.notEqual((await reopened.authority.authenticate(next)).value.accessGeneration,identity.accessGeneration);
  reopened.db.fail=true;assert.equal((await reopened.authority.revokedJournal(token)).error.code,'InfrastructureUnavailable');
});

test('F5 API-11/12 persistent Admin seats, individual verifier/admission, replay, revocation and audit survive independent reopen', async t => {
  const f = await fixture(t), first = f.authority, root = await first.issueSession('super', 'admin');
  await first.assignEmployee(root, 'employee', ['policy', 'support']);
  const employee = await first.issueSession('employee', 'admin'), secret = randomBytes(32).toString('base64url');
  await first.setSettingsSecret(root, 'employee', secret);
  assert.equal((await first.stepUp(employee, secret, 'grant')).ok, true);
  const before = await f.repository.read();
  f.db.close();
  const reopened = f.open();
  assert.equal((await query(reopened.repository, reopened.authority, f.h.clock, employee, { type: 'admin_policy' })).ok, true);
  assert.equal((await reopened.authority.stepUp(employee, secret, 'grant')).ok, true);
  assert.deepEqual(await reopened.repository.read(), before, 'Receipt replay must not duplicate an admission audit');
  const principal = (await reopened.authority.authenticate(root)).value;
  assert.ok(principal.permissions.includes('system_settings'));
  assert.ok(!principal.permissions.includes('provider') && !principal.permissions.includes('scheduler'));
  const other = f.open();
  await other.authority.revokeEmployee(root, 'employee');
  assert.equal((await reopened.authority.authenticate(employee)).error.code, 'Unauthorized');
  await other.authority.assignEmployee(root, 'replacement', ['catalog']);
  await other.authority.setSeats(root, 3);
  const last = f.open();
  await last.authority.assignEmployee(root, 'third', ['support']);
  await last.authority.assignEmployee(root, 'fourth', ['audit']);
  await assert.rejects(last.authority.assignEmployee(root, 'over-seat-limit', ['policy']), /seats exhausted/);
  const database = JSON.stringify(last.db.sqlite.prepare('SELECT * FROM infrastructure_settings').all());
  const audit = pack((await last.repository.read()).events);
  for (const privateValue of [root, employee, secret]) { assert.ok(!database.includes(privateValue)); assert.ok(!audit.includes(privateValue)); }
  assert.ok((await last.repository.read()).events.some(value => value.facts.action === 'revoke_employee' && value.facts.authorityNamespace === 'admin-stand'));
  assert.deepEqual(last.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('F5 R60 ENV-01 finite-to-manual Admin migration preserves staff/business facts; null expiry never extends step-up',async t=>{
  const f=await fixture(t),oldRoot=await f.authority.issueSession('super','admin');
  await f.authority.assignEmployee(oldRoot,'employee',['policy','support']);
  const before=await f.repository.read();
  f.configuration.sessionSeconds=null;
  const manual=f.open(),root=await manual.authority.issueSession('super','admin'),employee=await manual.authority.issueSession('employee','admin');
  assert.equal((await manual.authority.authenticate(oldRoot)).ok,true);
  const secret=randomBytes(32).toString('hex');await manual.authority.setSettingsSecret(root,'employee',secret);
  assert.equal((await manual.authority.stepUp(employee,secret,'manual-grant')).ok,true);
  f.h.clock.value+=86400*400;
  const restarted=f.open();
  assert.equal((await restarted.authority.authenticate(root)).ok,true);
  assert.equal((await restarted.authority.authenticate(employee)).ok,true);
  assert.equal((await restarted.authority.authenticate(employee)).value.permissions.includes('system_settings'),false);
  assert.equal((await restarted.authority.authenticate(oldRoot)).ok,false);
  const after=await restarted.repository.read();for(const key of ['users','jobs','repayments','receipts','ledger','policies'])assert.deepEqual(after[key],before[key]);
  await restarted.authority.revokeEmployee(root,'employee');assert.equal((await manual.authority.authenticate(employee)).ok,false);
  assert.deepEqual(restarted.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('F5 API-12 persistent attempt limits, credential replacement and expiry are shared by separate authorities', async t => {
  const f = await fixture(t), root = await f.authority.issueSession('super', 'admin');
  await f.authority.assignEmployee(root, 'employee', ['policy']);
  const token = await f.authority.issueSession('employee', 'admin'), secret = randomBytes(32).toString('hex');
  await f.authority.setSettingsSecret(root, 'employee', secret);
  for (let index = 0; index < 3; index++) assert.equal((await f.open().authority.stepUp(token, 'incorrect', `attempt-${index}`)).ok, false);
  assert.equal((await f.open().authority.stepUp(token, secret, 'blocked')).ok, false);
  f.h.clock.value += 61;
  assert.equal((await f.open().authority.stepUp(token, secret, 'allowed')).ok, true);
  f.h.clock.value += 300;
  assert.ok(!(await f.open().authority.authenticate(token)).value.permissions.includes('system_settings'));
  const renewed = f.open();
  assert.equal((await renewed.authority.stepUp(token, secret, 'renew')).ok, true);
  await f.authority.setSettingsSecret(root, 'employee', randomBytes(32).toString('hex'));
  assert.ok(!(await renewed.authority.authenticate(token)).value.permissions.includes('system_settings'));
  assert.equal((await renewed.authority.stepUp(token, secret, 'old-secret')).ok, false);
});

test('F5 AUD-01/API-12 authority state and audit roll back together; lost acknowledgement reconciles and CAS prevents lost seat changes', async t => {
  const f = await fixture(t), root = await f.authority.issueSession('super', 'admin');
  const initial = await f.repository.read(), row = await f.administrativeStore.load();
  const original = f.db.batch.bind(f.db);
  f.db.batch = statements => {
    if (statements.some(statement => statement.sql.startsWith('UPDATE repository_meta'))) throw new Error('SYNTHETIC COMMIT FAILURE');
    return original(statements);
  };
  await assert.rejects(f.authority.assignEmployee(root, 'not-committed', ['policy']));
  f.db.batch = original;
  assert.deepEqual(await f.repository.read(), initial);
  assert.deepEqual(await f.administrativeStore.load(), row);
  f.db.loseAck = true;
  await f.authority.assignEmployee(root, 'confirmed-after-lost-ack', ['support']);
  assert.equal((await f.open().authority.issueSession('confirmed-after-lost-ack', 'admin')).length > 0, true);
  await f.authority.setSeats(root, 1);
  await f.authority.revokeEmployee(root, 'confirmed-after-lost-ack');
  const a = f.open(), b = f.open();
  const outcomes = await Promise.allSettled([a.authority.assignEmployee(root, 'candidate-a', ['policy']), b.authority.assignEmployee(root, 'candidate-b', ['policy'])]);
  assert.equal(outcomes.filter(value => value.status === 'fulfilled').length, 1);
  const loaded = await f.administrativeStore.load();
  assert.equal(loaded.state.staff.filter(([, employee]) => employee.active).length, 1);
  assert.equal((await f.repository.read()).events.filter(value => ['candidate-a', 'candidate-b'].includes(value.subjectId)).length, 1);
});

test('F5 API-09 corrupt/missing administrative state cannot bootstrap an old identity or fall back to cached authority', async t => {
  const f = await fixture(t), token = await f.authority.issueSession('super', 'admin');
  f.db.fail = true;
  assert.equal((await f.authority.authenticate(token)).error.code, 'InfrastructureUnavailable');
  f.db.fail = false;
  f.db.sqlite.prepare('DELETE FROM infrastructure_settings WHERE setting_key=?').run(f.administrativeStore.key);
  assert.equal((await f.open().authority.authenticate(token)).error.code, 'InfrastructureUnavailable');
  await assert.rejects(f.open().authority.issueSession('super', 'admin'));
});

test('D09 configured key and delegation remain independent across durable reload; revoked key never reactivates on assignment', async t => {
  const f = await fixture(t), root = await f.authority.issueSession('super', 'admin');
  const userId = 'employee', secret = randomBytes(32).toString('base64url');
  const action = (authority, id, input) => authority.administration(root, id, { userId, ...input });
  const configured = async authority => (await authority.administration(root, 'inspect', { action: 'inspect' })).value.staff.find(row => row.userId === userId);
  await f.authority.assignEmployee(root, userId, ['policy']);
  await f.authority.setSettingsSecret(root, userId, secret);
  const original = await f.authority.issueSession(userId, 'admin');
  assert.equal((await f.authority.stepUp(original, secret, 'before')).ok, true);
  assert.equal((await action(f.authority, 'rights', { action: 'assign', permissions: ['policy', 'catalog'] })).ok, true);
  f.db.close();
  const reopened = f.open(), a = reopened.authority;
  assert.equal((await configured(a)).settingsConfigured, true);
  assert.equal((await a.authenticate(original)).ok, false);
  const current = await a.issueSession(userId, 'admin');
  assert.equal((await a.authenticate(current)).value.permissions.includes('system_settings'), false);
  assert.equal((await a.stepUp(current, secret, 'after')).ok, true);
  assert.equal((await action(a, 'delegate', { action: 'delegate', permissions: ['support'], expiresAt: null })).ok, true);
  const delegated = await configured(a);
  assert.equal(delegated.settingsConfigured, true);
  assert.deepEqual(delegated.permissions, ['policy', 'catalog']);
  assert.deepEqual(delegated.delegation.permissions, ['support']);
  assert.equal((await a.authenticate(current)).value.permissions.includes('system_settings'), false);
  f.h.clock.value += 61;
  assert.equal((await a.stepUp(current, secret, 'after-delegate')).ok, true);
  assert.equal((await action(a, 'undelegate', { action: 'delegate', permissions: [], expiresAt: null })).ok, true);
  assert.equal((await configured(a)).settingsConfigured, true);
  assert.equal((await configured(a)).delegation, null);
  assert.equal((await a.authenticate(current)).value.permissions.includes('system_settings'), false);
  assert.equal((await a.stepUp(current, secret, 'after-undelegate')).ok, true);
  assert.equal((await action(a, 'revoke-key', { action: 'settings_revoke' })).ok, true);
  await a.assignEmployee(root, userId, ['policy', 'support']);
  assert.equal((await configured(a)).settingsConfigured, false);
  f.h.clock.value += 61;
  const revoked = await a.issueSession(userId, 'admin');
  assert.equal((await a.stepUp(revoked, secret, 'after-key-revoke')).ok, false);
  await a.setSettingsSecret(root, userId, secret);
  assert.equal((await configured(a)).settingsConfigured, true);
  await a.revokeEmployee(root, userId);
  await a.assignEmployee(root, userId, ['policy']);
  const reassigned = await a.issueSession(userId, 'admin');
  assert.equal((await configured(a)).settingsConfigured, false);
  assert.equal((await a.stepUp(reassigned, secret, 'after-reassignment')).ok, false);
  const final = f.open();
  assert.equal((await configured(final.authority)).settingsConfigured, false);
  assert.deepEqual(final.db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});
