import assert from 'node:assert/strict';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {ActivityWorkspace} from '../src/application/activity-workspace.ts';
import {AdministrationWorkspace} from '../src/application/administration-workspace.ts';
import {ApiClientFailure,CatalogWorkspace} from '../src/application/catalog-workspace.ts';
import {ConversationWorkspace} from '../src/application/conversation-workspace.ts';
import {LanguageSettings} from '../src/application/language-settings.ts';
import {SystemSettings} from '../src/application/system-settings.ts';
import {renderFinance} from '../src/presentation/finance-page.ts';
import {renderAdministration} from '../src/presentation/administration-page.ts';
import {mountAdmin} from '../src/presentation/mount-admin.ts';
import {renderPrivatePhoto,synchronizePrivatePhotos,releaseConversationMedia} from '../src/presentation/private-photo.ts';
import {renderActivity} from '../src/presentation/activity-page.ts';
import {uiText,codeText} from '@helpy/contracts';

const capabilities={catalog:false,policy:false,support:true,settingsAdmitted:false,audit:false,finance:true};
const session={type:'session',userId:'staff',role:'admin',administrativeLevel:'administrator',capabilities};
const debt={outstandingDebt:'300',effectiveMasterDebtThreshold:'1000',individualThreshold:null,thresholdSource:'global',cashAvailable:true,mode:'cash_and_noncash',currency:'THB'};
const request={id:'r',masterId:'A',amount:'100',agreedAmount:'80',agreementId:'agreement',status:'agreed',method:'cash',requestedAt:100,supportChatId:'s',receiptId:null};
const record={id:'repayment:r',kind:'repayment',amount:'100',at:100,beneficiaryId:'A',repayment:request,state:'agreed',attempts:[],receipt:null};
const wait=async(predicate)=>{for(let index=0;index<100;index++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('UI did not settle');};
const host=t=>{const dom=new JSDOM('<main/>',{pretendToBeVisual:true});t.after(()=>dom.window.close());return {dom,root:dom.window.document.querySelector('main')};};

test('R6 RES-05 TH/RU/EN inspection distinguishes missing and negative answers and displays saved financial and evidence context without mutation',t=>{
 const {root}=host(t),rate={numerator:'1',denominator:'10'},source={caseId:'case',jobId:'job',inspectionId:'inspection',snapshot:{catalogKey:'saved-catalog',items:[],publicAddress:'PUBLIC',address:'PRIVATE',photoIds:[]},financial:{fap:'1000',policyVersion:'saved-policy',commission:rate,mutualCancellationFee:rate,falseCallFee:rate,falseCallMasterShare:rate},funds:'held',payment:{method:'card',operationId:'payment',amount:'1000',status:'success'},materials:[],messages:[],evidence:[{id:'work-reference',actorId:'master',actorRole:'master',at:100,explanation:'SYNTHETIC RELATED EVIDENCE',photoIds:[]}],cancellation:{id:'cancel',initiator:'client',classification:'partial',remainingWork:'CLIENT REMAINDER',response:null}};
  const state={readErrors:new Map(),resource:{kind:'resolution',id:'case',deadline:null,inspection:source},inbox:{events:[],messages:[],nextCursor:null},inboxFilter:{},busy:false,pending:null,status:null};
 for(const language of ['th','ru','en']){
   source.cancellation.response=null;root.replaceChildren();renderActivity(root,state,language,'inbox',false);assert.ok(root.textContent.includes(uiText(language,'noCancellationResponse')));
    source.cancellation.response={actorId:'master',remainingWork:'MASTER REMAINDER',workStopped:false,financialConsent:false,evidence:['work-reference']};const before=structuredClone(state);root.replaceChildren();renderActivity(root,state,language,'inbox',false);
    assert.ok(!root.textContent.includes('{count}'),language+': related-record count must be interpolated');
   for(const text of ['CLIENT REMAINDER','MASTER REMAINDER','SYNTHETIC RELATED EVIDENCE','saved-policy','1/10',codeText(language,'partial'),`${uiText(language,'workStopped')}: ${uiText(language,'no')}`,`${uiText(language,'financialConsent')}: ${uiText(language,'no')}`])assert.ok(root.textContent.includes(text),language+': '+text);
   assert.ok(!root.textContent.includes(uiText(language,'noCancellationResponse')));assert.ok(root.querySelector('[data-inspection-evidence="work-reference"]'));assert.equal(root.querySelector('input,textarea,form'),null);assert.deepEqual(state,before);
 }
});

test('R79 RE20/34 Admin cached photo reopening waits for current authorization and rejects late results',async t=>{
  const {dom,root}=host(t),request={id:'photo-request',status:'pending',photoIds:['p']};
  dom.window.URL.createObjectURL=()=>`blob:${crypto.randomUUID()}`;dom.window.URL.revokeObjectURL=()=>{};
  dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new dom.window.Event('close'));};
  const viewer=()=>dom.window.document.querySelector('dialog');
  let resolve,reject,pending=false;
  const state=new ConversationWorkspace({async photo(){return pending?new Promise((yes,no)=>{resolve=yes;reject=no;}):new Uint8Array([1]);},async query(input){return input.type==='dialogs'?{type:'dialogs',dialogs:[]}:{type:'support_requests',requests:[request]};}});
  state.requests=[request];state.draft='Independent draft';state.subscribe(()=>synchronizePrivatePhotos(root,state.photos));
  for(const error of [new ApiClientFailure('api','Forbidden'),new ApiClientFailure('timeout'),null]){
    pending=false;await state.loadPhoto('p');root.replaceChildren();renderPrivatePhoto(root,root,'p',state,'en');pending=true;
    root.querySelector('.photo-thumbnail').click();await Promise.resolve();
    assert.equal(state.photos.has('p'),false);assert.equal(viewer(),null);
    if(error){reject(error);await wait(()=>!state.loadingPhotos.size);assert.equal(viewer(),null);assert.equal(state.draft,'Independent draft');}
    else {state.clear();resolve(new Uint8Array([2]));await wait(()=>!state.loadingPhotos.size);assert.equal(viewer(),null);}
  }
  state.requests=[request];pending=false;await state.loadPhoto('p');root.replaceChildren();renderPrivatePhoto(root,root,'p',state,'en');pending=true;
  root.querySelector('.photo-thumbnail').click();await Promise.resolve();resolve(new Uint8Array([3]));await wait(()=>viewer()?.open);
  assert.equal(state.photos.get('p')[0],3);releaseConversationMedia(root);assert.equal(viewer(),null);
});

