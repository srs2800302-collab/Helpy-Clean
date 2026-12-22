import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { harness, admin } from './f2-harness.mjs';
import { handleHttp } from '../dist/transport/http-handler.js';
import { createNodeServer } from '../dist/infrastructure/node-server.js';
import { serveRequest } from '../dist/infrastructure/cloudflare/http-runtime.js';
import { query } from '../dist/application/queries.js';
import { isApiQueryValue, encodeWire, isModel } from '@helpy/contracts';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';

const request = (query, token) => ({ method: 'POST', path: '/api/v1/queries', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: new TextEncoder().encode(JSON.stringify({ query })) });
const app = h => ({ ports: h.ports, core: h.core, photos: {} });
const draft = (h, version = 2) => ({ ...structuredClone(h.fixture), version, sequence: 1, status: 'draft', texts: h.fixture.texts.map(text => ({ ...text, editions: Object.fromEntries(Object.entries(text.editions).map(([locale, edition]) => [locale, { ...edition, approvedBy: null }])) })) });
const read = (h, type, session = '') => query(h.ports.repository, h.ports.auth, h.clock, session, { type });

test('F4 anonymous catalogue is active-only, validated, approval-free and role-restricted text is absent', async () => {
  const h = harness(); let authentications = 0;
  h.ports.auth.authenticate = async () => { authentications++; throw new Error('Anonymous must not authenticate'); };
  const result = await read(h, 'public_catalog');
  assert.equal(result.ok, true); assert.equal(authentications, 0);
  assert.equal(isApiQueryValue(encodeWire(result.value)), true);
  const projection = result.value.catalog;
  assert.equal(isModel(projection, 'CatalogProjection'), true);
  const restricted = h.fixture.blocks.filter(block => !block.roles.includes('client') || !block.roles.includes('master')).map(block => block.textId);
  assert.ok(projection.texts.every(text => !restricted.includes(text.id)));
  assert.doesNotMatch(JSON.stringify(projection), /approvedBy|proof|identities|PRIVATE/);
  assert.equal((await handleHttp(request({ type: 'public_catalog' }), app(h))).status, 200);
  assert.equal((await handleHttp(request({ type: 'public_catalog', permissions: ['catalog'] }), app(h))).status, 400);
});

test('F4 first publication is absent rather than fabricated; public reads need neither policy nor auth', async () => {
  const h = harness(); h.repository.state.current = null; h.repository.state.published = {}; h.repository.state.policies = [];
  assert.deepEqual(await read(h, 'public_catalog'), { ok: true, value: { type: 'public_catalog', catalog: null } });
  assert.deepEqual(await read(h, 'public_jobs'), { ok: true, value: { type: 'public_jobs', jobs: [] } });
});

test('F4 admin read independently requires catalog OR content_approval, commands retain distinct permissions', async () => {
  const h = harness(), original = h.ports.auth.authenticate;
  h.ports.auth.authenticate = async token => ['catalog', 'content_approval', 'finance'].includes(token) ? { ok: true, value: { ...admin, permissions: [token] } } : original(token);
  for (const session of ['', 'invalid', 'client:client', 'master:master', 'finance']) {
    assert.equal((await handleHttp(request({ type: 'admin_catalog' }, session), app(h))).status, ['', 'invalid'].includes(session)?401:403);
  }
  for (const session of ['catalog', 'content_approval']) assert.equal((await handleHttp(request({ type: 'admin_catalog' }, session), app(h))).status, 200);
  assert.equal((await h.execute('content_approval', { type: 'save_catalog', draft: draft(h), expectedSequence: null })).error.code, 'Unauthorized');
  await h.ok('catalog', { type: 'save_catalog', draft: draft(h), expectedSequence: null });
  assert.equal((await h.execute('catalog', { type: 'approve_text', key: 'test-catalog:2', sequence: 1, textId: h.fixture.texts[0].id, locale: 'th', revision: 1 })).error.code, 'Unauthorized');
  assert.equal((await h.execute('content_approval', { type: 'publish_catalog', key: 'test-catalog:2', sequence: 1 })).error.code, 'Unauthorized');
});

