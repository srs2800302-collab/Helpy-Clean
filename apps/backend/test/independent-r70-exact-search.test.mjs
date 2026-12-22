import test from 'node:test';
import assert from 'node:assert/strict';
import {harness} from './f2-harness.mjs';
import {scope} from './f2-fixtures.mjs';
import {handleHttp} from '../dist/transport/http-handler.js';
const point={latitude:12.934694,longitude:100.8834771};
const answer={point,publicAddress:'Soi Pattaya 9, Pattaya City',building:'Synthetic Building'};
async function setup(){
 const h=harness();
 await h.ok('client:client',{type:'new_job',id:'job',draft:{items:[scope(h.fixture)],cep:1000n,publicAddress:'Synthetic Road',address:'Synthetic Road',point}});
 const app={ports:h.ports,core:h.core,photos:{},geocoding:{}};
 const post=type=>handleHttp({method:'POST',path:'/api/v1/queries',headers:{'content-type':'application/json',authorization:'Bearer client:client'},body:new TextEncoder().encode(JSON.stringify({query:{type,jobId:'job',locale:'en',...(type==='search_place'?{text:'Synthetic Building'}:{point})}}))},app);
 return {h,app,post};
}
for (const type of ['reverse_geocode','search_place']) test('exact R70 '+type+' rejects deactivated role during lookup',async()=>{
 const {h,app,post}=await setup(); let start,finish; const begun=new Promise(r=>start=r),release=new Promise(r=>finish=r);
 const wait=async()=>{start();await release;return {ok:true,value:type==='search_place'?answer:{publicAddress:answer.publicAddress,building:answer.building}}};
 app.geocoding={reverse:wait,search:wait};
 const pending=post(type);await begun;
 h.repository.state.users.client.clientActive=false;
 finish();const result=await pending;
 assert.equal(result.status,422);assert.equal(result.body.error.code,'RoleInactive');
});
test('exact R70 search_place rejects malformed replacement geocoder envelopes',async()=>{
 const {app,post}=await setup(); const statuses=[];
 for (const result of [{ok:'true',value:answer},{ok:true,value:{...answer,unexpected:'SYNTHETIC'}},null,{ok:true,value:{...answer,point:{...point,other:'SYNTHETIC'}}},{ok:true,value:{...answer,verifiedInput:'untrusted'}},{ok:false,error:{code:'unknown',detail:'SYNTHETIC'}}]){
  app.geocoding={search:async()=>result}; statuses.push((await post('search_place')).status);
 }
 assert.deepEqual(statuses,[503,503,503,503,503,503]);
});

test('R70 search checks inactive role before provider call',async()=>{
 const {h,app,post}=await setup();let calls=0;
 app.geocoding={search:async()=>{calls++;return {ok:true,value:answer};}};
 h.repository.state.users.client.clientActive=false;
 assert.equal((await post('search_place')).status,422);
 assert.equal(calls,0);
});
