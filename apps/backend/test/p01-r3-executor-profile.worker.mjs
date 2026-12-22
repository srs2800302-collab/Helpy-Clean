import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness } from './f2-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';

const configPath=new URL('../wrangler.jsonc',import.meta.url).pathname,migrations=new URL('../migrations/',import.meta.url);
const ok=value=>({ok:true,value});
const json=value=>JSON.stringify(value,(_,part)=>typeof part==='bigint'?`${part}n`:part);
const bytes=value=>Buffer.byteLength(json(value));

async function profile(h,scoped){
  const platform=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
  try{
    const raw=platform.env.DB,entries=[];
    for(const name of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort()){
      const source=await readFile(new URL(name,migrations),'utf8');
      await raw.batch(unstable_splitSqlQuery(source).map(sql=>raw.prepare(sql)));
    }
    const db={prepare(sql){const stmt=raw.prepare(sql);return {sql,stmt,args:[],bind(...args){return {sql,stmt:stmt.bind(...args),args};}};},async batch(statements){
      const results=await raw.batch(statements.map(value=>value.stmt));
      entries.push(...results.map((result,index)=>({result,...statements[index]})));return results;
    }};
    const repository=new D1AtomicRepository(db);
    assert.equal((await repository.transact('seed-profile','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok,true);
    // R2 did not declare a scope for these commands. Keep 0009 applied in both
    // runs so both pay the same trigger, receipt and index maintenance costs.
    const full={read:repository.read.bind(repository),receiptHint:repository.receiptHint.bind(repository),replay:repository.replay.bind(repository),transact:repository.transact.bind(repository)};
    const core=new DomainCore({...h.ports,repository:scoped?repository:full});
    const results={};
    const measure=async(label,action)=>{
      entries.length=0;const start=performance.now(),value=await action(),wallMs=performance.now()-start;
      assert.equal(value.ok,true,json(value));
      const counts=entries.map(({result,sql,args})=>({sql,bindBytes:bytes(args),payloadBytes:bytes(result.results),returned:result.results.length,read:result.meta.rows_read,written:result.meta.rows_written}));
      assert.ok(counts.every(row=>Number.isSafeInteger(row.read)&&Number.isSafeInteger(row.written)));
      const sum=key=>counts.reduce((total,row)=>total+row[key],0);
      const sqlDigest=createHash('sha256').update(json(counts.map(row=>row.sql))).digest('hex');
      if(process.env.R3_SQL_TRACE==='1')console.log(json({scoped,label,sql:counts}));
      results[label]={value,metrics:{statements:counts.length,sqlDigest,returnedRows:sum('returned'),rowsRead:sum('read'),rowsWritten:sum('written'),bindBytes:sum('bindBytes'),payloadBytes:sum('payloadBytes'),wallMs:Math.round(wallMs*10)/10}};
    };
    const cancel={type:'cancel',jobId:'target',id:'cancel-target',reason:'change',explanation:'no work',remainingWork:'',classification:'ordinary',evidence:[],confirmed:true};
    await measure('cancel',()=>core.execute('client:client','profile-cancel',cancel));
    await measure('cancelReplay',()=>core.replayCommand('client:client','profile-cancel',cancel));
    await measure('response',()=>core.execute('master:master','profile-response',{type:'cancellation_response',jobId:'target',workStopped:true,financialConsent:true,explanation:'no work'}));
    await measure('decision',()=>core.execute('admin','profile-decision',{type:'decide_resolution',caseId:'case:cancel-target',decision:{id:'decision-target',type:'mutual',reason:'confirmed',evidence:['cancel-target'],facts:{arrived:false,partialWork:false,voluntaryRefusalProven:false,acceptanceReviewed:false,historyReviewed:false}}}));
    await measure('review',()=>core.execute('client:client','profile-review',{type:'review',jobId:'review-target',id:'review-target',stars:5,marks:[],comment:'good'}));
    await measure('hideHistory',()=>core.execute('client:client','profile-hide-history',{type:'hide_history',jobId:'review-target'}));
    h.clock.value=h.repository.state.retention['financial:ledger:commission:review-target'].deadline;
    await measure('financialRetention',()=>core.execute('admin','profile-retention',{type:'evaluate_retention',factId:'financial:ledger:commission:review-target'}));
    return {results,state:await repository.read()};
  }finally{await platform.dispose();}
}

test('R3 E1 local workerd: identical mutations and receipts on small and expanded histories',async()=>{
  for(const extra of [0,8]){
    const h=harness({globalDebtThreshold:100000n});
    await h.assigned('cash','target');await h.completed('cash','review-target');
    for(let i=0;i<extra;i++){
      const other=i%2===1,jobId=`historical-${i}`;
      if(other){
        const draft=structuredClone(h.repository.state.jobs.target.snapshot);
        for(const item of draft.items)for(const slot of Object.keys(item.photos))item.photos[slot]=item.photos[slot].map((_,index)=>`foreign:${i}:${slot}:${index}`);
        await h.ok('stranger:client',{type:'new_job',id:jobId,draft:{items:draft.items,cep:draft.cep,publicAddress:draft.publicAddress,address:draft.address,point:draft.point,details:draft.details}});
        await h.ok('stranger:client',{type:'publish_job',jobId});
        await h.offer(jobId,'master2');
        await h.ok('master2:master',{type:'terminate_negotiation',jobId,masterId:'master2',confirmed:true,reason:'change'});
      }else await h.completed('cash',jobId);
    }
    const before=await profile(h,false);h.clock.value=100;const after=await profile(h,true);
    assert.deepEqual(after.state,before.state);
    for(const [operation,entry] of Object.entries(before.results)){
      const candidate=after.results[operation];
      assert.deepEqual(candidate.value,entry.value);
      assert.equal(candidate.metrics.rowsWritten,entry.metrics.rowsWritten);
      assert.ok(candidate.metrics.payloadBytes<entry.metrics.payloadBytes,operation);
      console.log(json({profile:'local-workerd-R2-full-vs-R3-scoped',extra,operation,before:entry.metrics,after:candidate.metrics,remoteD1Certified:false}));
    }
  }
});
