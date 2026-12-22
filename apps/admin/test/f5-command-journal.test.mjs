import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import fixtures from '../../../packages/contracts/fixtures/f3-api.json' with { type: 'json' };
import { BrowserApi } from '../src/infrastructure/browser-api.ts';
import { CatalogWorkspace, ApiClientFailure } from '../src/application/catalog-workspace.ts';
import { commandArea, commandResource, commandText, CommandJournalConflict } from '../src/application/command-journal.ts';
import { LanguageSettings } from '../src/application/language-settings.ts';
import { mountAdmin } from '../src/presentation/mount-admin.ts';
import { catalog } from '../../backend/test/f2-fixtures.mjs';

// Orchestration fixture only. Real IndexedDB/crypto/process recovery is checked
// separately in f5-command-journal.browser.mjs, never certified by this map.
class Journal {
  constructor(rows = new Map()) { this.rows = rows; this.tail = Promise.resolve(); this.fail = false; this.beforeSave = null; }
  serial(action) { const result = this.tail.then(() => { if (this.fail) throw new Error('Storage unavailable'); return action(); }); this.tail = result.catch(() => {}); return result; }
  save(scope,envelope) { const text = commandText(envelope); return this.serial(async () => {
    await this.beforeSave?.(); const key = JSON.stringify([scope,envelope.operationId]), old = this.rows.get(key);
    if (old && old.text !== text || [...this.rows.values()].some(value=>value.scope===scope&&value.id!==envelope.operationId&&value.resource===commandResource(envelope.command))) throw new CommandJournalConflict();
    this.rows.set(key,{scope,id:envelope.operationId,text,resource:commandResource(envelope.command)});
  }); }
  load(scope,visible,retain) { return this.serial(() => {
    const values=[]; for (const [key,row] of this.rows) if (row.scope===scope) {
      const value=JSON.parse(row.text),area=commandArea(value.command); if (!retain.includes(area)) this.rows.delete(key); else if (visible.includes(area)) values.push(value);
    } return values;
  }); }
  remove(scope,id) { return this.serial(() => { this.rows.delete(JSON.stringify([scope,id])); }); }
  clear(scope) { return this.serial(() => { for(const [key,value] of this.rows)if(value.scope===scope)this.rows.delete(key); }); }
  loadMedia(){return Promise.resolve({photos:[],drafts:[]});}
  saveDraft(){return Promise.resolve();}
}
const envelope = { operationId:'original-operation',command:{type:'message',id:'original-message',chatId:'support',original:'PRIVATE ORIGINAL',photoIds:[],sender:'helpy'} };
function fixture(journal = new Journal()) {
  const state={userId:'employee-a',role:'admin',catalog:false,support:true,policy:true,admitted:true,lost:true,commitOnLost:true,reject:null,commands:[],effects:new Set(),available:true,catalogView:{type:'admin_catalog',current:null,drafts:[]},policyView:null};
  const transport=async (_url,options) => {
    const input=JSON.parse(options.body);let value;
    if(input.query?.type==='session') value={type:'session',userId:state.userId,role:state.role,displayName:'Synthetic employee',...(state.accessGeneration?{accessGeneration:state.accessGeneration}:{}),capabilities:{catalog:state.catalog,support:state.support,policy:state.policy,settingsAdmitted:state.admitted,audit:false}};
    else if(input.query?.type==='dialogs') value={type:'dialogs',dialogs:state.available?[{id:'support',context:'support',mode:'support',jobId:null,masterId:null,basis:'repayment',basisId:'request',userRole:'master',canSend:true,canPhoto:false,canTerminate:false,canClose:true,deadline:null,reminderAt:null,languageNotice:null,lastMessageAt:null}]:[]};
    else if(input.query?.type==='support_requests') value={type:'support_requests',requests:[]};
    else if(input.query?.type==='admin_catalog')value=state.catalogView;
    else if(input.query?.type==='admin_policy'){if(!state.policyView)throw new Error('Not part of this fixture');value=state.policyView;}
    else if(input.query?.type==='chat_history')value={type:'chat_history',messages:[]};
    else if(input.command) {
      state.commands.push(structuredClone(input));if(state.reject)return Response.json({ok:false,error:{code:state.reject}},{status:409});
      if(!state.lost||state.commitOnLost)state.effects.add(input.operationId);
      if(state.lost){state.lost=false;throw new TypeError('Lost response');}
      value={kind:input.command.type==='publish_policy'?'policy':'message',id:input.command.id??null};
    } else throw new Error('Unexpected request');
    return Response.json({ok:true,value});
  };
  const make=()=>{const api=new BrowserApi(transport,10000,16*1024*1024,journal,'https://admin.test');api.open('MEMORY-ONLY-SESSION');return api;};
  return {state,journal,make};
}

