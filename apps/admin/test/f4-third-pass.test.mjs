import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { JSDOM } from 'jsdom';
import { draftDisplayProjection } from '@helpy/contracts';
import { harness } from '../../backend/test/f2-harness.mjs';
import { validateCatalog } from '../../backend/dist/domain/catalog.js';
import { createNodeServer } from '../../backend/dist/infrastructure/node-server.js';
import { CatalogWorkspace, ApiClientFailure } from '../src/application/catalog-workspace.ts';
import { BrowserApi } from '../src/infrastructure/browser-api.ts';
import { LanguageSettings } from '../src/application/language-settings.ts';
import { mountAdmin } from '../src/presentation/mount-admin.ts';
import { FlutterPreview } from '../src/presentation/flutter-preview.ts';

const draft = () => ({ ...structuredClone(harness().fixture), version: 2, status: 'draft' });
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
async function setup(t, query) {
  const source = draft();
  const workspace = new CatalogWorkspace({ open() {}, query: query ?? (async () => ({ type: 'admin_catalog', current: null, drafts: [structuredClone(source)] })) });
  await workspace.connect('admin');
  const dom = new JSDOM('<section></section>', { url: 'http://localhost/' }), host = dom.window.document.querySelector('section');
  t.after(() => dom.window.close());
  const preview = new FlutterPreview(host, workspace); t.after(() => preview.dispose());
  const oldFetch = globalThis.fetch; t.after(() => { globalThis.fetch = oldFetch; });
  globalThis.fetch = async () => Response.json({ version: '0123456789abcdef' });
  return { source, workspace, dom, host, preview };
}
async function channel(t, dom, host) {
  const payloads = [], frame = host.querySelector('iframe'); assert.ok(frame);
  let peer;
  frame.contentWindow.postMessage = (_, _origin, ports) => { peer = ports[0]; peer.onmessage = event => payloads.push(event.data); };
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { origin: 'null', source: frame.contentWindow, data: { type: 'helpy.preview.ready' } }));
  t.after(() => peer?.close()); await settle();
  return { payloads, frame, peer };
}

test('Third O-D01 all editor directions, selection/language, save and server reread share one draft', async t => {
  const h = harness(), server = createNodeServer({ core: h.core, ports: h.ports, photos: {} });
  // CPU-heavy JSDOM and this fixture share an event loop; do not race a pooled
  // socket's default idle close while synchronous editor operations block it.
  server.keepAliveTimeout = 60_000;
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => { server.closeAllConnections(); server.close(); });
  const failures = [];
  const api = new BrowserApi(async (url, init) => {
    try { return await fetch(`http://127.0.0.1:${server.address().port}${url}`, init); }
    catch (error) { failures.push({ path: url, name: error.name, code: error.code, causeName: error.cause?.name, causeCode: error.cause?.code }); throw error; }
  });
  for (const method of ['query', 'command']) {
    const original = api[method].bind(api);
    api[method] = async (...args) => {
      try { return await original(...args); }
      catch (error) { failures.push({ method, kind: error.kind, code: error.code, outcomeUnknown: error.outcomeUnknown }); throw error; }
    };
  }
  const workspace = new CatalogWorkspace(api);
  await workspace.connect('admin'); const candidate = workspace.candidate(); await workspace.save(candidate, candidate);
  const dom = new JSDOM('<section></section>', { url: 'http://localhost/' }); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'); t.after(mountAdmin(root, new LanguageSettings({ read: () => 'en', write() {} }), workspace));
  [...root.querySelectorAll('button')].find(node => node.textContent.includes('2 / 1')).click();
  const input = (node, value) => { node.value = value; node.dispatchEvent(new dom.window.Event('input', { bubbles: true })); };
  assert.equal(root.querySelector('#catalog-configuration'), null);
  for (let index = 0; index < 4; index++) {
    input(root.querySelector('textarea[lang=en]'), `translation ${index}`);
    const toggle = root.querySelector('.catalog-editor input[type=checkbox]'); toggle.checked = !toggle.checked; toggle.dispatchEvent(new dom.window.Event('input'));
    assert.equal(root.querySelector('textarea[lang=en]').value, `translation ${index}`);
  }
  const enabled = root.querySelector('.catalog-editor input[type=checkbox]').checked;
  input(root.querySelector('textarea[lang=ru]'), 'RU after structure');
  assert.equal(root.querySelector('.catalog-editor input[type=checkbox]').checked, enabled);
  input(root.querySelector('.catalog-editor input[type=number]'), '9');
  input(root.querySelector('textarea[lang=th]'), 'TH advanced');
  input(root.querySelector('textarea[lang=en]'), 'EN after advanced');
  const toggle = root.querySelector('.catalog-editor input[type=checkbox]'); toggle.checked = true; toggle.dispatchEvent(new dom.window.Event('input'));
  for (const locale of ['th', 'ru', 'en']) { const menu = root.querySelector('#interface-language'); menu.value = locale; menu.dispatchEvent(new dom.window.Event('change')); }
  const tabs = root.querySelectorAll('.editor-tabs button'); tabs[2].click(); root.querySelectorAll('.editor-tabs button')[0].click();
  assert.equal(Number(root.querySelector('.catalog-editor input[type=number]').value), 9); assert.equal(root.querySelector('textarea[lang=th]').value, 'TH advanced');
  // Keep the pooled-socket regression reproducible without a CPU spin loop.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6500);
  root.querySelector('[data-action=saveDraft]').click();
  for (let i = 0; i < 200 && workspace.busy; i++) await settle();
  assert.equal(workspace.status, 'saved', JSON.stringify(failures));
  await workspace.refresh();
  assert.equal(workspace.drafts[0].texts[0].editions.en.text, 'EN after advanced');
  assert.equal(workspace.drafts[0].texts[0].editions.ru.text, 'RU after structure');
  assert.equal(workspace.drafts[0].categories[0].order, 9);
});

