import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { harness } from './f2-harness.mjs';
import { query } from '../dist/application/queries.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';

export const sessions = ['client:client', 'master:master', 'master2:master', 'stranger:client', 'admin', 'no-support', 'missing:client'];
export async function dialogFixture(extra = 0) {
  const h = harness({globalDebtThreshold:100000n});
  await h.published('temporary'); await h.offer('temporary'); await h.bilateral('temporary', 'master');
  await h.published('working'); await h.offer('working'); await h.offer('working','master2');
  await h.bilateral('working','master2'); await h.reserved('working');
  await h.ok('client:client',{type:'cash',jobId:'working'});
  await h.message('client:client','Synthetic active message','working');
  await h.completed('card','card'); await h.completed('cash','completed');
  await h.ok('master:master',{type:'request_repayment',id:'pending-repayment',amount:10n,confirmed:true});
  await h.ok('client:client',{type:'prepare_support_attachments',id:'contact-set'});
  await h.ok('client:client',{type:'request_support',id:'contact-request',reason:'Synthetic',photoIds:[],attachmentSetId:'contact-set'});
  await h.ok('admin',{type:'support',id:'contact-chat',userId:'client',userRole:'client',basis:'contact',basisId:'contact-request'});
  await h.ok('admin',{type:'message',chatId:'contact-chat',id:'contact-reply',original:'Synthetic reply',photoIds:[],sender:'helpy'});
  await h.ok('client:client',{type:'close_support',chatId:'contact-chat'});
  for(let i=0;i<extra;i++) await h.completed('cash',`historical-${i}`);
  return h;
}
export async function dialogQueries(db,h) {
  const repo=new D1AtomicRepository(db);
  assert.equal((await repo.transact('seed-dialogs','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
  await repo.read(); // prime existing schema detection for both paths
  const full={read:()=>repo.read()};
  const auth={...h.ports.auth,async authenticate(token){return token==='no-support'?{ok:true,value:{userId:'employee',role:'admin',permissions:['finance']}}:h.ports.auth.authenticate(token);}};
  const read=(session,repository=repo,authentication=auth)=>query(repository,authentication,h.clock,session,{type:'dialogs'},h.ports);
  return {repo,full,auth,read};
}
export function measureQueries(entries,reset) {
  return async action=>{
    reset();const start=performance.now();const value=await action();const elapsedMs=Math.round((performance.now()-start)*100)/100;
    const metric=name=>entries.every(row=>Number.isSafeInteger(row.result.meta?.[name]))?entries.reduce((sum,row)=>sum+row.result.meta[name],0):null;
    return {value,metrics:{statements:entries.length,returnedRows:entries.reduce((sum,row)=>sum+row.result.results.length,0),payloadBytes:entries.reduce((sum,row)=>sum+Buffer.byteLength(JSON.stringify(row.result.results)),0),rowsRead:metric('rows_read'),rowsWritten:metric('rows_written'),elapsedMs},sql:entries.map(row=>row.sql)};
  };
}
export async function compareDialogs(f,measure,extra,profile) {
  let comparisons=0;
  for(const session of sessions){
    const before=await measure(()=>f.read(session,f.full)),after=await measure(()=>f.read(session));
    assert.deepEqual(after.value,before.value,session);
    if(session==='admin') {assert.ok(after.value.ok);assert.ok(after.value.value.repaymentRequests.some(r=>r.id==='pending-repayment'));}
    if(session==='client:client') {assert.ok(after.value.ok);assert.ok(after.value.value.dialogs.some(d=>d.id==='contact-chat'&&d.mode==='closed'));assert.ok(!after.value.value.dialogs.some(d=>d.id==='chat:working:master2'));}
    if(session==='no-support') {assert.ok(after.value.ok);assert.deepEqual(after.value.value.dialogs,[]);}
    if(session==='missing:client'){assert.equal(after.value.ok,false);continue;}
    assert.ok(after.metrics.statements<before.metrics.statements);
    assert.ok(after.metrics.returnedRows<before.metrics.returnedRows);
    assert.ok(after.metrics.payloadBytes<before.metrics.payloadBytes);
    assert.ok(after.sql.every(sql=>/^(SELECT|WITH)\b/i.test(sql.trim())));
    if(profile==='workerd-dialogs') {assert.ok(Number.isSafeInteger(after.metrics.rowsRead));assert.ok(after.metrics.rowsRead<before.metrics.rowsRead);assert.equal(before.metrics.rowsWritten,0);assert.equal(after.metrics.rowsWritten,0);}
    console.log(JSON.stringify({profile,extra,session,before:before.metrics,after:after.metrics,remoteD1Certified:false}));comparisons++;
  }
  return comparisons;
}
