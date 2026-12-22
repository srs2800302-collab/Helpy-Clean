import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { dialogFixture, dialogQueries, measureQueries, compareDialogs } from './p01-dialog-read-fixture.mjs';

// The full and candidate API paths use the same database, actor and fixture.
for(const extra of [0,6]) test(`R6 dialogs local workerd cost and equivalence, extra=${extra}`,async t=>{
  const h=await dialogFixture(extra);
  const platform=await getPlatformProxy({configPath:new URL('../wrangler.jsonc',import.meta.url).pathname,persist:false,remoteBindings:false,envFiles:[]});
  t.after(()=>platform.dispose());
  const raw=platform.env.DB, migrations=new URL('../migrations/',import.meta.url);
  for(const name of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort()){
    const result=await raw.batch(unstable_splitSqlQuery(await readFile(new URL(name,migrations),'utf8')).map(sql=>raw.prepare(sql)));
    assert.ok(result.every(row=>row.success),name);
  }
  const entries=[];
  const db={prepare(sql){const stmt=raw.prepare(sql);return {sql,stmt,bind(...args){return {sql,stmt:stmt.bind(...args)};}};},async batch(statements){
    const result=await raw.batch(statements.map(s=>s.stmt));
    entries.push(...result.map((row,index)=>({sql:statements[index].sql,result:row})));return result;
  }};
  const f=await dialogQueries(db,h),revision=await f.repo.admittedRevision();
  assert.equal(await compareDialogs(f,measureQueries(entries,()=>{entries.length=0;}),extra,'workerd-dialogs'),6);
  assert.equal(await f.repo.admittedRevision(),revision);
});
