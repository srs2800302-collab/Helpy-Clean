import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { draftDisplayProjection, catalogDisplayProjection, isModel } from '@helpy/contracts';
import { harness } from '../../backend/test/f2-harness.mjs';
import { CatalogWorkspace, ApiClientFailure } from '../src/application/catalog-workspace.ts';
import { FlutterPreview } from '../src/presentation/flutter-preview.ts';
import { mountCatalogEditor } from '../src/presentation/catalog-editor.ts';

test('R11 draft display reuses the public projection, never approves texts or exports identity', () => {
  const source = structuredClone(harness().fixture);
  const before = structuredClone(source);
  const projection = draftDisplayProjection(source);
  assert.equal(isModel(projection, 'CatalogProjection'), true);
  assert.deepEqual(projection, catalogDisplayProjection(source, (id, locale) => source.texts.find(item => item.id === id).editions[locale].text, true));
  assert.deepEqual(source, before);
  assert.ok(!JSON.stringify(projection).includes('approvedBy'));
  for (const locale of ['th', 'ru', 'en']) {
    const bad = structuredClone(source); delete bad.texts[0].editions[locale];
    assert.throws(() => draftDisplayProjection(bad), new RegExp(`Missing translation:.*${locale}`));
  }
  const bad = structuredClone(source); bad.scenarios[0].form.routes.push({ id: 'broken', when: [], target: { categoryId: 'missing', entityId: 'missing', scenarioId: 'missing' } });
  assert.throws(() => draftDisplayProjection(bad), /Invalid route reference/);
});

test('R11 structured editor edits selected category, form and typed table fields without a JSON renderer', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = harness().fixture;
  let changed;
  mountCatalogEditor(root, draft, 'en', { collection: 'categories' }, false, value => { changed = value; });
  const enabled = root.querySelector('input[type=checkbox]'); enabled.checked = false; enabled.dispatchEvent(new dom.window.Event('input'));
  assert.equal(changed.categories[0].enabled, false); assert.equal(draft.categories[0].enabled, true);
  assert.equal(root.querySelectorAll('textarea[lang]').length, 0);
  root.replaceChildren();
  mountCatalogEditor(root, draft, 'en', { collection: 'scenarios' }, false, value => { changed = value; });
  assert.ok(root.querySelectorAll('fieldset').length > 10);
  assert.ok(root.querySelector('select option[value=boolean]'));
});

test('R11 opening preview reauthorizes and logout clears it; no anonymous or stale-session engine load', async t => {
  const dom = new JSDOM('<section></section>', { url: 'http://localhost/' }); t.after(() => dom.window.close());
  const draft = { ...structuredClone(harness().fixture), version: 2, status: 'draft' };
  let deny = false, calls = 0;
  const workspace = new CatalogWorkspace({ open() {}, async query() { calls++; if (deny) throw new ApiClientFailure('api', 'Unauthorized'); return { type: 'admin_catalog', current: null, drafts: [draft] }; } });
  await workspace.connect('admin');
  const preview = new FlutterPreview(dom.window.document.querySelector('section'), workspace); t.after(() => preview.dispose());
  const originalFetch = globalThis.fetch; t.after(() => { globalThis.fetch = originalFetch; });
  let loads = 0; globalThis.fetch = async () => { loads++; return Response.json({ version: '0123456789abcdef' }); };
  await preview.open(draft, true, 'en');
  const frame = dom.window.document.querySelector('iframe'); assert.ok(frame); assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  assert.equal(frame.src, 'http://localhost/preview/0123456789abcdef/index.html');
  const sent = []; frame.contentWindow.postMessage = (...args) => sent.push(args);
  for (const [origin, source] of [['http://attacker.invalid', frame.contentWindow], ['null', dom.window]]) dom.window.dispatchEvent(new dom.window.MessageEvent('message', { origin, source, data: { type: 'helpy.preview.ready' } }));
  assert.equal(sent.length, 0);
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { origin: 'null', source: frame.contentWindow, data: { type: 'helpy.preview.ready' } }));
  assert.equal(sent.length, 1); assert.deepEqual(sent[0][0], { type: 'helpy.preview.channel' });
  const peer = sent[0][2][0], payload = await new Promise(resolve => { peer.onmessage = event => resolve(event.data); });
  assert.equal(payload.type, 'helpy.preview.snapshot'); assert.ok(!JSON.stringify(payload).includes('approvedBy'));
  const clearing = new Promise(resolve => { peer.onmessage = event => resolve(event.data); });
  preview.close(true); const clear = await clearing; assert.equal(clear.type, 'helpy.preview.clear');
  peer.postMessage({ type: 'helpy.preview.cleared', serial: clear.serial }); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(dom.window.document.querySelector('section').hidden, true); assert.equal(dom.window.document.querySelector('section').dataset.snapshot, undefined);
  assert.equal(dom.window.document.querySelector('iframe'), frame);
  await preview.open(draft, false, 'en'); assert.equal(loads, 1); peer.close();
  deny = true; await workspace.refresh(); assert.equal(dom.window.document.querySelector('iframe'), null); deny = false;
  await workspace.connect('admin'); await preview.open(draft, false, 'en'); assert.ok(dom.window.document.querySelector('iframe'));
  workspace.disconnect(); assert.equal(dom.window.document.querySelector('iframe'), null);
  deny = true; await preview.open(draft, false, 'en'); assert.equal(loads, 2); assert.equal(calls, 7);
});

