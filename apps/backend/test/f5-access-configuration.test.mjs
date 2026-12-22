import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { encodeWire, isApiQueryValue } from '@helpy/contracts';
import { harness } from './f2-harness.mjs';
import { policy } from './f2-fixtures.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { query } from '../dist/application/queries.js';
import { handleHttp } from '../dist/transport/http-handler.js';
import { TestAdministrativeAuthority } from './f5-administrative-authority.mjs';

async function setup() {
  const h = harness();
  const authority = new TestAdministrativeAuthority({ repository: h.repository, clock: h.clock, users: Object.keys(h.repository.state.users),
    superadminId: 'super', sessionSeconds: 3600, admissionSeconds: 300, attemptLimit: 3, attemptWindow: 60 });
  const ports = { ...h.ports, auth: authority }, core = new DomainCore(ports);
  const superadmin = await authority.issueSession('super', 'admin');
  const client = await authority.issueSession('client', 'client');
  const read = (session, input) => query(ports.repository, ports.auth, ports.clock, session, input, ports);
  const app = { core, ports, photos: {}, administrativeAccess: authority };
  const post = (session, route, body) => handleHttp({ method: 'POST', path: route, headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(encodeWire(body))) }, app);
  return { h, authority, ports, core, superadmin, client, read, post };
}

test('R7 RES-06 HTTP retirement proof binds the rejected credential generation; expiry and individual revocation preserve peer authority',async()=>{
  const {h,authority,superadmin,post}=await setup();await authority.assignEmployee(superadmin,'employee',['support']);
  const old=await authority.issueSession('employee','admin'),peer=await authority.issueSession('employee','admin'),identity=(await authority.authenticate(old)).value;
  const read=token=>post(token,'/api/v1/queries',{query:{type:'session'}});
  await authority.expireSession(old);const expired=await read(old);assert.equal(expired.status,401);assert.equal(expired.headers?.['x-helpy-revoked-journal'],undefined);
  assert.equal((await authority.authenticate(peer)).value.accessGeneration,identity.accessGeneration);
  await authority.revokeSession(peer);const revoked=await read(peer);assert.equal(revoked.status,401);assert.equal(revoked.headers?.['x-helpy-revoked-journal'],undefined);
  const live=await authority.issueSession('employee','admin');assert.equal((await authority.authenticate(live)).value.accessGeneration,identity.accessGeneration);
  assert.equal((await read('unknown-token')).headers?.['x-helpy-revoked-journal'],undefined);
  await authority.assignEmployee(superadmin,'employee',['finance']);const proof=await read(old);assert.equal(proof.status,401);
  assert.deepEqual(JSON.parse(decodeURIComponent(proof.headers['x-helpy-revoked-journal'])),[identity.userId,identity.accessGeneration]);
  const next=await authority.issueSession('employee','admin');assert.notEqual((await authority.authenticate(next)).value.accessGeneration,identity.accessGeneration);
  const before=await h.repository.read();assert.equal((await read(old)).headers['x-helpy-revoked-journal'],proof.headers['x-helpy-revoked-journal']);assert.deepEqual(await h.repository.read(),before);
});

