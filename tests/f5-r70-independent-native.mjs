// Station-only native cost qualification. All data and external responses are synthetic;
// no remote DB, external HTTP, real FCM, or credentials.
import assert from 'node:assert/strict';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {getPlatformProxy, unstable_splitSqlQuery} from 'wrangler';
import {D1AtomicRepository} from '../apps/backend/dist/infrastructure/d1/d1-atomic-repository.js';
import {D1GeocodingCache} from '../apps/backend/dist/infrastructure/d1/d1-geocoding-cache.js';
import {D1RequestLimits} from '../apps/backend/dist/infrastructure/d1/d1-request-limits.js';
import {D1PushBindings} from '../apps/backend/dist/infrastructure/d1/d1-push-bindings.js';
import {NominatimGeocoding} from '../apps/backend/dist/infrastructure/geocoding/nominatim-geocoding.js';
import {registerPush} from '../apps/backend/dist/application/device-push.js';
import {pushIdentity} from '../apps/backend/dist/infrastructure/push-identity.js';
import {handleHttp} from '../apps/backend/dist/transport/http-handler.js';
import {harness} from '../apps/backend/test/f2-harness.mjs';
import {scope} from '../apps/backend/test/f2-fixtures.mjs';
const output=process.argv[2];assert.ok(output);
const platform=await getPlatformProxy({configPath:new URL('../apps/backend/wrangler.jsonc',import.meta.url).pathname,persist:false,remoteBindings:false,envFiles:[]});
try{
 const raw=platform.env.DB,measurements=[];
 const db={prepare:sql=>raw.prepare(sql),async batch(statements){const result=await raw.batch(statements);measurements.push(...result);return result;}};
 const migrations=new URL('../apps/backend/migrations/',import.meta.url);
 async function apply(name){const sql=unstable_splitSqlQuery(await readFile(new URL(name,migrations),'utf8'));assert.ok((await raw.batch(sql.map(text=>raw.prepare(text)))).every(row=>row.success),name);}
 const last='0009_p01_addressed_work.sql';
 for(const name of (await readdir(migrations)).filter(name=>name.endsWith('.sql')&&name<last).sort())await apply(name);
 const h=harness(),repository=new D1AtomicRepository(db),point={latitude:12.934694,longitude:100.8834771};
 await h.ok('client:client',{type:'new_job',id:'r70-draft',draft:{items:[scope(h.fixture)],cep:1000n,publicAddress:'Soi Pattaya 9, Pattaya City',address:'Soi Pattaya 9, Pattaya City',point}});
 assert.equal((await repository.transact('r70-seed','fixture','seed','return',state=>{Object.assign(state,structuredClone(h.repository.state));return {ok:true,value:null};})).ok,true);
 await apply(last);await repository.read();
 let providerCalls=0;
 const fixture=async name=>JSON.parse(await readFile(new URL('../apps/backend/test/fixtures/r70-nearest-street/'+name+'.json',import.meta.url),'utf8'));
 const geocoding=new NominatimGeocoding('https://nominatim.openstreetmap.org/reverse',new D1RequestLimits(db,{geocoding:{requests:1,windowMs:1000,concurrent:1,minSpacingMs:1000}}),new D1GeocodingCache(db),60000,async url=>{
   providerCalls++;const thai=url.searchParams.get('accept-language')==='th';
   return Response.json(await fixture(url.pathname.endsWith('/search')?'fresh-quick-search':url.searchParams.get('zoom')==='17'?(thai?'street-named-th':'fresh-quick-street'):(thai?'reverse-th':'reverse-en')));
 });
 const ports={...h.ports,repository},app={ports,core:h.core,photos:{},geocoding:{search:geocoding.searchWithNearbyStreet.bind(geocoding),reverse:geocoding.reverseWithNearbyStreet.bind(geocoding)}};
 async function measure(label,action){
   measurements.length=0;const value=await action();
   for(const row of measurements){assert.ok(Number.isSafeInteger(row.meta?.rows_read));assert.ok(Number.isSafeInteger(row.meta?.rows_written));}
   const stats={statements:measurements.length,rows_read:measurements.reduce((sum,row)=>sum+row.meta.rows_read,0),rows_written:measurements.reduce((sum,row)=>sum+row.meta.rows_written,0)};
   console.log(JSON.stringify({label,...stats}));return {value,...stats};
 }
 const address={},search={type:'search_place',jobId:'r70-draft',text:'Central Pattaya',locale:'en'},rev={type:'reverse_geocode',jobId:'r70-draft',point};
 for(const [label,query] of [['coldSearch',search],['warmSearch',{...search,locale:'ru'}],['firstThai',{...rev,locale:'th'}],['firstEnglish',{...rev,locale:'en'}],['warmThai',{...rev,locale:'th'}],['warmEnglish',{...rev,locale:'en'}]]){
   const {value,...stats}=await measure(label,()=>handleHttp({method:'POST',path:'/api/v1/queries',headers:{'content-type':'application/json',authorization:'Bearer client:client'},body:new TextEncoder().encode(JSON.stringify({query}))},app));
   assert.equal(value.status,200,label);assert.deepEqual(value.body.value.point,point);assert.doesNotMatch(value.body.value.publicAddress,/\b\d{5}\b/);address[label]=stats;await delay(1050);
 }
 const providerId='synthetic-local-fcm',bindingRepo=new D1PushBindings(db,providerId,'06'.repeat(32));
 ports.notifications={...ports.notifications,push:{provider:{providerId,notBefore:0,ready:async()=>true,send:async()=>{throw new Error('No provider call allowed');}},bindings:bindingRepo,auth:ports.auth,identity:pushIdentity}};
 const register=()=>registerPush(ports,'client:client','a'.repeat(64),'synthetic-unchanged-token');
 const first=await measure('push-first',register);assert.equal(first.value.ok,true);
 const push={first:{statements:first.statements,rows_read:first.rows_read,rows_written:first.rows_written}};
 let prior=0;
 for(const count of [0,25,100]){
   if(count>prior){
     for(let i=prior;i<count;i++)await h.ok('stranger:client',{type:'feedback',id:'unrelated-'+i,original:'Synthetic feedback'});
     assert.equal((await repository.transact('profile-feedback-'+count,'fixture','seed','return',state=>{
       state.feedback=structuredClone(h.repository.state.feedback);state.events=structuredClone(h.repository.state.events);return {ok:true,value:null};
     })).ok,true);prior=count;
   }
   const {value,...stats}=await measure('push-same-'+count,register);assert.deepEqual(value,first.value);push[count]=stats;
 }
 await writeFile(output,JSON.stringify({address,providerCalls,push},null,2)+'\n');
}finally{await platform.dispose();}
