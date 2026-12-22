import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readAuditState } from '../dist/infrastructure/d1/d1-audit-reader.js';
import { auditProjection, auditReadProjection } from '../dist/application/audit-projection.js';
import { checked } from '../dist/domain/core.js';
import { auditFixture, auditFilter, auditor, verifyAuditRead } from './p01-audit-read-fixture.mjs';

async function setup(t,extra){
  const h=await auditFixture(extra),raw=new LocalDatabase(':memory:',{f5:true});t.after(()=>raw.close());
  for(const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])raw.sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  const entries=[];
  const db={prepare:sql=>raw.prepare(sql),async batch(statements){const result=await raw.batch(statements);entries.push(...result.map((row,i)=>({sql:statements[i].sql,results:row.results})));return result;}};
  const repository=new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed-audit','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  await repository.read(); // warm schema discovery equally
  return {raw,db,repository,entries};
}
function metrics(entries,ms){return {statements:entries.length,returnedRows:entries.reduce((sum,row)=>sum+row.results.length,0),payloadBytes:entries.reduce((sum,row)=>sum+Buffer.byteLength(JSON.stringify(row.results)),0),elapsedMs:Math.round(ms*100)/100,rowsRead:null,rowsWritten:null};}
for(const extra of [0,10])test(`P01 A1 audit equivalent read, extra completed jobs and closed contact chats=${extra}`,async t=>{
  const {db,repository,entries,raw}=await setup(t,extra);
  const revision=await repository.admittedRevision();
  const compare=await verifyAuditRead(repository,db);
  const filter={...auditFilter,to:200,limit:20};
  const measure=async action=>{entries.length=0;const start=performance.now();const value=await action();const result=metrics(entries,performance.now()-start);assert.ok(entries.every(row=>/^SELECT\b/.test(row.sql)));return {value,metrics:result};};
  const before=await measure(async()=>auditProjection(await repository.read(),auditor,filter));
  const after=await measure(async()=>auditReadProjection(await readAuditState(db),auditor,filter));
  assert.deepEqual(after.value,before.value);assert.equal(after.metrics.statements,8);assert.ok(after.metrics.returnedRows<before.metrics.returnedRows);assert.ok(after.metrics.payloadBytes<before.metrics.payloadBytes);
  assert.equal(await repository.admittedRevision(),revision);
  assert.deepEqual(raw.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  console.log(JSON.stringify({profile:'sqlite-audit',extra,comparisons:compare,before:before.metrics,after:after.metrics,readOnlyStatements:true,remoteD1Certified:false}));
});
test('P01 A1 audit authorization, invalid configuration, repository admission and missing global sequence fail closed',async t=>{
  const {db,raw}=await setup(t,0);
  const state=await readAuditState(db);
  for(const actor of [{...auditor,permissions:[]},{...auditor,role:'client'}])assert.equal(checked(()=>auditReadProjection(state,actor,auditFilter)).error.code,'Unauthorized');
  assert.equal(checked(()=>auditReadProjection(state,auditor,{...auditFilter,limit:51})).error.code,'InvalidConfiguration');
  raw.fail=true;await assert.rejects(readAuditState(db),{code:'RepositoryUnavailable'});raw.fail=false;
  // Inject a corrupt adapter response without disabling immutable-event triggers.
  const corrupt={prepare:sql=>raw.prepare(sql),async batch(statements){
    const result=await raw.batch(statements);
    for(const [index,statement] of statements.entries())if(statement.sql==='SELECT * FROM domain_events'){
      const rows=result[index].results,last=rows.reduce((a,b)=>a.event_sequence>b.event_sequence?a:b);
      last.event_sequence++;
    }
    return result;
  }};
  await assert.rejects(readAuditState(corrupt),{code:'RepositoryUnavailable'});
  await assert.rejects(new D1AtomicRepository(corrupt).read(),{code:'RepositoryUnavailable'});
  const missingReceipt={prepare:sql=>raw.prepare(sql),async batch(statements){
    const result=await raw.batch(statements);
    for(const [index,statement] of statements.entries())if(statement.sql.startsWith('SELECT * FROM debt_repayments'))result[index].results=result[index].results.filter(row=>row.receipt_id!=='audit-receipt');
    return result;
  }};
  await assert.rejects(readAuditState(missingReceipt),{code:'RepositoryUnavailable'});
  await assert.rejects(new D1AtomicRepository(missingReceipt).read(),{code:'RepositoryUnavailable'});
  const meta=raw.sqlite.prepare("SELECT codec_version FROM repository_meta WHERE id='core'").get();
  raw.sqlite.prepare("UPDATE repository_meta SET codec_version=? WHERE id='core'").run(meta.codec_version+1);
  await assert.rejects(readAuditState(db),{code:'RepositoryUnavailable'});
});
