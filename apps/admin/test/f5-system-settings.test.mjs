import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { modelFields, uiText } from '@helpy/contracts';
import { harness } from '../../backend/test/f2-harness.mjs';
import { LocalDatabase } from '../../backend/test/f3-d1-harness.mjs';
import { TestAdministrativeAuthority } from '../../backend/test/f5-administrative-authority.mjs';
import { D1AtomicRepository } from '../../backend/dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../../backend/dist/application/domain-core.js';
import { createNodeServer } from '../../backend/dist/infrastructure/node-server.js';
import { BrowserApi } from '../src/infrastructure/browser-api.ts';
import { CatalogWorkspace } from '../src/application/catalog-workspace.ts';
import { LanguageSettings } from '../src/application/language-settings.ts';
import { SystemSettings } from '../src/application/system-settings.ts';
import { mountAdmin } from '../src/presentation/mount-admin.ts';
import { policyFieldDefinitions } from '../src/presentation/system-settings-page.ts';

const wait = async condition => { for (let i = 0; i < 300; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error('Expected UI state not reached'); };
async function setup(t) {
  const h = harness(), db = new LocalDatabase(), repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  const authority = new TestAdministrativeAuthority({ repository, clock: h.clock, users: Object.keys(h.repository.state.users), superadminId: 'super',
    sessionSeconds: 3600, admissionSeconds: 300, attemptLimit: 4, attemptWindow: 60 });
  const superadmin = await authority.issueSession('super', 'admin');
  await authority.assignEmployee(superadmin, 'policy-only', ['policy']);
  const secret = randomBytes(32).toString('base64url'); await authority.setSettingsSecret(superadmin, 'policy-only', secret);
  const employee = await authority.issueSession('policy-only', 'admin');
  const ports = { ...h.ports, repository, auth: authority }, server = createNodeServer({ ports, core: new DomainCore(ports), photos: {}, administrativeAccess: authority });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); db.close(); });
  const api = new BrowserApi((url, init) => fetch(`http://127.0.0.1:${server.address().port}${url}`, init));
  return { h, db, repository, authority, superadmin, employee, secret, api };
}