test('Third O-D02 every effective nested edit/reversal is detached and sent to the same engine', async t => {
  const { source, workspace, preview, dom, host } = await setup(t);
  await preview.open(source, false, 'en'); const { payloads, frame } = await channel(t, dom, host);
  const original = structuredClone(payloads[0].catalog), edited = structuredClone(source);
  const question = edited.scenarios.find(item => item.form.questions.length).form.questions[0];
  const conditional = edited.scenarios.find(item => item.form.questions.some(question => question.kind === 'boolean'));
  const toggle = conditional.form.questions.find(question => question.kind === 'boolean');
  const target = edited.scenarios.find(item => item.id !== conditional.id), owner = edited.entities.find(item => item.id === target.entityId);
  for (const mutate of [
    () => { question.required = !question.required; },
    () => { question.required = !question.required; },
    () => { edited.texts[0].editions.en.text = 'new translation'; },
    () => { edited.categories[0].order += 1; },
    () => { edited.scenarios.find(item => item.form.tables.length).form.tables[0].columns[0].required = false; },
    () => { conditional.form.stops.push({ id: 'third-stop', textId: edited.texts[0].id, when: [{ questionId: toggle.id, equals: true }] }); },
    () => { conditional.form.stops.at(-1).when[0].equals = false; },
    () => { conditional.form.routes.push({ id: 'third-route', when: [{ questionId: toggle.id, equals: true }], target: { categoryId: owner.categoryId, entityId: owner.id, scenarioId: target.id } }); },
    () => { conditional.form.linkedCategories.push(owner.categoryId); },
    () => { const photo = edited.scenarios.flatMap(item => item.form.photos)[0]; photo.formats = [photo.formats[0] === 'image/png' ? 'image/jpeg' : 'image/png']; },
  ]) {
    const count = payloads.length; mutate(); preview.update(edited, true); await settle();
    assert.equal(payloads.length, count + 1); assert.deepEqual(payloads.at(-1).catalog, draftDisplayProjection(edited));
    assert.equal(host.querySelector('iframe'), frame);
  }
  assert.deepEqual(payloads[0].catalog, original);
  const projection = draftDisplayProjection(edited); question.required = !question.required;
  assert.notEqual(projection.scenarios.flatMap(item => item.form.questions).find(item => item.id === question.id).required, question.required);
  const old = structuredClone(edited); projection.scenarios[0].form.linkedCategories.push('outside'); assert.deepEqual(edited, old);
  preview.update(edited, true); preview.update(source, false); await settle();
  assert.deepEqual(payloads.at(-1).catalog, draftDisplayProjection(source));
  assert.equal(host.dataset.unsaved, 'false'); assert.equal(workspace.connected, true);
  const serial = payloads.at(-1).serial;
  for (let index = 0; index < 4; index++) { edited.texts[0].editions.en.text = `rapid ${index}`; preview.update(edited, true); }
  await settle(); assert.equal(payloads.at(-1).serial, serial + 4); assert.deepEqual(payloads.at(-1).catalog, draftDisplayProjection(edited));
});

