import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { readStateFixture } from './p01-r6-read-state-fixture.mjs';

// Compare the actual integrated API with its canonical full-read reference
// on the same local D1 database and session.
for (const [history, options] of [['small',{}], ['own',{ownJobs:3}], ['unrelated',{unrelatedJobs:3,unrelatedSupport:3}]]) {
  test(`R6 read_state local workerd: ${history}`, async t => {
    const {h,support}=await readStateFixture(options);
    const platform=await getPlatformProxy({configPath:new URL('../wrangler.jsonc',import.meta.url).pathname,persist:false,remoteBindings:false,envFiles:[]});
    t.after(()=>platform.dispose());
    const raw=platform.env.DB, migrations=new URL('../migrations/',import.meta.url);
    const files=(await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort();
    assert.equal(files.length,9);
    const final=files.find(name=>name.startsWith('0009_'));assert.ok(final);
    const apply=async name=>{
      const sql=unstable_splitSqlQuery(await readFile(new URL(name,migrations),'utf8'));
      assert.ok((await raw.batch(sql.map(text=>raw.prepare(text)))).every(row=>row.success),name);
    };
    for (const name of files.filter(name=>name!==final)) await apply(name);
    const entries=[];
    const db={
      prepare(sql){const stmt=raw.prepare(sql);return {sql,stmt,bind(...args){return {sql,stmt:stmt.bind(...args)};}};},
      async batch(statements){const result=await raw.batch(statements.map(s=>s.stmt));entries.push(...result.map((row,index)=>({sql:statements[index].sql,result:row})));return result;},
    };
    const repo=new D1AtomicRepository(db);
    assert.equal((await repo.transact('seed-r6-profile','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
    await apply(final);
    await repo.read(); // prime the already-existing schema discovery for the full reader
    const revision=await repo.admittedRevision();
    const measure=async action=>{
      entries.length=0;const start=performance.now(),value=await action();const elapsedMs=Math.round((performance.now()-start)*100)/100;
      const metric=name=>{assert.ok(entries.every(row=>Number.isSafeInteger(row.result.meta?.[name])),`missing ${name}`);return entries.reduce((sum,row)=>sum+row.result.meta[name],0);};
      const metrics={statements:entries.length,returnedRows:entries.reduce((sum,row)=>sum+row.result.results.length,0),payloadBytes:entries.reduce((sum,row)=>sum+Buffer.byteLength(JSON.stringify(row.result.results)),0),rowsRead:metric('rows_read'),rowsWritten:metric('rows_written'),elapsedMs};
      assert.ok(entries.every(row=>/^(SELECT|WITH)\b/i.test(row.sql.trim())),'non-read SQL');assert.equal(metrics.rowsWritten,0);
      return {value,metrics};
    };
    const auth={...h.ports.auth,async authenticate(token){return token==='admin-limited'?{ok:true,value:{userId:'admin',role:'admin',permissions:['finance']}}:h.ports.auth.authenticate(token);}};
    const cases=[['client:client',support.chatId],['master:master','support-repay'],['master2:master','chat:job:master2'],['stranger:client','support-foreign'],['admin',support.chatId],['admin-limited',support.chatId]];
    const regressions=[];let comparisons=0;
    for (const [session,chatId] of cases) {
      const authenticated=await auth.authenticate(session);assert.equal(authenticated.ok,true);
      for (const scope of [undefined,chatId]) {
        const input={type:'read_state',eventIds:[],inboxIds:[],...(scope===undefined?{}:{chatId:scope})};
        const read=repository=>query(repository,auth,h.clock,session,input,h.ports);
        const before=await measure(()=>read({read:()=>repo.read()})),after=await measure(()=>read(repo));
        const record={profile:'workerd-read-state-integrated',history,session,chatId:scope??null,before:before.metrics,after:after.metrics,remoteD1Certified:false};
        console.log(JSON.stringify(record));assert.deepEqual(after.value,before.value,`${history}/${session}/${scope??'global'}`);comparisons++;
        if(after.metrics.rowsRead>=before.metrics.rowsRead)regressions.push({session,chatId:scope??null,before:before.metrics.rowsRead,after:after.metrics.rowsRead});
      }
    }
    assert.equal(comparisons,12);assert.equal(await repo.admittedRevision(),revision);
    assert.deepEqual(regressions,[],'rows_read did not improve for every measured path');
  });
}
