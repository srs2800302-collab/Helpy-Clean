import assert from 'node:assert/strict';
import test from 'node:test';
import {CatalogWorkspace,ApiClientFailure} from '../src/application/catalog-workspace.ts';

function fixture(){
  const calls=[];
  const capabilities={catalog:true,policy:true,support:true,finance:true,audit:true,administration:true,settingsAdmitted:true,repaymentSettings:true,resolution:false};
  let revoked=false,generation='one',work={support:0,finance:0,inbox:0};
  const api={open(){},async pendingCommands(){calls.push('pendingCommands');return [];},async acknowledgeRead(){throw Error('unexpected write');},async query(input){
    calls.push(input.type);
    if(revoked)throw new ApiClientFailure('api','Unauthorized');
    switch(input.type){
      case 'session':return {type:'session',userId:'fixture',role:'admin',administrativeLevel:'superadmin',accessGeneration:generation,capabilities:{...capabilities},work:{...work}};
      case 'admin_catalog':return {type:'admin_catalog',current:null,drafts:[]};
      case 'read_state':return {type:'read_state',unreadCount:0,dialogs:[],chatMessages:[],events:[],inboxMessages:[]};
      case 'notification_updates':return {type:'notification_updates',events:[],after:'1'};
      case 'addressed_updates':return {type:'addressed_updates',events:[],after:'1'};
      default:throw Error(input.type);
    }
  }};
  return {api,calls,capabilities,revoke(){revoked=true;},changeGeneration(){generation='two';},changeWork(){work={...work,support:3};}};
}
test('P01 access-only refresh avoids catalogue and journal rereads; changes revalidate normally',async()=>{
  const f=fixture(),workspace=new CatalogWorkspace(f.api,true);
  await workspace.connect('fixture');assert.equal(workspace.connected,true);
  f.calls.length=0;f.changeWork();await workspace.refresh(true,true);
  assert.deepEqual(f.calls,['session']);assert.equal(workspace.work.support,3);
  f.calls.length=0;f.changeGeneration();await workspace.refresh(true,true);
  assert.deepEqual(f.calls,['session','pendingCommands','admin_catalog']);
  f.calls.length=0;f.capabilities.catalog=false;await workspace.refresh(true,true);
  assert.deepEqual(f.calls,['session','pendingCommands']);assert.equal(workspace.capabilities.catalog,false);assert.deepEqual(workspace.drafts,[]);
  f.calls.length=0;f.revoke();await workspace.refresh(true,true);
  assert.deepEqual(f.calls,['session']);assert.equal(workspace.connected,false);assert.equal(workspace.capabilities,null);
});
test('P01 mounted Admin keeps sound, unread state and access in one maintenance cycle',async t=>{
  const {JSDOM}=await import('jsdom');
  const {LanguageSettings}=await import('../src/application/language-settings.ts');
  const {mountAdmin}=await import('../src/presentation/mount-admin.ts');
  const f=fixture(),dom=new JSDOM('<div id="root"></div>',{url:'https://helpy.invalid',pretendToBeVisual:true});
  const root=dom.window.document.getElementById('root'),callbacks=[];
  const workspace=new CatalogWorkspace(f.api,true),native=globalThis.setInterval;
  let dispose;
  t.after(()=>{dispose?.();dom.window.close();});
  globalThis.setInterval=(callback,interval,...args)=>interval===5000?(callbacks.push(()=>callback(...args)),-callbacks.length):native(callback,interval,...args);
  try{dispose=mountAdmin(root,new LanguageSettings({read:()=> 'en',write(){}}),workspace);}finally{globalThis.setInterval=native;}
  await workspace.connect('fixture');await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(workspace.connected,true);assert.equal(callbacks.length,1);
  f.calls.length=0;await callbacks[0]();
  assert.ok(f.calls.includes('session'));assert.ok(f.calls.includes('read_state'));assert.ok(f.calls.includes('notification_updates'));
  assert.ok(f.calls.includes('admin_catalog'),'first cursor reconciles the catalogue after the initial snapshot');
  f.calls.length=0;await callbacks[0]();
  assert.ok(f.calls.includes('session'));assert.ok(f.calls.includes('read_state'));assert.ok(f.calls.includes('addressed_updates'));
  assert.ok(!f.calls.includes('admin_catalog'));assert.ok(!f.calls.includes('pendingCommands'));assert.ok(!f.calls.includes('notification_updates'));
  f.calls.length=0;f.revoke();await callbacks[0]();
  assert.equal(workspace.connected,false);assert.deepEqual(f.calls,['session']);
});