test('R79 RE19 slow periodic identity/work reads cannot overlap or starve their own result',async()=>{
  let release,calls=0,slow=false;
  const api={open(){},async query(){calls++;if(slow)return new Promise(resolve=>{release=resolve;});return session;}};
  const state=new CatalogWorkspace(api,true);await state.connect('fixture');slow=true;const before=calls;
  const first=state.refresh(true);await Promise.resolve();await state.refresh(true);assert.equal(calls,before+1);
  release({...session,work:{support:5,finance:2,inbox:null}});await first;assert.equal(state.work.support,5);
  state.disconnect();assert.equal(state.work,null);
});

test('R79 RE23 explicit inheritance, individual zero, equal-to-global intention and unrelated repayment command preserve the correct draft',async t=>{
  const commands=[],state=new ActivityWorkspace({async query(input){if(input.type==='session')return session;if(input.type==='repayment')return {type:'repayment',request};return {type:'financial_overview',masterId:'A',debt,records:[record],nextCursor:null};},async command(envelope){commands.push(envelope);return {kind:'repayment',id:'r'};}});
  state.selectMaster('A');await state.load('finance');assert.equal(state.threshold,'');
  const {dom,root}=host(t);renderFinance(root,state,'ru',true);
  const form=root.querySelector('[data-threshold]');assert.equal(form.querySelector('button').disabled,true);assert.equal([...form.querySelectorAll('button')].at(-1).disabled,true);
  const input=form.querySelector('input');input.value='1000';input.dispatchEvent(new dom.window.Event('input'));assert.equal(form.querySelector('button').disabled,false);
  state.threshold='777';state.thresholdDirty=true;
  await state.execute({type:'close_repayment',requestId:'r',reason:'Separate operation'});
  assert.equal(state.threshold,'777');assert.equal(state.thresholdDirty,true);assert.equal(state.selectedRequestId,'r');assert.equal(commands.length,1);assert.equal(commands[0].command.type,'close_repayment');
  debt.individualThreshold='0';debt.thresholdSource='individual';state.thresholdDirty=false;await state.load('finance');assert.equal(state.threshold,'0');
  root.replaceChildren();renderFinance(root,state,'ru',true);assert.equal(root.querySelector('[data-threshold] button').disabled,true);assert.equal([...root.querySelector('[data-threshold]').querySelectorAll('button')].at(-1).disabled,false);
  debt.individualThreshold=null;debt.thresholdSource='global';
});

