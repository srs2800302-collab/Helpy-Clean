import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { detectManualLanguage } from './f5-manual-language.mjs';
import { startStand } from './f5-stand.mjs';

const samples = [
  ['th', 'ตรวจสอบการส่งข้อความ'],
  ['ru', 'проверка отправки'],
  ['en', 'Hello master'],
  ['th', 'เครื่องปรับอากาศเสีย 2 เครื่อง'],
  ['ru', 'Нужно проверить 2 кондиционера.'],
  ['en', 'Please check 2 air conditioners.'],
  ['ru', 'Ёлка'],
  ['und', '12345 !!!'],
  ['und', '🙂'],
  ['und', ''],
  ['und', 'Hello мастер'],
  ['und', 'ข้อความ hello'],
  ['und', '日本語'],
  ['und', 'Українська мова'],
  ['und', 'Bonjour été'],
];
for (const [language, original] of samples) {
  test(`D02/2 fixture classification ${JSON.stringify(original)}`, async () => {
    assert.deepEqual(await detectManualLanguage(original), {
      ok: true, value: { language, reliable: language !== 'und' },
    });
  });
}

test('D02/2 HTTP manual stand persists detected original and skips matching translation', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-d02-manual-'));
  let stand;
  t.after(async () => { try { await stand?.stop(); } finally { await rm(directory, { recursive: true, force: true }); } });
  const previous = process.env.HELPY_F5_MANUAL_ACCEPTANCE;
  process.env.HELPY_F5_MANUAL_ACCEPTANCE = 'true';
  try { stand = await startStand(directory); }
  finally {
    if (previous === undefined) delete process.env.HELPY_F5_MANUAL_ACCEPTANCE;
    else process.env.HELPY_F5_MANUAL_ACCEPTANCE = previous;
  }
  const admin = (await stand.control('session', { fixture: 'superadmin' })).token;
  const client = (await stand.control('session', { fixture: 'client' })).token;
  const master = (await stand.control('session', { fixture: 'master' })).token;
  async function post(route, token, body) {
    const response = await fetch(`${stand.origin}/api/v1/${route}`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
    });
    const result = await response.json();
    assert.equal(response.status, 200, `${route}: ${result.error?.code ?? response.status}`);
    assert.equal(result.ok, true);
    return result.value;
  }
  const command = (token, input) => post('commands', token, { operationId: `d02-op-${input.id}`, command: input });
  for (const [language, original] of [...samples.slice(0, 3), ['und', '12345 !!!']]) {
    const id = `d02-msg-${language}`;
    await command(admin, { type: 'message', id, chatId: 'fixture-support', original, photoIds: [], sender: 'helpy' });
    const history = await post('queries', master, { query: { type: 'chat_history', chatId: 'fixture-support' } });
    const message = history.messages.find(item => item.id === id);
    assert.equal(message.original, original);
    assert.equal(message.originalLanguage, language === 'und' ? null : language);
    if (language !== 'und') {
      const same = await post('translations/message', master, { messageId: id, target: language });
      assert.equal(same.translated, original);
    }
  }
  await post('commands', master, { operationId: 'close-fixture-support', command: {type: 'close_support', chatId: 'fixture-support'} });
  for (const [role, token] of [['client', client], ['master', master]]) {
    for (const [language, original] of [...samples.slice(0, 3), ['und', '12345 !!!']]) {
      const id = `d02-${role}-${language}`;
      await command(token, { type: 'request_support', id, reason: original, photoIds: [], attachmentSetId: null });
      const requests = await post('queries', admin, { query: { type: 'support_requests' } });
      const request = requests.requests.find(item => item.id === id);
      assert.equal(request.reason, original);
      assert.equal(request.originalLanguage, language === 'und' ? null : language);
      if (language !== 'und') {
        const same = await post('translations/support-request', admin, { requestId: id, target: language });
        assert.equal(same.translated, original);
        assert.equal(same.originalLanguage, language);
      }
      await post('commands', token, { operationId: `withdraw-${id}`, command: {type: 'withdraw_support_request', requestId: id} });
    }
  }

});
