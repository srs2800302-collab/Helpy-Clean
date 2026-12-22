import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';

test('F5 TR-02 a reliably matching saved language returns its unchanged original with zero external calls even during provider outage', async () => {
  const h = harness(); await h.published(); await h.offer();
  const sent = await h.message('client:client', 'Original English');
  const id = sent.outcome.message.id, original = sent.outcome.message.original;
  h.setTranslatorFailure(true);
  const calls = h.translationCalls;
  const value = await h.core.translateMessage('master:master', id, 'en');
  assert.deepEqual(value, { ok: true, value: { original, translated: original, locale: 'en' } });
  assert.equal(h.translationCalls, calls);
  assert.equal((await h.core.translateMessage('stranger:client', id, 'en')).ok, false);
  assert.equal(h.translationCalls, calls);
});

test('F5 TR-06 revocation while the provider is translating prevents the late saved-message result from being returned', async () => {
  const h = harness(); await h.published(); await h.offer(); const sent = await h.message('client:client', 'Original');
  let revoked = false;
  const ports = { ...h.ports, auth: { ...h.ports.auth, authenticate: session => revoked ? Promise.resolve({ ok: false, error: { code: 'Unauthorized', detail: 'revoked' } }) : h.ports.auth.authenticate(session) },
    translation: { ...h.ports.translation, async translate() { revoked = true; return { ok: true, value: 'MUST NOT LEAK' }; } } };
  const result = await new DomainCore(ports).translateMessage('master:master', sent.outcome.message.id, 'ru');
  assert.equal(result.ok, false); assert.equal(result.error.code, 'Unauthorized');
});

test('F5 TR-02 unknown source language is not guessed from an interface locale', async () => {
  const h = harness(); await h.published(); await h.offer();
  const sent = await h.message('client:client', '?Unknown source');
  assert.equal(sent.outcome.message.originalLanguage, null);
  const calls = h.translationCalls;
  assert.equal((await h.core.translateMessage('master:master', sent.outcome.message.id, 'en')).ok, true);
  assert.equal(h.translationCalls, calls + 1);
});

test('F5 TR-04/06 the existing Admin draft translation also rechecks permission before returning a late provider candidate', async () => {
  const h = harness(); let revoked = false;
  const core = new DomainCore({ ...h.ports,
    auth: { ...h.ports.auth, authenticate: session => revoked ? Promise.resolve({ ok: false, error: { code: 'Unauthorized', detail: 'revoked' } }) : h.ports.auth.authenticate(session) },
    translation: { ...h.ports.translation, async translate() { revoked = true; return { ok: true, value: 'MUST NOT RETURN' }; } } });
  const result = await core.draftTranslation('admin', 'Synthetic catalogue draft', 'en', 'ru');
  assert.equal(result.ok, false); assert.equal(result.error.code, 'Unauthorized'); assert.ok(!JSON.stringify(result).includes('MUST NOT RETURN'));
});