test('Third O-D03 edit during manifest await opens only the latest local snapshot', async t => {
  const { source, preview, dom, host } = await setup(t); let finish;
  globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
  const pending = preview.open(source, false, 'en'); await settle(); assert.ok(finish);
  source.texts[0].editions.en.text = 'edit during load'; preview.update(source, true);
  finish(Response.json({ version: '0123456789abcdef' })); await pending;
  assert.equal(host.dataset.unsaved, 'true'); const { payloads } = await channel(t, dom, host);
  assert.deepEqual(payloads[0].catalog, draftDisplayProjection(source));
});

for (const interruption of ['published', 'conflict', 'logout', 'denied', 'close', 'reopen', 'selection']) {
  test(`Third O-D03 ${interruption} during manifest await cannot expose an obsolete snapshot`, async t => {
    let response = { type: 'admin_catalog', current: null, drafts: [draft()] }, denied = false;
    const { source, workspace, preview, host, dom } = await setup(t, async () => { if (denied) throw new ApiClientFailure('api', 'Unauthorized'); return structuredClone(response); });
    let finish; globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
    const opening = preview.open(source, false, 'en'); await settle(); const oldFinish = finish;
    if (interruption === 'published') { response = { type: 'admin_catalog', current: { ...source, status: 'published' }, drafts: [] }; await workspace.refresh(); }
    if (interruption === 'conflict') { response.drafts[0].sequence++; await workspace.refresh(); }
    if (interruption === 'logout') workspace.disconnect();
    if (interruption === 'denied') { denied = true; await workspace.refresh(); }
    if (interruption === 'close' || interruption === 'reopen') preview.close();
    let reopening;
    if (interruption === 'reopen') { reopening = preview.open(source, true, 'en'); await settle(); }
    if (interruption === 'selection') {
      const next = { ...source, version: 3 }; response.drafts.push(next); await workspace.refresh(); preview.update(next, true);
    }
    oldFinish(Response.json({ version: '0123456789abcdef' })); await opening;
    if (interruption === 'reopen') { assert.equal(host.querySelector('iframe'), null); finish(Response.json({ version: '0123456789abcdef' })); await reopening; }
    if (['reopen', 'selection'].includes(interruption)) {
      assert.ok(host.querySelector('iframe')); assert.equal(host.dataset.unsaved, 'true');
      const { payloads } = await channel(t, dom, host); assert.equal(payloads[0].catalog.version, interruption === 'selection' ? 3 : 2);
    } else assert.equal(host.querySelector('iframe'), null);
  });
}

test('Third O-D03 already-published draft and unknown local identity cannot start an engine', async t => {
  const { source, workspace, preview, host } = await setup(t, async () => ({ type: 'admin_catalog', current: { ...draft(), status: 'published' }, drafts: [] }));
  await preview.open(source, true, 'en'); assert.equal(host.querySelector('iframe'), null); assert.match(host.textContent, /changed|Conflict/i);
  await preview.open({ ...source, version: 8 }, true, 'en'); assert.equal(host.querySelector('iframe'), null);
  assert.equal(workspace.drafts.length, 0);
});