test('R11 permission loss during preview manifest await cannot reopen a closed preview', async t => {
  const dom = new JSDOM('<section></section>', { url: 'http://localhost/' }); t.after(() => dom.window.close());
  const draft = { ...structuredClone(harness().fixture), status: 'draft', version: 2 };
  const workspace = new CatalogWorkspace({ open() {}, async query() { return { type: 'admin_catalog', current: null, drafts: [draft] }; } });
  await workspace.connect('admin'); const preview = new FlutterPreview(dom.window.document.querySelector('section'), workspace); t.after(() => preview.dispose());
  const old = globalThis.fetch; t.after(() => { globalThis.fetch = old; });
  let finish; globalThis.fetch = () => new Promise(resolve => { finish = resolve; });
  const pending = preview.open(draft, false, 'en'); await new Promise(resolve => setImmediate(resolve)); workspace.disconnect();
  finish(Response.json({ version: '0123456789abcdef' })); await pending;
  assert.equal(dom.window.document.querySelector('iframe'), null);
});

test('R11 missing preview resources and engine timeout are explicit failures, not a locked editor or successful preview', async t => {
  const dom = new JSDOM('<section></section>', { url: 'http://localhost/' }); t.after(() => dom.window.close());
  const draft = { ...structuredClone(harness().fixture), status: 'draft', version: 2 };
  const workspace = new CatalogWorkspace({ open() {}, async query() { return { type: 'admin_catalog', current: null, drafts: [draft] }; } });
  await workspace.connect('admin'); const root = dom.window.document.querySelector('section'), preview = new FlutterPreview(root, workspace); t.after(() => preview.dispose());
  const old = globalThis.fetch; t.after(() => { globalThis.fetch = old; });
  globalThis.fetch = async () => new Response('not found', { status: 404 });
  await preview.open(draft, false, 'en'); assert.match(root.textContent, /Preview unavailable/); assert.equal(workspace.connected, true); assert.equal(workspace.busy, false);
  globalThis.fetch = async () => Response.json({ version: '0123456789abcdef' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await preview.open(draft, false, 'en'); assert.ok(root.querySelector('iframe'));
  t.mock.timers.tick(30001); assert.equal(root.querySelector('iframe'), null); assert.match(root.textContent, /Preview unavailable/);
  assert.equal(workspace.connected, true); assert.equal(workspace.busy, false);
});

test('UX: adding an action creates its own language record and links it to the selected service', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = harness().fixture;
  const entity = draft.entities[0];
  let changed;
  mountCatalogEditor(root, draft, 'en', { collection: 'scenarios', category: entity.categoryId, entity: entity.id }, false, value => { changed = value; });
  const add = [...root.querySelectorAll(':scope > button')].find(button => button.textContent.includes('/'));
  assert.ok(add);
  add.click();
  const created = changed.scenarios.at(-1);
  assert.equal(created.entityId, entity.id);
  assert.ok(changed.entities.find(item => item.id === entity.id).scenarioIds.includes(created.id));
  const text = changed.texts.find(item => item.id === created.title);
  assert.ok(text);
  assert.deepEqual(Object.keys(text.editions), ['th', 'ru', 'en']);
  assert.ok(Object.values(text.editions).every(edition => edition.approvedBy === null));
  assert.equal(draft.scenarios.length + 1, changed.scenarios.length);
});

test('UX: form sections expand independently of the draft and only one is open at a time', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section');
  const draft = harness().fixture, selection = { collection: 'scenarios' };
  let changes = 0;
  mountCatalogEditor(root, draft, 'en', selection, false, () => { changes++; });
  const sections = [...root.querySelectorAll('.form-section')];
  assert.ok(sections.length > 1);
  sections[0].querySelector('summary').click();
  assert.equal(sections[0].open, true);
  sections[1].querySelector('summary').click();
  assert.equal(sections[0].open, false);
  assert.equal(sections[1].open, true);
  assert.equal(changes, 0);
  root.replaceChildren();
  mountCatalogEditor(root, draft, 'en', selection, false, () => {});
  assert.equal(root.querySelectorAll('.form-section[open]').length, 1);
});