test('R79 RE23/34 a denied unrelated request cannot erase the authorized master threshold draft',async()=>{
  const state=new ActivityWorkspace({async query(input){if(input.type==='session')return session;if(input.type==='repayment'||input.type==='administrative_resource')throw new ApiClientFailure('api','Forbidden');return {type:'financial_overview',masterId:'A',debt,records:[record],nextCursor:null};}});
  state.selectMaster('A');await state.load('finance');state.threshold='777';state.thresholdDirty=true;
  const finance=state.finance;await state.chooseRequest('forbidden');
  assert.equal(state.threshold,'777');assert.equal(state.thresholdDirty,true);assert.equal(state.confirmedMasterId,'A');assert.equal(state.finance,finance);assert.equal(state.status,'accessDenied');
  await state.openResource('contact','forbidden','event');assert.equal(state.resource,null);assert.equal(state.status,'accessDenied');
});

test('R79 RE17/20/34 resource denial revalidates the parent without clearing a permitted chat draft',async()=>{
  const dialog={id:'chat',context:'support',mode:'support',canSend:true,canPhoto:true},message={id:'m',chatId:'chat',original:'Original',originalLanguage:'ru',photoIds:['p']};
  let denied=false;
  const state=new ConversationWorkspace({async query(input){if(denied)throw new ApiClientFailure('api','Forbidden');if(input.type==='dialogs')return {type:'dialogs',dialogs:[dialog]};if(input.type==='support_requests')return {type:'support_requests',requests:[]};return {type:'chat_history',messages:[message]};},async messageTranslation(){throw new ApiClientFailure('api','Forbidden');},async photo(){throw new ApiClientFailure('api','Forbidden');}});
  state.dialogs=[dialog];state.selected=dialog;state.messages=[message];state.edit('Unrelated draft');await state.loadPhoto('p');await wait(()=>!state.loadingPhotos.size&&!state.loading);
  assert.equal(state.selected.id,'chat');assert.equal(state.draft,'Unrelated draft');assert.equal(state.photos.size,0);
  await wait(()=>!state.reading&&!state.translating);denied=true;await state.load();assert.equal(state.selected,null);assert.equal(state.draft,'');assert.equal(state.status,'accessDenied');
});

for(const language of ['ru','th','en'])test(`R79 RE18 cold ${language} Admin uses its selected locale before translating requests`,async t=>{
  const targets=[],source=language==='en'?'ru':'en';
  const api={open(){},async query(input){if(input.type==='session')return session;if(input.type==='dialogs')return {type:'dialogs',dialogs:[]};if(input.type==='support_requests')return {type:'support_requests',requests:[{id:'r',userId:'A',displayName:'Author',userRole:'master',reason:'Original',originalLanguage:source,createdAt:100,status:'pending',photoIds:[],chatId:null}]};throw new Error(input.type);},async supportRequestTranslation(id,target){targets.push(target);return {original:'Original',translated:'Translated',locale:target,originalLanguage:source};}};
  const {root}=host(t),workspace=new CatalogWorkspace(api,true),dispose=mountAdmin(root,new LanguageSettings({read:()=>language,write(){}}),workspace);t.after(dispose);await workspace.connect('fixture');await wait(()=>targets.length>0);assert.deepEqual(targets,[language]);
});

test('R79 RE25 a successful reload of the same version removes the previous load error without changing the Policy',async()=>{
  const view={type:'admin_policy',current:{version:'v',effectiveAt:100,repaymentRoutes:['cash','bank_transfer','promptpay','wallet','card']},latestVersion:'v',revisions:[{version:'v',effectiveAt:100}]};
  let fails=false;const state=new SystemSettings({async query(){if(fails)throw new Error('offline');return view;}});await state.load();const draft=state.draft;fails=true;await state.load();assert.equal(state.status,'loadFailed');fails=false;await state.load();assert.equal(state.status,null);assert.equal(state.draft,draft);assert.deepEqual(state.view.current.repaymentRoutes,view.current.repaymentRoutes);
});

