import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {harness} from './f2-harness.mjs';
import {DomainCore} from '../dist/application/domain-core.js';
import {BackgroundRunner} from '../dist/application/background-runner.js';
import {historicalReceiptBatch,HISTORICAL_RECEIPT_BATCH_SIZE,prepareHistoricalReceiptNumbers,receiptNumbers} from '../dist/application/repayment-instructions.js';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1BackgroundProgress} from '../dist/infrastructure/d1/d1-background-progress.js';
const identify=async value=>createHash('sha256').update(value).digest('hex');
const authFor=h=>({...h.ports.auth,async authenticate(token){return token==='root'?{ok:true,value:{userId:'root',role:'admin',permissions:['finance','support'],administrativeLevel:'superadmin'}}:h.ports.auth.authenticate(token);}});
const cash=revision=>({method:'cash',revision,instruction:'TEST CASH '+revision});
const configure=(configuration,expectedRevision)=>({type:'configure_repayment_method',configuration,expectedRevision});
test('D06 ABA rejection reserves trusted initial and historical revisions, preserves replay and rejects concurrent stale writes',async()=>{
  const h=harness(),ports={...h.ports,auth:authFor(h),repaymentMethods:[cash('A')]},core=new DomainCore(ports);
  const execute=(id,command)=>core.execute('root',id,command);
  const b=configure(cash('B'),'A');assert.equal((await execute('write-b',b)).ok,true);
  const before=await h.repository.read();assert.equal((await execute('reuse-initial',configure(cash('A'),'B'))).error.code,'Conflict');assert.deepEqual(await h.repository.read(),before);
  const [c,d]=await Promise.all([execute('write-c',configure(cash('C'),'B')),execute('write-d',configure(cash('D'),'B'))]);
  assert.equal(Number(c.ok)+Number(d.ok),1);const current=c.ok?'C':'D';assert.equal((c.ok?d:c).error.code,'Conflict');
  const stable=await h.repository.read();assert.equal((await execute('reuse-b',configure(cash('B'),current))).error.code,'Conflict');assert.equal((await execute('stale-a',configure(cash('E'),'A'))).error.code,'Conflict');
  assert.equal((await execute('write-b',b)).ok,true);assert.deepEqual(await h.repository.read(),stable);
});
test('D06 initial revisions recorded in agreement proofs survive removal of runtime initial configuration',async()=>{
  const h=harness();await h.completed();await h.ok('master:master',{type:'request_repayment',id:'legacy',amount:1n,confirmed:true});await h.ok('admin',{type:'support',id:'chat-legacy',userId:'master',userRole:'master',basis:'repayment',basisId:'legacy'});await h.ok('admin',{type:'agree_repayment',requestId:'legacy',amount:1n,method:'cash',agreementId:'a-legacy'});
  const base=h.ports.repaymentMethods.find(method=>method.method==='cash'),core=new DomainCore({...h.ports,auth:authFor(h),repaymentMethods:[]});
  assert.equal((await core.execute('root','new-cash',configure(cash('B'),base.revision))).ok,true);
  const before=await h.repository.read();assert.equal((await core.execute('root','old-initial',configure(cash(base.revision),'B'))).error.code,'Conflict');assert.deepEqual(await h.repository.read(),before);
});
async function receive(h,id){
  await h.ok('master:master',{type:'request_repayment',id,amount:1n,confirmed:true});await h.ok('admin',{type:'support',id:'chat-'+id,userId:'master',userRole:'master',basis:'repayment',basisId:id});await h.ok('admin',{type:'agree_repayment',requestId:id,amount:1n,method:'cash',agreementId:'a-'+id});await h.ok('admin',{type:'receive_repayment',requestId:id,masterId:'master',amount:1n,receiptId:'receipt-'+id,agreementId:'a-'+id,actuallyReceived:true,evidence:''});
}
function stripNumbers(state){const numbers=state.events.filter(event=>event.type==='operation:receipt_number');state.events=state.events.filter(event=>event.type!=='operation:receipt_number');for(const event of numbers){delete state.retention['audit:'+event.id];delete state.retentionOrigins['audit:'+event.id];}}
test('D06 bounded historical numbering resumes after SQLite reopen and concurrent runners without changing financial facts',async t=>{
  const h=harness();h.clock.value=Date.UTC(2026,11,31,23,59,59)/1000;await h.completed();
  for(let i=0;i<HISTORICAL_RECEIPT_BATCH_SIZE+2;i++){if(i===HISTORICAL_RECEIPT_BATCH_SIZE+1)h.clock.value++;await receive(h,String(i).padStart(3,'0'));}
  stripNumbers(h.repository.state);const original=structuredClone(h.repository.state),first=historicalReceiptBatch(original);assert.equal(first.length,HISTORICAL_RECEIPT_BATCH_SIZE);
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-r52-receipts-')),file=path.join(directory,'state.sqlite');let db=new LocalDatabase(file,{f5:true});
  t.after(async()=>{if(db.sqlite.isOpen)db.close();await rm(directory,{recursive:true,force:true});});
  let repository=new D1AtomicRepository(db);assert.equal((await repository.transact('seed','fixture','seed','return',state=>{Object.assign(state,original);return {ok:true,value:null};})).ok,true);
  const runner=()=>new BackgroundRunner(repository,h.clock,new D1BackgroundProgress(db),identify,async()=>{throw new Error('Unrelated execution');},1,{channels:()=>[],async dispatch(){throw new Error('Unrelated notification');}});
  const results=await Promise.all([runner().tick(),runner().tick()]);assert.ok(results.some(result=>result.status==='completed'));
  const partial=await repository.read();assert.equal(receiptNumbers(partial).size,HISTORICAL_RECEIPT_BATCH_SIZE);assert.deepEqual([...receiptNumbers(partial).keys()],first);
  db.close();db=new LocalDatabase(file,{openExisting:true,f5:true});repository=new D1AtomicRepository(db);
  // New receive still has its own identity and never backfills unrelated receipts.
  const core=new DomainCore({...h.ports,repository});const execute=async(command,session='admin')=>{const result=await core.execute(session,'new-'+command.type,command);assert.equal(result.ok,true,JSON.stringify(result,(_,v)=>typeof v==='bigint'?String(v):v));};
  await execute({type:'request_repayment',id:'new',amount:1n,confirmed:true},'master:master');await execute({type:'support',id:'chat-new',userId:'master',userRole:'master',basis:'repayment',basisId:'new'});await execute({type:'agree_repayment',requestId:'new',amount:1n,method:'cash',agreementId:'a-new'});await execute({type:'receive_repayment',requestId:'new',masterId:'master',amount:1n,receiptId:'receipt-new',agreementId:'a-new',actuallyReceived:true,evidence:''});
  const withNew=await repository.read();assert.equal(receiptNumbers(withNew).size,HISTORICAL_RECEIPT_BATCH_SIZE+1);assert.equal(receiptNumbers(withNew).get('receipt-new'),'HP-27-00000001');
  assert.equal((await runner().tick()).status,'completed');const final=await repository.read(),numbers=receiptNumbers(final);assert.equal(numbers.size,HISTORICAL_RECEIPT_BATCH_SIZE+3);assert.equal(new Set(numbers.values()).size,numbers.size);assert.equal(numbers.get('receipt-new'),'HP-27-00000001');
  for(const [id,value] of receiptNumbers(partial))assert.equal(numbers.get(id),value);assert.deepEqual(final.ledger,withNew.ledger);assert.deepEqual(final.receipts,withNew.receipts);assert.deepEqual(final.events.slice(0,withNew.events.length),withNew.events);
  await runner().tick();assert.deepEqual(await repository.read(),final);assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
test('D06 oversized and exhausted historical batches reject atomically; failed commit can retry the identical batch',async()=>{
  const h=harness();h.clock.value=Date.UTC(2026,0,1)/1000;await h.completed();await receive(h,'a');await receive(h,'b');
  const events=h.repository.state.events.filter(event=>event.type==='operation:receipt_number');const last=events[1];h.repository.state.events=h.repository.state.events.filter(event=>event!==last);delete h.repository.state.retention['audit:'+last.id];delete h.repository.state.retentionOrigins['audit:'+last.id];
  const first=events[0];first.facts.publicNumber='HP-26-99999999';const before=await h.repository.read();
  const tooMany=Array.from({length:HISTORICAL_RECEIPT_BATCH_SIZE+1},(_,i)=>'id-'+i);
  assert.equal((await prepareHistoricalReceiptNumbers(h.repository,h.clock,'oversize',tooMany)).error.code,'InvalidConfiguration');assert.deepEqual(await h.repository.read(),before);
  assert.equal((await prepareHistoricalReceiptNumbers(h.repository,h.clock,'exhausted',['receipt-b'])).error.code,'InvalidConfiguration');assert.deepEqual(await h.repository.read(),before);
  first.facts.publicNumber='HP-26-00000001';const retryBefore=await h.repository.read();h.repository.failNextCommit=true;
  const batch=['receipt-b'];assert.equal((await prepareHistoricalReceiptNumbers(h.repository,h.clock,'retry',batch)).ok,false);assert.deepEqual(await h.repository.read(),retryBefore);
  assert.equal((await prepareHistoricalReceiptNumbers(h.repository,h.clock,'retry',batch)).ok,true);const stable=await h.repository.read();assert.equal(receiptNumbers(stable).get('receipt-b'),'HP-26-00000002');
  assert.equal((await prepareHistoricalReceiptNumbers(h.repository,h.clock,'retry',batch)).ok,true);assert.deepEqual(await h.repository.read(),stable);
  assert.equal((await prepareHistoricalReceiptNumbers(h.repository,h.clock,'retry',['receipt-a'])).error.code,'Conflict');assert.deepEqual(await h.repository.read(),stable);
});

test('D06 the replaced initial revision remains reserved even before the first agreement and after runtime configuration removal',async()=>{
  const h=harness(),ports={...h.ports,auth:authFor(h),repaymentMethods:[cash('A')]},core=new DomainCore(ports);
  assert.equal((await core.execute('root','write-b',configure(cash('B'),'A'))).ok,true);
  const reopened=new DomainCore({...ports,repaymentMethods:[]});const before=await h.repository.read();
  assert.equal((await reopened.execute('root','reuse-initial',configure(cash('A'),'B'))).error.code,'Conflict');assert.deepEqual(await h.repository.read(),before);
  assert.equal((await reopened.execute('root','write-b',configure(cash('B'),'A'))).ok,true);assert.deepEqual(await h.repository.read(),before);
});
test('D06 an exhausted historical batch does not prevent independent work in the existing runner',async()=>{
  const h=harness();h.clock.value=Date.UTC(2026,0,1)/1000;await h.completed();await receive(h,'a');await receive(h,'b');
  const events=h.repository.state.events.filter(event=>event.type==='operation:receipt_number'),last=events[1];h.repository.state.events=h.repository.state.events.filter(event=>event!==last);delete h.repository.state.retention['audit:'+last.id];delete h.repository.state.retentionOrigins['audit:'+last.id];events[0].facts.publicNumber='HP-26-99999999';
  let other=0;const work={async discover(){return [{id:'f'.repeat(64),async run(){other++;return {ok:true,value:'applied'};}}];}};
  const runner=new BackgroundRunner(h.repository,h.clock,{async read(){return {revision:0,cursor:null};},async advance(){return true;}},identify,async()=>{throw new Error('Unrelated execution');},2,{channels:()=>[],async dispatch(){throw new Error('Unrelated notification');}},undefined,work);
  const result=await runner.tick();assert.equal(result.status,'completed');assert.equal(other,1);assert.deepEqual(new Set(result.outcomes.map(outcome=>outcome.code)),new Set(['InvalidConfiguration','applied']));assert.equal(receiptNumbers(h.repository.state).size,1);
});
