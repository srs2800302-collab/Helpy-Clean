import assert from 'node:assert/strict';
import test from 'node:test';
import { FlutterPreview } from '../src/presentation/flutter-preview.ts';
import { CatalogWorkspace } from '../src/application/catalog-workspace.ts';
import { catalog } from '../../backend/test/f2-fixtures.mjs';

// Exercise the real editor/projection path while the protected open read is
// pending. No DOM engine is simulated; mounted iframe scenarios run separately.
async function fixture(t) {
  const draft = { ...catalog({ version: 2, approved: false }), status: 'draft' };
  let release;
  let held = false;
  const response = { type: 'admin_catalog', current: null, drafts: [draft] };
  const workspace = new CatalogWorkspace({ open() {}, async query() {
    if (held) await new Promise(resolve => { release = resolve; });
    return response;
  } });
  await workspace.connect('admin');
  const host = { ownerDocument: { defaultView: { addEventListener() {}, removeEventListener() {} } },
    dataset: {}, style: {}, hidden: true, textContent: '', querySelector() { return null; }, replaceChildren() {} };
  const preview = new FlutterPreview(host, workspace);
  const clone = t.mock.method(globalThis, 'structuredClone');
  held = true;
  const pending = preview.open(draft, false, 'en');
  t.after(async () => { preview.dispose(); release(); await pending; });
  return { draft, host, preview, workspace, clones: () => clone.mock.callCount() };
}

test('P01 A3 Preview: repeated identical redraws reuse the projection; dirty metadata remains current', async t => {
  const { draft, host, preview, clones } = await fixture(t);
  const initial = clones();
  const equalDraft = JSON.parse(JSON.stringify(draft));
  for (let i = 0; i < 30; i++) preview.update(equalDraft, i % 2 === 0);
  assert.equal(clones(), initial, 'unchanged redraw cloned the complete draft');
  assert.equal(host.dataset.unsaved, 'false');
  preview.update(equalDraft, true);
  assert.equal(host.dataset.unsaved, 'true');
  assert.equal(host.dataset.snapshot, `${draft.id}:${draft.version}/${draft.sequence}`);
  assert.equal(clones(), initial);
  // Same object and same revision, but an actual edit must invalidate the cache.
  equalDraft.texts[0].editions.en.text += ' changed';
  preview.update(equalDraft, true);
  assert.equal(clones(), initial + 1);
  preview.update(equalDraft, false);
  assert.equal(clones(), initial + 1);
});

test('P01 A3 Preview: incomplete translation stays hidden and a corrected draft is rebuilt', async t => {
  const { draft, host, preview, clones } = await fixture(t);
  const edited = JSON.parse(JSON.stringify(draft));
  edited.texts[0].editions.en.text = '';
  preview.update(edited, true);
  const incomplete = clones();
  assert.equal(host.dataset.ready, 'false');
  assert.equal(host.dataset.snapshot, undefined);
  preview.update(edited, true);
  assert.equal(clones(), incomplete);
  assert.equal(host.dataset.snapshot, undefined);
  edited.texts[0].editions.en.text = 'Recovered translation';
  preview.update(edited, true);
  assert.equal(clones(), incomplete + 1);
  assert.equal(host.dataset.snapshot, `${draft.id}:${draft.version}/${draft.sequence}`);
  assert.equal(host.dataset.unsaved, 'true');
});

test('P01 A3 Preview: a JSON-key collision cannot bypass wire validation', async t => {
  const { draft, host, preview } = await fixture(t);
  const bad = { ...draft, unknownField: undefined };
  assert.equal(JSON.stringify(bad), JSON.stringify(draft));
  preview.update(bad, false);
  assert.equal(preview.visible, false);
  assert.match(host.textContent, /Preview unavailable/);
});

test('P01 A3 Preview: invalid reference is rejected even with unchanged revision', async t => {
  const { draft, host, preview } = await fixture(t);
  const bad = JSON.parse(JSON.stringify(draft));
  bad.categories[0].title = 'unknown-reference';
  preview.update(bad, true);
  assert.equal(preview.visible, false);
  assert.match(host.textContent, /Preview unavailable/);
});
