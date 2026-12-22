import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { JSDOM } from 'jsdom';
import { uiText, languages } from '@helpy/contracts';
import { harness } from '../../backend/test/f2-harness.mjs';
import { TestAdministrativeAuthority } from '../../backend/test/f5-administrative-authority.mjs';
import { DomainCore } from '../../backend/dist/application/domain-core.js';
import { createNodeServer } from '../../backend/dist/infrastructure/node-server.js';
import { BrowserApi } from '../src/infrastructure/browser-api.ts';
import { CatalogWorkspace, ApiClientFailure } from '../src/application/catalog-workspace.ts';
import { ConversationWorkspace } from '../src/application/conversation-workspace.ts';
import { LanguageSettings } from '../src/application/language-settings.ts';
import { mountAdmin } from '../src/presentation/mount-admin.ts';
import { renderConversations, releaseConversationMedia } from '../src/presentation/conversation-page.ts';

async function wait(check, context = () => 'Expected conversation state was not reached') {
  for (let attempt = 0; attempt < 300; attempt++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  assert.ok(check(), context());
}

test('F5 CHAT-15/TR-07 support Admin reads saved contact reasons through real HTTP and explicitly opens exactly one support chat after a lost response', async t => {
  const h = harness();
  await h.ok('client:client', { type: 'request_support', id: 'client-contact', reason: '<img src=x> SYNTHETIC REASON', photoIds: [], attachmentSetId: null });
  await h.ok('master:master', { type: 'request_support', id: 'master-contact', reason: 'MASTER REASON', photoIds: [], attachmentSetId: null });
  const server = createNodeServer({ ports: h.ports, core: h.core, photos: {} }); server.keepAliveTimeout = 60000; server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const attempts = []; let lost = true;
  const api = new BrowserApi(async (url, options) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, options);
    if (url === '/api/v1/commands') { attempts.push(JSON.parse(options.body)); if (lost) { lost = false; await response.arrayBuffer(); throw new TypeError('Lost response'); } }
    return response;
  }); api.open('admin');
  const state = new ConversationWorkspace(api), dom = new JSDOM('<section></section>'), root = dom.window.document.querySelector('section');
  const render = () => { root.replaceChildren(); renderConversations(root, state, 'en'); }, unsubscribe = state.subscribe(render); t.after(() => { unsubscribe(); releaseConversationMedia(root); dom.window.close(); });
  await state.load(); await wait(() => state.translations.has('request:client-contact'));
  assert.equal(root.querySelectorAll('[data-support-request]').length, 2); assert.equal(root.querySelector('img'), null); assert.equal(Object.keys(h.repository.state.threads).length, 0);
  root.querySelector('[data-open-support-request=client-contact]').click(); await wait(() => !state.busy && state.pending);
  assert.equal(Object.keys(h.repository.state.threads).length, 1); const operationId = state.pending.operationId;
  state.setLanguage('ru'); await state.retry();
  assert.equal(state.pending, null); assert.equal(attempts[1].operationId, operationId); assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(state.selected.basis, 'contact'); assert.equal(state.selected.basisId, 'client-contact'); assert.equal(Object.keys(h.repository.state.threads).length, 1);
  const thread = h.repository.state.threads[state.selected.id]; assert.equal(thread.context.userId, 'client'); assert.equal(thread.context.userRole, 'client');
  state.leave(); await state.load(); assert.equal(state.requests.find(request => request.id === 'client-contact').status, 'opened');
  assert.equal(root.querySelector('[data-open-support-request=client-contact]'), null);
});

