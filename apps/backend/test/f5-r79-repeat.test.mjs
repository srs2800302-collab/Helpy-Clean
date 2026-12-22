import assert from 'node:assert/strict';
import test from 'node:test';
import {harness} from './f2-harness.mjs';
import {handleHttp} from '../dist/transport/http-handler.js';
import {query} from '../dist/application/queries.js';
import {auditProjection} from '../dist/application/audit-projection.js';
import {scope} from './f2-fixtures.mjs';
import {encodeWire,isApiQueryValue} from '@helpy/contracts';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {DomainCore} from '../dist/application/domain-core.js';

const request=(session,query)=>({method:'POST',path:'/api/v1/queries',headers:{authorization:`Bearer ${session}`,'content-type':'application/json'},body:new TextEncoder().encode(JSON.stringify({query}))});
const read=(h,session,input)=>query(h.repository,h.ports.auth,h.clock,session,input,h.ports);

test('PASS5 RES-05 the existing inspection action gates a minimal current typed material read and cannot decide a case or change money',async()=>{
 const h=harness();await h.assigned('cash');await h.message('master:master','SYNTHETIC CASE MATERIAL');await h.ok('client:client',{type:'open_resolution',jobId:'job',id:'case-read',evidence:[]});
 const app={ports:h.ports,core:h.core,photos:{}},input={type:'administrative_resource',kind:'resolution',id:'case-read'};
 assert.equal((await handleHttp(request('admin',input),app)).body.error.code,'EvidenceRequired');
 const before=await h.repository.read();assert.equal((await h.core.execute('admin','inspect-case-read',{type:'inspect_resolution',caseId:'case-read'})).ok,true);
 const response=await handleHttp(request('admin',input),app);assert.equal(response.status,200);assert.equal(isApiQueryValue(response.body.value),true);
 const projection=response.body.value.resource.inspection;assert.equal(projection.messages[0].original,'SYNTHETIC CASE MATERIAL');assert.deepEqual(projection.snapshot.items,encodeWire(before.jobs.job.snapshot.items));assert.equal(projection.financial.fap,'1000');assert.ok(!JSON.stringify(projection).includes('proof'));
 for(const token of ['client:client','master:master'])assert.equal((await handleHttp(request(token,input),app)).status,403);
 const after=await h.repository.read();assert.deepEqual(after.jobs,before.jobs);assert.deepEqual(after.ledger,before.ledger);assert.deepEqual(after.obligations,before.obligations);assert.equal(after.cases['case-read'].status,'admin_resolution_pending');
 await h.message('client:client','SYNTHETIC NEW CASE MATERIAL');assert.equal((await handleHttp(request('admin',input),app)).body.error.code,'EvidenceRequired');
 await h.ok('admin',{type:'inspect_resolution',caseId:'case-read'});assert.equal((await handleHttp(request('admin',input),app)).body.value.resource.inspection.messages.length,2);
 h.ports.auth.authenticate=async()=>({ok:true,value:{userId:'admin',role:'admin',permissions:[]}});assert.equal((await handleHttp(request('admin',input),app)).status,403);
});

