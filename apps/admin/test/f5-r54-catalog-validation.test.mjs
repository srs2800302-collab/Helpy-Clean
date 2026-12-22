import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { catalog } from '../../backend/test/f2-fixtures.mjs';
import { CatalogWorkspace, validDraft } from '../src/application/catalog-workspace.ts';
import { LanguageSettings } from '../src/application/language-settings.ts';
import { mountAdmin } from '../src/presentation/mount-admin.ts';

test('R54 M11: validation follows current toolbar through redraw, invalid edit, correction and save', async t => {
  const source = catalog({ approved: false, version: 2 });
  assert.equal(validDraft(source), true);
  let saved = source;
  const workspace = new CatalogWorkspace({
    open() {},
    async query() { return { type: 'admin_catalog', current: null, drafts: [structuredClone(saved)] }; },
    async command(envelope) {
      assert.equal(envelope.command.type, 'save_catalog');
      saved = structuredClone(envelope.command.draft);
      return { kind: 'recorded', id: null };
    },
  });
  await workspace.connect('admin');
  const dom = new JSDOM('<div id="app"></div>', { url: 'http://localhost/' });
  const root = dom.window.document.getElementById('app');
  const dispose = mountAdmin(root, new LanguageSettings({ read: () => 'en', write() {} }), workspace);
  t.after(() => { dispose(); dom.window.close(); });
  const check = (label, valid) => {
    const alerts = root.querySelectorAll('[data-draft-validation]');
    assert.equal(alerts.length, 1, label);
    assert.equal(alerts[0].hidden, valid, `${label}: validation visibility`);
    assert.equal(root.querySelector('[data-action=saveDraft]').disabled, !valid, `${label}: save`);
    assert.equal(root.querySelector('[data-action=preview]').disabled, !valid, `${label}: preview`);
  };
  const tab = index => root.querySelectorAll('.editor-tabs button')[index].click();
  const input = (field, value) => {
    field.value = value;
    field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  };
  const order = () => root.querySelector('.catalog-editor input[type=number]');
  root.querySelector('[data-draft-select]').click();
  check('initial', true);
  tab(1); check('services redraw', true);
  tab(0); check('categories redraw', true);
  input(order(), '0.5'); check('invalid edit', false);
  tab(1); check('invalid redraw', false);
  tab(0); check('invalid return', false);
  input(order(), '0'); check('corrected', true);
  tab(1); check('corrected redraw', true);
  input(root.querySelector('textarea[lang=en]'), 'R54 saved translation');
  root.querySelector('[data-action=saveDraft]').click();
  for (let i = 0; i < 100 && workspace.busy; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(workspace.status, 'saved');
  assert.equal(saved.sequence, 2);
  assert.equal(saved.texts.some(item => item.editions.en.text === 'R54 saved translation'), true);
  check('saved redraw', true);
});