test('R79 RE32 independent groups, immutable selected IDs, finite admission and safe key status',async t=>{
  const staff=[{userId:'A',active:true,permissions:['catalog'],settingsConfigured:true,delegation:{permissions:['support'],expiresAt:null,expiredAt:null}},{userId:'B',active:true,permissions:['finance'],settingsConfigured:false,delegation:null}];
  const view={level:'superadmin',canManage:true,admitted:true,scope:['catalog','support','finance'],expiresAt:null,stepUpUntil:0,seats:3,staff,email:null};const commands=[];
  const state=new AdministrationWorkspace({async administration(envelope){commands.push(envelope);if(envelope.action.action==='delegate')staff[0].delegation=null;return structuredClone(view);}});state.view=structuredClone(view);state.select('A');
  const {root}=host(t);renderAdministration(root,state,'ru');assert.equal(root.querySelector('[data-admin-field=identifier]'),null);assert.equal(root.querySelector('[data-admin-action=saveChanges]').disabled,true);
  state.permissions.add('support');state.editGroup('permissions');await state.perform({action:'delegate',userId:'A',permissions:[],expiresAt:null});
  assert.equal(state.delegatedPermissions.size,0);assert.equal(state.expiry,'');assert.equal(state.permissions.has('support'),true);assert.equal(state.dirtyGroups.has('permissions'),true);
  state.secret='Entered only';state.select('B');assert.equal(state.secret,'');assert.deepEqual([...state.permissions],['finance']);assert.equal(state.target,'B');
  root.replaceChildren();state.view={...state.view,level:'administrator',admitted:false,stepUpUntil:0};renderAdministration(root,state,'ru');assert.equal(root.querySelector('[data-employee-group]'),null);assert.equal(commands.length,1);
});


for(const [label,error,expected] of [
  ['authorized',null,'saved'],
  ['forbidden',new ApiClientFailure('api','Forbidden'),'accessDenied'],
  ['network',new ApiClientFailure('network'),'loadFailed'],
  ['invalid',new ApiClientFailure('invalid'),'loadFailed']
])test(`PASS5 RES-05 inspection ${label}: one command, current material read determines status`,async()=>{
  const resource={kind:'resolution',id:'case'};
  let commands=0,reads=0,readError=error;
  const state=new ActivityWorkspace({
    async command(envelope){
      commands++;
      assert.deepEqual(envelope.command,{type:'inspect_resolution',caseId:'case'});
      return {kind:'resolution_evidence',id:'case'};
    },
    async query(input){
      if(input.type==='session')return session;
      if(input.type==='platform_inbox')return {type:'platform_inbox',events:[],messages:[],nextCursor:null};
      assert.deepEqual(input,{type:'administrative_resource',kind:'resolution',id:'case'});
      reads++;
      if(readError)throw readError;
      return {type:'administrative_resource',resource};
    }
  });
  await state.execute({type:'inspect_resolution',caseId:'case'});
  assert.equal(commands,1);
  assert.equal(reads,1);
  assert.equal(state.pending,null);
  assert.equal(state.status,expected);
  assert.equal(state.resource,error?null:resource);
  if(error){
    readError=null;
    if(expected==='accessDenied')await state.openResource('resolution','case');
    else await state.load('inbox');
    assert.equal(state.resource,resource);
    assert.equal(state.status,null);
    assert.equal(commands,1);
    assert.equal(reads,2);
  }
});

test('PASS5 RES-05 cleared resource cannot receive a late material result or saved status',async()=>{
  let resolveRead,started,commands=0;
  const reading=new Promise(resolve=>{started=resolve;});
  const state=new ActivityWorkspace({
    async command(){
      commands++;
      return {kind:'resolution_evidence',id:'case'};
    },
    async query(input){
      if(input.type==='session')return session;
      if(input.type==='platform_inbox')return {type:'platform_inbox',events:[],messages:[],nextCursor:null};
      assert.equal(input.type,'administrative_resource');
      return new Promise(resolve=>{resolveRead=resolve;started();});
    }
  });
  const pending=state.execute({type:'inspect_resolution',caseId:'case'});
  await reading;
  state.clearResource();
  resolveRead({type:'administrative_resource',resource:{kind:'resolution',id:'case'}});
  await pending;
  assert.equal(state.resource,null);
  assert.equal(state.status,null);
  assert.equal(state.pending,null);
  assert.equal(commands,1);
});
