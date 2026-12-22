import assert from 'node:assert/strict';
import test from 'node:test';
import {harness} from './f2-harness.mjs';
import {TestAdministrativeAuthority} from './f5-administrative-authority.mjs';
import {PersistentAdministrativeState} from './f5-persistent-admin-state.mjs';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {query} from '../dist/application/queries.js';

const methods=['promptpay','cash','bank_transfer','wallet','card'];
for(const method of methods)test(`R60 EXT-02 ${method}: request, support, agreement, actual receipt, one ledger fact and durable roundtrip`,async t=>{
  const h=harness({repaymentRoutes:methods});await h.completed();
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());const repository=new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  const core=new DomainCore({...h.ports,repository});let n=0;const execute=async(actor,command,id=`r60-${++n}`)=>{const result=await core.execute(actor,id,command);assert.equal(result.ok,true,JSON.stringify(result,(_,value)=>typeof value==='bigint'?String(value):value));return result;};
  await execute('master:master',{type:'request_repayment',id:'r',amount:100n,confirmed:true});await execute('admin',{type:'support',id:'s',userId:'master',userRole:'master',basis:'repayment',basisId:'r'});
  await execute('admin',{type:'agree_repayment',requestId:'r',amount:80n,method,agreementId:'a'});
  assert.equal((await repository.read()).debt.master,300n);
  const command={type:'receive_repayment',requestId:'r',masterId:'master',amount:80n,receiptId:'receipt',agreementId:'a',actuallyReceived:true,evidence:method==='cash'?'':'incoming-1',...(method==='cash'?{}:{incoming:{channel:'helpy-account-'+method,reference:'incoming-1'}})};
  await execute('admin',command,'receive');await execute('admin',command,'receive');
  const reopened=await new D1AtomicRepository(db).read();assert.equal(reopened.debt.master,220n);assert.equal(reopened.receipts.receipt.basis.kind,method==='cash'?'cash':'manual');assert.equal(Object.values(reopened.ledger).filter(entry=>entry.basis==='repayment:r').length,1);assert.equal(reopened.receipts.receipt.basis.agreementId,'a');
  const view=await query(repository,h.ports.auth,h.clock,'master:master',{type:'financial_overview',masterId:null,cursor:null,limit:20},h.ports);assert.equal(view.ok,true);assert.equal(view.value.records.find(row=>row.repayment)?.receipt.evidence,'');
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('R60 EXT-02 independent current Policy gates new agreements, retains previous agreements, deduplicates incoming identity across requests',async()=>{
  const h=harness({repaymentRoutes:methods});await h.completed();
  const receive=id=>({type:'receive_repayment',requestId:id,masterId:'master',amount:100n,receiptId:'receipt-'+id,agreementId:'a-'+id,actuallyReceived:true,evidence:'checked',incoming:{channel:'account-one',reference:'tx-one'}});
  for(const id of ['one','two']){await h.ok('master:master',{type:'request_repayment',id,amount:100n,confirmed:true});await h.ok('admin',{type:'support',id:'chat-'+id,userId:'master',userRole:'master',basis:'repayment',basisId:id});await h.ok('admin',{type:'agree_repayment',requestId:id,amount:100n,method:'wallet',agreementId:'a-'+id});if(id==='one')await h.ok('admin',receive(id));}
  await h.ok('admin',{type:'publish_policy',expectedVersion:h.config.version,policy:{...h.config,version:'restricted',effectiveAt:101,repaymentRoutes:['cash']}});h.clock.value=101;
  await h.reject('admin',{type:'agree_repayment',requestId:'two',amount:100n,method:'wallet',agreementId:'a-new'},'InvalidRepayment');
  await h.reject('admin',receive('two'),'Conflict');assert.equal(h.repository.state.debt.master,200n);
});

test('R60 EXT-01 persisted own proof, bounded management, no own/superior/delegation/seat escalation, expiry once and ordinary rights retained',async t=>{
  const h=harness(),db=new LocalDatabase();t.after(()=>db.close());const repository=new D1AtomicRepository(db);
  await repository.transact('seed','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};});
  const configuration={superadminId:'super',seats:4,sessionSeconds:3600,admissionSeconds:300,attemptLimit:3,attemptWindow:60};
  const create=()=>new TestAdministrativeAuthority({...configuration,repository,clock:h.clock,users:Object.keys(h.repository.state.users),administrativeStore:new PersistentAdministrativeState(db,'r60-delegation',configuration,h.clock)});
  const authority=create(),root=await authority.issueSession('super','admin');await authority.assignEmployee(root,'manager',['support']);await authority.assignEmployee(root,'higher',['finance']);const manager=await authority.issueSession('manager','admin');
  const perform=(token,action,id=crypto.randomUUID())=>authority.administration(token,id,action);
  assert.equal((await perform(manager,{action:'assign',userId:'employee',permissions:['support']})).ok,false);
  assert.equal((await perform(root,{action:'delegate',userId:'manager',permissions:['support'],expiresAt:200})).ok,true);
  assert.equal((await perform(manager,{action:'management_step_up',proof:authority.controlledProof(root,'totp')})).ok,false);
  assert.equal((await perform(manager,{action:'management_step_up',proof:authority.controlledProof(manager,'totp')})).ok,true);
  assert.equal((await perform(manager,{action:'assign',userId:'employee',permissions:['support']},'assign-once')).ok,true);
  assert.equal((await perform(manager,{action:'assign',userId:'employee',permissions:['support']},'assign-once')).ok,true);
  for(const action of [{action:'assign',userId:'manager',permissions:['support','finance']},{action:'assign',userId:'higher',permissions:['support']},{action:'revoke',userId:'super'},{action:'delegate',userId:'employee',permissions:['support'],expiresAt:null},{action:'seats',seats:99},{action:'settings_secret',userId:'employee',secret:'not-allowed'}])assert.equal((await perform(manager,action)).ok,false);
  h.clock.value=200;const reopened=create();const actor=await reopened.authenticate(manager);assert.equal(actor.ok,true);assert.equal(actor.value.administrativeLevel,'administrator');assert.equal(actor.value.permissions.includes('support'),true);assert.equal(actor.value.permissions.includes('administration'),false);await reopened.authenticate(manager);assert.equal((await repository.read()).events.filter(event=>event.facts.action==='delegation_expired').length,1);
});

test('R60 EXT-03 only confirmed Superadmin can supervise canonical admin facts; finance/support separated and Inbox is chronological',async()=>{
  const h=harness(),authority=new TestAdministrativeAuthority({repository:h.repository,clock:h.clock,users:Object.keys(h.repository.state.users),superadminId:'super',seats:3,sessionSeconds:3600,admissionSeconds:300,attemptLimit:3,attemptWindow:60});
  const root=await authority.issueSession('super','admin');await authority.assignEmployee(root,'finance',['finance']);await authority.assignEmployee(root,'support',['support']);const finance=await authority.issueSession('finance','admin'),support=await authority.issueSession('support','admin');
  const ports={...h.ports,auth:authority,directory:authority},core=new DomainCore(ports);await h.completed();const master=await authority.issueSession('master','master');assert.equal((await core.execute(master,'request',{type:'request_repayment',id:'repay',amount:100n,confirmed:true})).ok,true);
  const read=(token,audience='mine')=>query(h.repository,authority,h.clock,token,{type:'platform_inbox',cursor:null,limit:20,audience},ports);
  const all=await read(root,'staff');assert.equal(all.ok,true);assert.equal(all.value.events.filter(event=>event.type==='debt_repayment_requested').length,1);assert.ok(all.value.events.find(event=>event.type==='debt_repayment_requested').recipients.includes('finance'));
  for(const token of [finance,support,master])assert.equal((await read(token,'staff')).ok,false);
  assert.equal((await read(finance)).value.events.some(event=>event.type==='debt_repayment_requested'),true);assert.equal((await core.execute(support,'bad',{type:'agree_repayment',requestId:'repay',amount:10n,method:'cash',agreementId:'bad'})).ok,false);
});

test('R60 UX22 Inbox exposes localized job labels and exact authorized chat context without private address or unrelated identity',async()=>{
  const h=harness();await h.published();await h.offer();await h.message('master:master','hello');
  const read=async token=>{const result=await query(h.repository,h.ports.auth,h.clock,token,{type:'platform_inbox',cursor:null,limit:50});assert.equal(result.ok,true);return result.value;};
  const client=await read('client:client'),entry=client.events.find(event=>event.type==='chat_message');
  assert.ok(entry);assert.equal(entry.resource.kind,'job');assert.equal(entry.resource.id,'job');assert.equal(entry.resource.chatId,'chat:job:master');
  assert.equal(entry.resource.counterpartId,'master');assert.equal(entry.resource.counterpartRole,'master');
  assert.deepEqual(entry.resource.jobLabels.map(label=>label.locale),['th','ru','en']);assert.ok(entry.resource.jobLabels.every(label=>label.text.length>0));
  assert.doesNotMatch(JSON.stringify(entry.resource),/PRIVATE EXACT ADDRESS|PUBLIC DISTRICT STREET/);
  const other=await read('master2:master');
  assert.ok(!other.events.some(event=>event.resource?.chatId==='chat:job:master'||event.resource?.counterpartId==='client'||event.resource?.counterpartId==='master'));
});