for(const method of ['cash','card'])test(`R6 RES-05 partial ${method}: both remaining-work statements, negative response and exact related evidence survive typed inspection`,async t=>{
 const h=harness();await h.assigned(method);await h.ok('master:master',{type:'submit_result',jobId:'job',explanation:'SYNTHETIC PARTIAL WORK',photoIds:['master-partial']},'partial-work');
 await h.ok('client:client',{type:'cancel',id:'partial-cancel',jobId:'job',reason:'SYNTHETIC CANCEL',explanation:'SYNTHETIC CLIENT STATEMENT',remainingWork:'SYNTHETIC CLIENT REMAINDER',classification:'partial',evidence:['client-partial'],confirmed:true});
 const input={type:'administrative_resource',kind:'resolution',id:'case:partial-cancel'},app={ports:h.ports,core:h.core,photos:{}};
 await h.ok('admin',{type:'inspect_resolution',caseId:input.id});const unanswered=await handleHttp(request('admin',input),app);assert.equal(unanswered.body.value.resource.inspection.cancellation.response,null);
 await h.ok('master:master',{type:'cancellation_response',jobId:'job',workStopped:false,financialConsent:false,explanation:'SYNTHETIC MASTER DISAGREEMENT',remainingWork:'SYNTHETIC MASTER REMAINDER',evidence:['partial-work','master-partial']},'partial-response');
 const before=await h.repository.read(),db=new LocalDatabase(':memory:',{f5:true}),repository=new D1AtomicRepository(db);t.after(()=>db.close());
 assert.equal((await repository.transact('seed-case','fixture','seed','return',state=>{Object.assign(state,before);return {ok:true,value:null};})).ok,true);
 const ports={...h.ports,repository},core=new DomainCore(ports),storedApp={ports,core,photos:{}};
 assert.equal((await handleHttp(request('admin',input),storedApp)).body.error.code,'EvidenceRequired');
 assert.equal((await core.execute('admin','inspect-complete-materials',{type:'inspect_resolution',caseId:input.id})).ok,true);const response=await handleHttp(request('admin',input),storedApp),view=response.body.value.resource.inspection;
 assert.equal(response.status,200);assert.equal(isApiQueryValue(response.body.value),true);assert.equal(view.cancellation.classification,'partial');assert.equal(view.cancellation.remainingWork,'SYNTHETIC CLIENT REMAINDER');
 assert.equal(view.cancellation.response.remainingWork,'SYNTHETIC MASTER REMAINDER');assert.equal(view.cancellation.response.workStopped,false);assert.equal(view.cancellation.response.financialConsent,false);assert.deepEqual(view.cancellation.response.evidence,['partial-work','master-partial']);assert.ok(view.evidence.some(value=>value.id==='master-partial'&&value.actorRole==='master'&&value.photoIds.includes('master-partial')));
 assert.equal(view.payment.method,method);assert.equal(view.payment.amount,method==='cash'?null:'1000');assert.equal(view.funds,method==='cash'?'none':'held');
 const after=await repository.read();for(const field of ['jobs','ledger','payouts','obligations','cases','receipts'])assert.deepEqual(after[field],before[field]);assert.equal(after.events.filter(value=>value.type==='resolution_inspected'&&value.operationId==='inspect-complete-materials').length,1);assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
 for(const token of ['client:client','master:master','revoked'])assert.ok((await handleHttp(request(token,input),storedApp)).status>=400);
 h.ports.auth.authenticate=async()=>({ok:true,value:{userId:'admin',role:'admin',permissions:[]}});assert.equal((await handleHttp(request('admin',input),storedApp)).status,403);
});

test('PASS5 RES-07 address compare-and-set preserves a newer draft and original unknown-result replay keeps its saved revision and operation identity',async()=>{
 const h=harness(),draft={items:[scope(h.fixture)],cep:1000n,publicAddress:'SYNTHETIC PUBLIC STREET',address:'SYNTHETIC PRIVATE ADDRESS',point:{latitude:13.7,longitude:100.5}, details: { building: 'SYNTHETIC BUILDING' }};
 await h.ok('client:client',{type:'new_job',id:'draft-cas',draft},'draft-birth');
 const initial=(await read(h,'client:client',{type:'job',jobId:'draft-cas'})).value.job;assert.equal(initial.draftRevision,'draft-birth');
 await h.ok('client:client',{type:'edit_draft',jobId:'draft-cas',draft:{...draft,cep:2000n},expectedDraftRevision:initial.draftRevision},'newer-scope');
 await h.reject('client:client',{type:'edit_draft',jobId:'draft-cas',draft:{...draft,publicAddress:'STALE STREET'},expectedDraftRevision:initial.draftRevision},'StaleRevision');
 const current=(await read(h,'client:client',{type:'job',jobId:'draft-cas'})).value.job;assert.equal(current.cep,2000n);assert.equal(current.draftRevision,'newer-scope');
 const saved={type:'edit_draft',jobId:'draft-cas',draft:{...draft,cep:2000n,publicAddress:'CURRENT STREET'},expectedDraftRevision:current.draftRevision};
 assert.equal((await h.core.execute('client:client','saved-address',saved)).ok,true);const after=await h.repository.read();assert.equal((await h.core.execute('client:client','saved-address',saved)).ok,true);assert.deepEqual(await h.repository.read(),after);
});

test('PASS5 RES-08 Cash assignment cannot present a historical failed noncash attempt as the current payment failure',async()=>{
 const h=harness();await h.reserved();await h.ok('client:client',{type:'initiate_payment',jobId:'job',id:'failed-before-cash',route:'card'});
 h.outcomes.set('failed-before-cash',{operationId:'failed-before-cash',amount:1000n,currency:'THB',status:'failed',reason:'declined'});await h.ok('admin',{type:'payment_outcome',jobId:'job',proof:'failed-before-cash'});
 assert.equal((await read(h,'client:client',{type:'payment',jobId:'job'})).value.view.providerStatus,'failed');await h.ok('client:client',{type:'cash',jobId:'job'});
 const view=(await read(h,'client:client',{type:'payment',jobId:'job'})).value.view;assert.equal(view.status,'assigned');assert.equal(view.providerStatus,null);assert.equal(view.reason,null);assert.equal(view.operationId,null);assert.equal(h.repository.state.jobs.job.reservation.operations[0].status,'failed');
});