test('F5 CHAT/API Admin support-only shell uses real API, escapes originals, retains drafts across six locales and closes explicitly without changing debt', async t => {
  const h = harness(); await h.completed();
  await h.ok('master:master', { type: 'request_repayment', id: 'repayment', amount: 100n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'support', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'repayment' });
  const authority = new TestAdministrativeAuthority({ repository: h.repository, clock: h.clock, users: Object.keys(h.repository.state.users), superadminId: 'super',
    sessionSeconds: 3600, admissionSeconds: 300, attemptLimit: 3, attemptWindow: 60 });
  const superadmin = await authority.issueSession('super', 'admin');
  await authority.assignEmployee(superadmin, 'support-employee', ['support']);
  await authority.assignEmployee(superadmin, 'catalog-employee', ['catalog']);
  const token = await authority.issueSession('support-employee', 'admin'), catalogToken = await authority.issueSession('catalog-employee', 'admin');
  const ports = { ...h.ports, auth: authority, directory: authority }, server = createNodeServer({ ports, core: new DomainCore(ports), photos: {}, administrativeAccess: authority });
  server.keepAliveTimeout = 60000; server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  let holdNextDialogs=false,releaseList;
  const api = new BrowserApi(async (url, options) => {
    const hold=holdNextDialogs&&url==='/api/v1/queries'&&JSON.parse(options.body).query.type==='dialogs';
    if(hold)holdNextDialogs=false;
    const response=await fetch(`http://127.0.0.1:${server.address().port}${url}`, options);
    if(hold)await new Promise(resolve=>{releaseList=resolve;});
    return response;
  }), workspace = new CatalogWorkspace(api, true);
  t.after(()=>releaseList?.());
  const dom = new JSDOM('<section></section>', { url: 'http://localhost/' }), root = dom.window.document.querySelector('section');
  t.after(() => dom.window.close());
  const unmount = mountAdmin(root, new LanguageSettings({ read: () => 'en', write() {} }), workspace); t.after(unmount);
  await workspace.connect(token); await wait(() => root.querySelector('[data-dialog=support]'));
  assert.equal(root.querySelector('[data-action=createDraft]'), null);
  // D03: personal notification settings remain available without policy privileges.
  assert.equal(workspace.capabilities.policy, false);
  assert.equal(workspace.capabilities.settingsAdmitted, false);
  const personalSettings = root.querySelector('[data-action=systemSettings]');
  assert.ok(personalSettings);
  personalSettings.click();
  await wait(() => root.querySelector('[data-notification-field="soundRequested:sound"]'));
  assert.equal(root.querySelector('[data-publish-policy]'), null);
  assert.equal(root.querySelector('[data-individual-key]'), null);
  assert.equal(root.querySelector('[data-policy-field]'), null);
  assert.equal(root.querySelector('[data-repayment-settings]'), null);
  holdNextDialogs=true;
  root.querySelector('[data-action=dialogs]').click();
  try {
    await wait(() => releaseList && root.querySelector('[data-dialog=support]'));
    const row=root.querySelector('[data-dialog=support]');
    assert.equal(row.disabled,false,'Existing authorized chat must remain navigable during a list refresh');
    row.click();
    await wait(() => root.querySelector('[data-conversation-text]') && root.querySelector('[data-close-support]')?.disabled===false);
  } finally { releaseList?.(); }
  await wait(() => root.querySelector('[data-conversation-text]'));
  const input = value => { const control = root.querySelector('[data-conversation-text]'); control.value = value; control.dispatchEvent(new dom.window.Event('input')); };
  input('Retained unsent support text');
  for (const source of languages) for (const target of languages.filter(value => value !== source)) {
    for (const locale of [source, target]) { const picker = root.querySelector('#interface-language'); picker.value = locale; picker.dispatchEvent(new dom.window.Event('change')); }
    assert.equal(root.querySelector('[data-conversation-text]').value, 'Retained unsent support text');
    assert.equal(root.querySelector('[data-send-message]').textContent, uiText(target, 'sendMessage'));
  }
  const picker = root.querySelector('#interface-language'); picker.value = 'en'; picker.dispatchEvent(new dom.window.Event('change'));
  const original = '<img src=x onerror=alert(1)> original support text'; input(original);
  root.querySelector('[data-conversation-text]').closest('form').requestSubmit();
  await wait(() => h.repository.state.threads.support.messageIds.length === 1 && !root.querySelector('[data-conversation-text]')?.disabled);
  assert.equal(root.querySelector('[data-message] img'), null); assert.ok(root.querySelector('[data-message]').textContent.includes(original));
  assert.equal(h.repository.state.messages[h.repository.state.threads.support.messageIds[0]].sender, 'helpy');
  assert.ok(!root.querySelector('[data-message]').textContent.includes('support-employee'));
  const debt = h.repository.state.debt.master;
  dom.window.confirm = () => false; root.querySelector('[data-close-support]').click();
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(h.repository.state.threads.support.mode, 'support');
  dom.window.confirm = () => true; root.querySelector('[data-close-support]').click();
  await wait(() => h.repository.state.threads.support.mode === 'closed' && !root.querySelector('[data-send-message]'),
    () => JSON.stringify({ mode: h.repository.state.threads.support.mode, disabled: root.querySelector('[data-close-support]')?.disabled, text: root.textContent }));
  assert.equal(h.repository.state.debt.master, debt); assert.ok(root.querySelector('[data-message]').textContent.includes(original));
  const closedLabels = { th: 'แชทปิดแล้ว', ru: 'Чат закрыт', en: 'Chat closed' };
  for (const locale of languages) {
    const control = root.querySelector('#interface-language');
    control.value = locale; control.dispatchEvent(new dom.window.Event('change'));
    assert.equal(uiText(locale, 'closedChat'), closedLabels[locale]);
    assert.ok(root.querySelector('.conversation-heading').textContent.includes(closedLabels[locale]));
    assert.equal(root.querySelector('[data-send-message]'), null);
    assert.equal(root.querySelector('[data-close-support]'), null);
    assert.ok(root.querySelector('[data-message]').textContent.includes(original));
  }
  await authority.revokeEmployee(superadmin, 'support-employee'); await workspace.refresh(true);
  assert.equal(root.querySelector('[data-message]'), null); assert.ok(!root.textContent.includes(original));
  await workspace.connect(catalogToken);
  assert.equal(root.querySelector('[data-action=dialogs]'), null);
});

