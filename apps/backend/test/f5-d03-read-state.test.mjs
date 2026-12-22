import {repaymentFormats} from '../dist/infrastructure/payment-formats.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { harness, admin } from './f2-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { query } from '../dist/application/queries.js';
import { validateReadReceipts } from '../dist/application/notification-read.js';
import { validateLogicalState } from '../dist/application/logical-transfer.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { handleHttp } from '../dist/transport/http-handler.js';
import { isApiQueryValue, isApiQuery, isApiCommand } from '@helpy/contracts';

const readQuery = extra => ({ type: 'read_state', eventIds: [], inboxIds: [], ...extra });
const chatRead = (chatId, ...messageIds) => ({ type: 'mark_chat_read', chatId, messageIds });
const inboxRead = (eventIds, inboxIds = []) => ({ type: 'mark_inbox_read', eventIds, inboxIds });
const support = async (h, role, suffix) => {
  const actor = `${role}:${role}`, chat = `chat-${suffix}`, request = `request-${suffix}`;
  await h.ok(actor, { type: 'request_support', id: request, reason: 'Synthetic request', photoIds: [], attachmentSetId: null });
  await h.ok('admin', { type: 'support', id: chat, userId: role, userRole: role, basis: 'contact', basisId: request });
  return chat;
};
const send = (h, actor, chatId, id) => h.ok(actor, { type: 'message', chatId, id, original: 'Synthetic message', photoIds: [], sender: actor === 'admin' ? 'helpy' : 'user' });
const read = async (h, actor, input = readQuery()) => {
  const result = await query(h.repository, h.ports.auth, h.clock, actor, input, h.ports);
  assert.equal(result.ok, true, result.error?.code); assert.ok(isApiQueryValue(result.value)); return result.value;
};
const source = (h, id) => h.repository.state.events.find(e => e.type === 'chat_message' && e.subjectId === id).id;
const receiptCount = h => h.repository.state.events.filter(e => e.proof?.kind === 'read_receipt').length;

for (const role of ['client', 'master']) test(`D03/D04 ${role}: exact displayed subset, equal timestamps, late arrivals, independent dialogs and idempotent retry`, async () => {
  const h = harness(), actor = `${role}:${role}`;
  const b = await support(h, role, 'b'); await send(h, 'admin', b, 'other');
  await h.ok(actor, { type: 'close_support', chatId: b });
  const a = await support(h, role, 'a');
  await send(h, 'admin', a, 'z-first'); await send(h, 'admin', a, 'a-second');
  await send(h, actor, a, 'own');
  const initial = await read(h, actor, readQuery({ chatId: a, eventIds: [source(h, 'z-first'), source(h, 'a-second'), source(h, 'own')] }));
  assert.equal(initial.unreadCount, 3);
  assert.deepEqual(initial.dialogs, [{ chatId: b, unreadCount: 1, firstUnreadMessageId: 'other' }, { chatId: a, unreadCount: 2, firstUnreadMessageId: 'z-first' }]);
  assert.deepEqual(initial.chatMessages, [{ id: 'z-first', read: false }, { id: 'a-second', read: false }]);
  assert.equal(initial.events.length, 2);
  await read(h, actor, { type: 'chat_history', chatId: a });
  assert.equal((await read(h, actor)).unreadCount, 3);
  await send(h, 'admin', a, 'late');
  const before = structuredClone(h.repository.state.events);
  const first = await h.ok(actor, chatRead(a, 'a-second'), 'read-second');
  assert.deepEqual(await h.core.execute(actor, 'read-second', chatRead(a, 'a-second')), { ok: true, value: first });
  await h.ok(actor, chatRead(a, 'a-second'), 'read-again');
  assert.equal(receiptCount(h), 1);
  const remaining = await read(h, actor, readQuery({ chatId: a }));
  assert.deepEqual(remaining.dialogs, [{ chatId: b, unreadCount: 1, firstUnreadMessageId: 'other' }, { chatId: a, unreadCount: 2, firstUnreadMessageId: 'z-first' }]);
  assert.deepEqual(remaining.chatMessages, [{ id: 'z-first', read: false }, { id: 'a-second', read: true }, { id: 'late', read: false }]);
  assert.deepEqual(h.repository.state.events.slice(0, before.length), before);
  await h.ok(actor, chatRead(a, 'z-first', 'late'));
  assert.deepEqual((await read(h, actor)).dialogs, [{ chatId: b, unreadCount: 1, firstUnreadMessageId: 'other' }]);
  validateReadReceipts(h.repository.state);
});