test('F4 Draft/Published rereads, TH/RU/EN approvals, atomic incomplete rejection, stale sequence and competing writes', async () => {
  const h = harness(); await h.published(); const snapshot = structuredClone(h.repository.state.jobs.job.snapshot);
  await h.ok('admin', { type: 'save_catalog', draft: draft(h), expectedSequence: null });
  let current = await read(h, 'admin_catalog', 'admin'); assert.equal(current.value.drafts[0].sequence, 1);
  await h.reject('admin', { type: 'publish_catalog', key: 'test-catalog:2', sequence: 1 }, 'ApprovalRequired');
  const first = structuredClone(current.value.drafts[0]), second = structuredClone(first);
  first.sequence++; second.sequence++;
  const competing = await Promise.all([h.execute('admin', { type: 'save_catalog', draft: first, expectedSequence: 1 }, 'compete-a'), h.execute('admin', { type: 'save_catalog', draft: second, expectedSequence: 1 }, 'compete-b')]);
  assert.equal(competing.filter(result => result.ok).length, 1);
  assert.equal(competing.find(result => !result.ok).error.code, 'Conflict');
  current = await read(h, 'admin_catalog', 'admin');
  let sequence = current.value.drafts[0].sequence;
  for (const text of current.value.drafts[0].texts.slice(0, 1)) for (const locale of ['th', 'ru', 'en']) {
    await h.ok('admin', { type: 'approve_text', key: 'test-catalog:2', textId: text.id, locale, revision: text.revision, sequence });
    sequence = (await read(h, 'admin_catalog', 'admin')).value.drafts[0].sequence;
  }
  await h.ok('admin', { type: 'approve_content_set', key: 'test-catalog:2', sequence, revisions: current.value.drafts[0].texts.map(text => ({ textId: text.id, revision: text.revision })), confirmed: true });
  sequence = (await read(h, 'admin_catalog', 'admin')).value.drafts[0].sequence;
  await h.reject('admin', { type: 'publish_catalog', key: 'test-catalog:2', sequence: sequence - 1 }, 'Conflict');
  await h.ok('admin', { type: 'publish_catalog', key: 'test-catalog:2', sequence });
  assert.equal((await read(h, 'public_catalog')).value.catalog.version, 2);
  assert.equal((await read(h, 'admin_catalog', 'admin')).value.drafts.length, 0);
  assert.deepEqual(h.repository.state.jobs.job.snapshot, snapshot);
});

test('F4 public jobs use saved catalogue names, exact CEP and public address, not protected feed or expired/selected/draft jobs', async () => {
  const h = harness(); await h.published('visible'); await h.published('deadline'); await h.reserved('reserved');
  await h.ok('client:client', { type: 'new_job', id: 'draft', draft: { items: [], cep: 1n, publicAddress: 'District, Main Street', address: 'Private house 1', point: { latitude: 13.7, longitude: 100.5 }, details: { building: 'TEST BUILDING' } } });
  h.clock.value += 1; await h.published('newest');
  h.repository.state.jobs.deadline.cycles[0].countdown.deadline = h.clock.value;
  const response = await read(h, 'public_jobs'); assert.equal(response.ok, true);
  assert.deepEqual(response.value.jobs.map(job => job.id), ['newest', 'visible']);
  assert.equal(isApiQueryValue(encodeWire(response.value)), true);
  const card = response.value.jobs[0]; assert.equal(card.cep, 1000n); assert.equal(card.catalogKey, 'test-catalog:1');
  assert.doesNotMatch(JSON.stringify(encodeWire(response)), /PRIVATE|clientId|masterId|answers|photoIds|approvedBy|proof|chatId/);
  const next = draft(h); next.categories.find(category => category.id === 'appliance').enabled = false;
  const serviceTitle = next.entities.find(entity => entity.id === 'washer').title;
  const renamed = next.texts.find(text => text.id === serviceTitle);
  for (const [locale, edition] of Object.entries(renamed.editions)) edition.text = `TEST ONLY ${locale}: renamed in new catalogue`;
  await h.ok('admin', { type: 'save_catalog', draft: next, expectedSequence: null });
  await h.ok('admin', { type: 'approve_content_set', key: 'test-catalog:2', sequence: 1, revisions: next.texts.map(text => ({ textId: text.id, revision: text.revision })), confirmed: true });
  await h.ok('admin', { type: 'publish_catalog', key: 'test-catalog:2', sequence: 2 });
  assert.ok(!(await read(h, 'public_catalog')).value.catalog.categories.some(category => category.id === 'appliance'));
  assert.deepEqual((await read(h, 'public_jobs')).value.jobs[0].services, card.services);
  await h.reject('stranger:master', { type: 'initial_offer', jobId: 'newest', id: 'forbidden', chatId: 'forbidden' }, 'RoleInactive');
});

test('F4 Node and Worker parity includes anonymous and protected queries over restarted D1', async t => {
  const h = harness(); await h.published(); const db = new LocalDatabase();
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('f4-seed', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  const ports = { ...h.ports, repository: new D1AtomicRepository(db) }, application = { ports, core: new DomainCore(ports), photos: {} };
  const server = createNodeServer(application); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); db.sqlite.close(); });
  for (const type of ['public_catalog', 'public_jobs', 'admin_catalog']) for (const token of [undefined, 'invalid', 'admin']) {
    const init = request({ type }, token), options = { method: init.method, headers: init.headers, body: init.body };
    const node = await fetch(`http://127.0.0.1:${server.address().port}${init.path}`, options);
    const worker = await serveRequest(new Request(`https://fixture.invalid${init.path}`, options), application);
    assert.equal(node.status, worker.status); assert.deepEqual(await node.json(), await worker.json());
  }
});