test('F5 CHAT-11 Admin uncertain send retains one original key across page/language changes and clears on access loss', async () => {
  const dialog = { id: 'support', context: 'support', mode: 'support', jobId: null, basis: 'repayment', basisId: 'request', userRole: 'master',
    canSend: true, canPhoto: false, canTerminate: false, canClose: true, deadline: null, reminderAt: null, languageNotice: null, lastMessageAt: null };
  const messages = [], seen = []; let lost = true, finishInitial;
  let firstHistory = true;
  const api = { open() {}, async query(input) {
    if (input.type === 'dialogs') return { type: 'dialogs', dialogs: [dialog] };
    if (input.type === 'support_requests') return { type: 'support_requests', requests: [] };
    if (firstHistory) { firstHistory = false; return new Promise(resolve => { finishInitial = resolve; }); }
    return { type: 'chat_history', messages: structuredClone(messages) };
  }, async translate() { return ''; },
    async command(envelope) {
      seen.push(structuredClone(envelope));
      if (!messages.some(message => message.id === envelope.command.id)) messages.push({ id: envelope.command.id, chatId: 'support', authorId: 'helpy', sender: 'helpy', original: envelope.command.original, originalLanguage: 'en', photoIds: [], at: 100 });
      if (lost) { lost = false; throw new ApiClientFailure('network', undefined, true); }
      return { kind: 'message', id: envelope.command.id };
    } };
  const state = new ConversationWorkspace(api); await state.load(); const opening = state.open('support');
  await wait(() => finishInitial); state.edit('Original only'); await state.send();
  finishInitial({ type: 'chat_history', messages: [] }); await opening;
  assert.equal(state.loading, false); assert.equal(state.busy, false);
  assert.ok(state.pending); const id = state.pending.operationId;
  state.setLanguage('th'); state.leave(); await state.open('support');
  assert.equal(state.pending.operationId, id); state.edit('Must not replace original'); await state.retry();
  assert.equal(messages.length, 1); assert.equal(seen.length, 2); assert.deepEqual(seen[0], seen[1]); assert.equal(state.pending, null);
  state.clear(); assert.equal(state.selected, null); assert.equal(state.messages.length, 0); assert.equal(state.draft, '');
});

