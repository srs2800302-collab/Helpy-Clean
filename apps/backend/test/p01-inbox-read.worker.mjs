import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { query } from '../dist/application/queries.js';
import { dialogFixture, dialogQueries, measureQueries, sessions } from './p01-dialog-read-fixture.mjs';

for (const extra of [0,6]) test(`R6 Inbox workerd read-only comparison, extra=${extra}`,async t=>{
  const h=await dialogFixture(extra);
  await h.ok('admin',{type:'inbox',id:'notice',recipientId:'master',original:'Synthetic notice'});
  await h.ok('client:client',{type:'feedback',id:'feedback-test',original:'Synthetic feedback'});
  await h.ok('master:master',{type:'mark_inbox_read',eventIds:[],inboxIds:['notice']});
  const platform=await getPlatformProxy({configPath:new URL('../wrangler.jsonc',import.meta.url).pathname,persist:false,remoteBindings:false,envFiles:[]});
  t.after(()=>platform.dispose());
  const raw=platform.env.DB,migrations=new URL('../migrations/',import.meta.url);
  for(const name of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort()){
    const result=await raw.batch(unstable_splitSqlQuery(await readFile(new URL(name,migrations),'utf8')).map(sql=>raw.prepare(sql)));
    assert.ok(result.every(row=>row.success),name);
  }
  const entries=[];
  const db={prepare(sql){const stmt=raw.prepare(sql);return {sql,stmt,bind(...args){return {sql,stmt:stmt.bind(...args)};}};},async batch(statements){
    const result=await raw.batch(statements.map(s=>s.stmt));
    entries.push(...result.map((row,index)=>({sql:statements[index].sql,result:row})));return result;
  }};
  const f=await dialogQueries(db,h),rev=await f.repo.admittedRevision(),measure=measureQueries(entries,()=>{entries.length=0;});
  for(const session of sessions.filter(s=>s!=='missing:client')){
    const read=repository=>query(repository,f.auth,h.clock,session,{type:'platform_inbox',cursor:null,limit:50},h.ports);
    const before=await measure(()=>read(f.full)),after=await measure(()=>read(f.repo));
    assert.deepEqual(after.value,before.value,session);
    assert.ok(after.value.ok,session);
    assert.ok(Number.isSafeInteger(after.metrics.rowsRead));
    assert.ok(after.metrics.rowsRead<before.metrics.rowsRead,session);
    assert.equal(before.metrics.rowsWritten,0);assert.equal(after.metrics.rowsWritten,0);
    assert.ok(after.sql.every(sql=>/^(SELECT|WITH)\b/i.test(sql.trim())));
    console.log(JSON.stringify({profile:'workerd-inbox',extra,session,before:before.metrics,after:after.metrics,remoteD1Certified:false}));
  }
  assert.equal(await f.repo.admittedRevision(),rev);
});
