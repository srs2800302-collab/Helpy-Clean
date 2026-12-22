import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { encodeWire } from '@helpy/contracts';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1RequestLimits } from '../dist/infrastructure/d1/d1-request-limits.js';
import { createNodeServer } from '../dist/infrastructure/node-server.js';
import { unpack } from '../dist/infrastructure/d1/d1-codec.js';

const rule = { requests: 1, windowMs: 1000, concurrent: 1 };
async function setup(t, prepare = async h => { await h.published(); await h.offer(); }) {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-limits-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const h = harness(); await prepare(h);
  const file = path.join(directory, 'shared.sqlite'), first = new LocalDatabase(file), second = new LocalDatabase(file, { openExisting: true });
  const repository = new D1AtomicRepository(first);
  assert.equal((await repository.transact('seed', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  let now = 100000;
  const rules = Object.fromEntries(['account_access', 'message', 'offer', 'payment', 'translation', 'geocoding'].map(category => [category, { ...rule }]));
  const apps = [first, second].map(db => {
    const ports = { ...h.ports, repository: new D1AtomicRepository(db) };
    return { ports, core: new DomainCore(ports), photos: {}, requestLimits: new D1RequestLimits(db, rules, () => now), async accountAccess() { return { ok: false, error: { code: 'ContactUnverified', detail: 'ContactUnverified' } }; } };
  });
  const servers = apps.map(app => createNodeServer(app));
  for (const server of servers) { server.listen(0, '127.0.0.1'); await once(server, 'listening'); }
  t.after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } first.close(); second.close(); });
  const post = async (instance, route, body, session = 'client:client', extraHeaders = {}) => {
    const response = await fetch(`http://127.0.0.1:${servers[instance].address().port}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(session ? { authorization: `Bearer ${session}` } : {}), ...extraHeaders }, body: JSON.stringify(encodeWire(body)) });
    return { status: response.status, body: await response.json() };
  };
  const command = (instance, command, operationId, session) => post(instance, '/api/v1/commands', { operationId, command }, session);
  return { h, first, second, repository, apps, rules, post, command, advance: amount => { now += amount; } };
}

test('F5 API-13 two real HTTP instances share limits, isolate principals, honor replay and reject conflicting operation content', async t => {
  const f = await setup(t); let inspections = 0;
  const inspect = f.h.ports.textSafety.inspect;
  f.h.ports.textSafety.inspect = async input => { inspections++; return inspect(input); };
  const message = { type: 'message', id: 'message', chatId: 'chat:job:master', original: 'Work discussion', photoIds: [], sender: 'user' };
  assert.equal((await f.command(0, message, 'once')).status, 200);
  const before = await f.repository.read(), calls = inspections;
  let businessSnapshots = 0; const snapshot = f.apps[1].ports.repository.snapshot.bind(f.apps[1].ports.repository);
  f.apps[1].ports.repository.snapshot = async (...args) => { businessSnapshots++; return snapshot(...args); };
  const refused = await f.command(1, { ...message, id: 'second' }, 'second');
  assert.equal(refused.status, 429); assert.equal(refused.body.error.code, 'RateLimited'); assert.equal(inspections, calls);
  assert.equal(businessSnapshots, 0, 'A new throttled operation must not materialize all business tables before refusal');
  assert.deepEqual(await f.repository.read(), before);
  assert.equal((await f.command(1, message, 'once')).status, 200); assert.equal(inspections, calls);
  assert.equal((await f.command(1, { ...message, original: 'Different text' }, 'once')).status, 409); assert.equal(inspections, calls);
  assert.equal((await f.command(1, { ...message, id: 'master-reply' }, 'master-reply', 'master:master')).status, 200);
  f.advance(1000); assert.equal((await f.command(1, { ...message, id: 'after-window' }, 'after-window')).status, 200);
  assert.equal((await f.repository.read()).threads[message.chatId].messageIds.length, 3);
  const auth = f.h.ports.auth.authenticate; f.h.ports.auth.authenticate = async token => token === 'client:client' ? { ok: false, error: { code: 'Unauthorized', detail: 'Unauthorized' } } : auth(token);
  assert.equal((await f.command(0, message, 'once')).status, 401);
  const stored = f.first.sqlite.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key LIKE 'request-rate:%'").all();
  for (const row of stored) {
    assert.ok(!row.value_payload.includes('Work discussion')); assert.ok(!row.value_payload.includes('client:client'));
    assert.equal(unpack(row.value_payload).claims.length, 0);
  }
});

test('F5 API-13 durable concurrency claim precedes safety/provider work and is not bypassed on a second server', async t => {
  const f = await setup(t); f.rules.message.requests = 10;
  let begin, finish; const entered = new Promise(resolve => { begin = resolve; }), release = new Promise(resolve => { finish = resolve; });
  const inspect = f.h.ports.textSafety.inspect;
  f.h.ports.textSafety.inspect = async input => { if (input.text === 'held') { begin(); await release; } return inspect(input); };
  const message = { type: 'message', id: 'held', chatId: 'chat:job:master', original: 'held', photoIds: [], sender: 'user' };
  const pending = f.command(0, message, 'held'); await entered;
  assert.equal((await f.command(1, { ...message, id: 'competing', original: 'other' }, 'competing')).status, 429);
  f.advance(5000);
  assert.equal((await f.command(1, { ...message, id: 'still-running', original: 'other' }, 'still-running')).status, 429);
  finish(); assert.equal((await pending).status, 200);
  assert.equal((await f.command(1, { ...message, id: 'after-release', original: 'other' }, 'after-release')).status, 200);
});

test('F5 API-13 account/access ignores forged forwarding headers and translation is limited before its external port', async t => {
  const f = await setup(t); let access = 0, translations = 0;
  for (const app of f.apps) app.accountAccess = async () => { access++; return { ok: false, error: { code: 'ContactUnverified', detail: 'ContactUnverified' } }; };
  const body = { method: 'login', proof: 'TEST PRIVATE PROOF', operationId: 'access' };
  assert.equal((await f.post(0, '/api/v1/account/access', body, '', { 'x-forwarded-for': 'one' })).status, 422);
  assert.equal((await f.post(1, '/api/v1/account/access', body, '', { 'x-forwarded-for': 'two', 'CF-Connecting-IP': 'forged' })).status, 429);
  assert.equal(access, 1);
  const translate = f.h.ports.translation.translate;
  f.h.ports.translation.translate = async (...args) => { translations++; return translate(...args); };
  const draft = { original: 'Service work 1000 THB', source: 'en', target: 'ru' };
  assert.equal((await f.post(0, '/api/v1/translations/draft', draft, 'admin')).status, 200);
  assert.equal((await f.post(1, '/api/v1/translations/draft', draft, 'admin')).status, 429); assert.equal(translations, 1);
});

test('F5 API-13 offer/payment limits prevent new business facts and external route work', async t => {
  const f = await setup(t, async h => { await h.reserved('job'); await h.reserved('another'); await h.published('open'); await h.published('open-two'); });
  let routes = 0; const incoming = f.h.ports.payments.incomingRoute;
  f.h.ports.payments.incomingRoute = async route => { routes++; return incoming(route); };
  const payment = { type: 'initiate_payment', jobId: 'job', id: 'payment-one', route: 'card' };
  assert.equal((await f.command(0, payment, 'payment-one')).status, 200);
  assert.equal((await f.command(1, { ...payment, jobId: 'another', id: 'payment-two' }, 'payment-two')).status, 429);
  assert.equal(routes, 1); assert.equal((await f.repository.read()).jobs.another.reservation.operations.length, 0);
  assert.equal((await f.command(0, { type: 'initial_offer', jobId: 'open', id: 'offer-open', chatId: 'chat-open' }, 'offer-open', 'master2:master')).status, 200);
  assert.equal((await f.command(1, { type: 'initial_offer', jobId: 'open-two', id: 'offer-two', chatId: 'chat-two' }, 'offer-two', 'master2:master')).status, 429);
  assert.equal((await f.repository.read()).jobs['open-two'].offers.master2, undefined);
});

test('F5 API-13 limiter outage fails closed and a committed replay reconciles only its own lost release', async t => {
  const f = await setup(t); f.rules.message.requests = 10;
  const message = { type: 'message', id: 'committed', chatId: 'chat:job:master', original: 'committed', photoIds: [], sender: 'user' };
  const original = f.apps[0].requestLimits.release.bind(f.apps[0].requestLimits);
  f.apps[0].requestLimits.release = async () => { throw new Error('Lost release'); };
  assert.equal((await f.command(0, message, 'committed')).status, 200);
  assert.equal((await f.command(1, { ...message, id: 'new' }, 'new')).status, 429);
  assert.equal((await f.command(1, message, 'committed')).status, 200);
  assert.equal((await f.command(1, { ...message, id: 'new' }, 'new')).status, 200);
  f.apps[0].requestLimits.release = original;
  f.apps[0].requestLimits = new D1RequestLimits({ prepare: (...args) => f.first.prepare(...args), async batch() { throw new Error('Unavailable limiter'); } }, f.rules, () => 100000);
  const before = await f.repository.read();
  assert.equal((await f.command(0, { ...message, id: 'outage' }, 'outage')).status, 503); assert.deepEqual(await f.repository.read(), before);
});

test('F5 API-13 inconsistent instance configuration, malformed counters and missing limits never permit an external call', async t => {
  const f = await setup(t);
  const acquired = await f.apps[0].requestLimits.acquire('geocoding', 'same-provider'); assert.equal(acquired.ok, true);
  const inconsistent = new D1RequestLimits(f.second, { geocoding: { requests: 10, windowMs: 1000, concurrent: 2 } }, () => 100000);
  assert.deepEqual(await inconsistent.acquire('geocoding', 'same-provider'), { ok: false, reason: 'unavailable' });
  await f.apps[0].requestLimits.release(acquired.lease);
  assert.deepEqual(await new D1RequestLimits(f.second, null).acquire('geocoding', 'same-provider'), { ok: false, reason: 'unavailable' });
  f.first.sqlite.prepare("UPDATE infrastructure_settings SET value_payload='malformed' WHERE setting_key LIKE 'request-rate:geocoding:%'").run();
  assert.deepEqual(await f.apps[1].requestLimits.acquire('geocoding', 'same-provider'), { ok: false, reason: 'unavailable' });
});

test('F5 API-13 confirmed-receipt reconciliation retains configured provider spacing', async t => {
  const f = await setup(t); f.rules.message.requests = 10; f.rules.message.minSpacingMs = 1000;
  const acquired = await f.apps[0].requestLimits.acquire('message', 'identity', 'operation'); assert.equal(acquired.ok, true);
  await f.apps[1].requestLimits.reconcile('message', 'identity', 'operation');
  assert.deepEqual(await f.apps[0].requestLimits.acquire('message', 'identity', 'new'), { ok: false, reason: 'limited' });
  f.advance(1000); const next = await f.apps[0].requestLimits.acquire('message', 'identity', 'new'); assert.equal(next.ok, true);
  await f.apps[0].requestLimits.release(next.lease);
});

test('F5 API-13 malformed limiter envelopes cannot reach the business callback', async t => {
  const f = await setup(t), before = await f.repository.read();
  for (const malformed of [null, { ok: 'true', lease: {} }, { ok: true, lease: {} }, { ok: false, reason: 'unknown' },
    { ok: true, lease: { category: 'message', identity: 'another-principal', id: 'lease' } }]) {
    f.apps[0].requestLimits = { async acquire() { return malformed; }, async release() { throw new Error('Must not release unverified lease'); }, async reconcile() {} };
    const message = { type: 'message', id: 'malformed', chatId: 'chat:job:master', original: 'must not be saved', photoIds: [], sender: 'user' };
    assert.equal((await f.command(0, message, 'malformed')).status, 503); assert.deepEqual(await f.repository.read(), before);
  }
});

test('F5 API-13 abandoned claims recover after the lease interval and an old release cannot free the replacement',async t=>{
  const f=await setup(t);
  for(const category of ['geocoding','translation','account_access','message','offer','payment']){
    const identity='abandoned-'+category;
    const first=await f.apps[0].requestLimits.acquire(category,identity);
    assert.equal(first.ok,true);
    f.advance(5000);
    assert.equal((await f.apps[1].requestLimits.acquire(category,identity)).reason,'limited');
    f.advance(86400000);
    const second=await f.apps[1].requestLimits.acquire(category,identity);
    assert.equal(second.ok,true);assert.notEqual(first.lease.id,second.lease.id);
    await f.apps[0].requestLimits.release(first.lease);
    assert.equal((await f.apps[0].requestLimits.acquire(category,identity)).reason,'limited');
    await f.apps[1].requestLimits.release(second.lease);
  }
});

test('F5 API-13 an expired suspended request cannot commit after another instance acquires the identity',async t=>{
  const f=await setup(t);f.rules.message.requests=10;
  let entered,resume;const started=new Promise(resolve=>entered=resolve),proceed=new Promise(resolve=>resume=resolve);
  const inspect=f.h.ports.textSafety.inspect;
  f.h.ports.textSafety.inspect=async input=>{if(input.text==='abandoned'){entered();await proceed;}return inspect(input);};
  const command={type:'message',id:'abandoned',chatId:'chat:job:master',original:'abandoned',photoIds:[],sender:'user'};
  const pending=f.command(0,command,'abandoned');await started;
  f.advance(86400000);
  assert.equal((await f.command(1,{...command,id:'replacement',original:'replacement'},'replacement')).status,200);
  resume();assert.notEqual((await pending).status,200);
  const state=await f.repository.read();assert.equal(state.messages.abandoned,undefined);assert.ok(state.messages.replacement);
});

test('F5 API-13 durable fence is evaluated in the same D1 write batch, not only before it',async t=>{
  const f=await setup(t);f.rules.message.requests=10;
  const original=f.first.batch.bind(f.first);let replacement=null;
  f.first.batch=async statements=>{
    if(!replacement&&statements.some(statement=>statement.sql.includes('json_each(rate.value_payload'))){
      f.advance(86400000);
      replacement=await f.apps[1].requestLimits.acquire('message',JSON.stringify(['client','client']),'replacement');
      assert.equal(replacement.ok,true);
    }
    return original(statements);
  };
  const message={type:'message',id:'lost-fence',chatId:'chat:job:master',original:'Late request',photoIds:[],sender:'user'};
  assert.notEqual((await f.command(0,message,'lost-fence')).status,200);
  assert.ok(replacement?.ok);assert.equal((await f.repository.read()).messages['lost-fence'],undefined);
  await f.apps[1].requestLimits.release(replacement.lease);
});
