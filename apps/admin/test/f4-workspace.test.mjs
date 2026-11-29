import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { JSDOM } from 'jsdom';
import { harness } from '../../backend/test/f2-harness.mjs';
import { createNodeServer } from '../../backend/dist/infrastructure/node-server.js';
import { ApiClientFailure, CatalogWorkspace } from '../src/application/catalog-workspace.ts';
import { BrowserApi } from '../src/infrastructure/browser-api.ts';
import { LanguageSettings } from '../src/application/language-settings.ts';
import { mountAdmin } from '../src/presentation/mount-admin.ts';
import { languages, uiText } from '@helpy/contracts';

async function server(t) {
  const h = harness(), instance = createNodeServer({ ports: h.ports, core: h.core, photos: {} });
  instance.listen(0, '127.0.0.1'); await once(instance, 'listening');
  t.after(() => { instance.closeAllConnections(); instance.close(); });
  return { h, base: `http://127.0.0.1:${instance.address().port}` };
}
test('F4 Admin real HTTP save/approve/publish, server rereads and idempotent retry after a lost response', async t => {
  const { h, base } = await server(t); let lost = true; const ids = [];
  const api = new BrowserApi(async (path, options) => {
    const response = await fetch(new URL(path, base), options);
    if (path.endsWith('/commands')) { ids.push(JSON.parse(options.body).operationId); if (lost) { lost = false; throw new TypeError('lost response'); } }
    return response;
  });
  const workspace = new CatalogWorkspace(api); await workspace.connect('admin');
  assert.equal(workspace.connected, true);
  const candidate = workspace.candidate(); await workspace.save(candidate, candidate);
  assert.equal(workspace.status, 'loadFailed'); assert.ok(workspace.pending);
  const recorded = Object.values(h.repository.state.drafts)[0]; assert.equal(recorded.sequence, 1);
  await workspace.retry(); assert.equal(workspace.pending, null); assert.equal(ids[0], ids[1]); assert.equal(workspace.drafts[0].sequence, 1);
  const key = `${candidate.id}:${candidate.version}`;
  await workspace.execute({ type: 'publish_catalog', key, sequence: 1 }); assert.equal(workspace.status, 'invalidInput');
  const current = workspace.drafts[0];
  await workspace.execute({ type: 'approve_content_set', key, sequence: current.sequence, revisions: current.texts.map(text => ({ textId: text.id, revision: text.revision })), confirmed: true });
  assert.equal(workspace.drafts[0].sequence, 2);
  await workspace.execute({ type: 'publish_catalog', key, sequence: 2 });
  assert.equal(workspace.current.version, 2); assert.equal(workspace.drafts.length, 0);
});

test('F4 Admin conflict loads actual server revision without overwriting another editor', async t => {
  const { base } = await server(t), workspace = new CatalogWorkspace(new BrowserApi((path, options) => fetch(new URL(path, base), options)));
  await workspace.connect('admin'); const draft = workspace.candidate(); await workspace.save(draft, draft);
  const other = new CatalogWorkspace(new BrowserApi((path, options) => fetch(new URL(path, base), options)));
  await other.connect('admin'); await other.save(other.drafts[0], other.drafts[0]);
  await workspace.execute({ type: 'publish_catalog', key: `${draft.id}:${draft.version}`, sequence: 1 });
  assert.equal(workspace.status, 'conflict'); assert.equal(workspace.drafts[0].sequence, 2);
  await workspace.connect('invalid'); assert.equal(workspace.connected, false); assert.equal(workspace.current, null); assert.deepEqual(workspace.drafts, []);
});

test('F4 Browser transport validates nested responses and types network, API, malformed and timeout failures', async () => {
  for (const [transport, kind] of [
    [async () => { throw new TypeError('offline'); }, 'network'],
    [async () => new Response('{'), 'invalid'],
    [async () => Response.json({ ok: true, value: { type: 'public_jobs', jobs: [{ id: 'missing fields' }] } }), 'invalid'],
    [async () => Response.json({ ok: false, error: { code: 'Unauthorized' } }, { status: 401 }), 'api'],
    [async () => new Promise(() => {}), 'timeout'],
  ]) await assert.rejects(new BrowserApi(transport, 10).query({ type: 'public_jobs' }), error => error.kind === kind);
});