test('Third O-D03 retained engine receives nothing before reauthorization completes', async t => {
  const { source, workspace, preview, host, dom } = await setup(t);
  await preview.open(source, false, 'en'); const { payloads, peer } = await channel(t, dom, host);
  preview.close(true); await settle(); peer.postMessage({ type: 'helpy.preview.cleared', serial: payloads.at(-1).serial }); await settle();
  let finish; workspace.api.query = () => new Promise(resolve => { finish = resolve; });
  const count = payloads.length, reopening = preview.open(source, true, 'en'); await settle();
  assert.equal(payloads.length, count); assert.equal(host.hidden, true);
  finish({ type: 'admin_catalog', current: null, drafts: [source] }); await reopening; await settle();
  assert.equal(payloads.length, count + 1); assert.equal(host.dataset.unsaved, 'true');
});

test('Third O-D03 manifest timeout is explicit, leaves editing available and rejects a late success', async t => {
  const { source, preview, host, workspace } = await setup(t); let finish;
  globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = preview.open(source, false, 'en'); await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(10001); await pending;
  assert.equal(host.querySelector('iframe'), null); assert.match(host.textContent, /Preview unavailable/);
  assert.equal(workspace.busy, false); assert.equal(workspace.connected, true);
  finish(Response.json({ version: '0123456789abcdef' })); await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.querySelector('iframe'), null);
});

test('Third O-D03 a superseded authorization read cannot open while a newer read is unresolved', async t => {
  const { source, preview, host, workspace } = await setup(t), completions = [];
  workspace.api.query = () => new Promise(resolve => completions.push(resolve));
  const opening = preview.open(source, false, 'en'), refresh = workspace.refresh();
  completions[0]({ type: 'admin_catalog', current: null, drafts: [source] }); await opening;
  assert.equal(host.querySelector('iframe'), null); assert.match(host.textContent, /changed|Conflict/i);
  completions[1]({ type: 'admin_catalog', current: null, drafts: [source] }); await refresh;
  assert.equal(host.querySelector('iframe'), null);
});

for (const field of ['id', 'version', 'sequence', 'status']) test(`Third O-D03 advanced ${field} cannot relabel the selected draft or reach an active engine`, async t => {
  const { source, preview, host, dom, workspace } = await setup(t);
  await preview.open(source, false, 'en'); const { payloads } = await channel(t, dom, host);
  const edited = structuredClone(source); edited[field] = field === 'id' ? 'unselected' : field === 'status' ? 'published' : 99;
  preview.update(edited, true); await settle();
  assert.equal(host.querySelector('iframe'), null); assert.equal(payloads.length, 1);
  await workspace.save(edited, source); assert.equal(workspace.status, 'invalidInput'); assert.equal(workspace.pending, null);
});