test('UX: condition explicitly supports false and prevents deletion of its referenced question', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = structuredClone(harness().fixture);
  const scenario = draft.scenarios[0], form = scenario.form;
  const textId = form.questions[0].textId;
  form.questions = [{ id: 'first', textId, kind: 'boolean', required: true },
    { id: 'second', textId, kind: 'text', required: true, when: [{ questionId: 'first', equals: true }] }];
  let changed;
  mountCatalogEditor(root, draft, 'en', { collection: 'scenarios', id: scenario.id }, false, value => { changed = value; });
  const answer = [...root.querySelectorAll('select')].find(select => [...select.options].map(option => option.value).join(',') === ',true,false');
  assert.ok(answer);
  answer.value = 'false'; answer.dispatchEvent(new dom.window.Event('change'));
  assert.equal(changed.scenarios[0].form.questions[1].when[0].equals, false);
  const first = [...root.querySelectorAll('.form-section')][0].querySelector('.collection-item');
  const remove = [...first.querySelectorAll(':scope > button')].find(button => button.textContent.includes('Remove'));
  assert.ok(remove?.disabled);
});

test('UX: object name opens its own translation without editing the technical reference', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = harness().fixture;
  const selection = { collection: 'categories' };
  let next;
  mountCatalogEditor(root, draft, 'en', selection, false, value => { next = value; });
  const name = root.querySelector('.text-reference');
  assert.ok(name);
  name.click();
  assert.equal(selection.focusTextId, draft.categories[0].title);
  assert.deepEqual(next, draft);
  assert.equal(name.parentElement.querySelector('details'), null);
});

test('UX: rule scope is explicitly selected or removed without a transient empty reference', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = structuredClone(harness().fixture);
  const binding = draft.bindings[0], category = draft.categories[0];
  delete binding.categoryId;
  let next;
  const selection = { collection: 'bindings', id: binding.id };
  mountCatalogEditor(root, draft, 'en', selection, false, value => { next = value; });
  const findScope = () => [...root.querySelectorAll('select')].find(select =>
    select.options[0]?.textContent === 'All' && [...select.options].some(option => option.value === category.id));
  const scope = findScope();
  assert.ok(scope);
  assert.equal(scope.value, '');
  scope.value = category.id; scope.dispatchEvent(new dom.window.Event('change'));
  assert.equal(next.bindings[0].categoryId, category.id);
  root.replaceChildren();
  mountCatalogEditor(root, next, 'en', selection, false, value => { next = value; });
  const scoped = findScope();
  scoped.value = ''; scoped.dispatchEvent(new dom.window.Event('change'));
  assert.equal(Object.hasOwn(next.bindings[0], 'categoryId'), false);
});

