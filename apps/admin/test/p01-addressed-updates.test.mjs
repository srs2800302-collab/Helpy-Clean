import assert from 'node:assert/strict';
import test from 'node:test';
import { AddressedUpdates } from '../src/presentation/addressed-updates.ts';
import { NotificationSound } from '../src/presentation/notification-sound.ts';
import { ConversationWorkspace } from '../src/application/conversation-workspace.ts';
import { ActivityWorkspace } from '../src/application/activity-workspace.ts';
import { ApiClientFailure } from '../src/application/catalog-workspace.ts';

const event = id => ({id,type:'chat_message',at:2,resource:{kind:'support',id:'support-one'}});
const deferred = () => {let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
function fixture(){
  const calls=[],applied=[],document={hidden:false};
  let cursor='10',events=[],failure=false,hold=null;
  const api={async query(input){
    calls.push(structuredClone(input));
    if(failure)throw new Error('network');
    const value={type:'addressed_updates',after:cursor,events:input.after==='g1'?[]:structuredClone(events)};
    if(hold){const current=hold;hold=null;current.started.resolve();await current.release.promise;}
    return value;
  }};
  const updates=new AddressedUpdates(document,api);
  const apply=async (changes,reconcile)=>{applied.push({ids:changes.map(e=>e.id),reconcile});return true;};
  return {calls,applied,document,updates,apply,set(after,next=[]){cursor=after;events=next;},fail(value){failure=value;},hold(){return hold={started:deferred(),release:deferred()};}};
}

test('P01 cursor reconciles first snapshot after obtaining cursor and advances only on successful application',async()=>{
  const f=fixture();
  await f.updates.poll(f.apply);assert.equal(f.calls.length,0);
  f.updates.setActive(true);
  await f.updates.poll(async(changes,reconcile)=>{assert.deepEqual(changes,[]);assert.equal(reconcile,true);f.set('11',[event('during-bootstrap')]);return true;});
  assert.equal(f.calls.at(-1).after,'g1');
  await f.updates.poll(async(changes,reconcile)=>{assert.equal(reconcile,false);assert.deepEqual(changes.map(e=>e.id),['during-bootstrap']);return false;});
  assert.equal(f.calls.at(-1).after,'10');
  await f.updates.poll(f.apply);assert.equal(f.calls.at(-1).after,'10');assert.deepEqual(f.applied.at(-1),{ids:['during-bootstrap'],reconcile:false});
  f.set('11');await f.updates.poll(f.apply);assert.equal(f.calls.at(-1).after,'11');assert.deepEqual(f.applied.at(-1),{ids:[],reconcile:false});
});

test('P01 cursor resumes from last applied position after network loss, hidden window and failed projection',async()=>{
  const f=fixture();f.updates.setActive(true);await f.updates.poll(f.apply);
  f.set('12',[event('missed')]);f.fail(true);await f.updates.poll(f.apply);f.fail(false);
  const calls=f.calls.length;f.document.hidden=true;await f.updates.poll(f.apply);assert.equal(f.calls.length,calls);
  f.document.hidden=false;const hold=f.hold(),pending=f.updates.poll(f.apply);await hold.started.promise;f.document.hidden=true;hold.release.resolve();await pending;
  f.document.hidden=false;await f.updates.poll(async()=>{throw Error('load failed');});
  await f.updates.poll(f.apply);assert.equal(f.calls.at(-1).after,'10');assert.deepEqual(f.applied.at(-1),{ids:['missed'],reconcile:false});
  f.set('12');await f.updates.poll(f.apply);assert.equal(f.calls.at(-1).after,'12');
});

test('P01 explicit session change invalidates old flight and performs new admission reconciliation',async()=>{
  const f=fixture();f.updates.setActive(true);await f.updates.poll(f.apply);
  f.set('12',[event('old-session')]);const hold=f.hold(),pending=f.updates.poll(f.apply);await hold.started.promise;
  f.updates.setActive(false);f.updates.setActive(true);f.set('21');await f.updates.poll(f.apply);
  hold.release.resolve();await pending;
  assert.deepEqual(f.applied,[{ids:[],reconcile:true},{ids:[],reconcile:true}]);assert.equal(f.calls.at(-1).after,'g1');
  await f.updates.poll(f.apply);assert.equal(f.calls.at(-1).after,'21');
  f.set('3');await f.updates.poll(f.apply);assert.deepEqual(f.applied.at(-1),{ids:[],reconcile:true});
  await f.updates.poll(f.apply);assert.equal(f.calls.at(-1).after,'3');
});

test('P01 conversation projection refuses to acknowledge cursor on failed or overlapping read, preserving draft',async()=>{
  let fail=false,hold=null,history=[{id:'m1',chatId:'support-one',authorId:'client',sender:'user',original:'one',originalLanguage:'en',photoIds:[],at:1}];
  const dialog={id:'support-one',context:'support',mode:'support',basis:'contact',basisId:'request-one',userRole:'client',canSend:true,canClose:true};
  const state=new ConversationWorkspace({async query(input){
    if(input.type==='dialogs')return {type:'dialogs',dialogs:[dialog]};
    if(input.type==='support_requests')return {type:'support_requests',requests:[]};
    assert.equal(input.type,'chat_history');if(fail)throw new ApiClientFailure('network');
    const result={type:'chat_history',messages:structuredClone(history)};if(hold){const current=hold;hold=null;current.started.resolve();await current.release.promise;}return result;
  }});
  await state.load();await state.open(dialog.id);state.edit('draft');
  fail=true;assert.equal(await state.refreshAddressed(),false);assert.equal(state.draft,'draft');
  fail=false;history.push({...history[0],id:'m2'});const h={started:deferred(),release:deferred()};hold=h;
  const loading=state.load(true);await h.started.promise;assert.equal(await state.refreshAddressed(),false);h.release.resolve();await loading;
  assert.equal(await state.refreshAddressed(),true);assert.deepEqual(state.messages.map(x=>x.id),['m1','m2']);assert.equal(state.draft,'draft');
});

test('P01 activity projection reports transport failure and retries without losing inbox scope',async()=>{
  let fail=true;const calls=[];
  const state=new ActivityWorkspace({async query(input){calls.push(input);if(input.type==='session')return {type:'session',role:'admin',capabilities:{finance:true}};
    if(fail)throw new ApiClientFailure('network');assert.equal(input.type,'platform_inbox');return {type:'platform_inbox',events:[],messages:[],nextCursor:null};}});
  state.inboxFilter.eventType='contact_requested';
  assert.equal(await state.refreshAddressed('inbox'),false);fail=false;
  assert.equal(await state.refreshAddressed('inbox'),true);assert.equal(calls.at(-1).eventType,'contact_requested');
  assert.equal(state.inboxFilter.eventType,'contact_requested');
});

test('P01 mounted Admin reconciles initial cursor race and retries failed addressed history without manual refresh',async t=>{
  const {JSDOM}=await import('jsdom');
  const {LanguageSettings}=await import('../src/application/language-settings.ts');
  const {CatalogWorkspace}=await import('../src/application/catalog-workspace.ts');
  const {mountAdmin}=await import('../src/presentation/mount-admin.ts');
  const wait=async condition=>{for(let i=0;i<500;i++){if(condition())return;await new Promise(resolve=>setTimeout(resolve,5));}throw Error('UI state timeout');};
  const dom=new JSDOM('<main/>',{pretendToBeVisual:true}),root=dom.window.document.querySelector('main'),calls=[],callbacks=[];
  const capabilities={catalog:false,policy:false,support:true,settingsAdmitted:false,audit:false,finance:false};
  const message=id=>({id,chatId:'support-one',authorId:'client',original:id,photoIds:[],sender:'user',at:100,originalLanguage:'en'});
  let messages=[message('m1')],cursor='1',accessGeneration='one',dbGeneration='initial',failHistory=false,changeKind='support',changeType='chat_message',other=false;
  const qualified=()=>`g1.${dbGeneration}.${cursor}`;
  const api={open(){},async acknowledgeRead(){},async query(input){calls.push(structuredClone(input));switch(input.type){
    case 'session':return {type:'session',userId:'staff',role:'admin',administrativeLevel:'administrator',accessGeneration,capabilities};
    case 'dialogs':return {type:'dialogs',dialogs:[{id:'support-one',context:'support',mode:'support',counterpartId:'client',userRole:'client',canSend:true,canClose:true,basis:'contact',basisId:'first-request',lastMessageAt:messages.at(-1)?.at??null},{id:'support-two',context:'support',mode:'support',counterpartId:'other',userRole:'client',canSend:true,canClose:true,basis:'contact',basisId:'second-request',lastMessageAt:other?101:100}]};
    case 'support_requests':return {type:'support_requests',requests:[]};
    case 'chat_history':if(failHistory)throw new ApiClientFailure('network');return {type:'chat_history',messages:structuredClone(messages)};
    case 'read_state':return {type:'read_state',dialogs:[],chatMessages:[],events:[],inboxMessages:[],unreadCount:0};
    case 'notification_updates':return {type:'notification_updates',after:cursor,events:[]};
    case 'addressed_updates':return {type:'addressed_updates',after:qualified(),events:input.after?.startsWith(`g1.${dbGeneration}.`)&&input.after!==qualified()?[{...event('change-'+cursor),type:changeType,resource:{kind:changeKind,id:changeKind==='contact'?'new-request':other?'support-two':'support-one'}}]:[]};
    default:throw Error(input.type);
  }}};
  const workspace=new CatalogWorkspace(api,true),native=globalThis.setInterval;let dispose;
  t.after(()=>{dispose?.();dom.window.close();});
  globalThis.setInterval=(callback,interval,...args)=>interval===5000?(callbacks.push(()=>callback(...args)),-callbacks.length):native(callback,interval,...args);
  try{dispose=mountAdmin(root,new LanguageSettings({read:()=> 'en',write(){}}),workspace);}finally{globalThis.setInterval=native;}
  await workspace.connect('test');await wait(()=>root.querySelector('[data-dialog=support-one]'));root.querySelector('[data-dialog=support-one]').click();await wait(()=>root.querySelector('[data-message=m1]'));
  await new Promise(resolve=>setTimeout(resolve,0));
  const draft=root.querySelector('[data-conversation-text]');draft.value='Retained draft';draft.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  messages.push(message('m2'));cursor='2';await callbacks[0]();await wait(()=>root.querySelector('[data-message=m2]'));
  calls.length=0;await callbacks[0]();assert.ok(!calls.some(call=>call.type==='chat_history'));assert.ok(!calls.some(call=>call.type==='notification_updates'));
  messages.push(message('m3'));cursor='3';failHistory=true;await callbacks[0]();assert.equal(root.querySelector('[data-message=m3]'),null);
  failHistory=false;await callbacks[0]();await wait(()=>root.querySelector('[data-message=m3]'));
  assert.equal(calls.filter(call=>call.type==='addressed_updates').at(-1).after,'g1.initial.2');assert.equal(root.querySelector('[data-conversation-text]').value,'Retained draft');
  calls.length=0;changeKind='contact';cursor='4';await callbacks[0]();assert.ok(calls.some(call=>call.type==='support_requests'),'new support requests must update the Messages section');
  calls.length=0;changeKind='repayment';cursor='5';await callbacks[0]();assert.ok(calls.some(call=>call.type==='dialogs'),'repayment support requests must update the Messages section');
  calls.length=0;changeType='operation:mark_chat_read';changeKind='support';cursor='6';await callbacks[0]();
  assert.ok(calls.some(call=>call.type==='read_state'),'receipt reconciles read state');
  assert.ok(!calls.some(call=>['dialogs','support_requests','chat_history'].includes(call.type)),'receipt does not reload message data');
  assert.equal(root.querySelector('[data-conversation-text]').value,'Retained draft');
  calls.length=0;other=true;changeType='chat_message';cursor='7';await callbacks[0]();
  assert.ok(calls.some(call=>call.type==='dialogs'));
  assert.ok(!calls.some(call=>call.type==='chat_history'),'unrelated exact support message does not reload the open history');
  assert.ok(root.querySelector('[data-message=m3]'));
  assert.equal(root.querySelector('[data-conversation-text]').value,'Retained draft');
  // Admission may change while the global numeric cursor stays unchanged.
  calls.length=0;accessGeneration='two';messages.push(message('m4'));
  await callbacks[0]();await wait(()=>root.querySelector('[data-message=m4]'));
  assert.equal(calls.find(call=>call.type==='addressed_updates').after,'g1');
  assert.ok(calls.some(call=>call.type==='notification_updates'&&call.after===null));
  assert.ok(calls.some(call=>call.type==='read_state'));
  assert.equal(root.querySelector('[data-conversation-text]').value,'Retained draft');
  calls.length=0;await callbacks[0]();
  assert.equal(calls.find(call=>call.type==='addressed_updates').after,'g1.initial.7');
  assert.ok(!calls.some(call=>['dialogs','support_requests','chat_history','notification_updates'].includes(call.type)));
  // Logical restore at the same sequence and unchanged access scope. A failed
  // history refresh must not re-enable acknowledgement or advance the cursor.
  calls.length=0;dbGeneration='a'.repeat(32);messages=[message('restored')];failHistory=true;
  await callbacks[0]();assert.equal(root.querySelector('[data-message=restored]'),null);
  assert.ok(!calls.some(call=>call.type==='read_state'));
  assert.ok(calls.some(call=>call.type==='notification_updates'&&call.after===null));
  calls.length=0;failHistory=false;await callbacks[0]();await wait(()=>root.querySelector('[data-message=restored]'));
  assert.equal(calls.find(call=>call.type==='addressed_updates').after,'g1.initial.7');
  assert.equal(root.querySelector('[data-message=m4]'),null);
  assert.equal(root.querySelector('[data-conversation-text]').value,'Retained draft');
  assert.ok(calls.some(call=>call.type==='read_state'));
  calls.length=0;await callbacks[0]();
  assert.equal(calls.find(call=>call.type==='addressed_updates').after,qualified());
  assert.ok(!calls.some(call=>['dialogs','support_requests','chat_history','notification_updates'].includes(call.type)));
});

test('P01 an independently caught-up sound cursor skips only a freshly confirmed empty global window',async()=>{
  const f=fixture(),calls=[];let soundCursor='10',fail=false;
  const sound=new NotificationSound({hidden:false,addEventListener(){},removeEventListener(){},hasFocus(){return true;}},{async query(input){calls.push(input);if(fail)throw Error('network');return {type:'notification_updates',after:soundCursor,events:[]};}},()=>null);
  try{
    f.updates.setActive(true);sound.setActive(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.length,1);
    assert.equal(await f.updates.poll(f.apply),null,'first reconciliation is not an empty observation');
    const empty=await f.updates.poll(f.apply);assert.equal(empty,'10');await sound.poll(empty);assert.equal(calls.length,1);
    f.set('11');soundCursor='11';const advanced=await f.updates.poll(f.apply);assert.equal(advanced,null,'filtered events can advance the global cursor');
    fail=true;await sound.poll(advanced);assert.equal(calls.length,2);
    fail=false;await sound.poll(await f.updates.poll(f.apply));assert.equal(calls.length,3,'sound must independently catch up after failure');assert.equal(calls.at(-1).after,'10');
    await sound.poll(await f.updates.poll(f.apply));assert.equal(calls.length,3);
    f.fail(true);await sound.poll(await f.updates.poll(f.apply));assert.equal(calls.length,4,'failed addressed poll is not fresh evidence');f.fail(false);
    await sound.poll(await f.updates.poll(async()=>false));assert.equal(calls.length,5,'failed application cannot suppress sound');
    f.set('3');soundCursor='3';await sound.poll(await f.updates.poll(f.apply));assert.equal(calls.length,6,'restored cursor must reconcile sound');
    sound.setActive(false);sound.setActive(true);await new Promise(resolve=>setImmediate(resolve));assert.equal(calls.length,7);assert.equal(calls.at(-1).after,null);
  }finally{sound.dispose();}
});

test('P01 catalogue invalidation retains local candidate and reports failed or stale reads',async()=>{
  const {CatalogWorkspace}=await import('../src/application/catalog-workspace.ts');
  const caps={catalog:true};let current=null,fail=false;
  const workspace=new CatalogWorkspace({open(){},async query(input){
    if(input.type==='session')return {type:'session',role:'admin',capabilities:caps};
    if(fail)throw new ApiClientFailure('network');
    return {type:'admin_catalog',current,drafts:[]};
  }},true);
  await workspace.connect('fixture');const draft=workspace.candidate();
  fail=true;assert.equal(await workspace.refresh(true),false);assert.equal(workspace.previewable(draft),true);
  fail=false;assert.equal(await workspace.refresh(true),true);
  current={...draft,status:'published'};assert.equal(await workspace.refresh(true),true);
  assert.equal(workspace.previewable(draft),false);assert.equal(workspace.status,'conflict');
  current=null;assert.equal(await workspace.refresh(true),false);
});

test('P01 policy invalidation and effective-time refresh preserve edits and bound retries',async()=>{
  const {SystemSettings}=await import('../src/application/system-settings.ts');
  const {policy}=await import('../../backend/test/f2-fixtures.mjs');
  const wire=value=>JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));
  const first=wire(policy()),second={...first,version:'second',effectiveAt:100},third={...first,version:'third',effectiveAt:110};
  let current=first,latest='third',fail=false,calls=0;
  const state=new SystemSettings({async query(){calls++;if(fail)throw new ApiClientFailure('network');return {type:'admin_policy',current:structuredClone(current),latestVersion:latest,revisions:[first,second,third].map(({version,effectiveAt})=>({version,effectiveAt}))};}});
  assert.equal(await state.load(),true);assert.equal(await state.refreshEffective(99),true);assert.equal(calls,1);
  state.edit('supportRequestPhotoLimit',2);current=second;
  assert.equal(await state.refreshEffective(100),true);assert.equal(state.view.current.version,'second');assert.equal(state.draft.supportRequestPhotoLimit,2);
  assert.equal(await state.refreshEffective(109),true);assert.equal(calls,2);
  current=third;assert.equal(await state.refreshEffective(110),true);assert.equal(calls,3);assert.equal(state.view.current.version,'third');
  latest='fourth';assert.equal(await state.load(true),true);assert.equal(state.status,'conflict');assert.equal(state.draft.supportRequestPhotoLimit,2);
  fail=true;assert.equal(await state.load(true),false);assert.equal(state.draft.supportRequestPhotoLimit,2);
  const skew=new SystemSettings({async query(){calls++;return {type:'admin_policy',current:first,latestVersion:'second',revisions:[first,second].map(({version,effectiveAt})=>({version,effectiveAt}))};}});
  await skew.load();const baseline=calls;await skew.refreshEffective(100);await skew.refreshEffective(105);assert.equal(calls,baseline+1);await skew.refreshEffective(160);assert.equal(calls,baseline+2);
});

