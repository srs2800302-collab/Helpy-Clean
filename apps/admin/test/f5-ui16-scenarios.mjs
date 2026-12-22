import { languages, text, uiText } from '@helpy/contracts';
import { ApiClientFailure, CatalogWorkspace } from '../src/application/catalog-workspace.ts';
import { LanguageSettings } from '../src/application/language-settings.ts';
import { mountAdmin } from '../src/presentation/mount-admin.ts';

const check = (condition, message) => { if (!condition) throw new Error(message); };
const equal = (actual, expected, message) => check(actual === expected, `${message}: ${String(actual)} !== ${String(expected)}`);
const pages = ['catalogTitle', 'systemSettings', 'dialogs', 'finance', 'auditDiagnostics', 'platformInbox', 'administration'];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

export const scenarios = ['superadmin', 'administrator'].map(role => ({
  name: `UI-16 shared header, role, access and language (${role})`,
  async run(host, inspect = () => {}) {
    const document = host.ownerDocument;
    const permissions = {catalog: true, policy: role === 'superadmin', support: true, finance: true,
      settingsAdmitted: false, audit: role === 'superadmin', administration: role === 'superadmin', resolution: false};
    const expectedPages = role === 'superadmin' ? pages : ['catalogTitle', 'systemSettings', 'dialogs', 'finance', 'platformInbox'];
    const api = {
      open() {},
      async query(input) {
        switch (input.type) {
          case 'session': return {type: 'session', role: 'admin', userId: 'fixture-admin', administrativeLevel: role, capabilities: {...permissions}};
          case 'admin_catalog': return {type: 'admin_catalog', current: null, drafts: []};
          case 'dialogs': return {type: 'dialogs', dialogs: []};
          case 'support_requests': return {type: 'support_requests', requests: []};
          case 'financial_overview': return {type: 'financial_overview', masterId: input.masterId, masterName: null, debt: null, records: [], repaymentRoutes: [], nextCursor: null};
          case 'platform_inbox': return {type: 'platform_inbox', events: [], messages: [], nextCursor: null};
          default: throw new ApiClientFailure('api', 'Forbidden');
        }
      },
    };
    const workspace = new CatalogWorkspace(api, true);
    const dispose = mountAdmin(host, new LanguageSettings({read: () => 'ru', write() {}}), workspace);
    try {
      const header = host.querySelector('.admin-shell-header');
      const title = header.querySelector('h1');
      const brand = header.querySelector('.brand');
      const access = header.querySelector('[data-access-level]');
      const picker = header.querySelector('.language-picker');
      const select = picker.querySelector('select');
      equal(access.hidden, true, 'Role before authentication');
      await workspace.connect('fixture');
      for (const language of languages) {
        picker.open = true;
        select.value = language;
        select.dispatchEvent(new document.defaultView.Event('change'));
        equal(picker.open, false, 'Picker closes after language selection');
        equal(document.documentElement.lang, language, 'Language');
        equal(brand.textContent, text(language, 'adminTitle'), 'Brand');
        equal(access.hidden, false, 'Authenticated role visibility');
        equal(access.textContent, uiText(language, role), 'Role label');
        equal(host.querySelectorAll('h1').length, 1, 'Single page heading');
        for (const page of pages) {
          const control = host.querySelector(`[data-action="${page}"]`);
          equal(Boolean(control), expectedPages.includes(page), `Permission for ${page}`);
          if (!control) continue;
          check(!control.disabled, `Section unavailable ${page}`);
          control.click();
          await tick();
          equal(title.textContent, uiText(language, page), 'Selected section');
          equal(host.querySelector(`[data-action="${page}"]`)?.getAttribute('aria-current'), 'page', 'Current navigation');
          equal(host.querySelector('.admin-shell-header'), header, 'Stable header');
          equal(host.querySelector('#interface-language'), select, 'Stable language picker');
          await inspect({host, header, title, brand, access, picker, language, role, page});
        }
      }
      workspace.disconnect();
      equal(access.hidden, true, 'Role hidden on sign-out');
      equal(access.textContent, '', 'Role cleared on sign-out');
      equal(host.querySelector('.admin-shell-header'), header, 'Stable sign-out header');
    } finally { dispose(); }
  },
}));
