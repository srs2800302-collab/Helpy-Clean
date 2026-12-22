import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness } from './f2-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';

// Measure actual local workerd counters rather than treating returned rows
// as rows_read. This is a measurement, not remote D1 qualification.
async function profile(extra) {
  const platform=await getPlatformProxy({configPath:new URL('../wrangler.jsonc',import.meta.url).pathname,persist:false,remoteBindings:false,envFiles:[]});
  try {
    const raw=platform.env.DB;
    const migrations=new URL('../migrations/',import.meta.url);
    for(const name of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort()){
      const sql=await readFile(new URL(name,migrations),'utf8');
      await raw.batch(unstable_splitSqlQuery(sql).map(statement=>raw.prepare(statement)));
    }
    const h=harness({globalDebtThreshold:100000n});
    await h.ok('client:client',{type:'locale',locale:'ru'});
    await h.ok('client:client',{type:'prepare_support_attachments',id:'contact-set'});
    await h.ok('client:client',{type:'request_support',id:'contact-request',reason:'Synthetic',photoIds:[],attachmentSetId:'contact-set'});
    await h.ok('admin',{type:'support',id:'contact-chat',userId:'client',userRole:'client',basis:'contact',basisId:'contact-request'});
    await h.ok('admin',{type:'message',chatId:'contact-chat',id:'contact-reply',original:'Synthetic reply',photoIds:[],sender:'helpy'});
    await h.ok('client:client',{type:'message',chatId:'contact-chat',id:'contact-own',original:'Synthetic answer',photoIds:[],sender:'user'});
    await h.ok('client:client',{type:'close_support',chatId:'contact-chat'});
    for(let i=0;i<extra;i++){
      await h.completed('cash',`historical-${i}`);
      await h.ok('master:master',{type:'request_support',id:`foreign-request-${i}`,reason:'Other request',photoIds:[],attachmentSetId:null});
      await h.ok('admin',{type:'support',id:`foreign-chat-${i}`,userId:'master',userRole:'master',basis:'contact',basisId:`foreign-request-${i}`});
      await h.ok('master:master',{type:'message',chatId:`foreign-chat-${i}`,id:`foreign-message-${i}`,original:'Other message',photoIds:[],sender:'user'});
      await h.ok('master:master',{type:'close_support',chatId:`foreign-chat-${i}`});
    }
    const batches=[];
    const db={prepare:sql=>raw.prepare(sql),async batch(statements){const result=await raw.batch(statements);batches.push(result);return result;}};
    const repository=new D1AtomicRepository(db);
    assert.equal((await repository.transact('seed-contact-profile','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
    await repository.read();
    const revision=await repository.admittedRevision();
    const full={read:()=>repository.read()};
    const measure=async(repo,session)=>{
      batches.length=0;
      const value=await query(repo,h.ports.auth,h.clock,session,{type:'chat_history',chatId:'contact-chat'},h.ports);
      const entries=batches.flat();
      const metric=key=>entries.every(row=>Number.isFinite(row.meta?.[key]))?entries.reduce((sum,row)=>sum+row.meta[key],0):null;
      return {value,metrics:{statements:entries.length,returnedRows:entries.reduce((sum,row)=>sum+row.results.length,0),rowsRead:metric('rows_read'),rowsWritten:metric('rows_written')}};
    };
    const result={};
    for(const session of ['client:client','admin','master:master','stranger:client']){
      const before=await measure(full,session),after=await measure(repository,session);
      assert.deepEqual(after.value,before.value);
      assert.equal(after.value.ok,session==='client:client'||session==='admin');
      assert.ok(after.metrics.returnedRows<before.metrics.returnedRows);
      assert.equal(after.metrics.rowsWritten,0);
      assert.notEqual(after.metrics.rowsRead,null,'workerd rows_read unavailable');
      result[session]=after.metrics;
      console.log(JSON.stringify({profile:'workerd-contact-history',extra,session,before:before.metrics,after:after.metrics,remoteD1Certified:false}));
    }
    assert.equal(await repository.admittedRevision(),revision);
    return result;
  }finally{await platform.dispose();}
}

test('contact history: local workerd measurement with unrelated completed jobs and closed contact chats',async()=>{
  const before=await profile(0),after=await profile(10);
  for(const session of Object.keys(before)){
    assert.equal(after[session].returnedRows,before[session].returnedRows);
    assert.equal(after[session].statements,before[session].statements);
    // Do not conceal a remaining scan by asserting only returnedRows.
    console.log(JSON.stringify({profile:'workerd-contact-history-growth',session,rowsRead0:before[session].rowsRead,rowsRead10:after[session].rowsRead,boundedRowsRead:after[session].rowsRead===before[session].rowsRead,remoteD1Certified:false}));
  }
});
