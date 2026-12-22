import assert from 'node:assert/strict';
import test from 'node:test';
import {AdministrationWorkspace} from '../src/application/administration-workspace.ts';
import {ActivityWorkspace} from '../src/application/activity-workspace.ts';
import {BrowserApi} from '../src/infrastructure/browser-api.ts';
import {ApiClientFailure} from '../src/application/catalog-workspace.ts';

const session='synthetic-current-session',key='synthetic-independent-key';
const employee=id=>({userId:id,active:true,permissions:['support'],settingsConfigured:false,delegation:null});
const view={level:'superadmin',canManage:true,admitted:true,scope:['support'],expiresAt:null,stepUpUntil:0,seats:3,staff:[employee('A'),employee('B')],email:null};
test('M01 transport rejects session reuse before any credential mutation or settings admission',async()=>{
  let requests=0;const api=new BrowserApi(async()=>{requests++;throw Error('unexpected network request');});api.open(session);
  for(const action of [{action:'settings_secret',userId:'A',secret:session},{action:'management_step_up',proof:session},{action:'email_verify',proof:session}])await assert.rejects(api.administration({operationId:'fixture-operation',action}),error=>error instanceof ApiClientFailure&&error.code==='InvalidConfiguration'&&!error.outcomeUnknown);
  await assert.rejects(api.settingsAccess(session,'fixture-operation'),error=>error.code==='InvalidConfiguration');
  assert.equal(requests,0);assert.equal(api.isSessionCredential(key),false);
  api.open('another-session');assert.equal(api.isSessionCredential(session),false);assert.equal(api.isSessionCredential('another-session'),true);
});
test('M01 independent credentials and committed email are required; employee selection clears the key',async()=>{
  const calls=[];let saved=structuredClone(view);
  const state=new AdministrationWorkspace({isSessionCredential:value=>value===session,async administration(envelope){calls.push(envelope.action);if(envelope.action.action==='email_verify')saved.email.verified=true;return structuredClone(saved);}});
  state.view=structuredClone(view);state.select('A');state.secret=session;assert.equal(state.acceptsCredential(state.secret),false);
  await state.perform({action:'settings_secret',userId:'A',secret:session});assert.equal(state.pending,null);assert.equal(calls.length,0);
  state.secret=key;state.editGroup('key');state.select('B');assert.equal(state.secret,'');assert.equal(state.dirtyGroups.has('key'),false);
  await state.perform({action:'settings_secret',userId:'B',secret:key});assert.equal(calls.length,1);assert.equal(state.secret,'');
  state.proof=key;assert.equal(state.canVerifyEmail,false);await state.perform({action:'email_verify',proof:key});assert.equal(calls.length,1);
  saved.email={address:'fixture@example.invalid',verified:false,enabled:false};state.view=structuredClone(saved);state.emailAddress='changed@example.invalid';assert.equal(state.canVerifyEmail,false);await state.perform({action:'email_verify',proof:key});assert.equal(calls.length,1);
  state.emailAddress=saved.email.address;state.proof=session;assert.equal(state.canVerifyEmail,false);await state.perform({action:'email_verify',proof:session});assert.equal(calls.length,1);
  state.proof=key;assert.equal(state.canVerifyEmail,true);await state.perform({action:'email_verify',proof:key});assert.equal(calls.length,2);assert.equal(state.view.email.verified,true);assert.equal(state.proof,'');assert.equal(state.canVerifyEmail,false);
});
const linked=(id)=>({type:'administrative_resource',resource:{kind:'support',id,state:'support',subjectId:'client',userRole:'client',chatId:id,amount:null,deadline:null,caseId:null}});
test('M08 authorized exact resource, mismatch, access denial and late selection',async()=>{
  let mode='ok',release;const state=new ActivityWorkspace({async query(input){if(mode==='delay')return new Promise(resolve=>{release=resolve;});if(mode==='denied')throw new ApiClientFailure('api','Forbidden');return linked(mode==='mismatch'?'other':input.id);}});
  assert.equal((await state.openResource('support','chat','event')).chatId,'chat');
  mode='mismatch';assert.equal(await state.openResource('support','chat','event'),null);assert.equal(state.resource,null);
  mode='denied';assert.equal(await state.openResource('support','chat','event'),null);assert.equal(state.resourceEventId,null);assert.equal(state.status,'accessDenied');
  mode='delay';const old=state.openResource('support','chat','old');await Promise.resolve();mode='ok';const current=await state.openResource('support','new','new-event');release(linked('chat'));assert.equal(await old,null);assert.equal(current.chatId,'new');assert.equal(state.resourceEventId,'new-event');
});
test('M08 background refresh cannot supersede explicit authorized read; changed filter cancels it',async()=>{
  let reads=0,release;const state=new ActivityWorkspace({async query(input){switch(input.type){case 'session':return {type:'session',role:'admin',capabilities:{support:true}};case 'platform_inbox':return {type:'platform_inbox',events:[],messages:[],nextCursor:null};case 'administrative_resource':reads++;return new Promise(resolve=>{release=resolve;});default:throw Error(input.type);}}});
  const opening=state.openResource('support','chat','event');await Promise.resolve();await state.load('inbox',false,true);assert.equal(reads,1);release(linked('chat'));assert.equal((await opening).chatId,'chat');
  const stale=state.openResource('support','chat','event');await Promise.resolve();state.setInboxFilter({needsAction:true});release(linked('chat'));assert.equal(await stale,null);assert.equal(state.resource,null);
});
