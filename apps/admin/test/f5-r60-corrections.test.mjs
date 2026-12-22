import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { ActivityWorkspace } from '../src/application/activity-workspace.ts';
import { AuditWorkspace } from '../src/application/audit-workspace.ts';
import { ConversationWorkspace } from '../src/application/conversation-workspace.ts';
import { ApiClientFailure } from '../src/application/catalog-workspace.ts';
import { renderActivity } from '../src/presentation/activity-page.ts';

const session={type:'session',role:'admin',capabilities:{finance:true,audit:true}};
const debt={outstandingDebt:'300',effectiveMasterDebtThreshold:'1000',cashAvailable:true,mode:'cash_and_noncash',currency:'THB'};
const deferred=()=>{let resolve;const promise=new Promise(value=>resolve=value);return {promise,resolve};};

test('F5 R60 D07 confirmed finance scope fences selection, late answers, failed loads and threshold intent',async()=>{
  const commands=[],reads=[];let delayed=null,failed=false;
  const api={async query(input){if(input.type==='session')return session;reads.push(structuredClone(input));if(delayed)return delayed.promise;if(failed)throw new ApiClientFailure('network');return {type:'financial_overview',debt:input.masterId?debt:null,records:[],nextCursor:'page-2'};},async command(envelope){commands.push(structuredClone(envelope));}};
  const value=new ActivityWorkspace(api);
  value.selectMaster('A');await value.load('finance');assert.equal(value.confirmedMasterId,'A');
  value.selectMaster('B');assert.equal(value.finance,null);assert.equal(value.threshold,'');
  await value.execute({type:'threshold',masterId:'B',amount:'7'});assert.equal(commands.length,0);
  await value.load('finance',true);assert.equal(reads.length,1);
  delayed=deferred();const reading=value.load('finance');await Promise.resolve();
  value.selectMaster('A');delayed.resolve({type:'financial_overview',debt,records:[],nextCursor:null});await reading;
  assert.equal(value.finance,null);assert.equal(value.confirmedMasterId,null);
  delayed=null;await value.load('finance');
  await value.execute({type:'threshold',masterId:'B',amount:'7'});assert.equal(commands.length,0);
  await value.execute({type:'threshold',masterId:'A',amount:'7'});assert.equal(commands.length,1);assert.equal(commands[0].command.masterId,'A');
  const confirmed=value.finance;failed=true;await value.load('finance');assert.equal(value.finance,confirmed);assert.equal(value.confirmedMasterId,'A');assert.equal(value.status,'loadFailed');
});

test('F5 R60 D08 cold and fresh support links load the authorized list; invalid IDs do not open a cached different dialog',async()=>{
  const dialog={id:'support',context:'support',mode:'support',canSend:true,canClose:true};
  let allowed=true;const queries=[];
  const value=new ConversationWorkspace({async query(input){queries.push(input);if(input.type==='dialogs')return {type:'dialogs',dialogs:allowed?[dialog]:[]};if(input.type==='support_requests')return {type:'support_requests',requests:[]};return {type:'chat_history',messages:[]};}});
  await value.open('support');assert.equal(value.selected.id,'support');assert.ok(queries.some(value=>value.type==='chat_history'&&value.chatId==='support'));
  value.edit('Unsent original');await value.open('missing');assert.equal(value.selected,null);assert.equal(value.status,'accessDenied');
  allowed=false;value.dialogs=[];await value.open('support');assert.equal(value.selected,null);assert.equal(value.status,'accessDenied');
});

test('F5 R60 D09 explicitly cleared repayment amount stays empty and no invalid action is enabled or dispatched',async t=>{
  const commands=[],value=new ActivityWorkspace({async command(envelope){commands.push(envelope);}});
  value.finance={type:'financial_overview',debt:null,nextCursor:null,records:[{id:'repayment:r',kind:'repayment',amount:'100',at:100,beneficiaryId:'master',state:'requested',attempts:[],receipt:null,repayment:{id:'r',masterId:'master',amount:'100',requestedAt:100,agreedAmount:null,agreementId:null,status:'requested',method:null,supportChatId:'support'}}]};value.selectedRequestId='r';
  const dom=new JSDOM('<section></section>');t.after(()=>dom.window.close());const root=dom.window.document.querySelector('section');
  const draw=()=>{root.replaceChildren();renderActivity(root,value,'ru','finance',false);};draw();
  const amount=root.querySelector('[data-activity-field="repaymentAmount"]');assert.equal(amount.value,'100');
  amount.value='';amount.dispatchEvent(new dom.window.Event('input'));
  assert.equal(amount.closest('form').querySelector('button').disabled,true);
  amount.closest('form').dispatchEvent(new dom.window.Event('submit',{cancelable:true}));
  assert.equal(commands.length,0);draw();assert.equal(root.querySelector('[data-activity-field="repaymentAmount"]').value,'');
  const record=value.finance.records[0];record.state='agreed';Object.assign(record.repayment,{status:'agreed',agreedAmount:'80',agreementId:'agreement',method:'bank_transfer'});draw();
  assert.equal(root.querySelector('[data-activity-field="repaymentAmount"]'),null);
  assert.ok(root.textContent.includes('80 THB'));assert.equal(root.querySelector('[data-activity-field="financeEvidence"]').closest('form').querySelector('button').disabled,true);
});

