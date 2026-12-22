import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationWorkspace } from '../src/application/conversation-workspace.ts';
import { ApiClientFailure } from '../src/application/catalog-workspace.ts';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const dialog = id => ({ id, context: 'support', mode: 'support', jobId: null,
    basis: 'contact', basisId: `request-${id}`, userRole: 'client',
    canSend: true, canPhoto: true, canTerminate: false, canClose: true,
    deadline: null, reminderAt: null, languageNotice: null, lastMessageAt: null });
  const dialogs = [dialog('a'), dialog('b')];
  const histories = { a: [], b: [] };
  const media = { photos: [], drafts: [] };
  let pendingRead = null, pendingMedia = null, reads = 0, fail = false;
  const incoming = (id, chatId = 'a') => {
    const message = { id, chatId, authorId: 'client', sender: 'user', original: `text ${id}`,
      originalLanguage: 'en', photoIds: [`photo-${id}`], at: 1 };
    histories[chatId].push(message);
    return message;
  };
  const api = {
    open() {}, async translate() { return ''; },
    async query(value) {
      if (value.type === 'dialogs') return { type: 'dialogs', dialogs: structuredClone(dialogs) };
      if (value.type === 'support_requests') return { type: 'support_requests', requests: [] };
      assert.equal(value.type, 'chat_history'); reads++;
      const response = { type: 'chat_history', messages: structuredClone(histories[value.chatId]) };
      if (pendingRead) {
        const hold = pendingRead; pendingRead = null; hold.started.resolve();
        await hold.release.promise;
      }
      return response;
    },
    async pendingMedia() {
      const response = structuredClone(media);
      if (pendingMedia) {
        const hold = pendingMedia; pendingMedia = null; hold.started.resolve();
        await hold.release.promise;
      }
      return response;
    },
    async command(envelope) {
      if (fail) throw new ApiClientFailure('network', undefined, true);
      const command = envelope.command;
      if (command.type === 'message') {
        histories[command.chatId].push({ id: command.id, chatId: command.chatId,
          authorId: 'admin', sender: 'helpy', original: command.original,
          originalLanguage: 'en', photoIds: command.photoIds, at: 2 });
        media.photos = [];
      } else if (command.type === 'close_support') {
        Object.assign(dialogs[0], { canSend: false, canPhoto: false, canClose: false });
      } else assert.fail('Unexpected command');
      return { kind: 'recorded', id: null };
    },
    async uploadPhoto(id, operationId, reference) {
      if (fail) throw new ApiClientFailure('network', undefined, true);
      media.photos.push({ id, operationId, chatId: reference.id, registered: true });
    },
    async retryPhoto(id) { media.photos.find(photo => photo.id === id).registered = true; },
    async discardPhoto(id) { media.photos = media.photos.filter(photo => photo.id !== id); }
  };
  const hold = () => ({ started: deferred(), release: deferred() });
  return { api, media, incoming, reads: () => reads, fail: () => { fail = true; },
    holdRead: () => (pendingRead = hold()), holdMedia: () => (pendingMedia = hold()) };
}

const actions = {
  send: state => state.send(),
  close: state => state.closeSupport(),
  add: state => state.addPhoto(new File([new Uint8Array([1, 2, 3])], 'test.png', { type: 'image/png' })),
  retry: state => state.retryPhoto('attachment'),
  discard: state => state.discardPhoto('attachment'),
  failedSend: state => state.send(),
  failedAdd: state => state.addPhoto(new File([new Uint8Array([1])], 'test.png', { type: 'image/png' }))
};

for (const [action, invoke] of Object.entries(actions)) {
  test(`D04 background history read interrupted by ${action} never blocks subsequent refresh`, { timeout: 5000 }, async () => {
    const f = fixture();
    if (action === 'retry' || action === 'discard') f.media.photos.push({ id: 'attachment', operationId: 'upload', chatId: 'a', registered: action === 'discard' });
    const state = new ConversationWorkspace(f.api);
    await state.load(); await state.open('a'); state.edit('Retained draft');
    const hold = f.holdRead(), stale = state.load(true); await hold.started.promise;
    if (action.startsWith('failed')) f.fail();
    await invoke(state);
    const incoming = f.incoming('new');
    hold.release.resolve(); await stale;
    assert.equal(state.busy, false); assert.equal(state.loading, false);
    const reads = f.reads(); await state.load(true);
    assert.equal(f.reads(), reads + 1, 'poll must reach chat_history after invalidated read');
    assert.deepEqual(state.messages.filter(value => value.id === 'new'), [incoming]);
    if (!['send', 'close'].includes(action)) assert.equal(state.draft, 'Retained draft');
    if (action === 'failedSend') assert.ok(state.pending, 'unknown outcome retains original command');
    if (action === 'retry') assert.equal(state.attachments[0].registered, true);
    if (action === 'discard') assert.equal(state.attachments.length, 0);
  });
}

test('D04 stale read finishing during a newer read does not unlock the newer read', { timeout: 5000 }, async () => {
  const f = fixture(), state = new ConversationWorkspace(f.api);
  await state.load(); await state.open('a');
  state.edit('draft');
  const old = f.holdRead(), stale = state.load(true); await old.started.promise;
  await state.send(); f.incoming('new');
  const current = f.holdRead(), refresh = state.load(true);
  const started = await Promise.race([current.started.promise.then(() => true),
    new Promise(resolve => setImmediate(() => resolve(false)))]);
  if (!started) { old.release.resolve(); await stale; }
  assert.equal(started, true, 'new generation must be able to refresh before stale read returns');
  old.release.resolve(); await stale;
  const reads = f.reads(); await state.load(true);
  assert.equal(f.reads(), reads, 'must not start third read while current read is active');
  current.release.resolve(); await refresh;
  assert.ok(state.messages.some(message => message.id === 'new'));
  assert.ok(state.messages.some(message => message.original === 'draft'));
  await state.load(); assert.equal(f.reads(), reads + 1);
});

test('D04 stale response cannot populate another dialog or a cleared session', { timeout: 5000 }, async () => {
  const f = fixture(), state = new ConversationWorkspace(f.api);
  f.incoming('a-original'); f.incoming('b-original', 'b');
  await state.load(); await state.open('a'); state.edit('a draft');
  const old = f.holdRead(), stale = state.load(true); await old.started.promise;
  await state.open('b'); state.edit('b draft'); old.release.resolve(); await stale;
  assert.equal(state.selected.id, 'b'); assert.equal(state.draft, 'b draft');
  assert.deepEqual(state.messages.map(message => message.id), ['b-original']);
  const next = f.holdRead(), late = state.load(true); await next.started.promise;
  state.clear(); next.release.resolve(); await late;
  assert.equal(state.selected, null); assert.deepEqual(state.messages, []); assert.equal(state.draft, '');
  await state.load(); await state.open('a'); assert.equal(state.draft, '');
});

test('D04 media mutation retains exclusive ownership through attachment reconciliation', { timeout: 5000 }, async () => {
  const f = fixture(), state = new ConversationWorkspace(f.api);
  await state.load(); await state.open('a'); state.edit('draft');
  const hold = f.holdMedia(), operation = actions.add(state); await hold.started.promise;
  try {
    const reads = f.reads(); await state.load(true);
    assert.equal(f.reads(), reads, 'poll must not overlap media reconciliation');
    assert.equal(state.busy, true);
  } finally { hold.release.resolve(); await operation; }
  assert.equal(state.busy, false); assert.equal(state.attachments.length, 1);
  f.incoming('new'); await state.load(); assert.equal(state.messages[0].id, 'new'); assert.equal(state.draft, 'draft');
});