const invalidStructures = [
  ['dangling binding', value => { value.bindings[0].blockId = 'missing'; }],
  ['orphan scenario', value => { value.scenarios.push({ ...structuredClone(value.scenarios[0]), id: 'orphan', entityId: 'missing' }); }],
  ['negative category order', value => { value.categories[0].order = -1; }],
  ['binding context mismatch', value => { value.bindings[0].categoryId = value.categories[0].id; value.bindings[0].entityId = value.entities.find(item => item.categoryId !== value.categories[0].id).id; }],
  ['duplicate category', value => { value.categories.push(value.categories[0]); }],
  ['duplicate scenario', value => { value.scenarios.push(value.scenarios[0]); }],
  ['duplicate text', value => { value.texts.push(value.texts[0]); }],
  ['empty identity', value => { value.categories[0].id = ''; }],
  ['missing category text', value => { value.categories[0].title = 'missing'; }],
  ['invalid architecture', value => { value.categories[0].architecture = 'unknown'; }],
  ['entity category', value => { value.entities[0].categoryId = 'missing'; }],
  ['entity order', value => { value.entities[0].order = -1; }],
  ['empty scenarios', value => { value.entities[0].scenarioIds = []; }],
  ['duplicate scenario references', value => { value.entities[0].scenarioIds.push(value.entities[0].scenarioIds[0]); }],
  ['scenario owner', value => { value.scenarios[0].entityId = 'missing'; }],
  ['empty action', value => { value.scenarios[0].action = ''; }],
  ['empty form identity', value => { value.scenarios[0].form.id = ''; }],
  ['duplicate form fields', value => { const form = value.scenarios.find(item => item.form.questions.length).form; form.questions.push(form.questions[0]); }],
  ['missing question text', value => { value.scenarios.find(item => item.form.questions.length).form.questions[0].textId = 'missing'; }],
  ['cyclic condition', value => { const question = value.scenarios.find(item => item.form.questions.length).form.questions[0]; question.when = [{ questionId: question.id, equals: true }]; }],
  ['condition value type', value => { const form = value.scenarios.find(item => item.form.questions.length > 1).form; form.questions[1].when = [{ questionId: form.questions[0].id, equals: {} }]; }],
  ['empty choice', value => { value.scenarios.flatMap(item => item.form.questions).find(item => item.kind === 'choice').choices = []; }],
  ['missing choice text', value => { value.scenarios.flatMap(item => item.form.questions).find(item => item.kind === 'choice').choices[0].textId = 'missing'; }],
  ['photo formats', value => { value.scenarios.flatMap(item => item.form.photos)[0].formats = ['text/plain']; }],
  ['photo limits', value => { value.scenarios.flatMap(item => item.form.photos)[0].minimum = -1; }],
  ['photo condition', value => { value.scenarios.flatMap(item => item.form.photos)[0].when = [{ questionId: 'missing', equals: true }]; }],
  ['empty table columns', value => { value.scenarios.flatMap(item => item.form.tables)[0].columns = []; }],
  ['table limits', value => { value.scenarios.flatMap(item => item.form.tables)[0].minimumRows = -1; }],
  ['table forward condition', value => { const table = value.scenarios.flatMap(item => item.form.tables)[0]; table.columns[0].when = [{ questionId: 'missing', equals: true }]; }],
  ['route target', value => { value.scenarios[0].form.routes.push({ id: 'broken', when: [], target: { categoryId: 'missing', entityId: 'missing', scenarioId: 'missing' } }); }],
  ['linked category', value => { value.scenarios[0].form.linkedCategories.push('missing'); }],
  ['stop condition', value => { value.scenarios[0].form.stops.push({ id: 'stop', textId: value.texts[0].id, when: [{ questionId: 'missing', equals: true }] }); }],
  ['block roles', value => { value.blocks[0].roles = []; }],
  ['duplicate block roles', value => { value.blocks[0].roles = ['client', 'client']; }],
  ['binding revision', value => { value.bindings[0].blockRevision++; }],
  ['disabled bound block', value => { value.blocks.find(item => item.id === value.bindings[0].blockId).enabled = false; }],
  ['binding order', value => { value.bindings[0].order = -1; }],
  ['binding scenario', value => { value.bindings[0].scenarioId = 'missing'; }],
  ['locale shape', value => { value.texts[0].editions.bad_locale = value.texts[0].editions.en; }],
];
for (const [name, mutate] of invalidStructures) test(`Third O-D04 complete-source integrity: ${name}`, () => {
  const value = draft(); mutate(value);
  assert.equal(validateCatalog(value).ok, false, 'Must reproduce a server structural rejection');
  assert.throws(() => draftDisplayProjection(value), 'Visibility filtering must not conceal structural damage');
});
test('Third O-D04 valid unapproved translations are displayable without acquiring approval', () => {
  const value = draft();
  for (const text of value.texts) for (const edition of Object.values(text.editions)) edition.approvedBy = null;
  assert.equal(validateCatalog(value).ok, true); assert.equal(validateCatalog(value, true).ok, false);
  const before = structuredClone(value), projection = draftDisplayProjection(value);
  assert.deepEqual(value, before); assert.ok(!JSON.stringify(projection).includes('approvedBy'));
});
