import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { query } from '../dist/application/queries.js';
import { isApiQueryValue } from '@helpy/contracts';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';

for (const role of ['client', 'master']) {
  test(`D03 ${role}: support opening is retained in history without Inbox or delivery`, async () => {
    const h = harness();
    const session = `${role}:${role}`;
    const read = async input => {
      const result = await query(h.repository, h.ports.auth, h.clock, session, input, h.ports);
      assert.equal(result.ok, true, JSON.stringify(result));
      return result.value;
    };
    const settings = { type: 'notification_settings' };
    const inbox = { type: 'platform_inbox', cursor: null, limit: 1 };
    const defaults = await read(settings);
    assert.ok(!defaults.eventTypes.includes('support_opened'));
    assert.ok(!defaults.preference.eventTypes.includes('support_opened'));
    assert.ok(defaults.preference.eventTypes.includes('chat_message'));
    const legacy = { userId: role, role, channels: ['test-channel'], eventTypes: ['support_opened', 'chat_message'], soundRequested: true };
    await h.ok(session, { type: 'preferences', preference: legacy });
    assert.deepEqual((await read(settings)).preference, { ...legacy, eventTypes: ['chat_message'] });
    assert.deepEqual(h.repository.state.preferences[session], legacy);
    await h.ok(session, { type: 'request_support', id: `request-${role}`, reason: 'Synthetic support request', photoIds: [], attachmentSetId: null });
    await h.ok('admin', { type: 'support', id: `chat-${role}`, userId: role, userRole: role, basis: 'contact', basisId: `request-${role}` });
    const event = h.repository.state.events.find(item => item.type === 'support_opened' && item.subjectId === `chat-${role}`);
    assert.ok(event);
    assert.equal(h.repository.state.supportRequests[`request-${role}`].status, 'opened');
    const canonical = structuredClone(event);
    assert.equal((await read({ ...inbox, eventType: 'support_opened' })).events.length, 0);
    let sent = 0;
    h.ports.notifications.deliver = async () => { sent++; return { ok: true, value: 'delivered' }; };
    const blocked = await h.core.dispatchNotification('admin', event.id, role, 'test-channel', `opening-${role}`);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.code, 'RouteUnavailable');
    assert.equal(sent, 0);
    assert.equal(Object.keys(h.repository.state.deliveries).length, 0);
    await h.ok('admin', { type: 'message', id: `message-${role}`, chatId: `chat-${role}`, original: 'Synthetic reply', photoIds: [], sender: 'helpy' });
    const incoming = h.repository.state.events.find(item => item.type === 'chat_message' && item.subjectId === `message-${role}`);
    assert.ok(incoming);
    const rows = [];
    let cursor = null;
    do {
      const page = await read({ ...inbox, cursor });
      rows.push(...page.events);
      cursor = page.nextCursor;
    } while (cursor);
    assert.ok(!rows.some(item => item.type === 'support_opened'));
    assert.equal(rows.filter(item => item.id === incoming.id).length, 1);
    assert.equal((await h.core.dispatchNotification('admin', incoming.id, role, 'test-channel', `reply-${role}`)).value, 'delivered');
    assert.equal(sent, 1);
    assert.deepEqual(h.repository.state.events.find(item => item.id === canonical.id), canonical);
    assert.equal(isApiQueryValue(await read(settings)), true);
  });
}


test('D03 background delivery ignores openings with legacy preferences and delivers replies once', async t => {
  const h = harness();
  for (const role of ['client', 'master']) {
    const session = `${role}:${role}`;
    await h.ok(session, { type: 'preferences', preference: { userId: role, role, channels: ['test-channel'], eventTypes: ['support_opened', 'chat_message'], soundRequested: true } });
    await h.ok(session, { type: 'request_support', id: `request-${role}`, reason: 'Synthetic support request', photoIds: [], attachmentSetId: null });
    await h.ok('admin', { type: 'support', id: `chat-${role}`, userId: role, userRole: role, basis: 'contact', basisId: `request-${role}` });
    await h.ok('admin', { type: 'message', id: `reply-${role}`, chatId: `chat-${role}`, original: 'Synthetic reply', photoIds: [], sender: 'helpy' });
  }
  const db = new LocalDatabase(':memory:', { f5: true });
  t.after(() => db.close());
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-d03', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  const received = [];
  const ports = { ...h.ports, repository, notifications: { ...h.ports.notifications, async deliver(_delivery, payload) { received.push(payload); return { ok: true, value: 'delivered' }; } } };
  const runner = composeBackground(ports, db, 50);
  await runner.tick();
  await runner.tick();
  assert.deepEqual(received.map(item => [item.recipientRole, item.type]).sort(), [['client', 'chat_message'], ['master', 'chat_message']]);
  const state = await repository.read();
  assert.equal(Object.keys(state.deliveries).length, 2);
  assert.equal(state.events.filter(item => item.type === 'support_opened').length, 2);
});
