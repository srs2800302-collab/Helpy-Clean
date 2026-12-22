import assert from 'node:assert/strict';
import test from 'node:test';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1BackgroundProgress,validOutcomes} from '../dist/infrastructure/d1/d1-background-progress.js';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {pack} from '../dist/infrastructure/d1/d1-codec.js';
import {harness} from './f2-harness.mjs';
import {query} from '../dist/application/queries.js';
import {handleHttp} from '../dist/transport/http-handler.js';
import {Diagnostics,validDiagnosticEntry} from '../dist/application/diagnostics.js';
import {receiptUtcYear} from '../dist/application/repayment-instructions.js';
import {createHash} from 'node:crypto';
const id='a'.repeat(64),at=100;
for(const state of ['fresh','active','staged','source-pin','retired','malformed'])test('checkpoint '+state,async t=>{
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const r=new D1AtomicRepository(db),p=new D1BackgroundProgress(db);
  if(['active','staged','malformed'].includes(state)) db.sqlite.prepare('INSERT INTO infrastructure_settings VALUES(?,?,1)').run('transfer:admission',state==='malformed'?'invalid':pack({state,snapshotId:'a'.repeat(64),safetyDigest:'b'.repeat(64),targetId:'c'.repeat(32)}));
  if(['source-pin','retired'].includes(state))db.sqlite.prepare('INSERT INTO infrastructure_settings VALUES(?,?,1)').run('transfer:'+state,pack({}));
  const rev=()=>db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision;
  if(['fresh','active'].includes(state)){
    await r.read();const initial=rev();assert.equal(await p.advance(0,id,at,[{id,code:'applied'}]),true);assert.equal(rev(),initial,'Checkpoint must not modify domain revision');assert.deepEqual(await p.read(),{revision:1,cursor:id});
    const before=rev();assert.equal(await p.advance(0,id,at+1,[]),false);assert.equal(rev(),before,'Rejected checkpoint must not change global revision');
  }else{
    const before=rev();await assert.rejects(p.advance(0,id,at,[]));assert.deepEqual(await p.read(),{revision:0,cursor:null});assert.equal(rev(),before);
  }
});
for(const code of ['delivery_accepted','delivery_unknown'])test('checkpoint accepts '+code,()=>assert.equal(validOutcomes([{id,code}]),true));
test('notification settings: revocation during final read denies response',async()=>{
  const h=harness();let reads=0,revoked=false;
  const repository={...h.ports.repository,async read(){const state=await h.ports.repository.read();if(++reads===2)revoked=true;return state;}};
  const auth={...h.ports.auth,async authenticate(session){return revoked?{ok:false,error:{code:'Unauthorized',detail:'revoked'}}:h.ports.auth.authenticate(session);}};
  const result=await query(repository,auth,h.clock,'client:client',{type:'notification_settings'},h.ports);
  assert.equal(revoked,true);assert.equal(result.ok,false);assert.equal(result.error.code,'Unauthorized');
});
test('ordinary successful HTTP query produces no durable diagnostics',async()=>{
  const h=harness(),entries=[];
  const diagnostics=new Diagnostics({async write(entry){entries.push(entry);return {ok:true,value:undefined};},async read(){return {ok:true,value:{entries:[],nextCursor:null}};}},()=>100000,()=>crypto.randomUUID().replaceAll('-',''),async value=>createHash('sha256').update(value).digest('hex'));
  const response=await handleHttp({method:'POST',path:'/api/v1/queries',headers:{authorization:'Bearer client:client','content-type':'application/json'},body:new TextEncoder().encode(JSON.stringify({query:{type:'session'}}))},{ports:h.ports,core:h.core,photos:{},diagnostics});
  assert.equal(response.status,200);await diagnostics.settled();assert.equal(entries.length,0);
  diagnostics.start('http','query').finish('denied','Forbidden');await diagnostics.settled();assert.equal(entries.length,1);assert.equal(entries[0].code,'Forbidden');assert.equal(validDiagnosticEntry(entries[0]),true);
});

test('checkpoint fences export started after metadata read',async t=>{
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const batch=db.batch.bind(db);let injected=false;
  db.batch=async statements=>{
    const result=await batch(statements);
    if(!injected&&statements[0].sql.includes('AS transfer_admission')){
      injected=true;db.sqlite.prepare('INSERT INTO infrastructure_settings VALUES(?,?,1)').run('transfer:source-pin',pack({}));
    }
    return result;
  };
  const progress=new D1BackgroundProgress(db);
  assert.equal(await progress.advance(0,id,at,[]),false);
  assert.deepEqual(await progress.read(),{revision:0,cursor:null});
});
test('concurrent checkpoints have one winner and preserve the domain revision',async t=>{
  const db=new LocalDatabase(':memory:',{f5:true});t.after(()=>db.close());
  const progress=new D1BackgroundProgress(db);
  const result=await Promise.all([progress.advance(0,id,at,[]),progress.advance(0,'b'.repeat(64),at,[])]);
  assert.equal(result.filter(Boolean).length,1);assert.equal((await progress.read()).revision,1);
  assert.equal(db.sqlite.prepare("SELECT revision FROM repository_meta WHERE id='core'").get().revision,0);
});
test('receipt year agrees with UTC Gregorian boundaries',()=>{
  for(const year of [1970,1999,2000,2026,2027,2099,2100,2400,9999])for(const month of [0,1,2,11]){
    const boundary=Date.UTC(year,month,1)/1000;
    for(const delta of [-1,0,1])assert.equal(receiptUtcYear(boundary+delta),new Date((boundary+delta)*1000).getUTCFullYear());
  }
});
test('repayment reference: revocation during final read denies response',async()=>{
  const h=harness({repaymentRoutes:['cash','bank_transfer']});await h.completed();
  await h.ok('master:master',{type:'request_repayment',id:'reference',amount:20n,confirmed:true});
  await h.ok('admin',{type:'support',id:'reference-support',userId:'master',userRole:'master',basis:'repayment',basisId:'reference'});
  await h.ok('admin',{type:'agree_repayment',requestId:'reference',amount:20n,method:'bank_transfer',agreementId:'reference-agreement'});
  let reads=0,revoked=false;
  const repository={...h.ports.repository,async read(){const state=await h.ports.repository.read();if(++reads===2)revoked=true;return state;}};
  const auth={...h.ports.auth,async authenticate(session){return revoked?{ok:false,error:{code:'Unauthorized',detail:'revoked'}}:h.ports.auth.authenticate(session);}};
  h.ports.payments.verifyRepayment=async()=>({ok:true,value:{requestId:'reference',masterId:'master',agreementId:'reference-agreement',amount:20n,currency:'THB',method:'bank_transfer',channel:'trusted',reference:'trusted-reference'}});
  const result=await query(repository,auth,h.clock,'admin',{type:'repayment_reference',requestId:'reference',proof:'trusted'},h.ports);
  assert.equal(revoked,true);assert.equal(result.ok,false);assert.equal(result.error.code,'Unauthorized');
});