test('F5 API-03/CHAT-11 restored Admin command requires confirmed identity and explicit replay of the original envelope, never a new message ID',async()=>{
  const f=fixture(),api=f.make();await assert.rejects(api.command(envelope),error=>error.outcomeUnknown);
  const recreated=f.make(),commands=await recreated.pendingCommands();assert.deepEqual(commands,[envelope]);assert.equal(f.state.commands.length,1);
  assert.ok(!JSON.stringify([...f.journal.rows.values()]).includes('MEMORY-ONLY-SESSION'));
  await recreated.command(commands[0]);assert.equal(f.state.effects.size,1);assert.deepEqual(f.state.commands[0],f.state.commands[1]);assert.deepEqual(await recreated.pendingCommands(),[]);
});

test('R6 RES-06 generation cleanup failure is typed, retained for retry and never restores the old scope or sends a mutation',async()=>{
 const f=fixture();f.state.accessGeneration='previous';const api=f.make();await assert.rejects(api.command(envelope),error=>error.outcomeUnknown);const commands=f.state.commands.length;
 f.state.accessGeneration='current';f.journal.fail=true;await assert.rejects(api.query({type:'session'}),error=>error instanceof ApiClientFailure&&error.kind==='storage');
 f.journal.fail=false;assert.deepEqual(await api.pendingCommands(),[]);assert.equal(f.journal.rows.size,0);assert.equal(f.state.commands.length,commands);
});

test('F5 API-05 restoration is principal/role/permission bound and missing resources discard private pending text',async()=>{
  const f=fixture();await assert.rejects(f.make().command(envelope));
  f.state.userId='employee-b';assert.deepEqual(await f.make().pendingCommands(),[]);
  f.state.userId='employee-a';f.state.role='client';await assert.rejects(f.make().pendingCommands(),error=>error.code==='Unauthorized');
  f.state.role='admin';f.state.support=false;assert.deepEqual(await f.make().pendingCommands(),[]);assert.equal(f.journal.rows.size,0);
  f.state.support=true;f.state.lost=true;await assert.rejects(f.make().command(envelope));f.state.available=false;
  assert.deepEqual(await f.make().pendingCommands(),[]);assert.equal(f.journal.rows.size,0);
});

test('F5 API-11 saved Policy intents remain invisible until current individual settings admission is confirmed',async()=>{
  const f=fixture(),value={operationId:'policy-operation',command:fixtures.commands.find(command=>command.type==='publish_policy')};
  await assert.rejects(f.make().command(value));f.state.admitted=false;
  assert.deepEqual(await f.make().pendingCommands(),[]);assert.equal(f.journal.rows.size,1);
  const api=f.make();await assert.rejects(api.command(value),error=>error.code==='Unauthorized');assert.equal((await api.query({type:'session'})).role,'admin');assert.equal(f.journal.rows.size,1);
  f.state.admitted=true;assert.deepEqual(await f.make().pendingCommands(),[value]);
});

test('F5 API-11 recovery of a Policy intent after admission expiry keeps the base Admin session and the original sealed command',async()=>{
  const f=fixture(),value={operationId:'policy-recovery',command:fixtures.commands.find(command=>command.type==='publish_policy')};
  await assert.rejects(f.make().command(value));const workspace=new CatalogWorkspace(f.make(),true);await workspace.connect('MEMORY-ONLY-SESSION');assert.equal(workspace.recovered.length,1);
  f.state.admitted=false;await workspace.retryRecovered(value.operationId);
  assert.equal(workspace.connected,true);assert.equal(workspace.pending,null);assert.equal(workspace.recovered.length,0);assert.equal(f.journal.rows.size,1);
  f.state.admitted=true;await workspace.refresh();assert.equal(workspace.recovered[0].operationId,value.operationId);
});

