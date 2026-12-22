import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { encodeWire, isApiQueryValue, isApiCommand } from '@helpy/contracts';
import { harness } from './f2-harness.mjs';
import { scope } from './f2-fixtures.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { createNodeServer } from '../dist/infrastructure/node-server.js';
import { query } from '../dist/application/queries.js';
import { sameFact } from '../dist/domain/provenance.js';

const point = { latitude: 13.7563, longitude: 100.5018 };
const details = { building: 'PRIVATE BUILDING TEST', floor: '17', unit: 'PRIVATE UNIT TEST', legacyAddress: 'PRIVATE LEGACY ADDRESS TEST' };
const draft = (h, jobId = 'job') => ({ items: [scope(h.fixture, 'washer', 'install_connect', jobId)], cep: 1000n, publicAddress: 'Bangkok, Main Road', address: 'PRIVATE FULL ADDRESS TEST', point, details });

for (const method of ['cash', 'card']) test(`F5 ADR-01/04/05/06/07 real HTTP address permissions and durable round-trip, ${method}`, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-address-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'state.sqlite'), h = harness();
  let db = new LocalDatabase(file), repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  const outcomes = new Map();
  const ports = { ...h.ports, repository, payments: { ...h.ports.payments, async verifyOutcome(proof) { return outcomes.get(proof) ?? { ok: false, error: { code: 'ProviderConflict', detail: 'ProviderConflict' } }; } } };
  const app = { ports, core: new DomainCore(ports), photos: {} };
  const server = createNodeServer(app);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); db.close(); });
  let sequence = 0;
  async function post(route, body, session = 'client:client', expected = 200) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(session ? { authorization: `Bearer ${session}` } : {}) }, body: JSON.stringify(encodeWire(body)) });
    const value = await response.json(); assert.equal(response.status, expected, JSON.stringify(value)); return value;
  }
  const command = (command, session, operationId = `f5-address-${++sequence}`) => post('/api/v1/commands', { operationId, command }, session);
  const read = async (query, session) => {
    const value = (await post('/api/v1/queries', { query }, session)).value;
    assert.equal(isApiQueryValue(value), true, query.type); return value;
  };
  const creation = { type: 'new_job', id: 'job', draft: draft(h) };
  h.registerPhotos('client:client', creation);
  await command(creation);
  assert.deepEqual((await read({ type: 'job', jobId: 'job' })).job.details, details);
  await post('/api/v1/queries', { query: { type: 'job', jobId: 'job' } }, 'stranger:client', 403);
  await command({ type: 'publish_job', jobId: 'job' });
  const anonymous = await read({ type: 'public_jobs' }, '');
  assert.deepEqual(anonymous.jobs[0].point, point); assert.equal(anonymous.jobs[0].building, details.building);
  const guest = (await read({ type: 'job', jobId: 'job' }, '')).job;
  assert.deepEqual(guest.items, []); assert.equal(guest.chatId, null); assert.equal(guest.address, null);
  assert.deepEqual(guest.point, point); assert.equal(guest.building, details.building);
  for (const forbidden of ['details', 'legacyAddress', details.unit, details.legacyAddress, 'PRIVATE FULL ADDRESS']) assert.ok(!JSON.stringify(anonymous).includes(forbidden));
  assert.deepEqual((await read({ type: 'feed' }, 'master:master')).jobs[0].point, point);
  const before = (await read({ type: 'job', jobId: 'job' }, 'master:master')).job;
  assert.deepEqual(before.point, point); assert.equal(before.address, null); assert.equal(before.details, undefined);
  const administrator = (await read({ type: 'job', jobId: 'job' }, 'admin')).job;
  assert.equal(administrator.address, null); assert.equal(administrator.point, undefined); assert.equal(administrator.details, undefined); assert.equal(administrator.building, undefined);
  for (const master of ['master', 'master2']) await command({ type: 'initial_offer', jobId: 'job', id: `offer:${master}`, chatId: `chat:${master}` }, `${master}:master`);
  const competingBeforeSelection = (await read({ type: 'job', jobId: 'job' }, 'master2:master')).job;
  assert.equal(competingBeforeSelection.address, null); assert.equal(competingBeforeSelection.details, undefined);
  assert.deepEqual(competingBeforeSelection.point, point);
  await command({ type: 'final_application', jobId: 'job', masterId: 'master', confirmed: true, amount: 1000n, recipientId: 'client' }, 'master:master');
  await command({ type: 'select_master', jobId: 'job', masterId: 'master', confirmed: true, amount: 1000n });
  const reserved = (await read({ type: 'job', jobId: 'job' }, 'master:master')).job;
  assert.equal(reserved.address, null); assert.equal(reserved.details, undefined); assert.equal(reserved.chatId, 'chat:master');
  const deniedCompetitor = await post('/api/v1/queries', { query: { type: 'job', jobId: 'job' } }, 'master2:master', 403);
  assert.deepEqual(deniedCompetitor, { ok: false, error: { code: 'Forbidden' } });
  if (method === 'cash') await command({ type: 'cash', jobId: 'job' });
  else {
    await command({ type: 'initiate_payment', jobId: 'job', id: 'payment', route: 'card' });
    assert.equal((await read({ type: 'job', jobId: 'job' }, 'master:master')).job.details, undefined);
    const operation = (await repository.read()).jobs.job.reservation.operations[0];
    outcomes.set('verified-payment', { ok: true, value: { operationId: operation.id, binding: operation.binding, amount: 1000n, currency: 'THB', status: 'success' } });
    await command({ type: 'payment_outcome', jobId: 'job', proof: 'verified-payment' }, 'admin');
  }
  const assigned = (await read({ type: 'job', jobId: 'job' }, 'master:master')).job;
  assert.equal(assigned.chatId, reserved.chatId); assert.deepEqual(assigned.details, details); assert.equal(assigned.address, draft(h).address);
  assert.deepEqual(await post('/api/v1/queries', { query: { type: 'job', jobId: 'job' } }, 'master2:master', 403), deniedCompetitor);
  await command({ type: 'accept_work', jobId: 'job', accepted: true, explanation: '' });
  await command({ type: 'complete', jobId: 'job' }, 'master:master');
  const state = await repository.read(); db.close(); db = new LocalDatabase(file, { openExisting: true }); repository = new D1AtomicRepository(db);
  assert.ok(sameFact(await repository.read(), state));
  const restored = await query(repository, ports.auth, h.clock, 'master:master', { type: 'history' });
  assert.equal(restored.ok, true); assert.deepEqual(restored.value.jobs[0].details, details); assert.deepEqual(restored.value.jobs[0].point, point);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('F5 ADR-01/08 manual public-only input, absent extensions, malformed coordinates and persisted corruption', async () => {
  const h = harness();
  const manual = { ...draft(h, 'manual'), publicAddress: 'Bangkok, Main Road', address: 'Bangkok, Main Road' }; delete manual.details;
  await h.reject('client:client', { type: 'new_job', id: 'manual', draft: { ...manual, point: undefined } }, 'InvalidScope');
  await h.ok('client:client', { type: 'new_job', id: 'manual', draft: manual });
  delete h.repository.state.jobs.manual.draft.point;
  const old = await query(h.repository, h.ports.auth, h.clock, 'client:client', { type: 'job', jobId: 'manual' });
  assert.equal(old.ok, true); assert.equal(Object.hasOwn(old.value.job, 'point'), false); assert.equal(Object.hasOwn(old.value.job, 'details'), false);
  await h.reject('client:client', { type: 'publish_job', jobId: 'manual' }, 'InvalidScope');
  await h.ok('client:client', { type: 'edit_draft', jobId: 'manual', draft: manual });
  await h.ok('client:client', { type: 'publish_job', jobId: 'manual' });
  for (const invalid of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: -181 }, { latitude: NaN, longitude: 0 }, { latitude: '1', longitude: 0 }, { latitude: 0, longitude: 0, unit: 'secret' }]) {
    await h.reject('client:client', { type: 'new_job', id: 'invalid', draft: { ...draft(h, 'invalid'), point: invalid } }, 'InvalidScope');
    if (Number.isFinite(invalid.latitude)) assert.equal(isApiCommand(encodeWire({ type: 'new_job', id: 'invalid', draft: { ...draft(h, 'invalid'), point: invalid } })), false);
  }
  await h.ok('client:client', { type: 'new_job', id: 'zero', draft: { ...draft(h, 'zero'), point: { latitude: 0, longitude: 0 } } });
  h.repository.state.jobs.zero.draft.point.latitude = 91;
  const corrupt = await query(h.repository, h.ports.auth, h.clock, 'client:client', { type: 'job', jobId: 'zero' });
  assert.equal(corrupt.ok, false); assert.equal(corrupt.error.code, 'InvalidReference');
});
