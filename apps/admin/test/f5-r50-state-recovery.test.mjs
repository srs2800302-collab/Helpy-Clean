import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { ApiClientFailure } from '../src/application/catalog-workspace.ts';
import { ConversationWorkspace } from '../src/application/conversation-workspace.ts';
import { ActivityWorkspace } from '../src/application/activity-workspace.ts';
import { AuditWorkspace } from '../src/application/audit-workspace.ts';
import { liveControl, renderWithStableControls } from '../src/presentation/stable-controls.ts';

function fixture() {
  const failures = new Map(), calls = [], messages = [];
  const dialog = { id: 'chat', context: 'support', mode: 'support', canSend: true };
  const api = {
    async query(query) {
      calls.push(query.type);
      if (failures.has(query.type)) throw new ApiClientFailure('api', failures.get(query.type));
      if (query.type === 'dialogs') return { type: 'dialogs', dialogs: [dialog] };
      if (query.type === 'support_requests') return { type: 'support_requests', requests: [] };
      if (query.type === 'chat_history') return { type: 'chat_history', messages: [...messages] };
      if (query.type === 'session') return { type: 'session', role: 'admin', capabilities: { finance: true, support: true } };
      if (query.type === 'financial_overview') return { type: query.type, records: [], nextCursor: null };
      if (query.type === 'platform_inbox') return { type: query.type, events: [], messages: [], nextCursor: null };
      if (query.type === 'administrative_resource') return { type: query.type, resource: { kind: query.kind, id: query.id } };
      assert.fail(query.type);
    },
    async pendingMedia() {
      calls.push('pendingMedia');
      if (failures.has('pendingMedia')) throw new ApiClientFailure('api', failures.get('pendingMedia'));
      return { photos: [], drafts: [] };
    },
    async command() { assert.fail('Read recovery must not mutate'); },
  };
  return { api, failures, calls, messages };
}

for (const operation of ['dialogs', 'support_requests', 'pendingMedia', 'chat_history']) {
  test(`R50 D04 independent ${operation} failure preserves authorized history and draft, recovers only its error`, async () => {
    const f = fixture(), state = new ConversationWorkspace(f.api);
    await state.open('chat'); state.edit('draft');
    state.status = 'messageRejected';
    f.failures.set(operation, 'InfrastructureUnavailable');
    f.messages.push({ id: 'new', chatId: 'chat', photoIds: [] });
    f.calls.length = 0;
    await state.load(true);
    assert.deepEqual(new Set(f.calls), new Set(['dialogs', 'support_requests', 'pendingMedia', 'chat_history']));
    assert.equal(state.selected.id, 'chat'); assert.equal(state.draft, 'draft');
    assert.equal(state.messages.length, operation === 'chat_history' ? 0 : 1);
    assert.deepEqual(state.readErrors.get(operation), { status: 'loadFailed', code: 'InfrastructureUnavailable' });
    assert.equal(state.status, 'messageRejected');
    f.failures.delete(operation); await state.load(true);
    assert.equal(state.readErrors.has(operation), false); assert.equal(state.messages.length, 1);
    assert.equal(state.status, 'messageRejected'); assert.equal(state.draft, 'draft');
  });
}

test('R50 D04 initial open intent survives unavailable dialogs/history and polling restores it', async () => {
  const f = fixture(), state = new ConversationWorkspace(f.api);
  f.failures.set('dialogs', 'RepositoryUnavailable'); f.failures.set('chat_history', 'RepositoryUnavailable');
  await state.open('chat');
  assert.equal(state.openingId, 'chat'); assert.equal(state.selected, null);
  f.failures.clear(); await state.load(true);
  assert.equal(state.selected.id, 'chat'); assert.equal(state.openingId, 'chat'); assert.equal(state.readErrors.size, 0);
  state.leave(); assert.equal(state.openingId, null);
});

test('R50 D04 denied history clears selected data, draft and recovery intent', async () => {
  const f = fixture(), state = new ConversationWorkspace(f.api);
  await state.open('chat'); state.edit('private draft');
  f.failures.set('chat_history', 'Forbidden'); await state.load(true);
  assert.equal(state.selected, null); assert.equal(state.openingId, null); assert.equal(state.draft, '');
  assert.deepEqual(state.messages, []); assert.equal(state.status, 'accessDenied');
  state.clear(); assert.equal(state.readErrors.size, 0);
});

test('R50 D09 finance/Inbox/resource errors recover independently without erasing a write failure or resource', async () => {
  const f = fixture(), state = new ActivityWorkspace(f.api);
  await state.load('finance'); await state.load('inbox'); await state.openResource('repayment', 'request');
  const resource = state.resource;
  for (const operation of ['financial_overview', 'platform_inbox', 'administrative_resource']) f.failures.set(operation, 'InfrastructureUnavailable');
  await state.load('finance', false, true); await state.load('inbox', false, true);
  // The resource has a separate read path and must retain its last authorized view.
  await state.openResource('repayment', 'request');
  assert.equal(state.readErrors.size, 3);
  f.failures.delete('financial_overview'); await state.load('finance', false, true);
  assert.equal(state.readErrors.has('financial_overview'), false); assert.equal(state.readErrors.size, 2);
  state.status = 'mutationUncertain';
  f.failures.clear(); await state.load('inbox', false, true);
  assert.equal(state.readErrors.size, 0); assert.equal(state.status, 'mutationUncertain');
  assert.deepEqual(state.resource, resource);
  f.failures.set('administrative_resource', 'InfrastructureUnavailable'); await state.load('inbox', false, true);
  assert.deepEqual(state.resource, resource);
  state.clear(); assert.equal(state.status, null); assert.equal(state.readErrors.size, 0);
});

