import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';

test('F5 NOT-05 external notification receives only a recipient-locale-bound resource payload after durable claim', async () => {
  const h = harness();
  await h.ok('master:master', { type: 'preferences', preference: { userId: 'master', role: 'master', channels: ['test-channel'], eventTypes: ['job_published'], soundRequested: true } });
  await h.published();
  await h.ok('master:master', { type: 'locale', locale: 'ru' });
  const source = h.repository.state.events.find(event => event.type === 'job_published');
  let sent;
  h.ports.notifications.deliver = async (delivery, payload) => {
    assert.equal(h.repository.state.deliveries[delivery.id].status, 'pending'); sent = payload; return { ok: true, value: 'delivered' };
  };
  const result = await h.core.dispatchNotification('admin', source.id, 'master', 'test-channel', 'minimal-publication');
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(sent).sort(), ['id', 'type', 'at', 'recipientId', 'recipientRole', 'locale', 'sender', 'soundRequested', 'resource'].sort());
  assert.equal(sent.locale, 'ru'); assert.equal(sent.sender, 'helpy'); assert.equal(sent.soundRequested, true);
  assert.deepEqual(sent.resource, { kind: 'job', id: 'job' });
  for (const excluded of ['proof', 'facts', 'actorId', 'actorRole', 'PRIVATE EXACT ADDRESS', 'publicAddress', 'original', 'photoIds']) assert.ok(!JSON.stringify(sent).includes(excluded));
});

test('F5 NOT-05 support notification never exports the employee identity, message or private case data', async () => {
  const h = harness(); await h.completed();
  await h.ok('master:master', { type: 'request_repayment', id: 'repayment', amount: 100n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'support', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'repayment' });
  await h.ok('admin', { type: 'message', id: 'private-message', chatId: 'support', original: 'SYNTHETIC PRIVATE SUPPORT CONTENT', photoIds: [], sender: 'helpy' });
  await h.ok('master:master', { type: 'preferences', preference: { userId: 'master', role: 'master', channels: ['test-channel'], eventTypes: ['chat_message'], soundRequested: false } });
  const source = h.repository.state.events.find(event => event.type === 'chat_message' && event.subjectId === 'private-message');
  let payload;
  h.ports.notifications.deliver = async (_delivery, value) => { payload = value; return { ok: true, value: 'delivered' }; };
  assert.equal((await h.core.dispatchNotification('admin', source.id, 'master', 'test-channel', 'support-notice')).ok, true);
  assert.equal(payload.sender, 'helpy'); assert.deepEqual(payload.resource, { kind: 'support', id: 'support' });
  for (const excluded of ['SYNTHETIC PRIVATE SUPPORT CONTENT', 'actorId', 'admin', 'proof', 'facts', 'amount']) assert.ok(!JSON.stringify(payload).includes(excluded));
});

test('F5 NOT-03/05 recipient locale and sound are reloaded after claim; preference withdrawal prevents the external call', async () => {
  for (const withdraw of [false, true]) {
    const h = harness();
    await h.ok('master:master', { type: 'preferences', preference: { userId: 'master', role: 'master', channels: ['test-channel'], eventTypes: ['job_published'], soundRequested: true } });
    await h.published(); const source = h.repository.state.events.find(event => event.type === 'job_published');
    const claim = h.repository.claimDelivery.bind(h.repository);
    h.repository.claimDelivery = async id => {
      const result = await claim(id);
      await h.ok('master:master', { type: 'locale', locale: 'th' });
      await h.ok('master:master', { type: 'preferences', preference: { userId: 'master', role: 'master', channels: withdraw ? [] : ['test-channel'], eventTypes: ['job_published'], soundRequested: false } });
      return result;
    };
    let calls = 0;
    h.ports.notifications.deliver = async (_delivery, payload) => { calls++; assert.equal(payload.locale, 'th'); assert.equal(payload.soundRequested, false); return { ok: true, value: 'delivered' }; };
    const result = await h.core.dispatchNotification('admin', source.id, 'master', 'test-channel', 'latest-preference');
    assert.equal(result.ok, !withdraw); assert.equal(calls, withdraw ? 0 : 1);
  }
});

test('F5 NOT-01 a previously addressed publication is not delivered after the master is excluded from that job', async () => {
  const h = harness(); await h.published(); await h.offer();
  await h.ok('master:master', { type: 'preferences', preference: { userId: 'master', role: 'master', channels: ['test-channel'], eventTypes: ['job_published'], soundRequested: true } });
  const event = h.repository.state.events.find(value => value.type === 'job_published');
  await h.ok('master:master', { type: 'terminate_negotiation', jobId: 'job', masterId: 'master', confirmed: true, reason: 'Confirmed fixture refusal' });
  let calls = 0;
  h.ports.notifications.deliver = async () => { calls++; return { ok: true, value: 'delivered' }; };
  const result = await h.core.dispatchNotification('admin', event.id, 'master', 'test-channel', 'obsolete-publication');
  assert.equal(result.ok, false); assert.equal(result.error.code, 'RouteUnavailable'); assert.equal(calls, 0);
});
