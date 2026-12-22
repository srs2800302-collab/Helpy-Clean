import assert from 'node:assert/strict';
import test from 'node:test';
import {RepaymentSettings} from '../src/application/repayment-settings.ts';
import {ApiClientFailure} from '../src/application/catalog-workspace.ts';

const cash=revision=>({method:'cash',revision,instruction:'TEST CASH '+revision});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
function fixture(){
  let methods=[cash('v1')],reader=null,writer=null;const commands=[];
  const api={async query(){return reader?reader():{type:'repayment_methods',methods:structuredClone(methods)};},async command(envelope){commands.push(structuredClone(envelope));if(writer)return writer(envelope);const command=envelope.command,current=methods.find(value=>value.method===command.configuration.method);if(command.expectedRevision!==(current?.revision??null))throw new ApiClientFailure('api','Conflict');methods=[...methods.filter(value=>value.method!==command.configuration.method),structuredClone(command.configuration)];return {kind:'configured',id:null};}};
  const state=new RepaymentSettings(api);
  return {state,commands,get methods(){return methods;},set methods(value){methods=value;},set reader(value){reader=value;},set writer(value){writer=value;}};
}

test('R51 D06 stale load cannot replace acknowledged save or independent drafts',async()=>{
  const f=fixture();await f.state.load();f.state.edit('cash','instruction','NEW CASH');f.state.edit('bank_transfer','account','UNSENT BANK');
  const read=deferred();f.reader=()=>read.promise;const loading=f.state.load();await f.state.save('cash');const revision=f.state.methods.find(value=>value.method==='cash').revision;
  read.resolve({type:'repayment_methods',methods:[cash('v1')]});await loading;
  assert.equal(f.state.methods.find(value=>value.method==='cash').revision,revision);assert.equal(f.state.drafts.get('cash').instruction,'NEW CASH');assert.equal(f.state.drafts.get('bank_transfer').account,'UNSENT BANK');assert.equal(f.state.statuses.get('cash'),'saved');
});
test('R51 D06 editor keeps its base revision across refresh and requires explicit conflict resolution',async()=>{
  const f=fixture();await f.state.load();f.state.edit('cash','instruction','MY DRAFT');f.methods=[cash('other-editor')];await f.state.load();await f.state.save('cash');
  assert.equal(f.commands[0].command.expectedRevision,'v1');assert.equal(f.state.statuses.get('cash'),'conflict');assert.equal(f.state.drafts.get('cash').instruction,'MY DRAFT');assert.equal(f.methods[0].revision,'other-editor');
  await f.state.load();assert.equal(f.state.statuses.get('cash'),'conflict');await f.state.save('cash');assert.equal(f.commands[1].command.expectedRevision,'v1');
  await f.state.discard('cash');f.state.edit('cash','instruction','RESOLVED');await f.state.save('cash');assert.equal(f.commands[2].command.expectedRevision,'other-editor');assert.equal(f.state.statuses.get('cash'),'saved');
});
for(const code of ['Unauthorized','Forbidden'])test(`R51 D06 ${code} clears protected method state and fences late writes`,async()=>{
  const f=fixture();await f.state.load();f.state.edit('cash','instruction','PRIVATE CASH');f.state.edit('bank_transfer','account','PRIVATE ACCOUNT');
  const delayed=deferred();f.writer=envelope=>envelope.command.configuration.method==='cash'?Promise.reject(new ApiClientFailure('api',code)):delayed.promise;
  const late=f.state.save('bank_transfer');await f.state.save('cash');delayed.resolve({kind:'configured',id:null});await late;
  assert.equal(f.state.admitted,false);assert.equal(f.state.methods.length,0);assert.equal(f.state.drafts.size,0);assert.equal(f.state.pendingByMethod.size,0);assert.equal(f.state.readStatus,'accessDenied');assert.equal(f.state.readErrorCode,code);
});
test('R51 D06 unknown write retries exact envelope while unrelated method remains editable and writable',async()=>{
  const f=fixture();await f.state.load();f.state.edit('cash','instruction','ORIGINAL CASH');let lost=true;
  f.writer=async envelope=>{if(envelope.command.configuration.method==='cash'&&lost){lost=false;throw new ApiClientFailure('network',undefined,true);}return {kind:'configured',id:null};};
  await f.state.save('cash');const original=structuredClone(f.state.pendingByMethod.get('cash'));f.state.edit('cash','instruction','FORBIDDEN REPLACEMENT');
  f.state.edit('bank_transfer','account','UNRELATED');await f.state.save('bank_transfer');assert.equal(f.state.statuses.get('bank_transfer'),'saved');assert.equal(f.state.statuses.get('cash'),'mutationUncertain');
  await f.state.retry('cash');assert.deepEqual(f.commands.at(-1),original);assert.equal(f.state.drafts.get('cash').instruction,'ORIGINAL CASH');assert.equal(f.state.pendingByMethod.size,0);
});
test('R51 D06 clear/session replacement fences load and save from previous scope',async()=>{
  const f=fixture();await f.state.load();f.state.edit('cash','instruction','PRIVATE');const write=deferred(),read=deferred();f.writer=()=>write.promise;f.reader=()=>read.promise;
  const saving=f.state.save('cash'),loading=f.state.load();f.state.clear();write.resolve({kind:'configured',id:null});read.resolve({type:'repayment_methods',methods:[cash('old-scope')]});await Promise.all([saving,loading]);
  assert.equal(f.state.admitted,false);assert.deepEqual(f.state.methods,[]);assert.equal(f.state.drafts.size,0);assert.equal(f.state.busy,false);assert.equal(f.state.readStatus,null);
});