test('F5 API-10/11/RET-09 real protected settings page edits every Policy field with typed TH/RU/EN controls and publishes into D1', async t => {
  const { h, repository, authority, superadmin, employee, secret, api } = await setup(t);
  const workspace = new CatalogWorkspace(api, true), language = new LanguageSettings({ read: () => 'en', write() {} });
  const dom = new JSDOM('<section id="app"></section>', { url: 'https://admin.test/' }), root = dom.window.document.querySelector('section');
  dom.window.confirm = () => true;
  const dispose = mountAdmin(root, language, workspace); t.after(() => { dispose(); dom.window.close(); });
  await workspace.connect(employee);
  await wait(() => root.querySelector('[data-individual-key]') && !root.querySelector('[data-individual-key]').closest('form').querySelector('button').disabled);
  assert.equal(workspace.connected, true); assert.equal(workspace.capabilities.catalog, false);
  assert.equal(root.querySelector('[data-action=createDraft]'), null);
  const key = root.querySelector('[data-individual-key]'); key.value = secret; key.closest('form').requestSubmit();
  await wait(() => root.querySelector('[data-publish-policy]') && !root.querySelector('[data-policy-field=effectiveAt]').disabled);
  assert.equal(root.querySelector('[data-publish-policy]').disabled,true);
  assert.ok(!root.textContent.includes(secret)); assert.equal(root.querySelector('textarea'), null);
  assert.deepEqual(Object.keys(policyFieldDefinitions).sort(), Object.keys(modelFields.PolicyConfiguration).filter(field => !['version', 'effectiveAt'].includes(field)).sort());
  assert.equal(root.querySelectorAll('[data-policy-setting]').length, Object.keys(policyFieldDefinitions).length);
  const input = (selector, value) => { const control = root.querySelector(selector); assert.ok(control, selector); control.value = value; control.dispatchEvent(new dom.window.Event('input')); };
  input('[data-policy-field=supportRequestPhotoLimit]', '2');
  assert.equal(root.querySelector('[data-publish-policy]').disabled,false);
  const unit = root.querySelector('[data-policy-unit=financialRetention]'); unit.value = 'years'; unit.dispatchEvent(new dom.window.Event('change'));
  input('[data-policy-field=financialRetention]', '2');
  input('[data-policy-field=falseCallMasterShare]', '30.125');
  const effective = new Date(101000), local = new Date(effective.getTime() - effective.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  input('[data-policy-field=effectiveAt]', local);
  for (const locale of ['th', 'ru', 'en']) {
    const menu = root.querySelector('#interface-language'); menu.value = locale; menu.dispatchEvent(new dom.window.Event('change'));
    assert.equal(root.querySelector('h1').textContent, uiText(locale, 'systemSettings'));
    assert.equal(root.querySelector('[data-policy-field=supportRequestPhotoLimit]').value, '2');
    assert.equal(root.querySelector('[data-policy-unit=financialRetention]').value, 'years');
  }
  root.querySelector('.system-settings-form').requestSubmit();
  await wait(() => root.querySelector('.operation-status')?.textContent === uiText('en', 'saved'));
  const saved = (await repository.read()).policies.at(-1);
  assert.equal(saved.supportRequestPhotoLimit, 2); assert.deepEqual(saved.financialRetention, { value: 2, unit: 'years' });
  assert.deepEqual(saved.falseCallMasterShare, { numerator: 30125n, denominator: 100000n }); assert.equal(saved.effectiveAt, 101);
  assert.equal((await repository.read()).policies[0].financialRetention.value, 1);
  h.clock.value = 101;
  const client = await authority.issueSession('client', 'client'); api.open(client);
  assert.equal((await api.query({ type: 'configuration' })).supportRequestPhotoLimit, 2);
  api.open(superadmin); const own = new SystemSettings(api); await own.load(); assert.ok(own.view);
});

test('F5 settings unknown outcome keeps one operation, conflicts preserve edits and logout rejects late responses', async () => {
  const h = harness();
  const current = structuredClone(h.config); current.globalDebtThreshold = String(current.globalDebtThreshold);
  for (const key of ['commission', 'mutualCancellationFee', 'falseCallFee', 'falseCallMasterShare']) current[key] = Object.fromEntries(Object.entries(current[key]).map(([key, value]) => [key, String(value)]));
  const view = { type: 'admin_policy', current, latestVersion: current.version, revisions: [{ version: current.version, effectiveAt: 0 }] };
  const ids = []; let lost = true;
  const state = new SystemSettings({ async query() { return structuredClone(view); }, async command(command) {
    ids.push(command.operationId);
    if (!view.revisions.some(value => value.version === command.command.policy.version)) { view.latestVersion = command.command.policy.version; view.revisions.push({ version: view.latestVersion, effectiveAt: command.command.policy.effectiveAt }); }
    if (lost) { lost = false; throw new Error('Lost response'); } return { kind: 'policy', id: null };
  } });
  await state.load(); state.edit('supportRequestPhotoLimit', 2); await state.publish();
  assert.ok(state.pending); await state.retry(); assert.equal(ids[0], ids[1]); assert.equal(state.pending, null);
  state.edit('supportRequestPhotoLimit', 3); view.latestVersion = 'concurrent'; await state.load();
  assert.equal(state.status, 'conflict'); assert.equal(state.draft.supportRequestPhotoLimit, 3);
  let finish;
  const pending = new SystemSettings({ query() { return new Promise(resolve => { finish = resolve; }); } });
  const load = pending.load(); pending.clear(); finish(view); await load; assert.equal(pending.view, null); assert.equal(pending.draft, null);
});

test('R60 UX02/UX04: repeat-period edits and units survive add/remove, navigation survives local redraw, clean refresh clears saved',async t=>{
  const h=harness(),current=structuredClone(h.config);
  current.globalDebtThreshold=String(current.globalDebtThreshold);
  for(const key of ['commission','mutualCancellationFee','falseCallFee','falseCallMasterShare'])current[key]=Object.fromEntries(Object.entries(current[key]).map(([key,value])=>[key,String(value)]));
  current.repeatDurations=[3600,7200];
  const view={type:'admin_policy',current,latestVersion:current.version,revisions:[{version:current.version,effectiveAt:0}]};
  const state=new SystemSettings({async query(){return structuredClone(view);}});
  await state.load();state.status='saved';await state.load(true);assert.equal(state.status,null);
  const dom=new JSDOM('<section><nav>Navigation</nav></section>');t.after(()=>dom.window.close());
  const root=dom.window.document.querySelector('section');
  const {renderSystemSettings}=await import('../src/presentation/system-settings-page.ts');
  renderSystemSettings(root,state,'ru');
  const card=()=>root.querySelector('[data-policy-setting="repeatDurations"]');
  const fields=()=>[...card().querySelectorAll('input')];
  const first=fields()[0];first.value='3';first.dispatchEvent(new dom.window.Event('input'));
  const units=card().querySelectorAll('select');units[1].value='minutes';units[1].dispatchEvent(new dom.window.Event('change'));
  fields()[1].value='90';fields()[1].dispatchEvent(new dom.window.Event('input'));
  card().querySelector('[data-add-policy-period]').click();
  assert.equal(root.querySelector('nav').textContent,'Navigation');
  assert.deepEqual(state.draft.repeatDurations.slice(0,2),[10800,5400]);
  assert.equal(fields()[1].value,'90');
  card().querySelector('button').click();
  assert.equal(root.querySelector('nav').textContent,'Navigation');
  assert.equal(state.draft.repeatDurations[0],5400);assert.equal(fields()[0].value,'90');
  assert.equal(card().querySelector('select').value,'minutes');
  assert.equal(root.querySelectorAll('[data-policy-setting]').length,29);
});
