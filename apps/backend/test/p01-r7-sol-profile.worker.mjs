import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import test from 'node:test';
import {getPlatformProxy,unstable_splitSqlQuery} from 'wrangler';
import {parseAddressedCursor,formatAnchoredAddressedCursor} from '@helpy/contracts';
import {handleHttp} from '../dist/transport/http-handler.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1RecipientLocales} from '../dist/infrastructure/d1/d1-recipient-locales.js';
import {harness} from './f2-harness.mjs';
import {readStateFixture} from './p01-r6-read-state-fixture.mjs';

const configPath=new URL('../wrangler.jsonc',import.meta.url).pathname,migrations=new URL('../migrations/',import.meta.url);
async function station(t){
  const platform=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
  t.after(()=>platform.dispose());
  const raw=platform.env.DB;
  for(const name of (await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort()){
    const sql=unstable_splitSqlQuery(await readFile(new URL(name,migrations),'utf8'));
    await raw.batch(sql.map(source=>raw.prepare(source)));
  }
  const trace=[];
  const wrap=(stmt,sql,args=[])=>({stmt,sql,args,bind(...args){return wrap(stmt.bind(...args),sql,args);}});
  const db={prepare:sql=>wrap(raw.prepare(sql),sql),async batch(statements){
    const results=await raw.batch(statements.map(s=>s.stmt));
    trace.push(...results.map(({meta},i)=>({sql:statements[i].sql,rows_read:meta.rows_read,rows_written:meta.rows_written})));
    return results;
  }};
  return {raw,db,trace,repository:new D1AtomicRepository(db)};
}
const totals=trace=>Object.fromEntries(['rows_read','rows_written'].map(key=>[key,trace.reduce((n,row)=>{
  assert.ok(Number.isSafeInteger(row[key]));return n+row[key];
},0)]));
const ok=value=>({ok:true,value});
const tailOnly=process.env.R7_PROFILE_TAIL==='1';
async function query(ports,session,query){
  const response=await handleHttp({method:'POST',path:'/api/v1/queries',headers:{authorization:`Bearer ${session}`,'content-type':'application/json'},body:new TextEncoder().encode(JSON.stringify({query}))},{ports});
  assert.equal(response.status,200,JSON.stringify(response.body));
  return response.body.value;
}

for(const history of ['small','own','unrelated'])test(`R7 A3 integrated HTTP + local D1: ${history}`,async t=>{
  const {h,support}=await readStateFixture(history==='own'?{ownJobs:8}:history==='unrelated'?{unrelatedJobs:8,unrelatedSupport:3}:{});
  const {trace,repository}=await station(t),ports={...h.ports,repository};
  assert.ok((await repository.transact('seed-profile','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok);
  const readState={type:'read_state',eventIds:[],inboxIds:[]};
  const cases=[
    ['client-finance','client:client',[{type:'financial_overview',masterId:null,cursor:null,limit:20}],true,true,readState],
    ['support-card','client:client',[{type:'administrative_resource',kind:'support',id:support.chatId}],true,true,readState],
    ['job-card','client:client',[{type:'administrative_resource',kind:'job',id:'job'}],false,true,readState],
    ['master-finance-policy-control','master:master',[{type:'financial_overview',masterId:null,cursor:null,limit:20}],false,false,readState],
    ['inbox-delivery-control','client:client',[{type:'platform_inbox',cursor:null,limit:20}],false,false,readState],
    ['conversation-job-controls','client:client',[{type:'dialogs'},{type:'support_requests'},{type:'chat_history',chatId:support.chatId}],false,false,{...readState,chatId:support.chatId}],
  ];
  let http=0;
  async function request(session,input){
    http++;
    return query(ports,session,input);
  }
  for(const [route,session,resource,r6,r7,scope] of cases){
    if(tailOnly&&route!=='conversation-job-controls')continue;
    const reports={};let visible;
    for(const mode of tailOnly?['R7','R7-tail']:['R6','R7']){
      trace.length=0;http=0;
      const read=async()=>{const result=[];for(const query of resource)result.push(await request(session,query));return result;};
      const entry=await read();
      if(visible===undefined)visible=entry;else assert.deepEqual(entry,visible);
      if(tailOnly){
        assert.ok(entry[0].dialogs.some(dialog=>dialog.context==='job'));
        assert.ok(entry[0].dialogs.some(dialog=>dialog.id===support.chatId&&!dialog.canPhoto));
      }
      let after=mode==='R6'?'g1':'g2',last=0;
      for(let tick=1;tick<=12;tick++){
        await request(session,scope);
        const due=tick-last>=6;
        if(mode==='R7-tail'&&!due){
          assert.deepEqual(await request(session,resource[0]),visible[0]);
          const batch=await request(session,{type:'addressed_updates',after});
          assert.deepEqual(batch.events,[]);
          if(after==='g2'){
            assert.deepEqual(await read(),visible);
            last=tick;
          }
          const parsed=parseAddressedCursor(batch.after);
          assert.ok(parsed?.anchor);
          after=formatAnchoredAddressedCursor(parsed.generation,parsed.sequence,parsed.anchor);
          continue;
        }
        if(!(mode==='R6'?r6:r7)||mode==='R7'&&due){assert.deepEqual(await read(),visible);last=tick;continue;}
        const batch=await request(session,{type:'addressed_updates',after});
        assert.deepEqual(batch.events,[]);
        if(after==='g1'||after==='g2'||due){assert.deepEqual(await read(),visible);last=tick;}
        const parsed=parseAddressedCursor(batch.after);
        assert.ok(parsed?.generation,batch.after);
        after=mode==='R7'?formatAnchoredAddressedCursor(parsed.generation,parsed.sequence,parsed.anchor):batch.after;
      }
      reports[mode]={http,...totals(trace)};
      assert.equal(reports[mode].rows_written,0);
      console.log(JSON.stringify({profile:'r7-a3-schedule',history,route,mode,...reports[mode]}));
      if(process.env.R7_SQL_TRACE==='1')console.log(JSON.stringify({history,route,mode,trace}));
    }
    if(r6&&r7)assert.ok(reports.R7.http<reports.R6.http);
    if(tailOnly){
      assert.ok(reports['R7-tail'].http<reports.R7.http);
      assert.ok(reports['R7-tail'].rows_read<reports.R7.rows_read);
    }
  }
});

test('R7 tail Activity: scheduled policy does not change stable debt or job and repayment cards',async t=>{
  const {h}=await readStateFixture();
  await h.ok('admin',{type:'threshold',masterId:'master2',amount:0n});
  await h.completed('cash','repayment-source');
  await h.ok('master:master',{type:'request_repayment',id:'requested-only',amount:1n,confirmed:true});
  const {trace,repository}=await station(t),ports={...h.ports,repository};
  assert.ok((await repository.transact('seed-profile-activity','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok);
  const cases=[
    ['master-finance-stable','master2:master',{type:'financial_overview',masterId:null,cursor:null,limit:20}],
    ['job-card','client:client',{type:'administrative_resource',kind:'job',id:'job'}],
    ['repayment-card','master:master',{type:'administrative_resource',kind:'repayment',id:'requested-only'}],
  ];
  const before=await Promise.all(cases.map(async([route,session,input])=>{
    const tail=await query(ports,session,{type:'addressed_updates',after:'g2'}),parsed=parseAddressedCursor(tail.after);
    assert.ok(parsed?.anchor);
    return {route,session,input,value:await query(ports,session,input),after:formatAnchoredAddressedCursor(parsed.generation,parsed.sequence,parsed.anchor)};
  }));
  assert.equal(before[0].value.debt.cashAvailable,false);
  assert.deepEqual(before[0].value.records,[]);
  assert.deepEqual(before[2].value.resource.financialRecord.instructionHistory,[]);
  const effectiveAt=h.clock.now()+100;
  const applied=await new DomainCore(ports).execute('admin','publish-test-policy',{type:'publish_policy',expectedVersion:h.config.version,
    policy:{...h.config,version:'r7-tail-scheduled',effectiveAt,globalDebtThreshold:1n}});
  assert.ok(applied.ok,JSON.stringify(applied,(_,value)=>typeof value==='bigint'?String(value):value));
  h.clock.value=effectiveAt;
  for(const {route,session,input,value,after} of before){
    trace.length=0;
    await query(ports,session,{type:'read_state',eventIds:[],inboxIds:[]});
    const signal=await query(ports,session,{type:'addressed_updates',after});
    assert.deepEqual(signal.events.map(event=>event.type),['operation:publish_policy']);
    const tail={http:2,...totals(trace)};
    assert.deepEqual(await query(ports,session,input),value);
    const R7={http:3,...totals(trace)};
    assert.equal(tail.rows_written,0);
    assert.equal(R7.rows_written,0);
    assert.ok(tail.rows_read<R7.rows_read);
    console.log(JSON.stringify({profile:'r7-tail-activity-policy-pulse',route,R7,tail,...(process.env.R7_SQL_TRACE==='1'?{trace}:{})}));
  }
});

test('R7 E1 locale inventory: removed source preflight and no-source tradeoff',async t=>{
  const {raw,db,trace}=await station(t),h=harness(),locales=new D1RecipientLocales(db);
  const locale={locale:'ru',role:'client'};
  const entries=await Promise.all(Array.from({length:32},async(_,index)=>{
    const userId=`synthetic-${index}`;
    return raw.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1)').bind(await locales.key(userId,'client'),(await import('../dist/infrastructure/d1/d1-codec.js')).pack({...locale,userId}));
  }));
  await raw.batch(entries);
  assert.equal((await locales.all()).length,32);
  const tail=totals(trace),tailTrace=trace.splice(0);
  // Completed R7 query, retained here only as the comparison arm.
  const [before]=await db.batch([db.prepare(`WITH live(present) AS MATERIALIZED (
    SELECT EXISTS(SELECT 1 FROM chat_messages WHERE photo_ids_payload<>'{"version":1,"value":["null"]}' AND original<>'')
  ) SELECT 'no-translation-source' AS setting_key,'' AS value_payload FROM live WHERE present=0
    UNION ALL SELECT setting_key,value_payload FROM live CROSS JOIN infrastructure_settings
    WHERE present=1 AND setting_key GLOB 'recipient-locale:*'`)]);
  assert.deepEqual(before.results,[{setting_key:'no-translation-source',value_payload:''}]);
  const R7=totals(trace);assert.ok(R7.rows_read<tail.rows_read);
  assert.equal(tail.rows_written,0);
  console.log(JSON.stringify({profile:'r7-translation-locale-no-source',R7,tail,baselineTrace:trace,tailTrace}));
  assert.equal(Object.keys(h.repository.state.messages).length,0);
});
