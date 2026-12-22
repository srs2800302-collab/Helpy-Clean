import {repaymentFormats} from '../dist/infrastructure/payment-formats.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {harness} from './f2-harness.mjs';
import {DomainCore} from '../dist/application/domain-core.js';
import {query} from '../dist/application/queries.js';
import {prepareHistoricalReceiptNumbers,receiptNumbers,validateRepaymentMetadata} from '../dist/application/repayment-instructions.js';
import {TestAdministrativeAuthority} from './f5-administrative-authority.mjs';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {BackgroundRunner} from '../dist/application/background-runner.js';
import {createHash} from 'node:crypto';

const bank=(revision,account)=>({method:'bank_transfer',revision,recipient:'TEST RECIPIENT',bank:'TEST BANK',account,instruction:'TEST ONLY: use the exact agreement amount.'});
test('R50 D06 payment settings require Superadmin or current policy delegation, never ordinary Policy or unrelated scopes, including replay',async()=>{
  const h=harness(),authority=new TestAdministrativeAuthority({repository:h.repository,clock:h.clock,users:Object.keys(h.repository.state.users),superadminId:'super',seats:3,sessionSeconds:3600,admissionSeconds:300,attemptLimit:3,attemptWindow:60});
  const root=await authority.issueSession('super','admin');await authority.assignEmployee(root,'policy',['policy']);const employee=await authority.issueSession('policy','admin');
  const ports={...h.ports,auth:authority,repaymentMethods:[]},core=new DomainCore(ports),command={type:'configure_repayment_method',configuration:bank('v1','TEST-ONE'),expectedRevision:null};
  assert.equal((await core.execute(employee,'ordinary',command)).error.code,'Unauthorized');
  assert.equal((await query(h.repository,authority,h.clock,employee,{type:'repayment_methods'},ports)).error.code,'Unauthorized');
  assert.equal((await core.execute(root,'root',command)).ok,true);
  assert.equal((await authority.administration(root,'delegate',{action:'delegate',userId:'policy',permissions:['policy'],expiresAt:110})).ok,true);
  const update={...command,configuration:bank('v2','TEST-TWO'),expectedRevision:'v1'};
  assert.equal((await core.execute(employee,'delegated',update)).ok,true);
  assert.equal((await query(h.repository,authority,h.clock,employee,{type:'repayment_methods'},ports)).value.methods[0].account,'TEST-TWO');
  h.clock.value=110;assert.equal((await core.execute(employee,'delegated',update)).error.code,'Unauthorized');
  assert.equal((await query(h.repository,authority,h.clock,employee,{type:'repayment_methods'},ports)).error.code,'Unauthorized');
  assert.equal((await authority.administration(root,'other-scope',{action:'delegate',userId:'policy',permissions:['support'],expiresAt:null})).ok,true);
  assert.equal((await core.execute(employee,'other-scope-write',{...update,configuration:bank('v3','BAD'),expectedRevision:'v2'})).error.code,'Unauthorized');
});

test('R51 D06 trusted background preparation is idempotent and user projections remain read-only across masters',async()=>{
  const h=harness();h.clock.value=Date.UTC(2026,11,10)/1000;await h.completed();
  await h.ok('master:master',{type:'request_repayment',id:'legacy',amount:100n,confirmed:true});await h.ok('admin',{type:'support',id:'legacy-chat',userId:'master',userRole:'master',basis:'repayment',basisId:'legacy'});await h.ok('admin',{type:'agree_repayment',requestId:'legacy',amount:100n,method:'cash',agreementId:'legacy-agreement'});await h.ok('admin',{type:'receive_repayment',requestId:'legacy',masterId:'master',amount:100n,receiptId:'legacy-receipt',agreementId:'legacy-agreement',actuallyReceived:true,evidence:''});
  const number=h.repository.state.events.find(value=>value.type==='operation:receipt_number');h.repository.state.events=h.repository.state.events.filter(value=>value!==number);delete h.repository.state.retention['audit:'+number.id];delete h.repository.state.retentionOrigins['audit:'+number.id];
  const before=structuredClone(h.repository.state);
  for(const session of ['master:master','master2:master','admin'])assert.equal((await query(h.repository,h.ports.auth,h.clock,session,{type:'financial_overview',masterId:null,cursor:null,limit:50},h.ports)).ok,true);
  assert.deepEqual(h.repository.state,before);
  let executions=0;const runner=new BackgroundRunner(h.repository,h.clock,{async read(){return {revision:0,cursor:null};},async advance(){return true;}},async value=>createHash('sha256').update(value).digest('hex'),async()=>{executions++;throw new Error('Unrelated execution');},32,{channels:()=>[],async dispatch(){throw new Error('Unrelated notification');}});
  const result=await runner.tick();assert.equal(result.status,'completed');assert.equal(result.outcomes.length,1);assert.equal(result.outcomes[0].code,'applied');assert.equal(executions,0);assert.equal(receiptNumbers(h.repository.state).get('legacy-receipt'),'HP-26-00000001');
  const prepared=structuredClone(h.repository.state);await runner.tick();assert.deepEqual(h.repository.state,prepared);assert.deepEqual(prepared.ledger,before.ledger);assert.deepEqual(prepared.receipts,before.receipts);
});

