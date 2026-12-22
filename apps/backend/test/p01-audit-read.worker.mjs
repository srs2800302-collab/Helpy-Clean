import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readAuditState } from '../dist/infrastructure/d1/d1-audit-reader.js';
import { auditProjection, auditReadProjection } from '../dist/application/audit-projection.js';
import { auditFixture, auditFilter, auditActors, verifyAuditRead } from './p01-audit-read-fixture.mjs';

// Real local workerd counters, not an estimate from returned rows. The scoped
// reader deliberately retains the global audit evidence and operation selector.
async function profile(extra){
  const platform=await getPlatformProxy({configPath:new URL('../wrangler.jsonc',import.meta.url).pathname,persist:false,remoteBindings:false,envFiles:[]});
  try{
    const raw=platform.env.DB,migrations=new URL('../migrations/',import.meta.url);
    for(const name of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort()){
      const result=await raw.batch(unstable_splitSqlQuery(await readFile(new URL(name,migrations),'utf8')).map(sql=>raw.prepare(sql)));
      assert.ok(result.every(row=>row.success));
    }
    const h=await auditFixture(extra),entries=[];
    const db={prepare:sql=>raw.prepare(sql),async batch(statements){const result=await raw.batch(statements);entries.push(...result);return result;}};
    const repository=new D1AtomicRepository(db);
    assert.equal((await repository.transact('seed-audit-profile','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
    await repository.read();
    const revision=await repository.admittedRevision();
    const compare=await verifyAuditRead(repository,db);
    const measure=async action=>{
      entries.length=0;const start=performance.now(),value=await action(),elapsedMs=Math.round((performance.now()-start)*100)/100;
      const metric=name=>entries.every(row=>Number.isSafeInteger(row.meta?.[name]))?entries.reduce((sum,row)=>sum+row.meta[name],0):null;
      return {value,metrics:{statements:entries.length,returnedRows:entries.reduce((sum,row)=>sum+row.results.length,0),payloadBytes:entries.reduce((sum,row)=>sum+Buffer.byteLength(JSON.stringify(row.results)),0),rowsRead:metric('rows_read'),rowsWritten:metric('rows_written'),elapsedMs}};
    };
    const profiles=[];
    for(const [index,actor] of auditActors.entries()){
      const filter={...auditFilter,to:200,limit:20};
      const before=await measure(async()=>auditProjection(await repository.read(),actor,filter));
      const after=await measure(async()=>auditReadProjection(await readAuditState(db),actor,filter));
      assert.deepEqual(after.value,before.value);
      console.log(JSON.stringify({profile:'workerd-audit',extra,actor:index,permissions:actor.permissions,comparisons:compare,before:before.metrics,after:after.metrics,remoteD1Certified:false}));
      assert.notEqual(before.metrics.rowsRead,null);assert.notEqual(after.metrics.rowsRead,null);
      assert.equal(before.metrics.rowsWritten,0);assert.equal(after.metrics.rowsWritten,0);
      assert.equal(after.metrics.statements,8);assert.ok(after.metrics.returnedRows<before.metrics.returnedRows);assert.ok(after.metrics.payloadBytes<before.metrics.payloadBytes);
      assert.ok(after.metrics.rowsRead<before.metrics.rowsRead,'scoped audit must reduce actual workerd reads');
      profiles.push(after.metrics);
    }
    assert.equal(await repository.admittedRevision(),revision);
    return profiles;
  }finally{await platform.dispose();}
}
test('P01 A1 audit: measured local workerd cost and equivalent global proof, small and grown history',async()=>{
  const small=await profile(0),grown=await profile(10);
  for(const [index,before] of small.entries())console.log(JSON.stringify({profile:'workerd-audit-growth',actor:index,rowsRead0:before.rowsRead,rowsRead10:grown[index].rowsRead,boundedRowsRead:before.rowsRead===grown[index].rowsRead,remoteD1Certified:false}));
});