test('P01 repayment reference invalidation preserves dirty method and refuses failed read',async()=>{
  const {RepaymentSettings}=await import('../src/application/repayment-settings.ts');let fail=false;
  let methods=[{method:'cash',revision:'r1',instruction:'old'}];
  const state=new RepaymentSettings({async query(){if(fail)throw new ApiClientFailure('network');return {type:'repayment_methods',methods:structuredClone(methods)};}});
  assert.equal(await state.load(),true);state.edit('cash','instruction','local');methods=[{method:'cash',revision:'r2',instruction:'remote'}];
  assert.equal(await state.load(true),true);assert.equal(state.methods[0].revision,'r2');assert.equal(state.drafts.get('cash').instruction,'local');
  fail=true;assert.equal(await state.load(true),false);assert.equal(state.drafts.get('cash').instruction,'local');
});

test('P01 notification reference invalidation preserves unsaved preferences and uncertain envelope',async()=>{
  const {NotificationSettings}=await import('../src/application/notification-settings.ts');let fail=false;
  let preference={userId:'admin',role:'admin',channels:['in_app'],eventTypes:['chat_message'],soundRequested:false};
  const state=new NotificationSettings({async query(){if(fail)throw new ApiClientFailure('network');return {type:'notification_settings',preference:structuredClone(preference),channels:['in_app'],eventTypes:['chat_message']};},async command(){throw new ApiClientFailure('network',undefined,true);}},()=>{});
  assert.equal(await state.load(),true);state.edit('soundRequested','sound',true);preference={...preference,channels:[]};
  assert.equal(await state.load(true),true);assert.equal(state.draft.soundRequested,true);assert.equal(state.status,'unsaved');assert.deepEqual(state.value.preference.channels,[]);
  fail=true;assert.equal(await state.load(true),false);assert.equal(state.status,'unsaved');assert.equal(state.draft.soundRequested,true);
  fail=false;await state.save();const pending=structuredClone(state.pending);assert.ok(pending);assert.equal(await state.load(true),true);assert.deepEqual(state.pending,pending);assert.equal(state.status,'mutationUncertain');
});