for(const mode of ['audit','diagnostics'])test(`F5 R60 D10 ${mode} filters and cursor have one immutable applied scope`,async()=>{
  const calls=[],value=new AuditWorkspace({async query(input){if(input.type==='session')return session;calls.push(structuredClone(input));return input.type==='admin_audit'?{type:'admin_audit',rows:[{id:input.identifier??'initial'}],nextCursor:42}:{type:'admin_diagnostics',entries:[{sequence:1}],nextCursor:42};}});
  value.mode=mode;await value.load();
  value.edit('identifier','new');await value.load(true);assert.equal(calls.length,1);
  await value.load();assert.equal(calls[1].cursor,null);assert.equal(calls[1].identifier,'new');
  const scope={...calls[1]};await value.load(true);assert.deepEqual(calls[2],{...scope,cursor:42});
  value.edit('from','not-a-date');await value.load();assert.equal(value.status,'invalidInput');await value.load(true);assert.equal(calls.length,3);
});

test('R60 D07/D09 clearing the selected repayment and receipt guard use authoritative debt',async()=>{
  const request={id:'r',masterId:'A',amount:'100',agreedAmount:'80',agreementId:'agreement',status:'agreed',method:'cash',requestedAt:1,supportChatId:'s'};
  const record={id:'repayment:r',kind:'repayment',amount:'100',at:1,beneficiaryId:'A',repayment:request,state:'agreed',attempts:[],receipt:null};
  let balance='70';const commands=[];
  const state=new ActivityWorkspace({async query(input){
    if(input.type==='session')return session;
    if(input.type==='repayment')return {type:'repayment',request};
    return {type:'financial_overview',masterId:input.masterId,debt:input.masterId?{...debt,outstandingDebt:balance}:null,records:[record],nextCursor:null};
  },async command(value){commands.push(value);}});
  await state.chooseRequest('r');assert.equal(state.selectedRequestId,'r');
  assert.equal(state.canReceive(request),false);
  await state.execute({type:'receive_repayment',requestId:'r',masterId:'A',amount:'80',agreementId:'agreement',receiptId:'receipt',actuallyReceived:true,evidence:''});
  assert.equal(commands.length,0);
  balance='80';await state.load('finance',false,true);assert.equal(state.canReceive(request),true);
  state.threshold='777';state.thresholdDirty=true;
  await state.chooseRequest('');assert.equal(state.selectedRequestId,null);assert.equal(state.confirmedMasterId,null);assert.equal(state.thresholdDirty,false);assert.equal(state.threshold,'');assert.equal(state.canReceive(request),false);
});

test('R60 UX16 exact Inbox resource: reversed replies, refresh and permission loss',async()=>{
  const a=deferred();let revision='requested',denied=false;
  const resource=(id)=>({type:'administrative_resource',resource:{kind:'repayment',id,state:revision,subjectId:'A'}});
  const state=new ActivityWorkspace({async query(input){
    if(input.type==='session')return session;
    if(input.type==='platform_inbox')return {type:'platform_inbox',events:[],messages:[],nextCursor:null};
    if(input.id==='A')return a.promise;
    if(denied)throw new ApiClientFailure('api','Unauthorized');
    return resource(input.id);
  }});
  const first=state.openResource('repayment','A');await state.openResource('repayment','B');
  a.resolve(resource('A'));await first;assert.equal(state.resource.id,'B');
  revision='received';await state.load('inbox',false,true);assert.equal(state.resource.state,'received');
  denied=true;await state.load('inbox',false,true);assert.equal(state.resource,null);assert.equal(state.status,'accessDenied');
});

test('R60 D14 Inbox refresh keeps the loaded historical boundary and chronological mixed rows',async t=>{
  let rows=[{id:'one',at:20},{id:'two',at:10},{id:'three',at:5}];
  const state=new ActivityWorkspace({async query(input){
    if(input.type==='session')return session;
    const index=input.cursor===null?0:rows.findIndex(row=>row.id===input.cursor)+1;
    const row=rows[index];
    return {type:'platform_inbox',events:row&&row.id!=='two'?[{...row,type:'payment_status',resource:null,status:null,deliveries:[]}]:[],messages:row?.id==='two'?[{...row,original:'Message'}]:[],nextCursor:row&&index<rows.length-1?row.id:null};
  }});
  await state.load('inbox');await state.load('inbox',true);
  rows=[{id:'new',at:30},...rows];await state.load('inbox',false,true);
  assert.deepEqual(state.inbox.events.map(row=>row.id),['new','one']);assert.equal(state.inbox.messages[0].id,'two');
  const dom=new JSDOM('<section></section>');t.after(()=>dom.window.close());const root=dom.window.document.querySelector('section');renderActivity(root,state,'ru','inbox',false);
  assert.deepEqual([...root.querySelectorAll('[data-inbox-event],[data-inbox-message]')].map(row=>row.dataset.inboxEvent??row.dataset.inboxMessage),['new','one','two']);
  assert.ok(root.querySelector('[data-inbox-message] time'));
});