test('R79 RE34 resource denials retain a valid identity; invalid, changed and unavailable authority remain distinct',async()=>{
  const h=harness();await h.assigned();
  const app={ports:h.ports,core:h.core,photos:{read:async()=>({ok:false,error:{code:'Unauthorized'}})}};
  for(const session of ['master2:master','stranger:client']){
    const response=await handleHttp(request(session,{type:'job',jobId:'job'}),app);
    assert.equal(response.status,403);assert.deepEqual(response.body,{ok:false,error:{code:'Forbidden'}});
    assert.equal((await handleHttp(request(session,{type:'session'}),app)).status,200);
  }
  const photo=await handleHttp({method:'GET',path:'/api/v1/photos/private',headers:{authorization:'Bearer master:master'}},app);
  assert.equal(photo.status,403);
  assert.equal((await handleHttp(request('revoked',{type:'job',jobId:'job'}),app)).status,401);
  assert.equal((await handleHttp(request('master:master',{type:'job',jobId:'job'}),app)).status,200);
  let calls=0;
  const unavailable={...app,ports:{...h.ports,auth:{authenticate:async()=>++calls===1?{ok:true,value:{userId:'master',role:'master',permissions:[]}}:{ok:false,error:{code:'RepositoryUnavailable',detail:'RepositoryUnavailable'}}}}};
  const response=await handleHttp(request('master',{type:'session'}),unavailable);
  assert.equal(response.status,503);assert.equal(response.body.error.code,'RepositoryUnavailable');
});

test('R79 RE08/10 new requests preserve detected language, skip matching translation and count graphemes without truncating history',async()=>{
  const h=harness({supportRequestPhotoLimit:5});
  const reason='RU:'+ '👩🏽‍🔧'.repeat(997);
  await h.ok('client:client',{type:'request_support',id:'r',reason,photoIds:[],attachmentSetId:null});
  assert.equal(h.repository.state.supportRequests.r.originalLanguage,'ru');
  let calls=0;h.ports.translation.translate=async()=>{calls++;return {ok:true,value:'Translated'};};
  const same=await h.core.translateSupportRequest('admin','r','ru');
  assert.equal(same.ok,true);assert.equal(same.value.translated,reason);assert.equal(same.value.originalLanguage,'ru');assert.equal(calls,0);
  const other=await h.core.translateSupportRequest('admin','r','en');assert.equal(other.ok,true);assert.equal(calls,1);
  await h.reject('client:client',{type:'request_support',id:'over',reason:reason+'x',photoIds:[],attachmentSetId:null},'InvalidScope');
  assert.equal(h.repository.state.supportRequests.r.reason,reason);
  assert.equal((await h.core.translateSupportRequest('client:client','r','en')).ok,false);
});

test('R79 RE16 effective defaults drive delivery but never replace explicitly empty role preferences',async()=>{
  const h=harness();await h.published();
  const initial=await read(h,'master:master',{type:'notification_settings'});
  assert.equal(initial.value.preference.soundRequested,true);assert.deepEqual(initial.value.preference.channels,['test-channel']);
  const event=h.repository.state.events.find(value=>value.type==='job_published');
  const delivery=await h.core.dispatchNotification('admin',event.id,'master','test-channel','default-delivery');assert.equal(delivery.ok,true);
  await h.ok('master:master',{type:'preferences',preference:{userId:'master',role:'master',eventTypes:[],channels:[],soundRequested:false}});
  const disabled=await read(h,'master:master',{type:'notification_settings'});
  assert.deepEqual(disabled.value.preference.eventTypes,[]);assert.equal(disabled.value.preference.soundRequested,false);
  assert.equal((await read(h,'master2:master',{type:'notification_settings'})).value.preference.soundRequested,true);
});