test('D03/D04 rejects foreign, own, cross-chat, duplicate and oversized IDs without partial read', async () => {
  const h = harness(), a = await support(h, 'client', 'client'), b = await support(h, 'master', 'master');
  await send(h, 'admin', a, 'a'); await send(h, 'admin', b, 'b'); await send(h, 'client:client', a, 'own');
  const initial = structuredClone(h.repository.state);
  const wrong = [chatRead(a, 'a', 'b'), chatRead(a, 'own'), chatRead(a, 'a', 'a'), chatRead(a), chatRead(a, ...Array.from({ length: 51 }, (_, i) => `fake-${i}`)), inboxRead([source(h, 'a')])];
  for (const input of wrong) assert.equal((await h.core.execute('client:client', `reject-${wrong.indexOf(input)}`, input)).ok, false);
  assert.equal((await h.core.execute('stranger:client', 'foreign', chatRead(a, 'a'))).ok, false);
  assert.deepEqual(h.repository.state, initial);
  const foreign = await read(h, 'stranger:client', readQuery({ eventIds: [source(h, 'a')] }));
  assert.equal(foreign.events.length, 0); assert.equal(foreign.dialogs.length, 0);
});

test('D03 Admin: per employee reads, permissions and existing action counter remain independent', async () => {
  const h = harness(), auth = h.ports.auth.authenticate; let allowed = true;
  h.ports.auth.authenticate = async session => session === 'staff' ? { ok: true, value: { ...admin, userId: 'staff', permissions: allowed ? ['support'] : [] } } : auth(session);
  h.ports.directory.admins = async () => ['admin', 'staff'];
  const chat = await support(h, 'client', 'admin');
  await send(h, 'client:client', chat, 'incoming');
  const work = (await read(h, 'admin', { type: 'session' })).work.support;
  assert.equal(work, 1);
  assert.equal((await read(h, 'admin')).dialogs[0].unreadCount, 1);
  assert.equal((await read(h, 'staff')).dialogs[0].unreadCount, 1);
  const result = await h.ok('admin', chatRead(chat, 'incoming'), 'read-admin');
  assert.deepEqual((await read(h, 'admin')).dialogs, []);
  assert.equal((await read(h, 'admin', { type: 'session' })).work.support, work);
  assert.equal((await read(h, 'staff')).dialogs[0].unreadCount, 1);
  await h.ok('staff', chatRead(chat, 'incoming'), 'staff-read');
  allowed = false;
  assert.deepEqual((await read(h, 'staff')).dialogs, []);
  assert.equal((await h.core.execute('staff', 'staff-read', chatRead(chat, 'incoming'))).ok, false);
  allowed = true;
  await send(h, 'client:client', chat, 'later');
  assert.equal((await read(h, 'staff')).dialogs[0].firstUnreadMessageId, 'later');
  assert.deepEqual(await h.core.execute('admin', 'read-admin', chatRead(chat, 'incoming')), { ok: true, value: result });
  assert.equal((await read(h, 'admin')).dialogs[0].firstUnreadMessageId, 'later');
  await send(h, 'admin', chat, 'reply');
  assert.equal((await read(h, 'admin', { type: 'session' })).work.support, 0);
  assert.equal((await read(h, 'admin')).dialogs[0].unreadCount, 1);
});

test('D03 order chats: both directions, separate masters, exact counts independent of Inbox pagination', async () => {
  const h = harness(); await h.published(); await h.offer(); await h.offer('job','master2');
  const a = 'chat:job:master', b = 'chat:job:master2';
  for (let i = 0; i < 6; i++) await send(h, 'master:master', a, `master-${i}`);
  await send(h, 'master2:master', b, 'other-master'); await send(h, 'client:client', a, 'client-reply');
  const page = await read(h, 'client:client', { type: 'platform_inbox', cursor: null, limit: 1 });
  assert.equal(page.events.length + page.messages.length, 1);
  const status = await read(h, 'client:client');
  assert.deepEqual(status.dialogs, [{ chatId: a, unreadCount: 6, firstUnreadMessageId: 'master-0' }, { chatId: b, unreadCount: 1, firstUnreadMessageId: 'other-master' }]);
  assert.deepEqual((await read(h, 'master:master')).dialogs, [{ chatId: a, unreadCount: 1, firstUnreadMessageId: 'client-reply' }]);
  await h.ok('client:client', chatRead(a, 'master-0', 'master-1'));
  assert.equal((await read(h, 'client:client')).dialogs[0].unreadCount, 4);
  assert.equal((await read(h, 'master:master')).dialogs[0].unreadCount, 1);
});