test('F5 API-06/07/11/12 Superadmin, individual seats, step-up, direct API, revocation and protected audit', async () => {
  const { h, authority, core, superadmin, client, read, post } = await setup();
  assert.equal((await read(superadmin, { type: 'admin_policy' })).ok, true);
  const principal = (await authority.authenticate(superadmin)).value;
  assert.equal(principal.permissions.includes('provider'), false); assert.equal(principal.permissions.includes('scheduler'), false);
  await authority.assignEmployee(superadmin, 'employee-a', ['policy', 'support']);
  await authority.assignEmployee(superadmin, 'employee-b', ['catalog']);
  await assert.rejects(authority.assignEmployee(superadmin, 'employee-c', ['policy']), /seats exhausted/);
  const employee = await authority.issueSession('employee-a', 'admin'), other = await authority.issueSession('employee-b', 'admin');
  await assert.rejects(authority.assignEmployee(employee, 'employee-c', ['finance']), /Superadmin/);
  await assert.rejects(authority.revokeEmployee(employee, 'super'), /Superadmin/);
  assert.equal((await read(employee, { type: 'admin_policy' })).error.code, 'Unauthorized');
  const secret = randomBytes(32).toString('base64url'), foreign = randomBytes(32).toString('base64url');
  await authority.setSettingsSecret(superadmin, 'employee-a', secret);
  await authority.setSettingsSecret(superadmin, 'employee-b', foreign);
  const acquire = (session, proof, operationId) => post(session, '/api/v1/account/access', { method: 'settings', proof, operationId });
  assert.equal((await acquire(other, foreign, 'no-policy')).status, 403);
  assert.equal((await acquire(employee, foreign, 'wrong-key')).status, 403);
  assert.equal((await acquire(client, secret, 'wrong-role')).status, 403);
  const grant = await acquire(employee, secret, 'grant'); assert.equal(grant.status, 200);
  const snapshot = await h.repository.read();
  assert.deepEqual(await acquire(employee, secret, 'grant'), grant); assert.deepEqual(await h.repository.read(), snapshot);
  assert.equal((await read(employee, { type: 'admin_policy' })).ok, true);
  const revised = policy({ version: 'f5-policy', effectiveAt: 101, supportRequestPhotoLimit: 2 });
  assert.equal((await core.execute(employee, 'publish', { type: 'publish_policy', policy: revised, expectedVersion: h.config.version })).ok, true);
  assert.equal((await core.execute(superadmin, 'stale', { type: 'publish_policy', policy: policy({ version: 'stale', effectiveAt: 102 }), expectedVersion: h.config.version })).error.code, 'StaleRevision');
  h.clock.value = 101;
  const configuration = await read(client, { type: 'configuration' }); assert.equal(configuration.ok, true);
  assert.equal(configuration.value.supportRequestPhotoLimit, 2); assert.equal(isApiQueryValue(encodeWire(configuration.value)), true);
  await authority.setSettingsSecret(superadmin, 'employee-a', foreign);
  assert.equal((await read(employee, { type: 'admin_policy' })).error.code, 'Unauthorized');
  assert.equal((await acquire(employee, secret, 'old-key')).status, 403);
  h.clock.value += 61;
  assert.equal((await acquire(employee, foreign, 'replacement')).status, 200);
  await authority.revokeSettingsAccess(superadmin, 'employee-a');
  assert.equal((await read(employee, { type: 'admin_policy' })).error.code, 'Unauthorized');
  await authority.revokeEmployee(superadmin, 'employee-a');
  assert.equal((await authority.authenticate(employee)).ok, false);
  await authority.assignEmployee(superadmin, 'employee-c', ['support']);
  const before = JSON.stringify(encodeWire(await h.repository.read()));
  for (const value of [secret, foreign, employee, superadmin]) assert.ok(!before.includes(value));
  assert.ok(h.repository.state.events.some(record => record.type === 'operation:administrative_access' && record.facts.action === 'revoke_employee'));
});