test('R51 D06 concurrent receipts of different masters and year rollover never reuse numbers or alter internal IDs',async()=>{
  const h=harness();h.clock.value=Date.UTC(2026,11,31,23,59,59)/1000;await h.completed();await h.reserved('second','master2');await h.ok('client:client',{type:'cash',jobId:'second'});await h.ok('client:client',{type:'accept_work',jobId:'second',accepted:true,explanation:''});await h.ok('master2:master',{type:'complete',jobId:'second'});
  const prepare=async(master,id)=>{await h.ok(`${master}:master`,{type:'request_repayment',id,amount:50n,confirmed:true});await h.ok('admin',{type:'support',id:'chat-'+id,userId:master,userRole:'master',basis:'repayment',basisId:id});await h.ok('admin',{type:'agree_repayment',requestId:id,amount:50n,method:'cash',agreementId:'agreement-'+id});return {type:'receive_repayment',requestId:id,masterId:master,amount:50n,receiptId:'internal-'+id,agreementId:'agreement-'+id,actuallyReceived:true,evidence:''};};
  const commands=await Promise.all([prepare('master','one'),prepare('master2','two')]);await Promise.all(commands.map(command=>h.ok('admin',command,'receive-'+command.requestId)));
  assert.deepEqual(new Set(receiptNumbers(h.repository.state).values()),new Set(['HP-26-00000001','HP-26-00000002']));for(const command of commands){assert.equal(h.repository.state.receipts[command.receiptId].id,command.receiptId);await h.ok('admin',command,'receive-'+command.requestId);}
  h.clock.value++;const next=await prepare('master','next-year');await h.ok('admin',next);assert.equal(receiptNumbers(h.repository.state).get(next.receiptId),'HP-27-00000001');assert.equal(new Set(receiptNumbers(h.repository.state).values()).size,3);
});

test('R51 D06 snapshots of all five methods match the immutable configuration source, not just request fields',async()=>{
  const h=harness({repaymentRoutes:['cash','bank_transfer','promptpay','wallet','card']});await h.completed();await h.ok('master:master',{type:'request_repayment',id:'all-methods',amount:100n,confirmed:true});await h.ok('admin',{type:'support',id:'all-methods-chat',userId:'master',userRole:'master',basis:'repayment',basisId:'all-methods'});
  for(const method of ['cash','bank_transfer','promptpay','wallet','card'])await h.ok('admin',{type:'agree_repayment',requestId:'all-methods',amount:100n,method,agreementId:'agreement-'+method},'agreement-operation-'+method);
  validateRepaymentMetadata(h.repository.state,repaymentFormats);
  assert.equal(h.repository.state.events.filter(record=>record.proof?.kind==='repayment'&&record.proof.initialMethods).length,1);
  for(const event of h.repository.state.events.filter(record=>record.type==='operation:agree_repayment')){
    const saved=event.proof.instruction;event.proof.instruction={...saved,configuration:{...saved.configuration,instruction:'FORGED WITH UNCHANGED REVISION'}};
    assert.equal(h.checked(()=>validateRepaymentMetadata(h.repository.state,repaymentFormats)).ok,false);event.proof.instruction=saved;
  }
  validateRepaymentMetadata(h.repository.state,repaymentFormats);
  h.ports.payments.repaymentAction=undefined;const beforeReplay=structuredClone(h.repository.state);
  await h.ok('admin',{type:'agree_repayment',requestId:'all-methods',amount:100n,method:'wallet',agreementId:'agreement-wallet'},'agreement-operation-wallet');assert.deepEqual(h.repository.state,beforeReplay,'Recovery uses the recorded agreement without requesting another action');
});