test('F5 API-05 Admin private image URLs are revoked immediately when media access is withdrawn', async t => {
  const dialog = { id: 'support', context: 'support', mode: 'support', jobId: null, basis: 'repayment', basisId: 'request', userRole: 'master', canSend: true, canPhoto: true, canTerminate: false, canClose: true, deadline: null, reminderAt: null, languageNotice: null, lastMessageAt: null };
  const message = { id: 'message', chatId: 'support', authorId: 'master', sender: 'user', original: '', originalLanguage: null, photoIds: ['photo'], at: 100 };
  const api = { open() {}, async query(value) { return value.type === 'dialogs' ? { type: 'dialogs', dialogs: [dialog] } : value.type === 'support_requests' ? { type: 'support_requests', requests: [] } : { type: 'chat_history', messages: [message] }; },
    async command() { return { kind: 'message', id: null }; }, async translate() { return ''; }, async photo() { return new Uint8Array([1, 2, 3]); } };
  const state = new ConversationWorkspace(api), dom = new JSDOM('<section></section>'), root = dom.window.document.querySelector('section'), revoked = [],created=[];
  dom.window.URL.createObjectURL = () => {const url=`blob:synthetic-private-image-${created.length}`;created.push(url);return url;}; dom.window.URL.revokeObjectURL = value => revoked.push(value);
  const render = () => { root.replaceChildren(); renderConversations(root, state, 'en'); }, unsubscribe = state.subscribe(render);
  t.after(() => { unsubscribe(); releaseConversationMedia(root); dom.window.close(); });
  await state.load(); await state.open('support'); await state.loadPhoto('photo');
  assert.ok(created.includes(root.querySelector('img').getAttribute('src')));
  api.photo = async () => { throw new ApiClientFailure('api', 'Unauthorized'); };
  await state.loadPhoto('photo');
  assert.equal(state.selected, null); assert.equal(root.querySelector('img'), null); assert.deepEqual(revoked,created);
});

test('F5 TR-02 pending message/reason work is not a permanent failure; ordinary refresh reads the ready representation without explicit retry', async () => {
  const dialog = { id: 'support', context: 'support', mode: 'support', jobId: null, basis: 'contact', basisId: 'contact', userRole: 'client', canSend: true, canPhoto: false, canTerminate: false, canClose: true, deadline: null, reminderAt: null, languageNotice: null, lastMessageAt: null };
  const request = { id: 'contact', userId: 'client', userRole: 'client', reason: 'Reason original', photoIds: [], attachmentSetId: null, createdAt: 1, policyVersion: 'fixture', photoLimit: 5, status: 'opened', chatId: 'support' };
  const message = { id: 'message', chatId: 'support', authorId: 'client', sender: 'user', original: 'Message original', originalLanguage: 'ru', photoIds: [], at: 1 };
  let reasonPending = true, messagePending = true, reasonCalls = 0, messageCalls = 0;
  const api = { open() {}, async query(value) { return value.type === 'dialogs' ? { type: 'dialogs', dialogs: [dialog] } : value.type === 'support_requests' ? { type: 'support_requests', requests: [request] } : { type: 'chat_history', messages: [message] }; },
    async command() { return { kind: 'recorded', id: null }; }, async translate() { return ''; },
    async supportRequestTranslation() { reasonCalls++; if (reasonPending) throw new ApiClientFailure('api', 'TranslationPending'); return { original: request.reason, translated: 'Ready reason', locale: 'en' }; },
    async messageTranslation() { messageCalls++; if (messagePending) throw new ApiClientFailure('api', 'TranslationPending'); return { original: message.original, translated: 'Ready message', locale: 'en' }; } };
  const state = new ConversationWorkspace(api); await state.load(); await wait(() => reasonCalls === 1); await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.translationFailures.size, 0); reasonPending = false; await state.load(); await wait(() => state.translations.get('request:contact') === 'Ready reason');
  await state.open('support'); await wait(() => messageCalls === 1); await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.translationFailures.size, 0); messagePending = false; await state.load(); await wait(() => state.translations.get('message') === 'Ready message');
});

