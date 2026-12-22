import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationWorkspace } from '../src/application/conversation-workspace.ts';
import { ApiClientFailure } from '../src/application/catalog-workspace.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));
const key = 'request:contact';
function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  const calls = [];
  const request = { id: 'contact', userId: 'client', userRole: 'client', reason: 'Исходная причина', originalLanguage: 'ru', photoIds: [], status: 'opened', chatId: 'support' };
  const dialog = { id: 'support', context: 'support', basis: 'contact', basisId: 'contact', canSend: true };
  const data = { requests: [request], error: null, translate: null };
  const api = {
    async query(value) {
      switch (value.type) {
        case 'dialogs': return { type: 'dialogs', dialogs: [dialog] };
        case 'support_requests':
          if (data.error) throw data.error;
          return { type: 'support_requests', requests: structuredClone(data.requests) };
        case 'chat_history': return { type: 'chat_history', messages: [] };
        default: throw new Error(value.type);
      }
    },
    async supportRequestTranslation(id, locale) {
      const current = structuredClone(data.requests.find(item => item.id === id));
      calls.push({ id, locale, original: current.reason });
      const result = { original: current.reason, translated: `${locale}:${current.reason}`, locale, originalLanguage: current.originalLanguage };
      return data.translate ? data.translate(result) : result;
    },
  };
  return { state: new ConversationWorkspace(api), data, calls };
}

test('P01 A2: unchanged reason survives list, dialog, back, repeated open and ordinary refresh', async () => {
  const { state, calls } = fixture();
  await state.load(); await settle();
  const first = calls.length;
  await state.open('support'); await settle();
  const opened = calls.length;
  state.leave(); await settle();
  const left = calls.length;
  console.log(JSON.stringify({ kind: 'reason_navigation', first, opened, left }));
  assert.deepEqual([first, opened, left], [1, 1, 1]);
  await state.open('support'); await state.load(true); state.leave(); await settle();
  assert.equal(calls.length, 1);
  assert.equal(state.translations.get(key), 'en:Исходная причина');
});

test('P01 A2: a translation in flight is reused across dialog navigation', async () => {
  const { state, data, calls } = fixture();
  const gate = deferred();
  data.translate = async result => { await gate.promise; return result; };
  await state.load(); await settle();
  await state.open('support'); state.leave();
  gate.resolve(); await settle(); await settle();
  assert.equal(calls.length, 1);
  assert.equal(state.translations.get(key), 'en:Исходная причина');
});

test('P01 A2: changing the original, source language or identity invalidates the corresponding cache', async () => {
  const { state, data, calls } = fixture();
  await state.load(); await settle();
  data.requests = [{ ...data.requests[0], reason: 'Новая причина' }];
  await state.load(true); await settle();
  assert.equal(state.translations.get(key), 'en:Новая причина');
  data.requests = [{ ...data.requests[0], originalLanguage: 'en' }];
  await state.load(true); await settle();
  assert.equal(state.translations.get(key), 'Новая причина');
  assert.equal(calls.length, 2);
  data.requests = [{ ...data.requests[0], originalLanguage: 'ru', userId: 'other' }];
  await state.load(true); await settle();
  assert.equal(calls.length, 3);
  data.requests = [{ ...data.requests[0], reason: 'Изменённая причина' }];
  state.presentRequest(data.requests[0]);
  await state.load(); await settle();
  assert.equal(state.translations.get(key), 'en:Изменённая причина');
});

test('P01 A2: old language response cannot overwrite a newer language, including switching back', async () => {
  const { state, data, calls } = fixture();
  const gate = deferred(); let first = true;
  data.translate = async result => { if (first) { first = false; await gate.promise; return { ...result, translated: 'obsolete' }; } return result; };
  await state.load(); state.setLanguage('th'); state.setLanguage('en');
  gate.resolve(); await settle(); await settle();
  assert.deepEqual(calls.map(call => call.locale), ['en', 'en']);
  assert.equal(state.translations.get(key), 'en:Исходная причина');
  state.setLanguage('th'); await settle();
  assert.equal(state.translations.get(key), 'th:Исходная причина');
});

test('P01 A2: clearing the session, denied list and removed requests purge reason and source-language caches', async () => {
  const { state, data, calls } = fixture();
  await state.load(); await settle();
  data.error = new ApiClientFailure('api', 'Forbidden');
  await state.load(); await settle();
  assert.equal(state.requests.length, 0);
  assert.equal(state.translations.has(key), false);
  assert.equal(state.requestLanguages.has('contact'), false);
  data.error = null; await state.load(); await settle();
  assert.equal(calls.length, 2);
  data.requests = []; await state.load(); await settle();
  assert.equal(state.translations.has(key), false);
  assert.equal(state.requestLanguages.has('contact'), false);
  state.clear(); assert.equal(state.translations.size, 0);
});