test('R51 D06 a URL is not provider readiness and a concurrent configuration change defeats action admission',async()=>{
  const h=harness({repaymentRoutes:['wallet','card','cash','bank_transfer']});await h.completed();await h.ok('master:master',{type:'request_repayment',id:'action',amount:100n,confirmed:true});await h.ok('admin',{type:'support',id:'action-chat',userId:'master',userRole:'master',basis:'repayment',basisId:'action'});
  const auth={...h.ports.auth,async authenticate(token){return token==='root'?{ok:true,value:{userId:'root',role:'admin',permissions:['finance'],administrativeLevel:'superadmin'}}:h.ports.auth.authenticate(token);}},ports={...h.ports,auth,payments:{...h.ports.payments}},core=new DomainCore(ports);
  const agreement={type:'agree_repayment',requestId:'action',amount:100n,method:'wallet',agreementId:'action-agreement'},base=h.ports.repaymentMethods.find(method=>method.method==='wallet');
  assert.equal((await core.execute('root','bad-action-config',{type:'configure_repayment_method',configuration:{...base,revision:'arbitrary',actionUrl:'https://unrelated.example.invalid/wallet'},expectedRevision:base.revision})).ok,true);
  assert.equal((await core.execute('root','arbitrary-action',agreement)).error.code,'RouteUnavailable');
  assert.equal((await core.execute('root','restore-action-config',{type:'configure_repayment_method',configuration:{...base,revision:'supported'},expectedRevision:'arbitrary'})).ok,true);
  ports.payments.repaymentAction=undefined;assert.equal((await core.execute('root','no-provider-action',agreement)).error.code,'RouteUnavailable');
  ports.payments.repaymentAction=async configuration=>{assert.equal((await core.execute('root','concurrent-action-config',{type:'configure_repayment_method',configuration:{...configuration,revision:'concurrent',instruction:'NEW INSTRUCTION'},expectedRevision:'supported'})).ok,true);return {ok:true,value:{method:'wallet',revision:configuration.revision,actionUrl:configuration.actionUrl,available:true}};};
  assert.equal((await core.execute('root','concurrent-action',agreement)).error.code,'Conflict');assert.equal(h.repository.state.repayments.action.status,'requested');assert.equal(h.repository.state.events.some(record=>record.type==='operation:agree_repayment'),false);
});