test('F5 API-07 future policy and old configuration, legal authority failure, missing photo limit and direct privilege spoof', async () => {
  const { h, core, superadmin, client, read, post, ports } = await setup();
  const future = policy({ version: 'future', effectiveAt: 1000, supportRequestPhotoLimit: 1 });
  assert.equal((await core.execute(superadmin, 'future', { type: 'publish_policy', policy: future, expectedVersion: h.config.version })).ok, true);
  assert.equal((await read(client, { type: 'configuration' })).value.supportRequestPhotoLimit, 5);
  h.clock.value = 1000; assert.equal((await read(client, { type: 'configuration' })).value.supportRequestPhotoLimit, 1);
  const legalValidation = ports.legalRetention.validate;
  ports.legalRetention.validate = () => ({ ok: false, error: { code: 'RetentionBlocked', detail: 'RetentionBlocked' } });
  assert.equal((await core.execute(superadmin, 'legal', { type: 'publish_policy', policy: policy({ version: 'blocked', effectiveAt: 1001 }), expectedVersion: 'future' })).error.code, 'RetentionBlocked');
  assert.equal((await post(client, '/api/v1/queries', { query: { type: 'admin_policy', permissions: ['system_settings'] } })).status, 400);
  assert.equal((await post(superadmin, '/api/v1/commands', { operationId: 'missing-version', command: { type: 'publish_policy', policy: future } })).status, 400);
  ports.legalRetention.validate = legalValidation;
  const before = await h.repository.read();
  for (const key of ['communicationRetention','evidenceRetention','financialRetention','auditRetention','accountRetention']) {
    const proposed = policy({ version: `short-${key}`, effectiveAt: 1002, [key]: { value: 1, unit: 'days' } });
    assert.equal((await core.execute(superadmin, `short-${key}`, { type: 'publish_policy', policy: proposed, expectedVersion: 'future' })).error.code, 'RetentionBlocked');
  }
  assert.deepEqual(await h.repository.read(), before);
  ports.legalRetention.validate = () => ({ ok: true, value: { minimumOverrideBasis: 'SYNTHETIC_APPROVED_LEGAL_BASIS' } });
  const exception = policy({ version: 'synthetic-exception', effectiveAt: 1003, financialRetention: { value: 1, unit: 'days' } });
  assert.equal((await core.execute(superadmin, 'synthetic-legal-exception', { type: 'publish_policy', policy: exception, expectedVersion: 'future' })).ok, true);
  assert.equal(h.repository.state.events.find(record => record.operationId === 'synthetic-legal-exception').facts.minimumOverrideBasis, 'SYNTHETIC_APPROVED_LEGAL_BASIS');
  const legacy = harness(); delete legacy.repository.state.policies[0].supportRequestPhotoLimit;
  assert.equal((await query(legacy.repository, legacy.ports.auth, legacy.clock, 'client:client', { type: 'configuration' })).error.code, 'InvalidConfiguration');
});

test('F5 API-12 individual admission expires, brute-force attempts are bounded and authority revocation wins an awaited read', async () => {
  const { h, authority, superadmin, read, ports } = await setup();
  await authority.assignEmployee(superadmin, 'employee', ['policy']);
  const token = await authority.issueSession('employee', 'admin'), secret = randomBytes(32).toString('hex');
  await authority.setSettingsSecret(superadmin, 'employee', secret);
  for (let i = 0; i < 4; i++) assert.equal((await authority.stepUp(token, 'wrong', `bad-${i}`)).ok, false);
  assert.equal((await authority.stepUp(token, secret, 'blocked-attempt')).ok, false);
  h.clock.value += 61; assert.equal((await authority.stepUp(token, secret, 'valid')).ok, true);
  h.clock.value += 300; assert.equal((await read(token, { type: 'admin_policy' })).ok, false);
  assert.equal((await authority.stepUp(token, secret, 'renew')).ok, true);
  const original = ports.repository.read.bind(ports.repository); let reads = 0;
  ports.repository.read = async () => { const state = await original(); if (++reads === 1) await authority.revokeEmployee(superadmin, 'employee'); return state; };
  assert.equal((await read(token, { type: 'admin_policy' })).error.code, 'Unauthorized');
});

