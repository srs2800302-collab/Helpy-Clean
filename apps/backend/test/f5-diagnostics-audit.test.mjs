import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {harness} from './f2-harness.mjs';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1Diagnostics} from '../dist/infrastructure/d1/d1-diagnostics.js';
import {Diagnostics,validDiagnosticEntry} from '../dist/application/diagnostics.js';
import {diagnosticPorts} from '../dist/infrastructure/diagnostic-ports.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {handleHttp} from '../dist/transport/http-handler.js';
import {query} from '../dist/application/queries.js';
import {isApiQueryValue} from '@helpy/contracts';
import {diagnosticContext} from '../dist/infrastructure/diagnostic-context.js';

const ok=value=>({ok:true,value}),hash=async value=>createHash('sha256').update(value).digest('hex'),id=()=>randomUUID().replaceAll('-',''),all={from:0,to:4102444800,category:null,outcome:null,identifier:null,cursor:null,limit:50};
async function setup(t,{noncash=false,capacity=16}={}){
  const h=harness();await h.published();await h.offer();await h.message('client:client','SYNTHETIC PRIVATE ORIGINAL');await h.assigned(noncash?'card':'cash');
  const db=new LocalDatabase(':memory:',{f5:true}),sink=new D1Diagnostics(db,capacity),diagnostics=new Diagnostics(sink,()=>100000,id,hash,16,diagnosticContext()),repository=new D1AtomicRepository(db,32,diagnostics);
  assert.equal((await repository.transact('seed-diag','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok,true);
  const control={revoked:false},auth={...h.ports.auth,async authenticate(token){if(token==='auditor'||token==='audit-only')return control.revoked?{ok:false,error:{code:'Unauthorized',detail:'Unauthorized'}}:ok({userId:token,role:'admin',permissions:token==='auditor'?['audit','finance','resolution','support','accounts']:['audit']});return h.ports.auth.authenticate(token);}};
  const ports=diagnosticPorts({...h.ports,repository,auth},diagnostics),core=new DomainCore(ports),app={ports,core,diagnostics,photos:{}};
  t.after(async()=>{await diagnostics.settled();db.close();});
  return {h,db,sink,diagnostics,repository,ports,core,app,control};
}
const request=(path,body,token='auditor',headers={})=>({method:'POST',path,headers:{authorization:`Bearer ${token}`,'content-type':'application/json',...headers},body:new TextEncoder().encode(JSON.stringify(body))});

test('F5 AUD-04 an authenticated duplicate provider outcome is measured separately without a duplicate payout or private proof in diagnostics',async t=>{
  const f=await setup(t,{noncash:true,capacity:256});
  for(const [actor,id,command]of [['client:client','diag-accept',{type:'accept_work',jobId:'job',accepted:true,explanation:''}],['master:master','diag-complete',{type:'complete',jobId:'job'}],['admin','diag-start-payout',{type:'start_payout',jobId:'job',attemptId:'diagnostic-payout'}]])assert.equal((await f.core.execute(actor,id,command)).ok,true);
  const attempt=(await f.repository.read()).payouts.job.attempts[0];f.ports.payments.verifyOutcome=async()=>ok({operationId:attempt.id,binding:attempt.binding,amount:attempt.amount,currency:attempt.currency,status:'success'});
  await f.diagnostics.settled();for(const id of ['diag-result','diag-result-repeat']){assert.equal((await f.core.execute('admin',id,{type:'payout_outcome',jobId:'job',proof:'PRIVATE TEST PROOF MUST NOT LOG'})).ok,true);await f.diagnostics.settled();}
  const page=await f.sink.read({...all,category:'payment'});assert.equal(page.ok,true);
  const duplicates=page.value.entries.filter(value=>value.entry.category==='payment'&&value.entry.outcome==='duplicate');assert.equal(duplicates.length,1);
  assert.equal(duplicates[0].entry.attemptRef,await hash(attempt.id));assert.ok(!JSON.stringify(page).includes('PRIVATE TEST PROOF MUST NOT LOG'));
  const state=await f.repository.read();assert.equal(state.payouts.job.attempts.length,1);assert.equal(state.events.filter(value=>value.type==='payment_status'&&value.subjectId===attempt.id&&value.facts.kind==='payout'&&value.facts.status==='success').length,1);
});

test('F5 AUD-03 concurrent HTTP scopes propagate one correlation into awaited provider work without crossing requests',async t=>{
  const f=await setup(t);await f.diagnostics.settled();let arrived=0,release;const gate=new Promise(resolve=>{release=resolve;});
  const app={...f.app,core:{async execute(){return f.diagnostics.result('translation','translate',async()=>{if(++arrived===2)release();await gate;return ok({outcome:{kind:'locale'}});});}}};
  const ids=['1'.repeat(32),'2'.repeat(32)];
  const responses=await Promise.all(ids.map((correlation,index)=>handleHttp(request('/api/v1/commands',{operationId:`correlated-${index}`,command:{type:'locale',locale:'en'}},'client:client',{'x-helpy-diagnostic-id':correlation}),app)));
  await f.diagnostics.settled();const page=await f.sink.read(all);assert.equal(page.ok,true);
  for(const [index,correlation]of ids.entries()){
    assert.equal(responses[index].headers['x-helpy-diagnostic-id'],correlation);
    const entries=page.value.entries.filter(value=>value.entry.correlationId===correlation).map(value=>value.entry);
    assert.equal(entries.filter(value=>value.category==='http').length,1);assert.equal(entries.filter(value=>value.category==='translation').length,1);
  }
  assert.equal(f.diagnostics.start('translation','translate').id===ids[0],false);
});

test('F5 AUD-03/05 HTTP correlation and port/database measurements retain only an allowlist, not original text, credentials, exception stacks or provider bodies',async t=>{
  const f=await setup(t),secret='SYNTHETIC TOKEN PRIVATE',privateText='SYNTHETIC PRIVATE ORIGINAL';
  const response=await handleHttp(request('/api/v1/commands',{operationId:'opaque-locale-operation',command:{type:'locale',locale:'ru'}},'client:client',{'x-helpy-diagnostic-id':secret}),f.app);
  assert.equal(response.status,200);assert.match(response.headers['x-helpy-diagnostic-id'],/^[a-f0-9]{32}$/);
  const broken={...f.app,core:{async execute(){throw Object.assign(new Error(secret),{response:{original:privateText,authorization:secret}});}}};
  const failed=await handleHttp(request('/api/v1/commands',{operationId:'opaque-error-operation',command:{type:'locale',locale:'en'}}),broken);assert.equal(failed.status,500);assert.deepEqual(failed.body,{ok:false,error:{code:'InfrastructureUnavailable'}});
  await assert.rejects(f.diagnostics.result('translation','translate',async()=>{throw new Error(privateText);}));await f.diagnostics.settled();
  const saved=await f.sink.read(all);assert.equal(saved.ok,true);assert.ok(saved.value.entries.some(({entry})=>entry.category==='http'&&entry.operationRef===createHash('sha256').update('opaque-locale-operation').digest('hex')));
  for(const marker of [secret,privateText,'authorization','stack','response'])assert.ok(!JSON.stringify(saved.value).includes(marker));
  assert.ok(saved.value.entries.every(({entry})=>validDiagnosticEntry(entry)));
  const sample=saved.value.entries[0].entry;assert.equal((await f.sink.write({...sample,error:{original:privateText}})).ok,false);
  assert.equal(validDiagnosticEntry(Object.defineProperty({...sample},'code',{get(){throw new Error(secret);}})),false);
});

test('F5 AUD-04/07 diagnostic failure/hanging sink is bounded and cannot repeat or falsify an independent business result',async()=>{
  let release,calls=0;const gate=new Promise(resolve=>{release=resolve;}),sink={async write(){await gate;return ok(undefined);},async read(){return ok({entries:[],nextCursor:null});}},diagnostics=new Diagnostics(sink,()=>100000,id,hash,2);
  for(let i=0;i<8;i++){const result=await diagnostics.result('payment','dispatch',async()=>{calls++;return ok({private:'NOT LOGGED'});},{operation:`operation-${i}`});assert.equal(result.ok,true);}
  assert.equal(calls,8);assert.equal(diagnostics.status().pending,2);assert.equal(diagnostics.status().dropped,6);release();await diagnostics.settled();assert.equal(diagnostics.status().pending,0);
  const unavailable=new Diagnostics({async write(){throw new Error('PRIVATE SINK FAILURE');},read:sink.read},()=>100000,id,hash);
  assert.equal((await unavailable.result('notification','dispatch',async()=>ok('delivered'))).value,'delivered');await unavailable.settled();assert.equal(unavailable.status().dropped,1);
});

test('F5 AUD-06/07 bounded durable diagnostic rotation and typed paging retain business audit and isolate unknown/corrupt technical samples',async t=>{
  const f=await setup(t);await f.diagnostics.settled();const before=(await f.repository.read()).events;await f.diagnostics.settled();
  const sample={correlationId:'a'.repeat(32),at:100,category:'media',operation:'erase',outcome:'unknown',code:'RepositoryOutcomeUnknown',durationMs:7,operationRef:'b'.repeat(64),eventRef:null,attemptRef:null};
  await Promise.all(Array.from({length:8},(_,index)=>(index%2?f.sink:new D1Diagnostics(f.db,16)).write({...sample,at:100+index})));
  for(let index=0;index<32;index++)assert.equal((await f.sink.write({...sample,at:200+index})).ok,true);
  const seen=new Set();let cursor=null;do{const page=await f.sink.read({...all,cursor,limit:5});assert.equal(page.ok,true);for(const row of page.value.entries){assert.ok(!seen.has(row.sequence));seen.add(row.sequence);}cursor=page.value.nextCursor;}while(cursor);
  assert.equal(seen.size,16);assert.equal(f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM infrastructure_settings WHERE setting_key LIKE 'diagnostics:slot:%'").get().n,16);assert.deepEqual((await f.repository.read()).events,before);await f.diagnostics.settled();
  assert.equal((await f.sink.read({...all,identifier:'PRIVATE INVALID FILTER'})).error.code,'InvalidConfiguration');
  f.db.sqlite.prepare("UPDATE infrastructure_settings SET value_payload='invalid' WHERE setting_key LIKE 'diagnostics:slot:%'").run();assert.equal((await f.sink.read(all)).error.code,'RepositoryUnavailable');
});

test('F5 AUD-01/02/05/06 real protected audit shows exact before/after Policy facts, not private proofs, and later backdated publication cannot rewrite historical values',async t=>{
  const f=await setup(t);f.h.clock.value=110;
  assert.equal((await f.core.execute('admin','audit-policy',{type:'publish_policy',expectedVersion:f.h.config.version,policy:{...f.h.config,version:'audit-policy',effectiveAt:110,financialRetention:{value:2,unit:'years'}}})).ok,true);
  f.h.clock.value=120;assert.equal((await f.core.execute('admin','backdated-policy',{type:'publish_policy',expectedVersion:'audit-policy',policy:{...f.h.config,version:'backdated-policy',effectiveAt:50,financialRetention:{value:9,unit:'years'}}})).ok,true);
  const audit={type:'admin_audit',from:0,to:1000,operation:'operation:publish_policy',status:null,identifier:'audit-policy',cursor:null,limit:5};
  const response=await handleHttp(request('/api/v1/queries',{query:audit}),f.app);assert.equal(response.status,200);assert.equal(isApiQueryValue(response.body.value),true);
  assert.deepEqual(response.body.value.rows[0].changes.find(change=>change.field==='financialRetention'),{field:'financialRetention',before:'1 years',after:'2 years'});
  const denied=await handleHttp(request('/api/v1/queries',{query:audit},'admin'),f.app);assert.equal(denied.status,403);
  const limited=await query(f.repository,f.ports.auth,f.h.clock,'audit-only',{...audit,operation:null,identifier:null,limit:50});assert.equal(limited.ok,true);assert.ok(limited.value.rows.every(row=>!row.type.includes('payment')&&!row.type.includes('message')));
  for(const marker of ['SYNTHETIC PRIVATE ORIGINAL','PRIVATE EXACT ADDRESS','proof','signature','verifier'])assert.ok(!JSON.stringify(response.body).includes(marker));
  await f.diagnostics.settled();
  const technical=await handleHttp(request('/api/v1/queries',{query:{type:'admin_diagnostics',...all}}),f.app);assert.equal(technical.status,200);assert.equal(isApiQueryValue(technical.body.value),true);assert.equal(technical.body.value.readiness.database,'ready');assert.equal(technical.body.value.readiness.paymentAdapter,'unavailable');
});

test('F5 AUD-06 revocation during diagnostic read fences the late response',async t=>{
  const f=await setup(t);await f.diagnostics.settled();const read=f.sink.read.bind(f.sink);let begin,finish;const begun=new Promise(resolve=>{begin=resolve;});
  f.sink.read=async filter=>{const result=await read(filter);begin();await new Promise(resolve=>{finish=resolve;});return result;};
  const pending=handleHttp(request('/api/v1/queries',{query:{type:'admin_diagnostics',...all}}),f.app);await begun;f.control.revoked=true;finish();const response=await pending;assert.equal(response.status,401);assert.deepEqual(response.body,{ok:false,error:{code:'Unauthorized'}});
});
