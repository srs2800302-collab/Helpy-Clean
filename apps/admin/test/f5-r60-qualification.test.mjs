import assert from 'node:assert/strict';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {AdministrationWorkspace} from '../src/application/administration-workspace.ts';
import {ApiClientFailure,CatalogWorkspace} from '../src/application/catalog-workspace.ts';
import {ActivityWorkspace} from '../src/application/activity-workspace.ts';
import {renderAdministration} from '../src/presentation/administration-page.ts';
import {LanguageSettings} from '../src/application/language-settings.ts';
import {mountAdmin} from '../src/presentation/mount-admin.ts';
import {retentionUnit,scaledInput,exactFraction} from '../src/presentation/policy-format.ts';

const wait=async condition=>{for(let i=0;i<500;i++){if(condition())return;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('UI state timeout');};
const view={level:'superadmin',canManage:true,scope:['support','finance'],expiresAt:null,stepUpUntil:0,seats:3,
  staff:[{userId:'manager',active:true,permissions:['finance'],delegation:{permissions:['support'],expiresAt:2000000000,expiredAt:null}}],email:null};

test('D03/R60 UX09: email retry, verification and restart preserve independent explicit preferences',async()=>{
  let saved=structuredClone(view),lost=true,preference={userId:'manager',role:'admin',channels:['unrelated'],eventTypes:['chat_message'],soundRequested:false};const actions=[],commands=[];
  const before=structuredClone(preference);
  const api={async administration(envelope){actions.push(structuredClone(envelope));if(envelope.action.action==='email')saved.email={address:envelope.action.address,enabled:envelope.action.enabled,verified:false,revision:1};if(lost&&envelope.action.action==='email'){lost=false;throw new ApiClientFailure('network',undefined,true);}if(envelope.action.action==='email_verify')saved.email={...saved.email,verified:true};return structuredClone(saved);},
    async command(envelope){commands.push(structuredClone(envelope));preference=envelope.command.preference;}};
  const value=new AdministrationWorkspace(api);await value.load();value.emailAddress='manager@example.invalid';value.emailEnabled=true;value.emailDirty=true;await value.saveEmail();
  assert.ok(value.pending);assert.equal(value.status,'mutationUncertain');assert.equal(commands.length,0);await value.retry();assert.equal(actions[1].operationId,actions[2].operationId);assert.equal(value.status,'saved');assert.equal(value.emailDirty,false);
  await value.perform({action:'email_verify',proof:'fixture'});
  const restarted=new AdministrationWorkspace(api);await restarted.load();assert.equal(restarted.view.email.verified,true);
  assert.deepEqual(commands,[]);assert.deepEqual(preference,before);
});

test('R60 EXT01: ordinary permissions and delegated scope are independent, finite admission and local datetime roundtrip are visible',t=>{
  const state=new AdministrationWorkspace({});state.view=structuredClone(view);state.select('manager');assert.deepEqual([...state.permissions],['finance']);assert.deepEqual([...state.delegatedPermissions],['support']);assert.equal(Date.parse(state.expiry)/1000,2000000000);
  const dom=new JSDOM('<main/>');t.after(()=>dom.window.close());const host=dom.window.document.querySelector('main');renderAdministration(host,state,'ru');assert.equal(host.querySelector('[data-admin-permission=finance]').checked,true);assert.equal(host.querySelector('[data-admin-delegation=support]').checked,true);assert.equal(host.querySelector('[data-admin-delegation=finance]').checked,false);assert.ok(host.querySelector('[data-admin-action=revokeDelegation]'));assert.ok(host.textContent.includes('Делегирование действует'));
});

test('R60 UX03: exact duration roundtrips and Russian plural forms include fractional/teen boundaries',()=>{
  for(const [number,days,years]of [['1','день','год'],['2','дня','года'],['5','дней','лет'],['11','дней','лет'],['21','день','год'],['1.5','дня','года']]){assert.equal(retentionUnit('ru','days',number),days);assert.equal(retentionUnit('ru','years',number),years);}
  for(const seconds of [1,59,61,900,3601,86401])for(const scale of [60,3600,86400])assert.equal(scaledInput(exactFraction(BigInt(seconds),BigInt(scale)),scale),seconds);
});

test('R60 D08/UX12: request outside loaded page obtains exact authorized financial record, without losing history or confirmed master',async()=>{
  const request={id:'last',masterId:'A',amount:'100',requestedAt:1,agreedAmount:'80',status:'agreed',method:'cash',agreementId:'a',supportChatId:'s',receiptId:null},record={id:'repayment:last',kind:'repayment',beneficiaryId:'A',amount:'100',at:1,state:'agreed',attempts:[],repayment:request,receipt:null};
  const state=new ActivityWorkspace({async query(input){if(input.type==='repayment')return {type:'repayment',request};if(input.type==='session')return {type:'session',role:'admin',capabilities:{finance:true}};if(input.type==='administrative_resource')return {type:'administrative_resource',resource:{kind:'repayment',id:'last',subjectId:'A',financialRecord:record}};return {type:'financial_overview',masterId:'A',masterName:'Same name',debt:{outstandingDebt:'300',effectiveMasterDebtThreshold:'1000'},records:[],nextCursor:'another-page'};}});
  await state.chooseRequest('last');assert.equal(state.selectedRequestId,'last');assert.equal(state.confirmedMasterId,'A');assert.equal(state.finance.records[0].repayment.id,'last');assert.equal(state.finance.nextCursor,'another-page');
});

test('R60 Admin D13/D14: unchanged polling keeps DOM, changed messages retain nested scroll, original disclosure and caret on all languages',async t=>{
  t.mock.timers.enable({apis:['setInterval']});
  let messages=[{id:'m1',chatId:'s',authorId:'master',original:'Original',photoIds:[],sender:'user',at:100,originalLanguage:'en'}];
  const capabilities={catalog:false,policy:false,support:true,settingsAdmitted:false,audit:false,finance:false};
  let announced=false;
  const api={open(){},async query(input){if(input.type==='session')return {type:'session',userId:'staff',role:'admin',administrativeLevel:'administrator',capabilities};if(input.type==='dialogs')return {type:'dialogs',dialogs:[{id:'s',context:'support',mode:'support',counterpartId:'master',userRole:'master',canSend:true,canClose:true}]};if(input.type==='support_requests')return {type:'support_requests',requests:[]};if(input.type==='chat_history')return {type:'chat_history',messages:structuredClone(messages)};if(input.type==='addressed_updates'){if(input.after==='g1')return {type:'addressed_updates',after:'1',events:[]};if(messages.length>1&&!announced){announced=true;return {type:'addressed_updates',after:'2',events:[{id:'change-m2',type:'chat_message',at:101,resource:{kind:'support',id:'s'}}]};}return {type:'addressed_updates',after:input.after,events:[]};}throw new Error(input.type);}};
  const workspace=new CatalogWorkspace(api,true),dom=new JSDOM('<main/>',{pretendToBeVisual:true});const root=dom.window.document.querySelector('main');const dispose=mountAdmin(root,new LanguageSettings({read:()=> 'en',write(){}}),workspace);t.after(()=>{dispose();dom.window.close();});await workspace.connect('test');await wait(()=>root.querySelector('[data-dialog=s]'));root.querySelector('[data-dialog=s]').click();await wait(()=>root.querySelector('[data-message=m1]'));
  let draft=root.querySelector('[data-conversation-text]');draft.value='Retained draft';draft.dispatchEvent(new dom.window.Event('input',{bubbles:true}));draft.focus();draft.setSelectionRange(2,7);
  // Let the durable checkpoint settle before the three unchanged cycles.
  await new Promise(resolve=>setTimeout(resolve,0));
  for(let i=0;i<3;i++){t.mock.timers.tick(5000);await new Promise(resolve=>setTimeout(resolve,10));assert.equal(root.querySelector('[data-conversation-text]'),draft);assert.equal(root.querySelector('[data-conversation-text]').value,'Retained draft');assert.equal(dom.window.document.activeElement,root.querySelector('[data-conversation-text]'));assert.equal(root.querySelector('[data-conversation-text]').selectionStart,2);}
  const panel=root.querySelector('[data-conversation-history]');panel.scrollTop=42;messages.push({...messages[0],id:'m2',original:'New event',at:101});t.mock.timers.tick(5000);await wait(()=>root.querySelector('[data-message=m2]'));assert.equal(root.querySelector('[data-conversation-history]').scrollTop,42);
  for(const language of ['th','ru','en']){const menu=root.querySelector('#interface-language');menu.value=language;menu.dispatchEvent(new dom.window.Event('change'));assert.equal(root.querySelector('[data-conversation-text]').value,'Retained draft');assert.equal(root.querySelector('[data-conversation-text]').selectionStart,2);assert.equal(root.querySelector('[data-conversation-history]').scrollTop,42);}
  workspace.disconnect();assert.equal(root.querySelector('[data-message]'),null);
});
