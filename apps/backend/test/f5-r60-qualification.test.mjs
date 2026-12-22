import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {harness} from './f2-harness.mjs';
import {LocalDatabase,supportMigration,contactBasisMigration,savedTranslationMigration,chatPurgeMigration} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {query} from '../dist/application/queries.js';
import {notificationApplicable} from '../dist/application/notification-resource.js';
import {TestAdministrativeAuthority} from './f5-administrative-authority.mjs';
import {persistentNotifications} from './f5-persistent-notifications.mjs';

const methods=['cash','bank_transfer','promptpay','wallet','card'];
async function request(h,id,method='bank_transfer',amount=20n){
  await h.ok('master:master',{type:'request_repayment',id,amount,confirmed:true});
  await h.ok('admin',{type:'support',id:'s-'+id,userId:'master',userRole:'master',basis:'repayment',basisId:id});
  await h.ok('admin',{type:'agree_repayment',requestId:id,amount,method,agreementId:'a-'+id});
}
const receipt=(id,extra={})=>({type:'receive_repayment',requestId:id,masterId:'master',amount:20n,receiptId:'receipt-'+id,agreementId:'a-'+id,actuallyReceived:true,evidence:'incoming-one',incoming:{channel:'account-one',reference:'incoming-one'},...extra});

test('R60 EXT-02: incoming cannot be relabelled, copied from an existing receipt or replayed under another request; provider proof binds every operand',async()=>{
  const h=harness({repaymentRoutes:methods});await h.completed();
  await request(h,'one');await h.ok('admin',receipt('one'));await request(h,'two');
  for(const extra of [{incoming:{channel:'other',reference:'incoming-one'}},{incoming:{channel:'other',reference:'new-reference'}},{evidence:'receipt-one',incoming:{channel:'other',reference:'receipt-one'}}])await h.reject('admin',receipt('two',extra),'Conflict');
  h.ports.payments.verifyRepayment=async()=>({ok:true,value:{requestId:'three',masterId:'master',agreementId:'a-three',amount:20n,currency:'THB',method:'bank_transfer',channel:'trusted',reference:'trusted-one'}});
  await h.reject('admin',receipt('two',{proof:'trusted'}),'ProviderConflict');
  await h.ok('admin',{type:'close_repayment',requestId:'two',reason:'No additional incoming payment'});await request(h,'three');
  const result=await h.execute('admin',receipt('three',{proof:'trusted',evidence:'trusted-one',incoming:{channel:'trusted',reference:'trusted-one'}}));
  assert.equal(result.ok,true,JSON.stringify(result,(_,value)=>typeof value==='bigint'?String(value):value));assert.equal(h.repository.state.receipts['receipt-three'].basis.kind,'provider');
  assert.equal(h.repository.state.debt.master,260n);
});