test('D03 standalone event and direct Inbox read are independent from delivery, chat and history', async () => {
  const h = harness(); await h.published(); const chat = await support(h, 'master', 'standalone');
  await send(h, 'admin', chat, 'incoming');
  await h.ok('admin', { type: 'inbox', id: 'notice', recipientId: 'master', original: 'Synthetic notice' });
  const published = h.repository.state.events.find(e => e.type === 'job_published').id;
  const actor = 'master:master', baseline = await read(h, actor, readQuery({ eventIds: [published], inboxIds: ['notice'] }));
  assert.equal(baseline.unreadCount, 3);
  const delivery = await h.core.dispatchNotification('admin', source(h, 'incoming'), 'master', 'test-channel', 'dispatch');
  assert.equal(delivery.ok, true); const deliveries = structuredClone(h.repository.state.deliveries);
  assert.equal((await read(h, actor)).unreadCount, 3);
  await h.ok(actor, inboxRead([published], ['notice']));
  const after = await read(h, actor, readQuery({ eventIds: [published], inboxIds: ['notice'] }));
  assert.equal(after.unreadCount, 1); assert.equal(after.events[0].read, true); assert.equal(after.inboxMessages[0].read, true);
  assert.equal(after.dialogs[0].unreadCount, 1); assert.deepEqual(h.repository.state.deliveries, deliveries);
  const page = await read(h, actor, { type: 'platform_inbox', cursor: null, limit: 50 });
  assert.ok(page.events.some(item => item.id === published)); assert.ok(page.messages.some(item => item.id === 'notice'));
});

test('D03 SQLite restart, HTTP, lost acknowledgement and logical proof integrity', async t => {
  const h = harness(), chat = await support(h, 'client', 'persistent');
  await send(h, 'admin', chat, 'a'); await send(h, 'admin', chat, 'b');
  const dir = await mkdtemp(path.join(tmpdir(), 'd03-read-')), file = path.join(dir, 'state.sqlite');
  let db = new LocalDatabase(file, { f5: true });
  t.after(async () => { if (db.sqlite.isOpen) db.close(); await rm(dir, { recursive: true, force: true }); });
  let repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  let ports = { ...h.ports, repository }, core = new DomainCore(ports);
  const http = (actor, route, body) => handleHttp({ method: 'POST', path: `/api/v1/${route}`, headers: { authorization: `Bearer ${actor}`, 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify(body)) }, { core, ports });
  const request = { operationId: 'read-http', command: chatRead(chat, 'a') };
  assert.ok(isApiCommand(request.command)); assert.ok(isApiQuery(readQuery()));
  db.loseAck = true;
  await http('client:client', 'commands', request);
  const replay = await http('client:client', 'commands', request); assert.equal(replay.status, 200);
  const before = await repository.read(); assert.equal(before.events.filter(e => e.proof?.kind === 'read_receipt').length, 1);
  db.close(); db = new LocalDatabase(file, { f5: true, openExisting: true }); repository = new D1AtomicRepository(db);
  ports = { ...ports, repository }; core = new DomainCore(ports);
  const state = await http('client:client', 'queries', { query: readQuery({ chatId: chat }) });
  assert.equal(state.status, 200); assert.ok(isApiQueryValue(state.body.value)); assert.equal(state.body.value.unreadCount, 1);
  assert.deepEqual(state.body.value.chatMessages, [{ id: 'a', read: true }, { id: 'b', read: false }]);
  assert.deepEqual(await repository.read(), before); validateLogicalState(before, h.clock, [], repaymentFormats);
  const invalid = structuredClone(before); invalid.events.find(e => e.proof?.kind === 'read_receipt').proof.eventIds = ['missing'];
  assert.throws(() => validateReadReceipts(invalid));
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('D03 changing role on the same account does not acknowledge the other role', async () => {
  const h = harness(); h.repository.state.users.client.masterActive = true;
  const a = await support(h, 'client', 'client-role');
  await h.ok('client:master', { type: 'request_support', id: 'master-role-request', reason: 'Synthetic request', photoIds: [], attachmentSetId: null });
  const b = 'master-role-chat';
  await h.ok('admin', { type: 'support', id: b, userId: 'client', userRole: 'master', basis: 'contact', basisId: 'master-role-request' });
  await send(h, 'admin', a, 'client-message'); await send(h, 'admin', b, 'master-message');
  assert.deepEqual((await read(h, 'client:client')).dialogs, [{ chatId: a, unreadCount: 1, firstUnreadMessageId: 'client-message' }]);
  assert.deepEqual((await read(h, 'client:master')).dialogs, [{ chatId: b, unreadCount: 1, firstUnreadMessageId: 'master-message' }]);
  assert.equal((await h.core.execute('client:master', 'wrong-role', chatRead(a, 'client-message'))).ok, false);
  await h.ok('client:client', chatRead(a, 'client-message'));
  assert.equal((await read(h, 'client:client')).unreadCount, 0);
  assert.equal((await read(h, 'client:master')).unreadCount, 1);
});