test('R50 D09 background results keep filter DOM, ancestry, focus, selection and handlers connected', () => {
  const dom = new JSDOM('<section id="host"></section>'), document = dom.window.document, host = document.querySelector('#host');
  let version = 0, selected = 'chat_message', changes = 0;
  const draw = () => {
    const layout = document.createElement('section'), feed = document.createElement('div'), filters = document.createElement('form');
    layout.className = 'layout'; filters.className = 'inbox-filters';
    const select = document.createElement('select');select.dataset.inboxField='eventType';
    for (const type of ['chat_message', 'contact_requested']) { const option = document.createElement('option'); option.value = type; option.textContent = type; select.append(option); }
    select.value = selected; select.onchange = () => { selected = liveControl(select).value; changes++; };
    filters.append(select); feed.append(filters, Object.assign(document.createElement('p'), { textContent: `Result ${version}` }));layout.append(feed);host.append(layout);
  };
  draw(); const select = host.querySelector('select'), filters = select.closest('form'), layout = select.closest('.layout');
  select.focus();
  const observer = new dom.window.MutationObserver(() => {}); observer.observe(host, { childList: true, subtree: true });
  version++; renderWithStableControls(host, ['.inbox-filters'], draw);
  assert.equal(host.querySelector('select'), select); assert.equal(document.activeElement, select);
  assert.equal(host.querySelector('.layout'), layout); assert.match(host.textContent, /Result 1/);
  assert.ok(observer.takeRecords().every(record => [...record.removedNodes].every(node => node !== filters && node !== select && node !== layout)));
  select.value = 'contact_requested'; select.dispatchEvent(new dom.window.Event('change'));
  assert.equal(selected, 'contact_requested'); assert.equal(changes, 1);
  observer.disconnect(); dom.window.close();
});

test('R51 D09 explicit scopes update handlers and ancestor guards with identical markup and independent groups', () => {
  const dom=new JSDOM('<section id="host"></section>'),document=dom.window.document,host=document.querySelector('#host');
  let model={left:'one',right:'two'},guard=false;
  const draw=()=>{
    for(const name of ['left','right']){
      const current=model,section=document.createElement('fieldset'),input=document.createElement('input');
      section.dataset.scope=name;section.disabled=guard;section.setAttribute('aria-busy',String(guard));
      input.dataset.field='value';input.value=current[name];input.oninput=()=>{if(!guard)current[name]=liveControl(input).value;};section.append(input);host.append(section);
    }
  };
  draw();const controls=[...host.querySelectorAll('input')],groups=[...host.children],old=model;
  model={...model};renderWithStableControls(host,['[data-scope]'],draw);
  assert.deepEqual([...host.querySelectorAll('input')],controls);
  controls[0].value='new';controls[0].dispatchEvent(new dom.window.Event('input'));
  assert.equal(model.left,'new');assert.equal(old.left,'one');assert.equal(model.right,'two');
  guard=true;renderWithStableControls(host,['[data-scope]'],draw);
  assert.deepEqual([...host.children],groups);assert.equal(groups[0].disabled,true);assert.equal(groups[0].getAttribute('aria-busy'),'true');
  controls[0].value='forbidden';controls[0].dispatchEvent(new dom.window.Event('input'));assert.equal(model.left,'new');
  host.replaceChildren();draw();assert.ok(controls.every(control=>!control.isConnected),'Revoked scope cannot be resurrected');dom.window.close();
});

test('R50 D09 editing an audit filter during a read queues the current scope and cannot apply the older rows', async () => {
  let release, started;
  const opened = new Promise(resolve => { started = resolve; }), reads = [];
  const view = rows => ({ type: 'admin_audit', rows, nextCursor: null, operations: ['new-scope'], summary: {} });
  const state = new AuditWorkspace({ async query(input) {
    if (input.type === 'session') return { type: 'session', role: 'admin', capabilities: { audit: true } };
    reads.push(input);
    if (reads.length === 1) { started(); return new Promise(resolve => { release = resolve; }); }
    return view([{ id: input.operation }]);
  } });
  const old = state.load(); await opened;
  state.edit('operation', 'new-scope'); await state.load();
  assert.equal(reads.length, 1, 'No overlapping reads or mutations');
  release(view([{ id: 'old-scope' }])); await old;
  for (let index = 0; index < 20 && state.busy; index++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads.length, 2); assert.equal(reads[1].operation, 'new-scope');
  assert.deepEqual(state.audit.rows, [{ id: 'new-scope' }]); assert.equal(state.dirty, false);
});