test('R79 RE14 exact offer links survive protected deadlines, distinguish two masters and never resurrect discarded chats',async()=>{
  const h=harness({initialDuration:10});await h.published();await h.offer('job','master');await h.offer('job','master2');await h.bilateral();
  const links=async()=>{const result=await read(h,'client:client',{type:'platform_inbox',cursor:null,limit:50});assert.equal(result.ok,true);return result.value.events.filter(value=>value.type==='initial_offer_sent').map(value=>value.resource.chatId).sort();};
  assert.deepEqual(await links(),['chat:job:master','chat:job:master2']);
  h.clock.value+=11;await h.ok('admin',{type:'publication_deadline',jobId:'job',cycleIndex:0});
  assert.ok((await links()).includes('chat:job:master'));
  await h.assigned();
  assert.ok((await links()).includes('chat:job:master'));assert.ok(!(await links()).includes('chat:job:master2'));
});

test('R79 RE19 work counts follow canonical requests and answers, not reads or duplicate notifications',async()=>{
  const h=harness({supportRequestPhotoLimit:5});
  const count=async()=>{const result=await read(h,'admin',{type:'session'});assert.equal(result.ok,true);return result.value.work;};
  await h.ok('client:client',{type:'request_support',id:'r',reason:'Help',photoIds:[],attachmentSetId:null});
  assert.equal((await count()).support,1);await read(h,'admin',{type:'support_requests'});assert.equal((await count()).support,1);
  await h.ok('admin',{type:'support',id:'s',userId:'client',userRole:'client',basis:'contact',basisId:'r'});assert.equal((await count()).support,1);
  await h.ok('admin',{type:'message',id:'a',chatId:'s',original:'Answer',photoIds:[],sender:'helpy'});assert.equal((await count()).support,0);
  await h.ok('client:client',{type:'message',id:'u',chatId:'s',original:'Follow up',photoIds:[],sender:'user'});assert.equal((await count()).support,1);
  await h.ok('admin',{type:'close_support',chatId:'s'});assert.equal((await count()).support,0);
  await h.completed();await h.ok('master:master',{type:'request_repayment',id:'pay',amount:50n,confirmed:true});
  assert.equal((await count()).support,1);assert.equal((await count()).finance,1);
});

test('R79 RE31 threshold exact search uses the subject and historical defaults; both close events retain the original reason',async()=>{
  const h=harness();await h.completed();
  await h.ok('admin',{type:'threshold',masterId:'master',amount:0n},'threshold-zero');
  await h.ok('admin',{type:'threshold',masterId:'master',amount:null},'threshold-global');
  await h.ok('master:master',{type:'request_repayment',id:'r',amount:100n,confirmed:true});
  await h.ok('admin',{type:'close_repayment',requestId:'r',reason:'Original closure reason'},'close');
  const identity=(await h.ports.auth.authenticate('admin')).value,actor={...identity,permissions:[...identity.permissions,'audit']};
  const rows=auditProjection(h.repository.state,actor,{from:0,to:1000,operation:null,status:null,identifier:'master',cursor:null,limit:50}).rows;
  assert.equal(rows.filter(row=>row.type==='operation:threshold').length,2);
  const threshold=rows.find(row=>row.operationId==='threshold-zero');assert.equal(threshold.changes.find(change=>change.field==='individualDebtThreshold').after,'0');
  const closed=rows.filter(row=>row.operationId==='close');assert.equal(closed.length,2);assert.ok(closed.every(row=>row.reason==='Original closure reason'));
});

test('R79 RE13/19 a support-only repayment card contains no receipt or agreement credentials and finance does not gain chat access',async()=>{
  const h=harness();await h.completed();
  await h.ok('master:master',{type:'request_repayment',id:'r',amount:100n,confirmed:true});
  await h.ok('admin',{type:'support',id:'s',userId:'master',userRole:'master',basis:'repayment',basisId:'r'});
  await h.ok('admin',{type:'agree_repayment',requestId:'r',amount:80n,method:'cash',agreementId:'private-agreement'});
  const auth={authenticate:async token=>({ok:true,value:{userId:'staff',role:'admin',permissions:[token]}})};
  const support=await query(h.repository,auth,h.clock,'support',{type:'administrative_resource',kind:'repayment',id:'r'},h.ports);
  assert.equal(support.ok,true);assert.equal(support.value.resource.financialRecord,null);assert.equal(support.value.resource.repaymentRequest.amount,100n);
  for(const field of ['agreementId','receiptId','agreedAmount','method'])assert.equal(Object.hasOwn(support.value.resource.repaymentRequest,field),false);
  const finance=await query(h.repository,auth,h.clock,'finance',{type:'administrative_resource',kind:'repayment',id:'r'},h.ports);
  assert.equal(finance.ok,true);assert.equal(finance.value.resource.chatId,null);assert.equal(finance.value.resource.repaymentRequest.supportChatId,null);assert.equal(finance.value.resource.financialRecord.repayment.agreedAmount,80n);
});
