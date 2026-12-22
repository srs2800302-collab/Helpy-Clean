import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BrowserApi } from '../../admin/src/infrastructure/browser-api.ts';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { syntheticPng } from './f5-image-fixture.mjs';

test('F5 API-11/12 INT-07 real shared stand preserves Admin admission, Policy and revocation across SIGKILL/restart', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-admin-http-')), children = [], errors = [];
  let origin;
  t.after(async () => {
    await Promise.all(children.map(child => new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
      child.once('close', resolve); child.kill('SIGKILL');
    })));
    await rm(directory, { recursive: true, force: true });
  });
  async function start(port = 0) {
    const child = spawn(process.execPath, ['test/f5-mobile-address-server.mjs'], { cwd: path.resolve(import.meta.dirname, '..'),
      env: { ...process.env, NODE_ENV: 'test', HELPY_F5_TEST_ONLY: 'true', HELPY_F5_SUPPORT_PHOTOS: 'true', HELPY_F5_STORAGE: directory, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child); child.stderr.on('data', chunk => errors.push(chunk.toString()));
    const ready = await new Promise((resolve, reject) => {
      let buffer = '';
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Controlled stand startup timeout')); }, 30000);
      child.stdout.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > 4096) { clearTimeout(timer); reject(new Error('Unexpected stand output')); }
        if (buffer.includes('\n')) { clearTimeout(timer); try { resolve(JSON.parse(buffer.split('\n')[0])); } catch { reject(new Error('Invalid stand readiness')); } }
      });
      child.once('error', () => { clearTimeout(timer); reject(new Error('Stand unavailable')); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('Stand exited during startup')); });
    });
    assert.ok(Number.isSafeInteger(ready.port) && ready.port > 0); origin = `http://127.0.0.1:${ready.port}`;
    return { child, port: ready.port };
  }
  async function fixture(name) {
    const response = await fetch(`${origin}/api/v1/test/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fixture: name }) });
    const value = await response.json(); assert.equal(response.status, 200); assert.equal(value.ok, true);
    assert.equal(typeof value.value.token, 'string'); return value.value.token;
  }
  async function action(token, value, expected = 200) {
    const response = await fetch(`${origin}/api/v1/test/admin-access`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(value) });
    assert.equal(response.status, expected); return response.json();
  }
  const api = token => { const value = new BrowserApi((url, options) => fetch(`${origin}${url}`, options)); value.open(token); return value; };
  const first = await start(), superadmin = await fixture('superadmin');
  await action(superadmin, { action: 'assign', userId: 'employee-policy', permissions: ['policy'] });
  const secret = randomBytes(32).toString('base64url');
  await action(superadmin, { action: 'settings_secret', userId: 'employee-policy', secret });
  const employee = await fixture('employee-policy'), client = await fixture('client'), editing = api(employee);
  const photoHeaders = { authorization: `Bearer ${client}`, 'content-type': 'image/png', 'x-business-ref-kind': 'profile', 'x-business-ref-id': 'client', 'idempotency-key': 'real-local-photo-operation' };
  const uploaded = await fetch(`${origin}/api/v1/photos/real-local-photo`, { method: 'PUT', headers: photoHeaders, body: syntheticPng, signal: AbortSignal.timeout(45000) });
  assert.equal(uploaded.status, 200); assert.equal((await uploaded.json()).value.format, 'image/webp');
  const support=api(superadmin),reference={kind:'chat',id:'fixture-support'},photoId='admin:photo/support';
  await fetch(`${origin}/api/v1/test/drop-next-response`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  await assert.rejects(support.uploadPhoto(photoId,'admin-photo-operation',reference,'image/png',syntheticPng),error=>error.outcomeUnknown);
  assert.equal((await support.uploadPhoto(photoId,'admin-photo-operation',reference,'image/png',syntheticPng)).id,photoId);
  assert.equal(new TextDecoder().decode((await support.photo(photoId)).subarray(0,4)),'RIFF');
  const counterpart=api(await fixture('master'));await assert.rejects(counterpart.photo(photoId),error=>error.code==='Forbidden');
  await support.command({operationId:'admin-photo-message',command:{type:'message',id:'admin-photo-message',chatId:'fixture-support',original:'',photoIds:[photoId],sender:'helpy'}});
  assert.equal(new TextDecoder().decode((await api(await fixture('master')).photo(photoId)).subarray(8,12)),'WEBP');
  await support.command({operationId:'admin-close-support',command:{type:'close_support',chatId:'fixture-support'}});
  assert.equal((await support.photo(photoId)).length>12,true);
  await assert.rejects(support.uploadPhoto('closed-photo','closed-photo-operation',reference,'image/png',syntheticPng),error=>error.code==='ChatClosed');
  await assert.rejects(editing.query({ type: 'admin_policy' }), error => error.code === 'Forbidden');
  await editing.settingsAccess(secret, 'durable-grant');
  const policy = await editing.query({ type: 'admin_policy' });
  first.child.kill('SIGKILL'); await new Promise(resolve => first.child.once('close', resolve));
  const second = await start(first.port); assert.notEqual(second.child.pid, first.child.pid);
  const reopened = api(employee);
  const photo = await fetch(`${origin}/api/v1/photos/real-local-photo`, { headers: { authorization: `Bearer ${client}` }, signal: AbortSignal.timeout(30000) });
  assert.equal(photo.status, 200); assert.equal(photo.headers.get('content-type'), 'image/webp'); assert.equal(photo.headers.get('cache-control'), 'private, no-store');
  const photoBytes = Buffer.from(await photo.arrayBuffer()); assert.equal(photoBytes.toString('ascii', 0, 4), 'RIFF'); assert.equal(photoBytes.toString('ascii', 8, 12), 'WEBP');
  const replayPhoto = await fetch(`${origin}/api/v1/photos/real-local-photo`, { method: 'PUT', headers: photoHeaders, body: syntheticPng, signal: AbortSignal.timeout(30000) });
  assert.equal(replayPhoto.status, 200);
  const forbiddenPhoto = await fetch(`${origin}/api/v1/photos/real-local-photo`, { headers: { authorization: `Bearer ${await fixture('master')}` }, signal: AbortSignal.timeout(30000) });
  assert.equal(forbiddenPhoto.status, 403);
  assert.deepEqual(await reopened.query({ type: 'admin_policy' }), policy);
  await reopened.settingsAccess(secret, 'durable-grant');
  const revised = { ...policy.current, version: 'persistent-http-policy', effectiveAt: Math.floor(Date.now() / 1000), supportRequestPhotoLimit: 4 };
  await reopened.command({ operationId: 'persistent-http-publication', command: { type: 'publish_policy', policy: revised, expectedVersion: policy.latestVersion } });
  assert.equal((await api(client).query({ type: 'configuration' })).supportRequestPhotoLimit, 4);
  await action(employee, { action: 'assign', userId: 'employee-catalog', permissions: ['policy'] }, 400);
  await action(superadmin, { action: 'settings_secret', userId: 'employee-policy', secret: randomBytes(32).toString('hex') });
  await assert.rejects(reopened.query({ type: 'admin_policy' }), error => error.code === 'Forbidden');
  await action(superadmin, { action: 'revoke', userId: 'employee-policy' });
  await assert.rejects(reopened.query({ type: 'session' }), error => error.code === 'Unauthorized');
  second.child.kill('SIGKILL'); await new Promise(resolve => second.child.once('close', resolve));
  const third = await start(first.port);
  await assert.rejects(api(employee).query({ type: 'session' }), error => error.code === 'Unauthorized');
  assert.equal((await api(superadmin).query({ type: 'admin_policy' })).current.version, revised.version);
  third.child.kill('SIGKILL'); await new Promise(resolve => third.child.once('close', resolve));
  const db = new LocalDatabase(path.join(directory, 'state.sqlite'), { openExisting: true });
  try {
    const rows = JSON.stringify(db.sqlite.prepare('SELECT * FROM infrastructure_settings').all());
    for (const value of [secret, superadmin, employee, client]) assert.ok(!rows.includes(value));
    assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
  assert.deepEqual(errors, []);
});