test('UX: rules reached from an action include inherited rules and create a correctly scoped binding', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = structuredClone(harness().fixture);
  const scenario = draft.scenarios[0], entity = draft.entities.find(item => item.id === scenario.entityId);
  const original = draft.bindings[0];
  draft.bindings = [
    { ...original, id: 'general' },
    { ...original, id: 'scoped', categoryId: entity.categoryId, entityId: entity.id, scenarioId: scenario.id },
    { ...original, id: 'unrelated', categoryId: 'unrelated' },
  ];
  for (const key of ['categoryId', 'entityId', 'scenarioId']) delete draft.bindings[0][key];
  const selection = { collection: 'scenarios', id: scenario.id };
  let next;
  mountCatalogEditor(root, draft, 'en', selection, false, value => { next = value; });
  const rules = [...root.querySelectorAll(':scope > button')].find(button => button.textContent === 'Rules (2)');
  assert.ok(rules); rules.click();
  assert.equal(selection.collection, 'bindings');
  root.replaceChildren();
  mountCatalogEditor(root, next, 'en', selection, false, value => { next = value; });
  assert.equal(root.querySelectorAll('.object-list button').length, 2);
  assert.equal(root.querySelectorAll('.editor-context button').length, 3);
  const add = [...root.querySelectorAll(':scope > button')].find(button => button.textContent.includes('/'));
  add.click();
  const created = next.bindings.at(-1);
  assert.equal(created.categoryId, entity.categoryId);
  assert.equal(created.entityId, entity.id);
  assert.equal(created.scenarioId, scenario.id);
});

test('UX: optional conditions can be added directly and removed without leaving an empty setting', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = structuredClone(harness().fixture);
  const scenario = draft.scenarios[0], question = scenario.form.questions[0];
  delete question.when;
  const selection = { collection: 'scenarios', id: scenario.id };
  let next;
  const render = value => {
    root.replaceChildren();
    mountCatalogEditor(root, value, 'en', selection, false, updated => { next = updated; });
  };
  const firstQuestion = () => root.querySelector('.form-section .collection-item');
  const conditions = () => [...firstQuestion().querySelectorAll('fieldset')].find(field => field.querySelector(':scope > legend')?.textContent === 'Conditions');
  render(draft);
  const section = conditions();
  assert.ok(section);
  assert.equal(section.querySelector('input[type=checkbox]'), null);
  section.querySelector(':scope > button').click();
  assert.equal(next.scenarios[0].form.questions[0].when.length, 1);
  render(next);
  const remove = [...conditions().querySelectorAll('button')].find(button => button.textContent === 'Remove 1');
  assert.ok(remove); remove.click();
  assert.equal(Object.hasOwn(next.scenarios[0].form.questions[0], 'when'), false);
});

test('UX: both roles share one editor row without changing the persisted binding schema', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = structuredClone(harness().fixture);
  const original = { ...draft.bindings[0], role: 'client' };
  draft.bindings = [original, { ...original, id: 'paired-master', role: 'master' }];
  const selection = { collection: 'bindings', id: original.id };
  let next;
  const mount = source => { root.replaceChildren(); mountCatalogEditor(root, source, 'en', selection, false, value => { next = value; }); };
  const role = () => [...root.querySelectorAll('select')].find(input => [...input.options].some(option => option.value === 'both'));
  mount(draft);
  assert.equal(root.querySelectorAll('.object-list button').length, 1);
  assert.equal(role().value, 'both');
  const order = root.querySelector('input[type=number]');
  order.value = '7'; order.dispatchEvent(new dom.window.Event('input'));
  assert.deepEqual(next.bindings.map(item => item.order), [7, 7]);
  mount(next); role().value = 'master'; role().dispatchEvent(new dom.window.Event('change'));
  assert.equal(next.bindings.length, 1); assert.equal(next.bindings[0].role, 'master');
  mount(next); role().value = 'both'; role().dispatchEvent(new dom.window.Event('change'));
  assert.deepEqual(next.bindings.map(item => item.role).sort(), ['client', 'master']);
  assert.notEqual(next.bindings[0].id, next.bindings[1].id);
});

