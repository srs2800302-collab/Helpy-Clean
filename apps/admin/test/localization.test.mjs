import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { languages, text, uiText } from '@helpy/contracts';
import { LanguageSettings } from '../src/application/language-settings.ts';
import { browserLanguagePreference } from '../src/infrastructure/browser-language-preference.ts';
import { CatalogWorkspace } from '../src/application/catalog-workspace.ts';
import { mountAdmin } from '../src/presentation/mount-admin.ts';

for (const source of languages) {
  for (const target of languages.filter((language) => language !== source)) {
    test(`Admin switches ${source} -> ${target} immediately and restores the preference`, () => {
      const dom = new JSDOM('<div id="app"></div>', { url: 'https://helpy.invalid' });
      try {
        const { document, Event } = dom.window;
        const store = browserLanguagePreference(dom.window);
        store.write(source);
        const root = document.getElementById('app');
        const dispose = mountAdmin(root, new LanguageSettings(store));
        const select = root.querySelector('select');
        assert.equal(document.documentElement.lang, source);
        select.value = target;
        select.dispatchEvent(new Event('change'));
        assert.equal(document.documentElement.lang, target);
        assert.equal(document.title, text(target, 'adminTitle'));
        assert.equal(root.querySelector('h1').textContent, text(target, 'foundation'));
        assert.equal(select.getAttribute('aria-label'), text(target, 'language'));
        assert.equal(new LanguageSettings(store).language, target);
        assert.equal(root.querySelector('select'), select);
        dispose();
        assert.equal(root.childElementCount, 0);
      } finally { dom.window.close(); }
    });
  }
}

test('unavailable browser storage does not prevent localized UI or language switching', () => {
  const dom = new JSDOM('<div id="app"></div>');
  try {
    const settings = new LanguageSettings(browserLanguagePreference(dom.window));
    assert.equal(settings.storageUnavailable, true);
    settings.select('th');
    mountAdmin(dom.window.document.getElementById('app'), settings);
    assert.equal(dom.window.document.querySelector('[role="status"]').textContent,
      text('th', 'preferenceUnavailable'));
    assert.equal(settings.language, 'th');
  } finally { dom.window.close(); }
});

test('invalid persisted language is rejected rather than injected into UI', () => {
  const settings = new LanguageSettings({ read: () => '<script>', write: () => {} });
  assert.equal(settings.language, 'en');
  assert.equal(settings.storageUnavailable, true);
  settings.select('ru');
  assert.equal(settings.storageUnavailable, false);
});

test('Admin workspace has a localized shared header and no duplicate subtitle', () => {
  const dom = new JSDOM('<div id="app"></div>', { url: 'https://helpy.invalid' });
  const root = dom.window.document.getElementById('app');
  const settings = new LanguageSettings(browserLanguagePreference(dom.window));
  const dispose = mountAdmin(root, settings, new CatalogWorkspace({}));
  try {
    const select = root.querySelector('#interface-language');
    for (const language of languages) {
      select.value = language;
      select.dispatchEvent(new dom.window.Event('change'));
      assert.equal(root.querySelector('.brand').hidden, false);
      assert.equal(root.querySelector('.brand').textContent, text(language, 'adminTitle'));
      assert.equal(root.querySelector('h1').textContent, uiText(language, 'catalogTitle'));
      assert.equal(root.querySelector('.description').hidden, true);
      const header = root.querySelector('.admin-shell-header');
      assert.equal(header.querySelector('h1'), root.querySelector('h1'));
      assert.equal(header.querySelector('.brand'), root.querySelector('.brand'));
      assert.equal(header.querySelector('.admin-shell-controls .language-picker'), root.querySelector('.language-picker'));
      assert.equal(header.querySelector('[data-access-level]').hidden, true);
    }
  } finally { dispose(); dom.window.close(); }
});