test('F5 API-11 an older capability read cannot erase a newly confirmed settings admission',async()=>{
  let release,started;const began=new Promise(resolve=>{started=resolve;});let reads=0;
  const identity=admitted=>({type:'session',userId:'employee-a',role:'admin',displayName:'Synthetic',capabilities:{catalog:false,support:false,policy:true,settingsAdmitted:admitted,audit:false}});
  const journal=new Journal(),api=new BrowserApi(async(_url,options)=>{
    const input=JSON.parse(options.body);if(input.method==='settings')return Response.json({ok:true,value:{expiresAt:5000}});
    if(++reads===1){started();return new Promise(resolve=>{release=()=>resolve(Response.json({ok:true,value:identity(false)}));});}
    return Response.json({ok:true,value:identity(true)});
  },10000,16*1024*1024,journal,'https://admin.test');api.open('MEMORY-ONLY-SESSION');
  const old=api.query({type:'session'});await began;await api.settingsAccess('INDIVIDUAL-SECRET','step-up');release();
  assert.equal((await old).capabilities.settingsAdmitted,true);assert.equal(reads,2);assert.equal(journal.rows.size,0);
});

test('F5 API-03 storage failure prevents mutation I/O and a second intent cannot replace unresolved content for the same resource',async()=>{
  const f=fixture();f.journal.fail=true;
  await assert.rejects(f.make().command(envelope),error=>error.kind==='storage');assert.equal(f.state.commands.length,0);
  f.journal.fail=false;const api=f.make();await assert.rejects(api.command(envelope));
  await assert.rejects(api.command({...envelope,operationId:'replacement',command:{...envelope.command,original:'REPLACED'}}),error=>error.code==='Conflict');
  assert.deepEqual(await api.pendingCommands(),[envelope]);assert.equal(f.state.commands.length,1);
});

test('F5 API-03 in-flight durable Admin intent cannot be dispatched a second time', async () => {
  const f = fixture();
  f.state.lost = false;
  let release, started;
  const began = new Promise(resolve => { started = resolve; });
  f.journal.beforeSave = async () => {
    started();
    await new Promise(resolve => { release = resolve; });
  };
  const api = f.make(), pending = api.command(envelope);
  await began;
  try {
    await assert.rejects(api.command(envelope), error => error.code === 'Conflict');
    assert.equal(f.state.commands.length, 0);
  } finally { release(); }
  await pending;
  assert.equal(f.state.commands.length, 1);
  assert.equal(f.state.effects.size, 1);
  assert.deepEqual(await api.pendingCommands(), []);
});

test('F5 API-05 logout during journal persistence fences late mutation and serial clear removes the old scope',async()=>{
  const f=fixture();let release,started;const began=new Promise(resolve=>{started=resolve;});
  f.journal.beforeSave=async()=>{started();await new Promise(resolve=>{release=resolve;});};const api=f.make(),pending=api.command(envelope);await began;
  api.open('new-session');f.state.userId='employee-b';release();await assert.rejects(pending,error=>error.code==='Unauthorized');
  assert.deepEqual(await api.pendingCommands(),[]);assert.equal(f.journal.rows.size,0);assert.equal(f.state.commands.length,0);
});

test('F5 API-03 caller mutation during durable save cannot replace the original submitted command',async()=>{
  const f=fixture();let release,started;const began=new Promise(resolve=>{started=resolve;});
  f.journal.beforeSave=async()=>{started();await new Promise(resolve=>{release=resolve;});};const original=structuredClone(envelope),pending=f.make().command(original);await began;
  original.command.original='MUTATED AFTER START';release();await assert.rejects(pending);assert.equal(f.state.commands[0].command.original,envelope.command.original);
});

