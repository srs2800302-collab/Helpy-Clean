import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { uiText } from '@helpy/contracts';
import { CatalogWorkspace } from '../src/application/catalog-workspace.ts';
import { LanguageSettings } from '../src/application/language-settings.ts';
import { SystemSettings } from '../src/application/system-settings.ts';
import { mountAdmin } from '../src/presentation/mount-admin.ts';
import { renderSystemSettings } from '../src/presentation/system-settings-page.ts';
import { renderAdministration } from '../src/presentation/administration-page.ts';
import { renderPrivatePhoto, releaseConversationMedia, synchronizePrivatePhotos } from '../src/presentation/private-photo.ts';

const languages = ['th', 'ru', 'en'];
const host = () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://admin.test/', pretendToBeVisual: true });
  return { dom, root: dom.window.document.querySelector('#root') };
};
function checkMask(input, toggle, language) {
  assert.equal(input.type, 'password');
  assert.equal(toggle.type, 'button');
  assert.equal(toggle.getAttribute('aria-label'), uiText(language, 'showToken'));
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(input.parentElement, toggle.parentElement);
  assert.equal(input.parentElement.className, 'secret-control');
  toggle.click();
  assert.equal(input.type, 'text');
  assert.equal(toggle.getAttribute('aria-label'), uiText(language, 'hideToken'));
  assert.equal(toggle.getAttribute('aria-pressed'), 'true');
  toggle.click();
  assert.equal(input.type, 'password');
  assert.equal(toggle.getAttribute('aria-pressed'), 'false');
}
for (const language of languages) {
  test(`UI-07 session controls share a row and never submit on visibility toggle (${language})`, t => {
    const { dom, root } = host();
    const workspace = new CatalogWorkspace({});
    const submissions = [];
    workspace.connect = async token => { submissions.push(token); };
    const dispose = mountAdmin(root, new LanguageSettings({ read: () => language, write() {} }), workspace);
    t.after(() => { dispose(); dom.window.close(); });
    const input = root.querySelector('#session-token');
    const toggle = root.querySelector('.password-toggle');
    const row = root.querySelector('.session-access-controls');
    const submit = row.querySelector('button[type="submit"]');
    assert.equal(input.parentElement.parentElement, row);
    assert.equal(submit.parentElement, row);
    assert.equal(root.querySelector('label[for="session-token"]').control, input);
    assert.equal(submit.textContent, uiText(language, 'connect'));
    input.value = 'synthetic-session';
    checkMask(input, toggle, language);
    assert.equal(input.value, 'synthetic-session');
    assert.deepEqual(submissions, []);
    submit.click();
    assert.deepEqual(submissions, ['synthetic-session']);
    assert.equal(input.value, '');
    assert.equal(dom.window.document.documentElement.lang, language);
  });

  test(`UI-07 individual key and management proof retain mask and operation boundary (${language})`, t => {
    const { dom, root } = host();
    t.after(() => dom.window.close());
    const settings = new SystemSettings({});
    const submissions = [];
    settings.unlock = async secret => { submissions.push(secret); };
    renderSystemSettings(root, settings, language);
    const key = root.querySelector('[data-individual-key]');
    key.value = 'synthetic-key';
    checkMask(key, root.querySelector('.password-toggle'), language);
    assert.deepEqual(submissions, []);
    root.querySelector('.password-toggle').click();
    root.querySelector('button[type="submit"]').click();
    assert.deepEqual(submissions, ['synthetic-key']);
    assert.equal(key.value, '');
    assert.equal(key.type, 'password');
    root.replaceChildren();
    const calls = [];
    const administration = {
      view: { email: { address: 'fixture@example.invalid', verified: false } }, api: {}, busy: false, pending: null, preferencePending: null,
      emailContinuation: false, emailAddress: 'fixture@example.invalid', emailEnabled: false, emailDirty: false,
      proof: 'synthetic-proof', get canVerifyEmail(){return Boolean(this.proof&&this.emailAddress===this.view.email.address&&!this.view.email.verified);}, status: null, refreshView() {},
      async perform(action) { calls.push(action); },
    };
    renderAdministration(root, administration, language, true);
    const proof = root.querySelector('[data-admin-field="managementProof"]');
    checkMask(proof, root.querySelector('.password-toggle'), language);
    assert.deepEqual(calls, []);
    root.querySelector('[data-admin-action="verifyEmail"]').click();
    assert.deepEqual(calls, [{ action: 'email_verify', proof: 'synthetic-proof' }]);
    assert.equal(administration.proof, '');
  });

  for (const removable of [false, true]) {
    test(`UI-08 icons, locale changes, scale, close and permitted removal (${language}/${removable})`, async t => {
      const { dom, root } = host();
      dom.window.URL.createObjectURL = () => 'blob:synthetic-photo';
      dom.window.URL.revokeObjectURL = () => {};
      dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
      dom.window.HTMLDialogElement.prototype.close = function () {
        this.open = false;
        this.dispatchEvent(new dom.window.Event('close'));
      };
      let reads = 0, removes = 0;
      const bytes = new Uint8Array([1, 2, 3]);
      const state = { photos: new Map([['p', bytes]]), photoFailures: new Set(), loadingPhotos: new Set(), api: {},
        async loadPhoto() { reads++; return true; } };
      const remove = removable ? async () => { removes++; } : undefined;
      t.after(() => { releaseConversationMedia(root); dom.window.close(); });
      renderPrivatePhoto(root, root, 'p', state, language, remove);
      root.querySelector('.photo-thumbnail').click();
      await Promise.resolve();
      const dialog = dom.window.document.querySelector('dialog');
      assert.ok(dialog?.open);
      assert.equal(reads, 1);
      const minus = dialog.querySelector('[data-photo-zoom="out"]');
      const plus = dialog.querySelector('[data-photo-zoom="in"]');
      for (const button of [minus, plus]) {
        assert.equal(button.type, 'button');
        assert.equal(button.textContent, '');
        assert.equal(button.querySelector('svg').getAttribute('aria-hidden'), 'true');
        assert.ok(button.querySelector('circle'));
      }
      assert.equal(plus.querySelectorAll('path').length, minus.querySelectorAll('path').length + 1);
      assert.equal(Boolean(dialog.querySelector('[data-photo-remove]')), removable);
      const area = dialog.querySelector('.photo-viewer-area');
      const full = area.querySelector('img');
      Object.defineProperties(area, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
      Object.defineProperties(full, { naturalWidth: { value: 400 }, naturalHeight: { value: 300 } });
      plus.click(); assert.equal(full.style.width, '600px');
      plus.click(); assert.equal(full.style.width, '800px');
      minus.click(); assert.equal(full.style.width, '600px');
      minus.click(); assert.equal(full.style.width, '100%');
      minus.click(); assert.equal(full.style.width, '100%');
      for (const locale of languages) {
        root.replaceChildren();
        renderPrivatePhoto(root, root, 'p', state, locale, remove);
        assert.ok(dialog.open);
        for (const [button, key] of [[minus, 'zoomPhotoOut'], [plus, 'zoomPhotoIn']]) {
          const label = uiText(locale, key);
          assert.equal(button.getAttribute('aria-label'), label);
          assert.equal(button.title, label);
          assert.equal(button.textContent, '');
        }
      }
      assert.equal(reads, 1);
      if (removable) {
        dialog.querySelector('[data-photo-remove]').click();
        await Promise.resolve();
        assert.equal(removes, 1);
      } else {
        dialog.querySelector('[data-photo-close]').click();
        assert.equal(removes, 0);
      }
      assert.equal(dom.window.document.querySelector('dialog'), null);
      root.querySelector('.photo-thumbnail').click();
      await Promise.resolve();
      assert.ok(dom.window.document.querySelector('dialog')?.open);
      state.photos.clear();
      synchronizePrivatePhotos(root, state.photos);
      assert.equal(dom.window.document.querySelector('dialog'), null);
    });
  }
}