test('F5 CHAT-01/02/05/13/19 dialogs derive actual state and either authorized side closes only its own support', async () => {
  for (const closer of ['admin', 'master:master']) {
    const h = harness(); await h.completed();
    await h.ok('master:master', { type: 'request_repayment', id: 'repayment', amount: 100n, confirmed: true });
    await h.ok('admin', { type: 'support', id: 'support', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'repayment' });
    await h.ok('master:master', { type: 'message', id: 'reply', chatId: 'support', original: 'Support request', photoIds: [], sender: 'user' });
    const view = await query(h.repository, h.ports.auth, h.clock, 'master:master', { type: 'dialogs' }, h.ports);
    assert.equal(view.ok, true); assert.equal(isApiQueryValue(encodeWire(view.value)), true);
    assert.equal(view.value.dialogs.find(value => value.id === 'support').canClose, true);
    const privateView = await query(h.repository, h.ports.auth, h.clock, 'stranger:client', { type: 'dialogs' }, h.ports);
    assert.deepEqual(privateView.value.dialogs, []);
    const debt = h.repository.state.debt.master;
    await h.reject('stranger:client', { type: 'close_support', chatId: 'support' }, 'Unauthorized');
    await h.ok(closer, { type: 'close_support', chatId: 'support' }, 'close-once');
    await h.ok(closer, { type: 'close_support', chatId: 'support' }, 'close-once');
    const history = await query(h.repository, h.ports.auth, h.clock, 'master:master', { type: 'chat_history', chatId: 'support' });
    assert.equal(history.ok, true); assert.equal(history.value.messages[0].original, 'Support request');
    await h.reject('master:master', { type: 'message', id: 'late', chatId: 'support', original: 'late', photoIds: [], sender: 'user' }, 'ChatClosed');
    assert.equal(h.repository.state.debt.master, debt);
  }
});

test('D09 rights update retains the configured individual key but invalidates old sessions and settings admission', async () => {
  const { h, authority, superadmin, read, post } = await setup();
  const userId = 'employee-policy', secret = randomBytes(32).toString('base64url');
  const change = (operationId, permissions) => authority.administration(superadmin, operationId, { action: 'assign', userId, permissions });
  const inspect = async () => (await authority.administration(superadmin, 'inspect', { action: 'inspect' })).value.staff.find(value => value.userId === userId);
  const acquire = (token, operationId) => post(token, '/api/v1/account/access', { method: 'settings', proof: secret, operationId });
  assert.equal((await change('initial-rights', ['policy'])).ok, true);
  assert.equal((await authority.administration(superadmin, 'key', { action: 'settings_secret', userId, secret })).ok, true);
  const original = await authority.issueSession(userId, 'admin');
  assert.equal((await acquire(original, 'original-admission')).status, 200);
  assert.equal((await read(original, { type: 'admin_policy' })).ok, true);
  assert.equal((await change('add-catalog', ['policy', 'catalog'])).ok, true);
  assert.equal((await inspect()).settingsConfigured, true);
  assert.equal((await authority.authenticate(original)).ok, false);
  assert.equal((await acquire(original, 'old-session')).status, 401);
  const updated = await authority.issueSession(userId, 'admin');
  assert.equal((await read(updated, { type: 'admin_policy' })).ok, false);
  assert.equal((await acquire(updated, 'updated-admission')).status, 200);
  assert.equal((await read(updated, { type: 'admin_policy' })).ok, true);
  assert.equal((await change('add-catalog', ['policy', 'catalog'])).ok, true);
  assert.equal((await change('same-rights-reordered', ['catalog', 'policy'])).ok, true);
  assert.equal((await read(updated, { type: 'admin_policy' })).ok, true);
  assert.equal((await change('remove-catalog', ['policy'])).ok, true);
  assert.equal((await inspect()).settingsConfigured, true);
  assert.equal((await authority.authenticate(updated)).ok, false);
  const restored = await authority.issueSession(userId, 'admin');
  assert.equal((await read(restored, { type: 'admin_policy' })).ok, false);
  assert.equal((await acquire(restored, 'restored-admission')).status, 200);
  assert.equal((await read(restored, { type: 'admin_policy' })).ok, true);
  assert.equal((await change('remove-policy', ['catalog'])).ok, true);
  assert.equal((await inspect()).settingsConfigured, false);
  assert.equal((await authority.authenticate(restored)).ok, false);
  assert.equal((await change('restore-policy', ['policy', 'catalog'])).ok, true);
  assert.equal((await inspect()).settingsConfigured, false);
  h.clock.value += 61;
  const afterRevocation = await authority.issueSession(userId, 'admin');
  assert.equal((await acquire(afterRevocation, 'revoked-key')).status, 403);
});
