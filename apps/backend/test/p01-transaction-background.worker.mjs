import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness } from './f2-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';
import { D1BackgroundProgress } from '../dist/infrastructure/d1/d1-background-progress.js';

const configPath=new URL('../wrangler.jsonc',import.meta.url).pathname;
const migrations=new URL('../migrations/',import.meta.url);
const command={type:'preferences',preference:{userId:'client',eventTypes:['chat_message'],channels:['test-channel'],soundRequested:false}};

async function profile(h,scoped){
  const platform=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
  try {
    const raw=platform.env.DB;
    const names=(await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort();
    const apply=async name=>{
      const sql=await readFile(new URL(name,migrations),'utf8');
      await raw.batch(unstable_splitSqlQuery(sql).map(statement=>raw.prepare(statement)));
    };
    const indexMigration='0008_p01_transaction_background_indexes.sql';
    // Keep this test as the historical R1 comparison; R2 has a separate profile.
    for(const name of names.filter(name=>name<indexMigration))await apply(name);
    const batches=[],db={prepare:sql=>raw.prepare(sql),async batch(statements){const result=await raw.batch(statements);batches.push(result);return result;}};
    const repository=new D1AtomicRepository(db);
    assert.equal((await repository.transact('seed-profile','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return {ok:true,value:null};})).ok,true);
    if(scoped)await apply(indexMigration);
    const full={read:repository.read.bind(repository),receiptHint:repository.receiptHint.bind(repository),replay:repository.replay.bind(repository),transact:repository.transact.bind(repository)};
    const ports={...h.ports,repository:scoped?repository:full};
    const core=new DomainCore(ports);
    const runner=composeBackground({...ports,notifications:{...ports.notifications,supportedChannels:[]}},db,4,undefined,undefined);
    const measure=async action=>{
      batches.length=0;
      const value=await action(),entries=batches.flat();
      const metric=key=>entries.every(row=>Number.isFinite(row.meta?.[key]))?entries.reduce((sum,row)=>sum+row.meta[key],0):null;
      return {value,metrics:{statements:entries.length,returnedRows:entries.reduce((sum,row)=>sum+row.results.length,0),rowsRead:metric('rows_read'),rowsWritten:metric('rows_written')}};
    };
    const write=await measure(()=>core.execute('client:client','profile-preference',command));
    assert.equal(write.value.ok,true,JSON.stringify(write.value));
    const repeat=await measure(()=>core.replayCommand('client:client','profile-preference',command));
    assert.deepEqual(repeat.value,write.value);
    const checkpoint=new D1BackgroundProgress(db),revision=await repository.admittedRevision();
    const idle=await measure(()=>runner.tick());
    assert.deepEqual(idle.value,{status:'completed',code:'ok',outcomes:[]});
    assert.deepEqual(await checkpoint.read(),{revision:0,cursor:null});
    assert.equal(await repository.admittedRevision(),revision);
    const state=await repository.read();
    const sequence=await raw.prepare('SELECT event_sequence FROM domain_events WHERE operation_id=?').bind('profile-preference').first('event_sequence');
    assert.equal(sequence,h.repository.state.events.length);
    if(scoped){
      const readinessQueries=[];
      const plansDb={prepare(sql){const statement=raw.prepare(sql);if(!sql.startsWith('WITH clock(now)'))return statement;
        return {bind(...args){readinessQueries.push({sql,args});return statement.bind(...args);}};},batch:statements=>raw.batch(statements)};
      const plansRepository=new D1AtomicRepository(plansDb),plansRunner=composeBackground({...ports,repository:plansRepository,notifications:{...ports.notifications,supportedChannels:[]}},plansDb,4);
      assert.deepEqual(await plansRunner.tick(),idle.value);
      const {sql,args}=readinessQueries[0];
      const plan=(await raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...args).all()).results.map(row=>row.detail);
      for(const index of ['p01_active_jobs','p01_live_delivery','p01_open_financial_obligations','p01_open_payment_operations','p01_open_transfer_attempts'])assert.ok(plan.some(line=>line.includes(index)),JSON.stringify(plan));
    }
    h.clock.value+=h.config.initialDuration+1;
    const ready=await measure(()=>runner.tick());
    assert.equal(ready.value.status,'completed');
    assert.deepEqual(ready.value.outcomes.map(outcome=>outcome.code),['applied']);
    assert.equal((await repository.read()).jobs['scheduled-target'].state,'expired');
    return {write,repeat,idle,ready,state,sequence};
  }finally{await platform.dispose();}
}

test('P01 local workerd: scoped preference, replay, and idle/ready background on the same fixtures',async()=>{
  const scopedMetrics=[];
  for(const extra of [0,10]){
    const h=harness({initialDuration:100,globalDebtThreshold:100000n});
    await h.ok('client:client',{type:'locale',locale:'ru'});
    await h.published('scheduled-target');
    for(let i=0;i<extra;i++)await h.completed('cash',`historical-${i}`);
    const before=await profile(h,false);
    h.clock.value=100;
    const after=await profile(h,true);
    for(const operation of ['write','repeat','idle','ready']){
      assert.deepEqual(after[operation].value,before[operation].value);
      console.log(JSON.stringify({profile:'local-workerd',extra,operation,before:before[operation].metrics,after:after[operation].metrics,remoteD1Certified:false}));
      if(operation!=='ready'){
        assert.ok(after[operation].metrics.statements<before[operation].metrics.statements);
        assert.ok(after[operation].metrics.returnedRows<before[operation].metrics.returnedRows);
        assert.ok(after[operation].metrics.rowsRead<before[operation].metrics.rowsRead);
        if(operation!=='write')assert.equal(after[operation].metrics.rowsWritten,0);
      }
    }
    assert.deepEqual(before.state,after.state);
    scopedMetrics.push(Object.fromEntries(['write','repeat','idle'].map(operation=>[operation,after[operation].metrics])));
  }
  assert.deepEqual(scopedMetrics[1],scopedMetrics[0]);
});
