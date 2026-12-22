import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness } from './f2-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1PhotoMetadataStore } from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import { D1RecipientLocales } from '../dist/infrastructure/d1/d1-recipient-locales.js';
import { D1BackgroundProgress } from '../dist/infrastructure/d1/d1-background-progress.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';
import { translationWork } from '../dist/infrastructure/translation/translation-work.js';

const configPath=new URL('../wrangler.jsonc',import.meta.url).pathname,migrations=new URL('../migrations/',import.meta.url);
const success=value=>({ok:true,value});
const digest=value=>createHash('sha256').update(value).digest('hex');
const r2Migration='0009_p01_addressed_work.sql';

async function profile(h,r2){
  const platform=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
  try{
    const raw=platform.env.DB, entries=[];
    const apply=async name=>{
      const statements=unstable_splitSqlQuery(await readFile(new URL(name,migrations),'utf8'));
      const results=await raw.batch(statements.map(sql=>raw.prepare(sql)));
      if(name===r2Migration&&process.env.R2_SQL_TRACE==='1')console.log(JSON.stringify({profile:'R2',label:'migration',sql:results.map((result,index)=>({sql:statements[index],returned:result.results.length,read:result.meta.rows_read,written:result.meta.rows_written}))}));
      return results;
    };
    for(const name of (await readdir(migrations)).filter(name=>name.endsWith('.sql')&&name<r2Migration).sort())await apply(name);
    const db={prepare(sql){const stmt=raw.prepare(sql);return {sql,stmt,args:[],bind(...args){return {sql,stmt:stmt.bind(...args),args};}};},async batch(statements){
      const results=await raw.batch(statements.map(x=>x.stmt));
      entries.push(...results.map((result,i)=>({sql:statements[i].sql,args:statements[i].args,result})));return results;
    }};
    const repository=new D1AtomicRepository(db);
    assert.equal((await repository.transact('seed-profile-r2','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return success(null);})).ok,true);
    const metadata=new D1PhotoMetadataStore(repository,h.clock),objects={};
    const photo={id:'ordinary-photo',ownerId:'client',format:'image/webp',businessRef:{kind:'profile',id:'client'},present:true};
    assert.equal((await metadata.prepareUpload('upload-profile','client','profile',photo,()=>success(undefined),'client')).ok,true);
    assert.equal((await metadata.register('upload-profile','client','profile',photo,()=>success(undefined),'client')).ok,true);
    if(r2)await apply(r2Migration); // exercise upgrade with existing jobs, photos, and receipt evidence
    const recipientLocales=new D1RecipientLocales(db),configuration={...translationWork('controlled-profile-v1'),newId:()=> 'profile-translation-claim'};
    const ports={...h.ports,repository,recipientLocales,translationWork:configuration};
    const core=new DomainCore(ports);
    const measure=async(label,action)=>{
      entries.length=0;const start=performance.now();
      const value=await action(),wallMs=Math.round((performance.now()-start)*10)/10,metric=name=>entries.every(row=>Number.isSafeInteger(row.result.meta?.[name]))?entries.reduce((sum,row)=>sum+row.result.meta[name],0):null;
      const metrics={statements:entries.length,returnedRows:entries.reduce((sum,row)=>sum+row.result.results.length,0),rowsRead:metric('rows_read'),rowsWritten:metric('rows_written'),
        bindBytes:entries.reduce((sum,row)=>sum+Buffer.byteLength(JSON.stringify(row.args)),0),
        payloadBytes:entries.reduce((sum,row)=>sum+Buffer.byteLength(JSON.stringify(row.result.results)),0),wallMs,
        sqlDigest:digest(JSON.stringify(entries.map(row=>row.sql)))};
      assert.notEqual(metrics.rowsRead,null);assert.notEqual(metrics.rowsWritten,null);
      if(process.env.R2_SQL_TRACE==='1')console.log(JSON.stringify({profile:r2?'indexed':'pre-0009',label,sql:entries.map(({sql,args,result})=>({sql,bindBytes:Buffer.byteLength(JSON.stringify(args)),payloadBytes:Buffer.byteLength(JSON.stringify(result.results)),returned:result.results.length,read:result.meta.rows_read,written:result.meta.rows_written,durationMs:result.meta.duration}))}));
      return {value,metrics};
    };
    const chatId='chat:active:master',sent={type:'message',chatId,id:'profile-message',original:'hello there',photoIds:[],sender:'user'};
    const mark={type:'mark_chat_read',chatId,messageIds:[sent.id]};
    const message=await measure('message',()=>core.execute('client:client','profile-send',sent));
    assert.equal(message.value.ok,true,JSON.stringify(message.value));
    const replay=await measure('replay',()=>core.replayCommand('client:client','profile-send',sent));
    assert.deepEqual(replay.value,message.value);
    const read=await measure('read',()=>core.execute('master:master','profile-read',mark));
    assert.equal(read.value.ok,true,JSON.stringify(read.value));
    const messageEvent=message.value.value.events.find(event=>event.type==='chat_message');
    const delivery=await measure('delivery',()=>core.dispatchNotification('admin',messageEvent.id,'master','test-channel','profile-delivery'));
    assert.deepEqual(delivery.value,success('delivered'));
    assert.equal((await core.translateMessage('master:master',sent.id,'ru')).ok,true);
    assert.equal((await recipientLocales.remember({userId:'master',role:'master',permissions:[]},'ru')).ok,true);
    let payment;
    const payments={...ports.payments,async capabilities(){return success({providerId:'payment-fixture',route:'card',kinds:['payment'],idempotentCreate:true,lookupByKey:true,authenticatedOutcomes:true,requestSeconds:5});},
      async reconcile(){return success({state:'found',proof:'fixture-unknown',reference:'fixture-reference',anomaly:null});},async dispatch(){throw new Error('Already observed');},
      async verifyOutcome(){return success({operationId:payment.id,amount:payment.amount,currency:'THB',status:'unknown',binding:payment.binding});}};
    const channels=['fcm'];
    const push={provider:{providerId:'controlled-fcm',notBefore:100,async ready(){return true;}},auth:ports.auth};
    const scheduled=composeBackground({...ports,payments,notifications:{...ports.notifications,supportedChannels:channels,push}},db,8,'ab'.repeat(32),{metadata,objects},recipientLocales);
    const cold=await measure('coldDiscovery',()=>scheduled.discoverTasks(h.clock.now(),channels)); // witness the validated existing translation once
    const idle=await measure('idleDiscovery',()=>scheduled.discoverTasks(h.clock.now(),channels));
    if(r2){assert.equal(idle.value.length,0);assert.deepEqual(await new D1BackgroundProgress(db).read(),{revision:0,cursor:null});}
    h.clock.value+=h.config.initialDuration+1;
    const started=await core.execute('client:client','profile-initiate',{type:'initiate_payment',jobId:'pay-target',id:'profile-payment',route:'card'});
    assert.equal(started.ok,true,started.ok?'':JSON.stringify(started));
    payment=(await repository.read()).jobs['pay-target'].reservation.operations[0];
    const mixed=await measure('mixedDiscovery',()=>scheduled.discoverTasks(h.clock.now(),channels));
    const target=h.repository.state.jobs['scheduled-target'],timer=target.cycles[0].countdown;
    const scheduledId=digest(JSON.stringify(['publication',target.id,0,timer.deadline,timer.policyVersion]));
    const task=mixed.value.find(value=>value.id===scheduledId);assert.ok(task);
    const execution=await measure('readyExecution',()=>task.run());
    assert.equal(execution.value.ok,true,JSON.stringify(execution.value,(_,value)=>typeof value==='bigint'?String(value):value));
    const financialTask=mixed.value.find(value=>value.id===digest(JSON.stringify(['financial',{type:'operation',id:payment.id}])));assert.ok(financialTask);
    const financial=await measure('financialExecution',()=>financialTask.run());assert.deepEqual(financial.value,success('pending'));
    if(r2&&process.env.R2_SQL_TRACE==='1'){
      const inserted=entries.filter(row=>row.sql.startsWith('INSERT INTO domain_events'));
      const keys=[];
      for(const row of inserted){
        const result=await raw.prepare('SELECT kind FROM p01_event_keys WHERE event_id=? ORDER BY kind').bind(row.args[0]).all();
        keys.push({type:row.args[3],writes:row.result.meta.rows_written,kinds:result.results.map(item=>item.kind)});
      }
      console.log(JSON.stringify({profile:'r7-financial-event-key-cost',keys}));
    }
    const state=await repository.read();assert.equal(state.jobs[target.id].state,'expired');
    assert.equal(state.jobs['pay-target'].reservation.operations[0].status,'unknown');
    return {results:{message,replay,read,delivery,coldDiscovery:cold,idle,mixedDiscovery:mixed,execution,financial},state};
  }finally{await platform.dispose();}
}

test('Indexed workerd profile with production translation and media enabled',async()=>{
  for(const [history,extra] of [['small',0],['own',10],['unrelated',10]]){
    if(process.env.P01_PROFILE_HISTORY&&process.env.P01_PROFILE_HISTORY!==history)continue;
    const h=harness({initialDuration:100,globalDebtThreshold:100000n,paymentSelectionTimeout:500});
    await h.assigned('cash','active');await h.published('scheduled-target');await h.reserved('pay-target');
    await h.completed('cash','receipt-source');
    await h.ok('master:master',{type:'request_repayment',id:'numbered',amount:1n,confirmed:true});
    await h.ok('admin',{type:'support',id:'numbered-support',userId:'master',userRole:'master',basis:'repayment',basisId:'numbered'});
    await h.ok('admin',{type:'agree_repayment',requestId:'numbered',amount:1n,method:'cash',agreementId:'numbered-agree'});
    await h.ok('admin',{type:'receive_repayment',requestId:'numbered',masterId:'master',amount:1n,receiptId:'numbered-receipt',agreementId:'numbered-agree',actuallyReceived:true,evidence:''});
    for(let i=0;i<extra;i++){
      const jobId=`historical-${i}`;
      if(history==='own'){await h.completed('cash',jobId);continue;}
      const {items,cep,publicAddress,address,point,details}=structuredClone(h.repository.state.jobs.active.snapshot);
      for(const item of items)for(const slot of Object.keys(item.photos))item.photos[slot]=item.photos[slot].map((_,index)=>`${jobId}:${slot}:${index}`);
      await h.ok('stranger:client',{type:'new_job',id:jobId,draft:{items,cep,publicAddress,address,point,details}});
      await h.ok('stranger:client',{type:'publish_job',jobId});
      await h.offer(jobId,'master2');
      const amount=h.repository.state.jobs[jobId].offers.master2.initialPrice;
      await h.ok('master2:master',{type:'final_application',jobId,masterId:'master2',confirmed:true,amount,recipientId:'stranger'});
      await h.ok('stranger:client',{type:'select_master',jobId,masterId:'master2',confirmed:true,amount});
      await h.ok('stranger:client',{type:'cash',jobId});
      await h.ok('stranger:client',{type:'accept_work',jobId,accepted:true,explanation:''});
      await h.ok('master2:master',{type:'complete',jobId});
    }
    const r1=process.env.P01_INDEXED_ONLY==='1'?null:await profile(h,false);h.clock.value=100;const r2=await profile(h,true);
    if(!r1){
      for(const [operation,{metrics}] of Object.entries(r2.results))console.log(JSON.stringify({profile:'local-workerd-indexed',history,extra,operation,metrics,remoteD1Certified:false}));
      continue;
    }
    for(const [operation,before] of Object.entries(r1.results)){
      const after=r2.results[operation];
      if(operation!=='idle'&&operation!=='coldDiscovery'&&operation!=='mixedDiscovery')assert.deepEqual(after.value,before.value);
      console.log(JSON.stringify({profile:'local-workerd-pre-0009-vs-indexed',history,extra,operation,before:before.metrics,after:after.metrics,remoteD1Certified:false}));
    }
    assert.deepEqual(r2.state,r1.state);
  }
});