test('F5 CHAT-07/18 Admin picker state blocks send until explicit upload retry, allows policy-permitted multiple photos and removes local previews without deleting objects',async t=>{
  const dialog={id:'support',context:'support',mode:'support',jobId:null,basis:'repayment',basisId:'request',userRole:'master',canSend:true,canPhoto:true,canTerminate:false,canClose:true,deadline:null,reminderAt:null,languageNotice:null,lastMessageAt:null};
  const media={photos:[],drafts:[]},messages=[],commands=[];let sequence=0,lost=true,uploads=0;
  const api={open(){},async query(value){return value.type==='dialogs'?{type:'dialogs',dialogs:[dialog]}:value.type==='support_requests'?{type:'support_requests',requests:[]}:{type:'chat_history',messages};},async translate(){return '';},async pendingMedia(){return structuredClone(media);},async checkpointChat(chatId,text){media.drafts=[{chatId,text}];},
    async uploadPhoto(id,operationId,reference,mime,source){uploads++;assert.equal(reference.id,'support');assert.equal(mime,'image/png');assert.equal(source.length,3);media.photos.push({id,operationId,chatId:'support',registered:false});if(lost){lost=false;throw new ApiClientFailure('network',undefined,true);}media.photos.at(-1).registered=true;return {id,ownerId:'admin',format:'image/webp',businessRef:reference,present:true};},
    async retryPhoto(id){media.photos.find(value=>value.id===id).registered=true;},async discardPhoto(id){media.photos=media.photos.filter(value=>value.id!==id);},async photo(){return new Uint8Array([1,2,3]);},
    async command(envelope){commands.push(structuredClone(envelope));messages.push({id:envelope.command.id,chatId:'support',authorId:'admin',sender:'helpy',original:envelope.command.original,originalLanguage:'en',photoIds:envelope.command.photoIds,at:1});media.photos=[];media.drafts=[];return {kind:'message',id:envelope.command.id};}};
  const state=new ConversationWorkspace(api),dom=new JSDOM('<section></section>'),root=dom.window.document.querySelector('section'),revoked=[];
  dom.window.URL.createObjectURL=()=>`blob:private-${++sequence}`;dom.window.URL.revokeObjectURL=value=>revoked.push(value);
  const unsubscribe=state.subscribe(()=>{root.replaceChildren();renderConversations(root,state,'en');});t.after(()=>{unsubscribe();releaseConversationMedia(root);dom.window.close();});
  await state.load();await state.open('support');state.edit('Retained draft');
  await state.addPhoto(new File([new Uint8Array([1,2,3])],'image.png',{type:'image/png'}));assert.equal(state.attachments.length,1);const id=state.attachments[0].id;
  assert.equal(root.querySelector('[data-send-message]').disabled,true);await state.send();assert.equal(commands.length,0);
  await state.retryPhoto(id);await state.loadPhoto(id);assert.ok(root.querySelector('[data-attachment] img'));
  await state.discardPhoto(id);assert.equal(state.photos.size,0);assert.equal(revoked.length,1);assert.equal(state.draft,'Retained draft');
  await state.addPhoto(new File([new Uint8Array([1,2,3])],'one.png',{type:'image/png'}));await state.addPhoto(new File([new Uint8Array([1,2,3])],'two.png',{type:'image/png'}));
  assert.equal(state.attachments.length,2);await state.send();assert.equal(commands.length,1);assert.equal(commands[0].command.photoIds.length,2);assert.equal(state.attachments.length,0);
  dialog.canPhoto=false;await state.load();await state.addPhoto(new File([new Uint8Array([1,2,3])],'forbidden.png',{type:'image/png'}));assert.equal(uploads,3);assert.equal(root.querySelector('[data-photo-picker]'),null);
});