test('F4 globe popup order and all six directions immediately rerender dynamic text without API/translation calls', async t => {
  const { base } = await server(t); let calls = 0;
  const workspace = new CatalogWorkspace(new BrowserApi((path, options) => { calls++; return fetch(new URL(path, base), options); })); await workspace.connect('admin');
  for (const source of languages) for (const target of languages.filter(language => language !== source)) {
    const dom = new JSDOM('<div id="app"></div>'); const root = dom.window.document.getElementById('app');
    const settings = new LanguageSettings({ read: () => source, write() {} });
    const dispose = mountAdmin(root, settings, workspace), picker = root.querySelector('.language-picker');
    assert.ok(picker.querySelector('summary svg')); assert.deepEqual([...picker.querySelectorAll('option')].map(option => option.value), languages);
    picker.open = true; const select = picker.querySelector('select'); select.value = target; select.dispatchEvent(new dom.window.Event('change'));
    assert.equal(root.querySelector('h1').textContent, uiText(target, 'catalogTitle')); assert.equal(picker.open, false);
    const name = workspace.current.texts.find(text => text.id === workspace.current.categories[0].title).editions[target].text;
    assert.ok(root.textContent.includes(name)); dispose(); dom.window.close();
  }
  assert.equal(calls, 1);
});

test('F4 delayed Admin response cannot reconnect a signed-out session', async () => {
  let resolve;
  const workspace = new CatalogWorkspace({ open() {}, query() { return new Promise(done => { resolve = done; }); } });
  const pending = workspace.connect('old'); workspace.disconnect(); resolve({ type: 'admin_catalog', current: null, drafts: [] }); await pending;
  assert.equal(workspace.connected, false); assert.equal(workspace.current, null);
});