test('UX correction: numeric draft errors stay editable and photo summary follows edits', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = structuredClone(harness().fixture);
  const scenario = draft.scenarios.find(item => item.form.photos.length);
  let changed;
  mountCatalogEditor(root, draft, 'en', { collection: 'scenarios', id: scenario.id }, false, value => { changed = value; });
  const input = root.querySelector('input[aria-label="Minimum"]');
  assert.ok(input);
  for (const value of ['-1', '0.5', '']) {
    input.value = value; input.dispatchEvent(new dom.window.Event('input'));
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(isModel(changed, 'CatalogRevision'), false);
  }
  input.value = '0'; input.dispatchEvent(new dom.window.Event('input'));
  assert.equal(input.getAttribute('aria-invalid'), 'false');
  assert.match(input.closest('.collection-item').querySelector('summary').textContent, /Minimum 0/);
});

test('UX correction: role narrowing keeps the paired client rule and forbids an empty audience', t => {
  const dom = new JSDOM('<section></section>'); t.after(() => dom.window.close());
  const root = dom.window.document.querySelector('section'), draft = structuredClone(harness().fixture);
  const block = draft.blocks[0];
  block.roles = ['client', 'master'];
  draft.bindings = [{ id: 'one', blockId: block.id, blockRevision: block.revision, role: 'client', order: 0 },
    { id: 'two', blockId: block.id, blockRevision: block.revision, role: 'master', order: 0 }];
  let changed;
  const selection = { collection: 'blocks', id: block.id };
  mountCatalogEditor(root, draft, 'en', selection, false, value => { changed = value; });
  const master = [...root.querySelectorAll('label')].find(label => label.textContent === 'Service provider')?.querySelector('input');
  const toggles = [...root.querySelectorAll('label input[type=checkbox]')];
  const checkbox = master ?? toggles[1];
  assert.ok(checkbox);
  checkbox.checked = false; checkbox.dispatchEvent(new dom.window.Event('change'));
  assert.deepEqual(changed.blocks[0].roles, ['client']);
  assert.deepEqual(changed.bindings.map(binding => binding.role), ['client']);
  root.replaceChildren();
  mountCatalogEditor(root, changed, 'en', selection, false, () => {});
  assert.equal([...root.querySelectorAll('label input[type=checkbox]')].find(input => input.checked).disabled, true);
});

test('UX correction: candidate keeps legacy photo formats but accepts server canonical WebP without mutating published catalogue', () => {
  const workspace = new CatalogWorkspace({});
  const current = structuredClone(harness().fixture);
  const photo = current.scenarios.flatMap(item => item.form.photos)[0];
  photo.formats = ['image/jpeg', 'image/png'];
  workspace.current = current;
  const candidate = workspace.candidate();
  assert.deepEqual(candidate.scenarios.flatMap(item => item.form.photos)[0].formats, ['image/jpeg', 'image/png', 'image/webp']);
  assert.deepEqual(photo.formats, ['image/jpeg', 'image/png']);
});

test('R11 preview pauses on an empty translation and resumes on the same engine after acknowledgement', async t => {
  const dom = new JSDOM('<section></section><span></span>', { url: 'http://localhost/' });
  const draft = { ...structuredClone(harness().fixture), version: 2, status: 'draft' };
  const workspace = new CatalogWorkspace({ open() {}, async query() { return { type: 'admin_catalog', current: null, drafts: [draft] }; } });
  await workspace.connect('admin');
  const root = dom.window.document.querySelector('section'), controls = dom.window.document.querySelector('span');
  const preview = new FlutterPreview(root, workspace, controls);
  const oldFetch = globalThis.fetch;
  t.after(() => { preview.dispose(); dom.window.close(); globalThis.fetch = oldFetch; });
  globalThis.fetch = async () => Response.json({ version: '0123456789abcdef' });
  await preview.open(draft, false, 'ru');
  const frame = root.querySelector('iframe'), select = controls.querySelector('select');
  select.value = '320:568'; select.dispatchEvent(new dom.window.Event('change'));
  let peer;
  frame.contentWindow.postMessage = (_, __, ports) => { peer = ports[0]; };
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { origin: 'null', source: frame.contentWindow, data: { type: 'helpy.preview.ready' } }));
  t.after(() => peer.close());
  const receive = () => new Promise(resolve => { peer.onmessage = event => resolve(event.data); });
  const first = await receive();
  const incomplete = structuredClone(draft); incomplete.texts[0].editions.ru.text = '   ';
  preview.update(incomplete, true);
  assert.equal(preview.visible, true);
  assert.equal(controls.hidden, false);
  assert.equal(root.querySelector('iframe'), frame);
  assert.equal(frame.parentElement.style.visibility, 'hidden');
  assert.match(root.querySelector('[role=status]').textContent, /приостановлен/);
  peer.postMessage({ type: 'helpy.preview.applied', serial: first.serial });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(root.dataset.ready, 'false');
  preview.setLanguage('en');
  assert.match(root.querySelector('[role=status]').textContent, /Preview paused/);
  const restored = structuredClone(draft); restored.texts[0].editions.ru.text = 'Restored';
  const next = receive(); preview.update(restored, true);
  const payload = await next;
  assert.equal(payload.type, 'helpy.preview.snapshot');
  assert.equal(frame.parentElement.style.visibility, 'hidden');
  peer.postMessage({ type: 'helpy.preview.applied', serial: payload.serial });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(root.dataset.ready, 'true');
  assert.equal(root.querySelector('[role=status]').hidden, true);
  assert.equal(frame.parentElement.style.visibility, '');
  assert.equal(select.value, '320:568');
  preview.update(incomplete, true);
  workspace.disconnect();
  assert.equal(preview.visible, false);
  assert.equal(root.querySelector('iframe'), null);
});