test('P01 A2: late replies after logout or original removal do not repopulate the cache', async () => {
  for (const logout of [true, false]) {
    const { state, data, calls } = fixture(); const gate = deferred();
    data.translate = async result => { await gate.promise; return result; };
    await state.load();
    if (logout) state.clear(); else { data.requests = []; await state.load(); }
    gate.resolve(); await settle(); await settle();
    assert.equal(state.translations.size, 0);
    assert.equal(state.requestLanguages.size, 0);
    assert.equal(calls.length, 1);
  }
});

test('P01 A2: pending translations retry on refresh; network failures persist until explicit retry', async () => {
  const { state, data, calls } = fixture();
  data.translate = () => { throw new ApiClientFailure('api', 'TranslationPending'); };
  await state.load(); await settle();
  assert.equal(state.translationFailures.size, 0);
  data.translate = () => { throw new ApiClientFailure('network'); };
  await state.load(); await settle();
  assert.equal(state.translationFailures.has(key), true);
  await state.open('support'); state.leave(); await settle();
  assert.equal(calls.length, 2);
  data.translate = null; state.retryTranslation(key); await settle();
  assert.equal(calls.length, 3);
  assert.equal(state.translations.has(key), true);
});

test('P01 A2: forbidden reason cannot trigger recursive reloads; unauthorized clears the session state', async () => {
  const { state, data, calls } = fixture();
  data.translate = () => { throw new ApiClientFailure('api', 'Forbidden'); };
  await state.load(); await settle(); await settle();
  assert.equal(calls.length, 1);
  assert.equal(state.translations.has(key), false);
  data.translate = () => { throw new ApiClientFailure('api', 'Unauthorized'); };
  await state.load(); await settle();
  assert.equal(state.status, 'accessDenied');
  assert.equal(state.requests.length, 0);
  assert.equal(state.translations.size, 0);
});

test('P01 A2: a hidden dialog page does not translate on refresh or language change; inbox only translates its visible request', async () => {
  const { state, data, calls } = fixture();
  data.requests.push({ ...data.requests[0], id: 'other', reason: 'Другая причина' });
  state.setTranslationScope(false, null);
  await state.load(); await settle();
  state.setLanguage('th'); await settle();
  assert.equal(calls.length, 0);
  state.setTranslationScope(false, 'other'); await settle();
  assert.deepEqual(calls.map(call => call.id), ['other']);
  state.setTranslationScope(false, null); await settle();
  state.setTranslationScope(true, null); await settle();
  assert.deepEqual(calls.map(call => call.id), ['other', 'contact']);
  assert.equal(state.translations.get('request:other'), 'th:Другая причина');
});

test('P01 A2: leaving the dialog page invalidates an in-flight translation and prevents hidden retries', async () => {
  const { state, data, calls } = fixture();
  const gate = deferred(); data.translate = async result => { await gate.promise; return result; };
  await state.load(); await settle();
  state.setTranslationScope(false, null);
  gate.resolve(); await settle(); await settle();
  assert.equal(calls.length, 1);
  assert.equal(state.translations.size, 0);
  await state.load(true); await settle();
  assert.equal(calls.length, 1);
  state.setTranslationScope(true, null); await settle();
  assert.equal(calls.length, 2);
  assert.equal(state.translations.get(key), 'en:Исходная причина');
});

test('P01 A2: message translation is admitted only by the dialog page and cannot publish after it closes', async () => {
  const { state, calls } = fixture();
  const gate = deferred(), message = { id: 'm', chatId: 'support', original: 'Сообщение', originalLanguage: 'ru', sender: 'user', photoIds: [] };
  let messageCalls = 0;
  const query = state.api.query.bind(state.api);
  state.api.query = input => input.type === 'chat_history' ? Promise.resolve({type: 'chat_history', messages:[message]}) : query(input);
  state.api.messageTranslation = async (_, locale) => { messageCalls++; await gate.promise; return { original:message.original, translated:`${locale}:${message.original}`, locale }; };
  await state.load(); await state.open('support'); await settle();
  assert.equal(messageCalls, 1);
  state.setTranslationScope(false, null); gate.resolve(); await settle();
  assert.equal(state.translations.has('m'), false);
  assert.equal(messageCalls, 1);
  state.setLanguage('th'); await settle();
  assert.equal(messageCalls, 1); assert.equal(calls.length, 1);
  state.setTranslationScope(true, null); await settle();
  assert.equal(messageCalls, 2); assert.equal(state.translations.get('m'), 'th:Сообщение');
});