test('R60 0006 native D1 upgrade preserves populated legacy cash/bank receipts, requests, chats, ledger and audit; new methods survive reopen',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-r60-upgrade-')),file=path.join(directory,'copy.sqlite');let db=new LocalDatabase(file);
  t.after(async()=>{if(db.sqlite.isOpen)db.close();await rm(directory,{recursive:true,force:true});});
  for(const sql of [supportMigration,contactBasisMigration,savedTranslationMigration,chatPurgeMigration])db.sqlite.exec(sql);
  db.sqlite.exec('PRAGMA user_version=5');
  const h=harness();await h.completed();
  for(const [id,method] of [['cash','cash'],['bank','bank_transfer']]){await request(h,id,method);await h.ok('admin',receipt(id,id==='cash'?{evidence:'',incoming:undefined}:{}));}
  await h.ok('master:master',{type:'request_repayment',id:'closed',amount:20n,confirmed:true});await h.ok('admin',{type:'close_repayment',requestId:'closed',reason:'Legacy closure'});
  await request(h,'agreed');
  // Build a historical duplicate snapshot, not an accepted new R50 command.
  // Restore the complete original request and its unchanged provenance below.
  const legacyAgreed=h.repository.state.repayments.agreed;delete h.repository.state.repayments.agreed;
  await h.ok('master:master',{type:'request_repayment',id:'requested',amount:20n,confirmed:true});
  h.repository.state.repayments.agreed=legacyAgreed;
  const state=structuredClone(h.repository.state);
  const legacy=value=>{if(!value||typeof value!=='object')return;if('receivedAt'in value&&'requestId'in value&&'actorId'in value)delete value.basis;for(const child of Object.values(value))legacy(child);};legacy(state);
  let repository=new D1AtomicRepository(db);assert.equal((await repository.transact('seed','fixture','seed','return',value=>{Object.assign(value,state);return {ok:true,value:null};})).ok,true);
  const before=await repository.read(),rows=db.sqlite.prepare('SELECT * FROM debt_repayments ORDER BY request_id').all();db.close();
  db=new LocalDatabase(file,{openExisting:true,f5:true});repository=new D1AtomicRepository(db);
  assert.equal(db.sqlite.prepare('PRAGMA user_version').get().user_version,7);assert.deepEqual(await repository.read(),before);assert.deepEqual(db.sqlite.prepare('SELECT * FROM debt_repayments ORDER BY request_id').all(),rows);
  assert.equal(db.sqlite.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  const core=new DomainCore({...h.ports,repository});let n=0;const execute=async command=>{const result=await core.execute('admin','upgrade-'+ ++n,command);assert.equal(result.ok,true,JSON.stringify(result,(_,value)=>typeof value==='bigint'?String(value):value));};
  await execute({type:'publish_policy',expectedVersion:h.config.version,policy:{...h.config,version:'r60',effectiveAt:101,repaymentRoutes:methods}});h.clock.value=101;
  for(const method of ['promptpay','wallet','card'])await execute({type:'agree_repayment',requestId:'agreed',amount:20n,method,agreementId:'new-'+method});
  await execute(receipt('agreed',{evidence:'new-card-reference',incoming:{channel:'card',reference:'new-card-reference'},agreementId:'new-card'}));
  db.close();db=new LocalDatabase(file,{openExisting:true,f5:true});const after=await new D1AtomicRepository(db).read();
  assert.equal(after.receipts['receipt-agreed'].method,'card');assert.equal(after.debt.master,240n);
  for(const id of ['cash','bank','requested','closed'])assert.deepEqual(after.repayments[id],before.repayments[id]);
  assert.deepEqual(after.events.slice(0,before.events.length),before.events);assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('R60 UX08: exact threshold generation is addressed to resolution staff once, survives restart/replay, and stale generations cannot deliver',async()=>{
  const h=harness();await h.assigned();const first=h.repository.state.jobs.job.inactivityThreshold;
  h.clock.value=first.deadline-1;await h.ok('admin',{type:'reminders',jobId:'job'});assert.equal(h.repository.state.events.filter(event=>event.type==='inactivity_threshold_reached').length,0);
  h.clock.value=first.deadline;await h.ok('admin',{type:'reminders',jobId:'job'},'threshold');await h.ok('admin',{type:'reminders',jobId:'job'},'threshold');await h.ok('admin',{type:'reminders',jobId:'job'});
  const event=h.repository.state.events.find(event=>event.type==='inactivity_threshold_reached');assert.ok(event);assert.equal(event.recipientRoles.admin,'admin');assert.equal(h.repository.state.jobs.job.resolutionId,null);assert.ok(event.facts.timerGeneration);
  assert.equal(notificationApplicable(h.repository.state,event,'admin',h.clock.value),true);
  await h.ok('master:master',{type:'submit_result',jobId:'job',explanation:'New activity',photoIds:[]});assert.equal(notificationApplicable(h.repository.state,event,'admin',h.clock.value),false);
  const current=h.repository.state.jobs.job.inactivityThreshold;h.clock.value=current.deadline;
  const reopened=new DomainCore({...h.ports});assert.equal((await reopened.execute('admin','second-generation',{type:'reminders',jobId:'job'})).ok,true);
  const events=h.repository.state.events.filter(value=>value.type==='inactivity_threshold_reached');assert.equal(events.length,2);assert.notEqual(events[0].facts.timerGeneration,events[1].facts.timerGeneration);
});

test('R60 UX09/EXT03: verified personal email delivers a canonical event with closed UI, uncertain reply reconciles, revoke prevents a later send; recipients remain distinct',async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-r60-email-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const h=harness(),authority=new TestAdministrativeAuthority({repository:h.repository,clock:h.clock,users:Object.keys(h.repository.state.users),superadminId:'super',seats:3,sessionSeconds:3600,admissionSeconds:300,attemptLimit:3,attemptWindow:60});
  const root=await authority.issueSession('super','admin');await authority.assignEmployee(root,'finance',['finance']);const employee=await authority.issueSession('finance','admin');
  const adapter=await persistentNotifications(directory,{kind:'email',channel:'email',retrySeconds:5,maxAttempts:3}),ports={...h.ports,auth:{authenticate:token=>token==='scheduler-test'?h.ports.auth.authenticate('admin'):authority.authenticate(token),verifyClaim:proof=>authority.verifyClaim(proof),notificationEmail:id=>authority.notificationEmail(id)},recipientLocales:{read:async()=>({ok:true,value:'en'})},directory:authority,notifications:adapter},core=new DomainCore(ports);
  const prefs=await core.execute(employee,'preferences',{type:'preferences',preference:{userId:'finance',role:'admin',channels:['email'],eventTypes:['debt_repayment_requested'],soundRequested:false}});assert.equal(prefs.ok,true);
  await authority.administration(employee,'email',{action:'email',address:'finance@example.invalid',enabled:true});
  await h.completed();const master=await authority.issueSession('master','master');assert.equal((await core.execute(master,'request',{type:'request_repayment',id:'r',amount:20n,confirmed:true})).ok,true);
  const event=h.repository.state.events.findLast(value=>value.type==='debt_repayment_requested');
  const dispatch=()=>core.dispatchNotification('scheduler-test',event.id,'finance','email','delivery');assert.equal((await dispatch()).error.code,'ContactUnverified');assert.equal(adapter.control.calls,0);
  assert.equal((await authority.administration(employee,'verify',{action:'email_verify',proof:authority.controlledProof(employee,'email','finance@example.invalid')})).ok,true);
  adapter.control.dropNextReply=true;assert.equal((await dispatch()).ok,false);const reopened=await persistentNotifications(directory,{kind:'email',channel:'email',retrySeconds:5,maxAttempts:3});const restarted=new DomainCore({...ports,notifications:reopened});assert.equal((await restarted.dispatchNotification('scheduler-test',event.id,'finance','email','delivery')).value,'delivered');assert.equal(reopened.control.calls,0);
  const inbox=await query(h.repository,authority,h.clock,root,{type:'platform_inbox',audience:'staff',limit:50,cursor:null},ports);assert.equal(inbox.ok,true);assert.equal(inbox.value.events.find(value=>value.id===event.id).deliveries[0].recipientId,'finance');
  await authority.revokeEmployee(root,'finance');assert.equal((await restarted.dispatchNotification('scheduler-test',event.id,'finance','email','another-delivery')).ok,false);assert.equal(reopened.control.calls,0);
  assert.equal(h.repository.state.events.filter(value=>value.id===event.id).length,1);
});

test('R60 UX22: exact repayment resource is authorized independently of loaded pages, with receipt redaction and distinct requested/agreed amounts',async()=>{
  const h=harness();await h.completed();await request(h,'exact','cash',100n);await h.ok('admin',{type:'agree_repayment',requestId:'exact',amount:80n,method:'cash',agreementId:'a-exact2'});
  const read=token=>query(h.repository,h.ports.auth,h.clock,token,{type:'administrative_resource',kind:'repayment',id:'exact'},h.ports);
  const view=await read('master:master');assert.equal(view.ok,true);assert.equal(view.value.resource.financialRecord.amount,100n);assert.equal(view.value.resource.financialRecord.repayment.agreedAmount,80n);
  assert.equal((await read('master2:master')).ok,false);assert.equal((await read('client:client')).ok,false);
});