test('P01 A3 identical Preview redraws keep the acknowledged frame; actual edits and translation recovery send new snapshots', { timeout: 5000 }, async t => {
  const dom = new JSDOM('<section></section>', { url: 'http://localhost/' });
  const draft = { ...structuredClone(harness().fixture), status: 'draft', version: 2 };
  const workspace = new CatalogWorkspace({ open() {}, async query() { return { type: 'admin_catalog', current: null, drafts: [draft] }; } });
  const host = dom.window.document.querySelector('section'), preview = new FlutterPreview(host, workspace);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ version: '0123456789abcdef' });
  t.after(() => { preview.dispose(); dom.window.close(); globalThis.fetch = originalFetch; });
  await workspace.connect('admin'); await preview.open(draft, false, 'en');
  const frame = host.querySelector('iframe'); assert.ok(frame);
  let peer;
  frame.contentWindow.postMessage = (_message, _origin, ports) => { peer = ports[0]; };
  dom.window.dispatchEvent(new dom.window.MessageEvent('message', { origin: 'null', source: frame.contentWindow, data: { type: 'helpy.preview.ready' } }));
  assert.ok(peer); t.after(() => peer.close());
  const next = () => new Promise(resolve => { peer.onmessage = event => resolve(event.data); });
  const acknowledge = async payload => {
    peer.postMessage({ type: 'helpy.preview.applied', serial: payload.serial });
    for (let i = 0; i < 100 && host.dataset.ready !== 'true'; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(host.dataset.ready, 'true');
  };
  const first = await next(); assert.equal(first.type, 'helpy.preview.snapshot'); await acknowledge(first);
  const edited = structuredClone(draft);
  for (let i = 0; i < 30; i++) preview.update(edited, true);
  assert.equal(host.dataset.ready, 'true'); assert.equal(host.dataset.unsaved, 'true'); assert.equal(host.querySelector('iframe'), frame);
  const text = edited.texts.find(item => item.id === edited.categories[0].title);
  text.editions.en.text += ' changed';
  let pending = next(); preview.update(edited, true);
  const second = await pending; assert.equal(second.serial, first.serial + 1); assert.ok(second.catalog.texts.some(item => item.editions.en.endsWith(' changed'))); await acknowledge(second);
  text.editions.en.text = ''; preview.update(edited, true); preview.update(edited, true);
  assert.equal(host.dataset.snapshot, undefined); assert.equal(frame.parentElement.style.visibility, 'hidden');
  text.editions.en.text = 'Recovered'; pending = next(); preview.update(edited, true);
  const third = await pending; assert.equal(third.type, 'helpy.preview.snapshot'); assert.ok(third.catalog.texts.some(item => item.editions.en === 'Recovered'));
  await acknowledge(third); assert.equal(frame.parentElement.style.visibility, '');
  workspace.disconnect(); assert.equal(host.querySelector('iframe'), null);
});