test('F4 revoked permission during an administrative read does not export a draft', async () => {
  const h = harness(); await h.ok('admin', { type: 'save_catalog', draft: draft(h), expectedSequence: null });
  let calls = 0;
  h.ports.auth.authenticate = async () => ({ ok: true, value: { ...admin, permissions: ++calls <= 1 ? ['catalog'] : [] } });
  const response = await handleHttp(request({ type: 'admin_catalog' }, 'revoked'), app(h));
  assert.equal(response.status, 403); assert.deepEqual(response.body, { ok: false, error: { code: 'Forbidden' } });assert.ok(calls>=2);
});

test('F4 anonymous browsing does not bypass the registered Master specialization at response time', async () => {
  const h = harness(); await h.published();
  await h.ok('master2:master', { type: 'profile', displayName: 'Synthetic Master', photoId: 'photo:master2', specialization: { categoryIds: [], entityIds: [] } });
  assert.equal((await read(h, 'public_jobs')).value.jobs.length, 1);
  const feed = await query(h.repository, h.ports.auth, h.clock, 'master2:master', { type: 'feed' });
  assert.deepEqual(feed.value.jobs, []);
  await h.reject('master2:master', { type: 'initial_offer', jobId: 'job', id: 'ineligible-offer', chatId: 'ineligible-chat' }, 'SpecializationMismatch');
});

test('F4 public repository failure is an explicit API error, not an empty successful catalogue', async () => {
  const h = harness(); h.ports.repository.read = async () => { throw new Error('private infrastructure diagnostic'); };
  const response = await handleHttp(request({ type: 'public_catalog' }), app(h));
  assert.equal(response.status, 503); assert.deepEqual(response.body, { ok: false, error: { code: 'RepositoryUnavailable' } });
});

for (const shared of ['category', 'description', 'question', 'block']) {
  test(`O-D01 reference-based visibility: ${shared} text reused by restricted and disabled blocks`, async () => {
    const h = harness(), next = draft(h);
    const textId = shared === 'category' ? next.categories[0].title : shared === 'description' ? next.entities[0].description :
      shared === 'question' ? next.scenarios.flatMap(scenario => scenario.form.questions)[0].textId : next.blocks.find(block => block.roles.length === 2).textId;
    next.blocks.push({ id: 'restricted-alias', revision: 1, textId, roles: ['client'], enabled: true },
      { id: 'disabled-alias', revision: 1, textId, roles: ['client', 'master'], enabled: false });
    for (const id of ['secret', 'inactive-context', 'unbound']) next.texts.push({ id, revision: 1, meaning: 1,
      editions: Object.fromEntries(['th', 'ru', 'en'].map(locale => [locale, { text: `TEST ONLY ${locale} ${id}`, revision: 1, approvedBy: null }])) });
    next.blocks.push({ id: 'secret-block', revision: 1, textId: 'secret', roles: ['master'], enabled: true },
      { id: 'inactive-block', revision: 1, textId: 'inactive-context', roles: ['client', 'master'], enabled: true },
      { id: 'unbound-block', revision: 1, textId: 'unbound', roles: ['client', 'master'], enabled: true },
      { id: 'public-alias', revision: 1, textId, roles: ['client', 'master'], enabled: true });
    next.entities.find(entity => entity.id === 'deep').enabled = false;
    next.bindings.push({ id: 'secret-binding', blockId: 'secret-block', blockRevision: 1, role: 'master', order: 1 },
      { id: 'inactive-binding', blockId: 'inactive-block', blockRevision: 1, role: 'client', order: 1, entityId: 'deep' },
      { id: 'public-binding', blockId: 'public-alias', blockRevision: 1, role: 'client', order: 1, entityId: next.entities[0].id });
    await h.ok('admin', { type: 'save_catalog', draft: next, expectedSequence: null });
    await h.ok('admin', { type: 'approve_content_set', key: 'test-catalog:2', sequence: 1, confirmed: true, revisions: next.texts.map(text => ({ textId: text.id, revision: text.revision })) });
    await h.ok('admin', { type: 'publish_catalog', key: 'test-catalog:2', sequence: 2 });
    const result = await read(h, 'public_catalog'); assert.equal(result.ok, true);
    const projection = result.value.catalog;
    assert.ok(projection.texts.some(text => text.id === textId));
    assert.ok(projection.blocks.some(block => block.id === 'public-alias'));
    for (const id of ['restricted-alias', 'disabled-alias', 'secret-block', 'inactive-block', 'unbound-block']) assert.ok(!projection.blocks.some(block => block.id === id));
    for (const id of ['secret', 'inactive-context', 'unbound']) assert.ok(!projection.texts.some(text => text.id === id));
    assert.ok(projection.bindings.every(binding => projection.blocks.some(block => block.id === binding.blockId)));
    assert.ok(!projection.entities.some(entity => entity.id === 'deep'));
    assert.equal((await read(h, 'admin_catalog', 'admin')).value.current.blocks.length, next.blocks.length);
  });
}