test('F5 CHAT-11 existing Admin shell offers a restored explicit retry and escapes pending original text',async t=>{
  const f=fixture(),value={...envelope,command:{...envelope.command,original:'<img src=x onerror=alert(1)> SYNTHETIC'}};
  await assert.rejects(f.make().command(value));const workspace=new CatalogWorkspace(f.make(),true),dom=new JSDOM('<section></section>'),root=dom.window.document.querySelector('section');
  const dispose=mountAdmin(root,new LanguageSettings({read:()=> 'en',write(){}}),workspace);t.after(()=>{dispose();dom.window.close();});
  await workspace.connect('MEMORY-ONLY-SESSION');assert.ok(root.querySelector('[data-command-recovery]'));assert.ok(root.textContent.includes(value.command.original));assert.equal(root.querySelector('[data-command-recovery] img'),null);
  f.state.lost=true;await workspace.retryRecovered(value.operationId);assert.equal(workspace.pending.operationId,value.operationId);
  const retry=root.querySelector('[data-recovered-operation] button');assert.equal(retry.disabled,false);retry.click();
  for(let i=0;i<100&&workspace.pending;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(f.state.effects.size,1);assert.equal(workspace.recovered.length,0);assert.equal(workspace.pending,null);
});

test('F5 API-03 cold catalogue recovery reuses the typed editor and retains the original proposal after a server revision conflict',async t=>{
  const f=fixture(),draft=structuredClone(catalog());draft.status='draft';
  draft.texts.find(text=>text.id===draft.categories[0].title).editions.en.text='LOCAL RECOVERY EDIT';
  const value={operationId:'catalogue-recovery',command:{type:'save_catalog',draft,expectedSequence:null}};
  f.state.catalog=true;f.state.policy=false;f.state.support=false;f.state.commitOnLost=false;await assert.rejects(f.make().command(value));
  const server=structuredClone(draft);server.sequence++;server.texts.find(text=>text.id===server.categories[0].title).editions.en.text='SERVER EDIT';f.state.catalogView.drafts=[server];f.state.reject='StaleRevision';
  const workspace=new CatalogWorkspace(f.make(),true),dom=new JSDOM('<section></section>'),root=dom.window.document.querySelector('section');
  const dispose=mountAdmin(root,new LanguageSettings({read:()=> 'en',write(){}}),workspace);t.after(()=>{dispose();dom.window.close();});await workspace.connect('MEMORY-ONLY-SESSION');
  root.querySelector('[data-recovered-operation] button').click();
  for(let i=0;i<100&&(workspace.busy||workspace.recovered.length);i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(workspace.pending,null);assert.equal(workspace.status,'conflict');assert.ok(root.querySelector('[data-editor-heading]'));assert.ok(root.textContent.includes('LOCAL RECOVERY EDIT'));assert.equal(f.state.effects.size,0);
});

test('F5 API-07 cold Policy recovery retains its typed field edits after a definite publication conflict',async t=>{
  const f=fixture(),command=structuredClone(fixtures.commands.find(command=>command.type==='publish_policy'));command.policy.supportRequestPhotoLimit=4;command.expectedVersion='old-version';
  const value={operationId:'policy-conflict-recovery',command};f.state.commitOnLost=false;await assert.rejects(f.make().command(value));
  const current=structuredClone(command.policy);current.supportRequestPhotoLimit=1;f.state.policyView={type:'admin_policy',current,latestVersion:'server-newer',revisions:[{version:'server-newer',effectiveAt:1}]};
  const workspace=new CatalogWorkspace(f.make(),true),dom=new JSDOM('<section></section>'),root=dom.window.document.querySelector('section');
  const dispose=mountAdmin(root,new LanguageSettings({read:()=> 'en',write(){}}),workspace);t.after(()=>{dispose();dom.window.close();});await workspace.connect('MEMORY-ONLY-SESSION');
  for(let i=0;i<100&&!root.querySelector('[data-policy-field=supportRequestPhotoLimit]');i++)await new Promise(resolve=>setTimeout(resolve,10));
  f.state.reject='StaleRevision';root.querySelector('[data-recovered-operation] button').click();
  for(let i=0;i<100&&(workspace.recovered.length||root.querySelector('[data-publish-policy]')?.disabled);i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(root.querySelector('[data-policy-field=supportRequestPhotoLimit]').value,'4');assert.equal(f.state.effects.size,0);assert.equal(f.journal.rows.size,0);
});