test('R50 D06 immutable agreement instruction, unsupported methods and re-agreement history survive D1 reopen and replay',async t=>{
  const h=harness();await h.completed();const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());const repository=new D1AtomicRepository(db);
  await repository.transact('seed','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};});
  const auth={authenticate:async token=>token==='root'?{ok:true,value:{userId:'root',role:'admin',permissions:['finance','support'],administrativeLevel:'superadmin'}}:h.ports.auth.authenticate(token),verifyClaim:proof=>h.ports.auth.verifyClaim(proof)};
  const ports={...h.ports,repository,auth,repaymentMethods:[]},core=new DomainCore(ports);let sequence=0;
  const execute=async(token,command,id='instruction-'+ ++sequence)=>{const value=await core.execute(token,id,command);assert.equal(value.ok,true,JSON.stringify(value,(_,value)=>typeof value==='bigint'?String(value):value));return value;};
  await execute('master:master',{type:'request_repayment',id:'r',amount:100n,confirmed:true});await execute('root',{type:'support',id:'s',userId:'master',userRole:'master',basis:'repayment',basisId:'r'});
  const agree={type:'agree_repayment',requestId:'r',amount:100n,method:'bank_transfer',agreementId:'a1'};
  assert.equal((await core.execute('root','no-instruction',agree)).error.code,'RouteUnavailable');
  await execute('root',{type:'configure_repayment_method',configuration:bank('v1','TEST-ONE'),expectedRevision:null});await execute('root',agree,'agreement-once');
  await execute('root',{type:'configure_repayment_method',configuration:bank('v2','TEST-TWO'),expectedRevision:'v1'});await execute('root',agree,'agreement-once');
  const read=async()=>{const result=await query(new D1AtomicRepository(db),auth,h.clock,'master:master',{type:'financial_overview',masterId:null,cursor:null,limit:50},ports);assert.equal(result.ok,true);return result.value.records.find(row=>row.repayment?.id==='r');};
  assert.equal((await read()).instruction.configuration.account,'TEST-ONE');
  await execute('root',{...agree,agreementId:'a2',amount:80n});const view=await read();assert.equal(view.instruction.configuration.account,'TEST-TWO');assert.equal(view.instruction.amount,80n);assert.equal(view.instructionHistory.length,2);
  const before=await repository.read();ports.payments.incomingRoute=async route=>({ok:true,value:{route,status:'unsupported'}});
  assert.equal((await core.execute('root','unsupported',{...agree,agreementId:'a3'})).error.code,'RouteUnavailable');assert.deepEqual(await repository.read(),before);
  validateRepaymentMetadata(await repository.read(),repaymentFormats);
});

test('R50 D06 public receipt numbers are atomic, immutable, globally unique and backfill without changing financial proofs',async()=>{
  const h=harness();h.clock.value=Date.UTC(2026,11,10)/1000;await h.completed();
  const receive=async(id,amount)=>{await h.ok('master:master',{type:'request_repayment',id,amount,confirmed:true});await h.ok('admin',{type:'support',id:'s-'+id,userId:'master',userRole:'master',basis:'repayment',basisId:id});await h.ok('admin',{type:'agree_repayment',requestId:id,amount,method:'cash',agreementId:'a-'+id});const command={type:'receive_repayment',requestId:id,masterId:'master',amount,receiptId:'receipt-'+id,agreementId:'a-'+id,actuallyReceived:true,evidence:''};await Promise.all([h.ok('admin',command,'receive-'+id),h.ok('admin',command,'receive-'+id)]);};
  await receive('one',100n);await receive('two',100n);assert.deepEqual([...receiptNumbers(h.repository.state).values()],['HP-26-00000001','HP-26-00000002']);
  const numberEvents=h.repository.state.events.filter(event=>event.type==='operation:receipt_number');h.repository.state.events=h.repository.state.events.filter(event=>event.type!=='operation:receipt_number');for(const event of numberEvents){delete h.repository.state.retention['audit:'+event.id];delete h.repository.state.retentionOrigins['audit:'+event.id];}
  const original=structuredClone(h.repository.state),read=()=>query(h.repository,h.ports.auth,h.clock,'master:master',{type:'financial_overview',masterId:null,cursor:null,limit:50},h.ports);
  const views=await Promise.all([read(),read()]);assert.ok(views.every(result=>result.ok));assert.deepEqual(h.repository.state,original,'User reads cannot prepare global receipt numbers');assert.equal(views[0].value.records.find(record=>record.receipt?.id==='receipt-one').receipt.publicNumber,undefined);
  const prepared=await Promise.all([prepareHistoricalReceiptNumbers(h.repository,h.clock,'trusted-preparation'),prepareHistoricalReceiptNumbers(h.repository,h.clock,'trusted-preparation')]);assert.ok(prepared.every(result=>result.ok));assert.deepEqual(h.repository.state.ledger,original.ledger);assert.deepEqual(h.repository.state.receipts,original.receipts);assert.deepEqual(h.repository.state.events.slice(0,original.events.length),original.events);
  assert.equal((await read()).value.records.find(record=>record.receipt?.id==='receipt-one').receipt.publicNumber,'HP-26-00000001');const saved=structuredClone(h.repository.state);await read();await prepareHistoricalReceiptNumbers(h.repository,h.clock,'trusted-preparation-again');assert.deepEqual(h.repository.state,saved);
});
