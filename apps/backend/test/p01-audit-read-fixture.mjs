import assert from 'node:assert/strict';
import { harness } from './f2-harness.mjs';
import { auditProjection, auditReadProjection } from '../dist/application/audit-projection.js';
import { readAuditState } from '../dist/infrastructure/d1/d1-audit-reader.js';

export const auditor = {userId:'audit-admin',role:'admin',permissions:['audit','finance','resolution','support','accounts']};
export const auditActors = [auditor, ...[['audit'],['audit','finance'],['audit','resolution'],['audit','support'],['audit','accounts']].map(permissions=>({...auditor,permissions}))];
export const auditFilter = {from:0,to:1000,operation:null,status:null,identifier:null,cursor:null,limit:50};
export async function auditFixture(extra=0) {
  const h=harness({globalDebtThreshold:100000n});
  await h.completed('cash','audit-completed');
  await h.assigned('card','audit-cancel');
  await h.assigned('card','audit-resolution');
  await h.ok('admin',{type:'open_resolution',jobId:'audit-resolution',id:'audit-case',evidence:[]});
  await h.published('audit-message');await h.offer('audit-message');
  await h.message('client:client','Synthetic conversation','audit-message');
  const deliveryEvent=h.repository.state.events.find(e=>e.type==='initial_offer_sent'&&e.context.kind==='job'&&e.context.jobId==='audit-message');
  assert.ok(deliveryEvent);
  h.clock.value=110;
  assert.deepEqual(await h.core.dispatchNotification('admin',deliveryEvent.id,'client','test-channel','audit-delivery'),{ok:true,value:'delivered'});
  h.clock.value=115;
  await h.ok('client:client',{type:'cancel',jobId:'audit-cancel',id:'audit-cancel-request',reason:'Stop',explanation:'Before arrival',remainingWork:'',classification:'ordinary',evidence:[],confirmed:true});
  h.clock.value=125;
  await h.ok('master:master',{type:'cancellation_response',jobId:'audit-cancel',workStopped:true,financialConsent:true,explanation:''});
  h.clock.value=140;
  await h.ok('admin',{type:'publish_policy',expectedVersion:h.config.version,policy:{...h.config,version:'audit-policy',effectiveAt:140,financialRetention:{value:2,unit:'years'}}});
  h.clock.value=150;
  await h.ok('admin',{type:'publish_policy',expectedVersion:'audit-policy',policy:{...h.config,version:'audit-backdated',effectiveAt:50,financialRetention:{value:9,unit:'years'}}});
  h.clock.value=160;
  await h.ok('admin',{type:'threshold',masterId:'master',amount:0n},'audit-threshold-zero');
  h.clock.value=170;
  await h.ok('admin',{type:'threshold',masterId:'master',amount:null},'audit-threshold-global');
  h.clock.value=180;
  await h.ok('master:master',{type:'request_repayment',id:'audit-repayment',amount:80n,confirmed:true});
  await h.ok('admin',{type:'support',id:'audit-repayment-chat',userId:'master',userRole:'master',basis:'repayment',basisId:'audit-repayment'});
  await h.ok('admin',{type:'agree_repayment',requestId:'audit-repayment',amount:80n,method:'bank_transfer',agreementId:'audit-agreement'});
  h.clock.value=190;
  await h.ok('admin',{type:'receive_repayment',requestId:'audit-repayment',masterId:'master',amount:80n,receiptId:'audit-receipt',agreementId:'audit-agreement',actuallyReceived:true,evidence:'Synthetic incoming',incoming:{channel:'bank_transfer',reference:'AUDIT-TEST-80'}});
  await h.ok('master:master',{type:'request_repayment',id:'audit-closed',amount:10n,confirmed:true});
  await h.ok('admin',{type:'close_repayment',requestId:'audit-closed',reason:'Original closure reason'},'audit-close');
  h.clock.value=500;
  for(let i=0;i<extra;i++){
    await h.completed('cash',`audit-extra-${i}`);
    await h.ok('master2:master',{type:'request_support',id:`audit-extra-request-${i}`,reason:'Other request',photoIds:[],attachmentSetId:null});
    await h.ok('admin',{type:'support',id:`audit-extra-chat-${i}`,userId:'master2',userRole:'master',basis:'contact',basisId:`audit-extra-request-${i}`});
    await h.ok('master2:master',{type:'message',chatId:`audit-extra-chat-${i}`,id:`audit-extra-message-${i}`,original:'Other message',photoIds:[],sender:'user'});
    await h.ok('master2:master',{type:'close_support',chatId:`audit-extra-chat-${i}`});
  }
  return h;
}
export async function verifyAuditRead(repository,db){
  const full=await repository.read(),scoped=await readAuditState(db);
  const filters=[{}, {from:125,to:125}, {from:100,to:100}, {from:140,to:140}, {from:170,to:170}, {from:190,to:190},
    {from:190,to:190,identifier:'audit-receipt'}, {identifier:'audit-closed'}, {operation:'operation:threshold',identifier:'master'}, {status:'recorded'},
    {status:'pending'}, {from:300,to:301}, {operation:'operation:publish_policy'}, {identifier:'unmatched'}, {cursor:0}];
  let comparisons=0;
  for(const actor of auditActors){
    for(const filter of filters){
      const request={...auditFilter,...filter};
      assert.deepEqual(auditReadProjection(scoped,actor,request),auditProjection(full,actor,request));comparisons++;
    }
    let cursor=null;const seen=new Set();
    do {
      const filter={...auditFilter,cursor,limit:7};
      const expected=auditProjection(full,actor,filter),actual=auditReadProjection(scoped,actor,filter);
      assert.deepEqual(actual,expected);comparisons++;
      for(const row of actual.rows){assert.equal(seen.has(row.sequence),false);seen.add(row.sequence);assert.equal(row.id,full.events[row.sequence].id);}
      if(actual.nextCursor!==null)assert.ok(cursor===null||actual.nextCursor<cursor);
      cursor=actual.nextCursor;
    }while(cursor!==null);
  }
  // Positive witnesses, not only equality between implementations.
  const policy=auditReadProjection(scoped,auditor,{...auditFilter,from:140,to:140,operation:'operation:publish_policy'}).rows[0];
  assert.deepEqual(policy.changes.find(change=>change.field==='financialRetention'),{field:'financialRetention',before:'1 years',after:'2 years'});
  const response=auditReadProjection(scoped,auditor,{...auditFilter,from:125,to:125});
  assert.equal(response.summary.cancellationSamples,1);assert.equal(response.summary.cancellationTotalSeconds,10);
  assert.ok(response.summary.activeResolutionCases>=1);
  const delivery=auditReadProjection(scoped,auditor,{...auditFilter,from:100,to:100,operation:'initial_offer_sent'}).rows.flatMap(row=>row.deliveries);
  assert.ok(delivery.some(row=>row.status==='delivered'&&row.resultAt===110));
  const receipt=auditReadProjection(scoped,auditor,{...auditFilter,from:190,to:190,identifier:'audit-receipt'}).rows;
  assert.ok(receipt.some(row=>row.details.some(detail=>detail.field==='receipt'&&detail.value==='audit-receipt')));
  const threshold=auditReadProjection(scoped,auditor,{...auditFilter,from:170,to:170,operation:'operation:threshold'}).rows[0];
  assert.deepEqual(threshold.changes.find(change=>change.field==='individualDebtThreshold'),{field:'individualDebtThreshold',before:'0',after:'100000'});
  assert.ok(threshold.details.some(detail=>detail.field==='counterpartName'&&detail.value==='master'));
  const closed=auditReadProjection(scoped,auditor,{...auditFilter,identifier:'audit-closed'}).rows.filter(row=>row.operationId==='audit-close');
  assert.equal(closed.length,2);assert.ok(closed.every(row=>row.reason==='Original closure reason'));
  assert.equal(auditReadProjection(scoped,{...auditor,permissions:['audit']},auditFilter).summary.activeResolutionCases,null);
  return comparisons;
}