test('D06 conflict reload reads the current server version without a preceding refresh',async()=>{
  const f=fixture();await f.state.load();f.state.edit('cash','instruction','UNSENT CASH');f.state.edit('bank_transfer','account','KEEP BANK');
  f.methods=[cash('v2')];await f.state.save('cash');assert.equal(f.state.statuses.get('cash'),'conflict');assert.equal(f.state.methods[0].revision,'v1');
  const read=deferred();f.reader=()=>read.promise;const reload=f.state.discard('cash');
  assert.equal(f.state.drafts.get('cash').instruction,'UNSENT CASH');await f.state.save('cash');assert.equal(f.commands.length,1);
  read.resolve({type:'repayment_methods',methods:[cash('v2')]});await reload;
  assert.equal(f.state.drafts.get('cash').revision,'v2');assert.equal(f.state.dirty.has('cash'),false);assert.equal(f.state.drafts.get('bank_transfer').account,'KEEP BANK');
  f.reader=null;f.state.edit('cash','instruction','REVISED');await f.state.save('cash');assert.equal(f.commands.at(-1).command.expectedRevision,'v2');assert.equal(f.state.statuses.get('cash'),'saved');
});
test('D06 rejected reload preserves draft and conflict; a late reload after clear cannot restore protected state',async()=>{
  const f=fixture();await f.state.load();f.state.edit('cash','instruction','PRIVATE DRAFT');f.methods=[cash('v2')];await f.state.save('cash');
  f.reader=()=>Promise.reject(new ApiClientFailure('network'));await f.state.discard('cash');
  assert.equal(f.state.statuses.get('cash'),'conflict');assert.equal(f.state.drafts.get('cash').instruction,'PRIVATE DRAFT');assert.equal(f.state.dirty.has('cash'),true);
  const read=deferred();f.reader=()=>read.promise;const reload=f.state.discard('cash');f.state.clear();read.resolve({type:'repayment_methods',methods:[cash('v2')]});await reload;
  assert.equal(f.state.admitted,false);assert.equal(f.state.drafts.size,0);assert.equal(f.state.busy,false);
});
for(const code of ['Unauthorized','Forbidden'])test(`D06 reload ${code} clears protected data`,async()=>{
  const f=fixture();await f.state.load();f.state.edit('cash','instruction','PRIVATE');f.methods=[cash('v2')];await f.state.save('cash');
  f.reader=()=>Promise.reject(new ApiClientFailure('api',code));await f.state.discard('cash');assert.equal(f.state.admitted,false);assert.equal(f.state.drafts.size,0);assert.equal(f.state.readStatus,'accessDenied');
});
test('D06 explicit reload fences preceding ordinary read and preserves unrelated acknowledged write',async()=>{
  const f=fixture();await f.state.load();f.state.edit('cash','instruction','UNSENT');f.methods=[cash('v2')];await f.state.save('cash');
  const old=deferred(),fresh=deferred();let count=0;f.reader=()=>++count===1?old.promise:fresh.promise;
  const refresh=f.state.load(),reload=f.state.discard('cash');
  f.state.edit('bank_transfer','account','INDEPENDENT');await f.state.save('bank_transfer');const bank=f.state.drafts.get('bank_transfer');
  fresh.resolve({type:'repayment_methods',methods:[cash('v2')]});await reload;old.resolve({type:'repayment_methods',methods:[cash('v1')]});await refresh;
  assert.equal(f.state.drafts.get('cash').revision,'v2');assert.deepEqual(f.state.drafts.get('bank_transfer'),bank);
});
const promptpay=(revision,qrPng)=>({method:'promptpay',revision,qrPng,instruction:'TEST ONLY',recipient:'TEST RECIPIENT',promptPayId:'TEST'});
test('D06 pending and failed QR reads block all submits of that method, preserve original CAS and allow independent save',async()=>{
  const f=fixture();f.methods=[cash('v1'),promptpay('p1','OLD QR')];await f.state.load();f.state.edit('promptpay','instruction','UNSENT');
  const first=f.state.beginQrRead('promptpay');assert.ok(first);await f.state.save('promptpay');assert.equal(f.commands.length,0);
  f.state.edit('cash','instruction','OTHER');await f.state.save('cash');assert.equal(f.commands.length,1);
  const second=f.state.beginQrRead('promptpay');f.state.finishQrRead('promptpay',first,'STALE QR');assert.equal(f.state.drafts.get('promptpay').qrPng,'OLD QR');
  f.state.finishQrRead('promptpay',second,null);assert.equal(f.state.qrStatus('promptpay'),'failed');await f.state.save('promptpay');assert.equal(f.commands.length,1);
  const third=f.state.beginQrRead('promptpay');f.state.finishQrRead('promptpay',third,'NEW QR');await f.state.save('promptpay');
  assert.equal(f.commands.at(-1).command.configuration.qrPng,'NEW QR');assert.equal(f.commands.at(-1).command.expectedRevision,'p1');assert.equal(f.state.statuses.get('promptpay'),'saved');
});
test('D06 QR selection on a clean form pins the base; discard and session replacement fence pending readers',async()=>{
  const f=fixture();f.methods=[promptpay('p1','OLD QR')];await f.state.load();const first=f.state.beginQrRead('promptpay');
  f.methods=[promptpay('p2','SERVER QR')];await f.state.load();f.state.finishQrRead('promptpay',first,'NEW QR');await f.state.save('promptpay');
  assert.equal(f.commands[0].command.expectedRevision,'p1');assert.equal(f.state.statuses.get('promptpay'),'conflict');
  const second=f.state.beginQrRead('promptpay');const reload=f.state.discard('promptpay');f.state.finishQrRead('promptpay',second,'LATE QR');await reload;
  assert.equal(f.state.drafts.get('promptpay').qrPng,'SERVER QR');assert.equal(f.state.qrStatus('promptpay'),null);
  const third=f.state.beginQrRead('promptpay');f.state.clear();await f.state.load();f.state.finishQrRead('promptpay',third,'PRIVATE OLD SESSION');
  assert.equal(f.state.drafts.get('promptpay').qrPng,'SERVER QR');assert.equal(f.state.dirty.has('promptpay'),false);
});