test('F4 unsaved language edits survive UI language changes and cannot approve/publish the wrong version', async t => {
  const { base } = await server(t);
  const workspace = new CatalogWorkspace(new BrowserApi((path, options) => fetch(new URL(path, base), options)));
  await workspace.connect('admin'); const candidate = workspace.candidate(); await workspace.save(candidate, candidate);
  const dom = new JSDOM('<div id="app"></div>'); t.after(() => dom.window.close());
  const root = dom.window.document.getElementById('app'), settings = new LanguageSettings({ read: () => 'en', write() {} });
  const dispose = mountAdmin(root, settings, workspace); t.after(dispose);
  [...root.querySelectorAll('button')].find(button => button.textContent.includes('2 / 1')).click();
  const input = root.querySelector('textarea[lang=en]'); input.value = 'Edited synthetic text'; input.dispatchEvent(new dom.window.Event('input'));
  assert.equal(root.querySelector('[data-action=publish]').disabled, true);
  for (const locale of ['th', 'en']) { const language = root.querySelector('#interface-language'); language.value = locale; language.dispatchEvent(new dom.window.Event('change')); }
  assert.equal(root.querySelector('textarea[lang=en]').value, 'Edited synthetic text');
  root.querySelector('[data-action=saveDraft]').click();
  for (let i = 0; i < 100 && workspace.drafts[0].sequence !== 2; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(workspace.drafts[0].sequence, 2);
  assert.equal(workspace.drafts[0].texts[0].revision, 2);
  assert.ok(Object.values(workspace.drafts[0].texts[0].editions).every(edition => edition.approvedBy === null));
  assert.equal(root.querySelector('[data-action=publish]').disabled, true);
});

test('F4 requested translation is a separate unapproved candidate and does not mutate the catalogue', async t => {
  const { h, base } = await server(t), api = new BrowserApi((path, options) => fetch(new URL(path, base), options));
  api.open('admin'); const before = await h.repository.read();
  assert.equal(await api.translate('Synthetic text', 'en', 'ru'), 'ru:Synthetic text');
  assert.deepEqual(await h.repository.read(), before); assert.equal(h.translationCalls, 1);
});

for (const type of ['save_catalog', 'approve_text', 'approve_content_set', 'publish_catalog']) {
  test(`O-D02 ${type}: concurrent refresh completes without stranding pending`, async () => {
    let finish;
    const workspace = new CatalogWorkspace({ open() {}, async query() { return { type: 'admin_catalog', current: null, drafts: [] }; }, command() { return new Promise(resolve => { finish = resolve; }); } });
    await workspace.connect('admin');
    const command = workspace.execute({ type, key: 'x:1', sequence: 1 });
    await workspace.refresh(); finish({ kind: 'recorded', id: null }); await command;
    assert.equal(workspace.pending, null); assert.equal(workspace.busy, false); assert.equal(workspace.status, 'saved');
  });
}

for (const code of ['RepositoryUnavailable', 'RepositoryOutcomeUnknown', 'InfrastructureUnavailable']) {
  test(`O-D02 retry preserves operationId after ${code}`, async () => {
    const commands = []; let failed = true;
    const workspace = new CatalogWorkspace({ open() {}, async query() { return { type: 'admin_catalog', current: null, drafts: [] }; }, async command(command) {
      commands.push(structuredClone(command)); if (failed) { failed = false; throw new ApiClientFailure('api', code); } return { kind: 'recorded', id: null };
    } });
    await workspace.connect('admin'); await workspace.execute({ type: 'publish_catalog', key: 'x:1', sequence: 1 });
    assert.ok(workspace.pending); assert.equal(workspace.status, 'loadFailed'); await workspace.retry();
    assert.deepEqual(commands[0], commands[1]); assert.equal(workspace.pending, null); assert.equal(workspace.status, 'saved');
  });
}

for (const outcome of ['success', 'failure']) {
  test(`O-D02 old-session command ${outcome} cannot clear the new session busy/pending/status`, async () => {
    const completions = [];
    const workspace = new CatalogWorkspace({ open() {}, async query() { return { type: 'admin_catalog', current: null, drafts: [] }; }, command() { return new Promise((resolve, reject) => completions.push({ resolve, reject })); } });
    await workspace.connect('old'); const old = workspace.execute({ type: 'publish_catalog', key: 'x:1', sequence: 1 });
    await workspace.connect('new'); assert.equal(workspace.busy, false);
    const fresh = workspace.execute({ type: 'publish_catalog', key: 'y:1', sequence: 1 }), pending = workspace.pending;
    if (outcome === 'success') completions[0].resolve({ kind: 'published', id: null }); else completions[0].reject(new ApiClientFailure('api', 'Unauthorized'));
    await old; assert.equal(workspace.busy, true); assert.equal(workspace.pending, pending); assert.equal(workspace.connected, true); assert.equal(workspace.status, null);
    completions[1].resolve({ kind: 'published', id: null }); await fresh; assert.equal(workspace.busy, false); assert.equal(workspace.pending, null);
  });
}

test('O-D02 refresh never regresses a published version, draft sequence or known draft existence', async () => {
  const h = harness(), draft = { ...structuredClone(h.fixture), status: 'draft', version: 2, sequence: 3 };
  let response = { type: 'admin_catalog', current: h.fixture, drafts: [draft] };
  const workspace = new CatalogWorkspace({ open() {}, async query() { return structuredClone(response); } });
  await workspace.connect('admin');
  for (const drafts of [[], [{ ...draft, sequence: 1 }]]) { response = { ...response, drafts }; await workspace.refresh(); assert.equal(workspace.drafts[0].sequence, 3); }
  response = { type: 'admin_catalog', current: { ...h.fixture, version: 2 }, drafts: [] }; await workspace.refresh();
  assert.equal(workspace.current.version, 2); assert.equal(workspace.drafts.length, 0);
  for (const current of [h.fixture, null]) { response = { ...response, current }; await workspace.refresh(); assert.equal(workspace.current.version, 2); }
});

test('O-D02 editor retains unsaved edits across a conflicting refresh until explicit discard', async t => {
  const { base } = await server(t);
  const make = () => new CatalogWorkspace(new BrowserApi((path, options) => fetch(new URL(path, base), options)));
  const workspace = make(); await workspace.connect('admin'); const candidate = workspace.candidate(); await workspace.save(candidate, candidate);
  const other = make(); await other.connect('admin');
  const dom = new JSDOM('<div id="app"></div>'); t.after(() => dom.window.close());
  const root = dom.window.document.getElementById('app'); const dispose = mountAdmin(root, new LanguageSettings({ read: () => 'en', write() {} }), workspace); t.after(dispose);
  [...root.querySelectorAll('button')].find(button => button.textContent.includes('2 / 1')).click();
  const input = root.querySelector('textarea[lang=en]'); input.value = 'Unsubmitted edit'; input.dispatchEvent(new dom.window.Event('input'));
  await other.save(other.drafts[0], other.drafts[0]); await workspace.refresh();
  assert.equal(workspace.drafts[0].sequence, 2); assert.equal(root.querySelector('textarea[lang=en]').value, 'Unsubmitted edit');
  assert.ok(root.querySelector('[data-action=reloadServer]')); assert.equal(root.querySelector('[data-action=publish]').disabled, true);
  dom.window.confirm = () => true;
  root.querySelector('[data-action=reloadServer]').click();
  assert.notEqual(root.querySelector('textarea[lang=en]').value, 'Unsubmitted edit');
  assert.equal(root.querySelector('#catalog-configuration'), null);
  assert.equal(workspace.drafts[0].sequence, 2);
});

test('F4 first-publication drafts have independent candidate identities, not a silent overwrite of version 1', async () => {
  const workspace = new CatalogWorkspace({ open() {}, async query() { return { type: 'admin_catalog', current: null, drafts: [] }; } });
  const first = workspace.candidate(); workspace.drafts = [first];
  assert.equal(first.version, 1); assert.equal(workspace.candidate().version, 2); assert.equal(workspace.drafts[0].sequence, 1);
});

test('F4 translation input survives language changes; stale suggestion cannot replace a new input/session', async t => {
  const { base } = await server(t);
  const workspace = new CatalogWorkspace(new BrowserApi((path, options) => fetch(new URL(path, base), options)));
  await workspace.connect('admin'); let finish;
  workspace.api.translate = () => new Promise(resolve => { finish = resolve; });
  const dom = new JSDOM('<div id="app"></div>'); t.after(() => dom.window.close());
  const root = dom.window.document.getElementById('app'); const dispose = mountAdmin(root, new LanguageSettings({ read: () => 'en', write() {} }), workspace); t.after(dispose);
  root.querySelector('[data-action=createDraft]').click();
   const original = root.querySelector('.translation-assistant textarea'); original.value = 'Synthetic original'; original.dispatchEvent(new dom.window.Event('input'));
  root.querySelector('[data-action=translate]').click();
  const select = root.querySelector('#interface-language'); select.value = 'ru'; select.dispatchEvent(new dom.window.Event('change'));
   assert.equal(root.querySelector('.translation-assistant textarea').value, 'Synthetic original');
  finish('STALE SUGGESTION'); await new Promise(resolve => setTimeout(resolve, 0)); assert.ok(!root.textContent.includes('STALE SUGGESTION'));
  workspace.disconnect(); await workspace.connect('admin'); root.querySelector('[data-action=createDraft]').click();
   assert.equal(root.querySelector('.translation-assistant textarea').value, '');
});

test('O-D02 local stale-save refresh cannot set conflict in a newer session', async () => {
  const h = harness(), draft = { ...structuredClone(h.fixture), status: 'draft', version: 2, sequence: 2 };
  const response = { type: 'admin_catalog', current: h.fixture, drafts: [draft] };
  let hold = false, finish;
  const workspace = new CatalogWorkspace({ open() {}, query() { if (hold) { hold = false; return new Promise(resolve => { finish = resolve; }); } return Promise.resolve(response); } });
  await workspace.connect('old'); hold = true;
  const stale = workspace.save(draft, { ...draft, sequence: 1 });
  await workspace.connect('new'); finish(response); await stale;
  assert.equal(workspace.connected, true); assert.equal(workspace.status, null); assert.equal(workspace.drafts[0].sequence, 2);
});

test('R11 translation guards and application preserve focus, never save or approve automatically', async t => {
  const { base } = await server(t);
  const workspace = new CatalogWorkspace(new BrowserApi((path, options) => fetch(new URL(path, base), options)));
  await workspace.connect('admin');
  const candidate = workspace.candidate(); await workspace.save(candidate, candidate);
  const dom = new JSDOM('<div id="app"></div>'); t.after(() => dom.window.close());
  const root = dom.window.document.getElementById('app');
  const dispose = mountAdmin(root, new LanguageSettings({ read: () => 'en', write() {} }), workspace); t.after(dispose);
  root.querySelector('[data-draft-select]').click();
  root.querySelector('.translation-disclosure').open = true;
  const translate = root.querySelector('[data-action=translate]'), original = root.querySelector('.translation-assistant textarea');
  assert.equal(translate.disabled, true);
  original.value = '  '; original.dispatchEvent(new dom.window.Event('input')); assert.equal(translate.disabled, true);
  let finish, calls = 0;
  workspace.api.translate = () => { calls++; return new Promise(resolve => { finish = resolve; }); };
  original.value = 'Установка кондиционера'; original.dispatchEvent(new dom.window.Event('input'));
  const [source, target] = root.querySelectorAll('.translation-assistant select');
  assert.equal(source.value, 'ru'); assert.notEqual(target.value, source.value);
  assert.equal(calls, 0); original.focus(); original.setSelectionRange(2, 5);
  await workspace.refresh(true);
  assert.equal(dom.window.document.activeElement, original); assert.equal(original.selectionStart, 2);
  translate.click(); assert.equal(translate.disabled, true); assert.equal(calls, 1);
  finish('Synthetic translated candidate'); await new Promise(resolve => setTimeout(resolve, 0));
  const apply = root.querySelector('[data-action=applyTranslation]'); assert.equal(apply.hidden, false);
  const locale = target.value; dom.window.confirm = () => true; apply.click();
  assert.equal(root.querySelector('textarea[lang=' + locale + ']').value, 'Synthetic translated candidate');
  assert.equal(workspace.drafts[0].sequence, 1);
  assert.equal(root.querySelector('[data-action=publish]').disabled, true);
});