test('P01 mounted Admin applies reference signals without additional empty-cycle queries and retries on failure',async t=>{
  const {JSDOM}=await import('jsdom');
  const {CatalogWorkspace}=await import('../src/application/catalog-workspace.ts');
  const {LanguageSettings}=await import('../src/application/language-settings.ts');
  const {mountAdmin}=await import('../src/presentation/mount-admin.ts');
  const {policy}=await import('../../backend/test/f2-fixtures.mjs');
  const wire=value=>JSON.parse(JSON.stringify(value,(_,v)=>typeof v==='bigint'?String(v):v));
  const first=wire(policy()),second={...first,version:'second',effectiveAt:1,supportRequestPhotoLimit:3};
  const dom=new JSDOM('<main/>',{pretendToBeVisual:true}),root=dom.window.document.querySelector('main'),calls=[],callbacks=[];
  const caps={catalog:true,policy:true,support:false,settingsAdmitted:true,audit:false,finance:false,repaymentSettings:true};
  let cursor='1',events=[],current=null,policyCurrent=first,failCatalog=false,failPolicy=false;
  const preference={userId:'admin',role:'admin',channels:[],eventTypes:[],soundRequested:false};
  const api={open(){},async query(input){calls.push(structuredClone(input));switch(input.type){
    case 'session':return {type:'session',userId:'admin',role:'admin',administrativeLevel:'superadmin',capabilities:caps};
    case 'admin_catalog':if(failCatalog)throw new ApiClientFailure('network');return {type:'admin_catalog',current,drafts:[]};
    case 'admin_policy':if(failPolicy)throw new ApiClientFailure('network');return {type:'admin_policy',current:policyCurrent,latestVersion:policyCurrent.version,revisions:[{version:policyCurrent.version,effectiveAt:policyCurrent.effectiveAt}]};
    case 'repayment_methods':return {type:'repayment_methods',methods:[]};
    case 'notification_settings':return {type:'notification_settings',preference,channels:[],eventTypes:[]};
    case 'notification_updates':return {type:'notification_updates',after:cursor,events:[]};
    case 'addressed_updates':return {type:'addressed_updates',after:cursor,events:input.after==='g1'||input.after===cursor?[]:events};
    case 'read_state':return {type:'read_state',dialogs:[],chatMessages:[],events:[],inboxMessages:[],unreadCount:0};
    default:throw Error(input.type);
  }}};
  const workspace=new CatalogWorkspace(api,true),native=globalThis.setInterval;let dispose;
  const wait=async condition=>{for(let i=0;i<200;i++){if(condition())return;await new Promise(resolve=>setTimeout(resolve,5));}throw Error('UI state timeout');};
  t.after(()=>{dispose?.();dom.window.close();});
  globalThis.setInterval=(callback,interval,...args)=>interval===5000?(callbacks.push(()=>callback(...args)),-callbacks.length):native(callback,interval,...args);
  try{dispose=mountAdmin(root,new LanguageSettings({read:()=> 'en',write(){}}),workspace);}finally{globalThis.setInterval=native;}
  await workspace.connect('test');await callbacks[0]();calls.length=0;await callbacks[0]();
  const referenceTypes=['admin_catalog','admin_policy','repayment_methods','notification_settings'];
  assert.equal(calls.filter(call=>referenceTypes.includes(call.type)).length,0);
  const draft=workspace.candidate();current={...draft,status:'published'};cursor='2';events=[{...event('catalog'),type:'operation:publish_catalog',resource:null}];failCatalog=true;await callbacks[0]();assert.equal(workspace.current,null);
  failCatalog=false;await callbacks[0]();assert.equal(workspace.current.version,draft.version);assert.equal(calls.filter(call=>call.type==='addressed_updates').at(-1).after,'1');
  root.querySelector('[data-action=systemSettings]').click();await wait(()=>root.querySelector('[data-policy-field=supportRequestPhotoLimit]')&&!root.querySelector('[data-policy-field=supportRequestPhotoLimit]').disabled);
  const control=root.querySelector('[data-policy-field=supportRequestPhotoLimit]');control.value='2';control.dispatchEvent(new dom.window.Event('input',{bubbles:true}));
  policyCurrent=second;cursor='3';events=[{...event('policy'),type:'operation:publish_policy',resource:null}];failPolicy=true;await callbacks[0]();
  failPolicy=false;await callbacks[0]();assert.equal(calls.filter(call=>call.type==='addressed_updates').at(-1).after,'2');assert.equal(root.querySelector('[data-policy-field=supportRequestPhotoLimit]').value,'2');
  calls.length=0;await callbacks[0]();assert.equal(calls.filter(call=>referenceTypes.includes(call.type)).length,0);
});
