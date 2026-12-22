import assert from 'node:assert/strict';
import test from 'node:test';
import {harness} from './f2-harness.mjs';
import {scope} from './f2-fixtures.mjs';
import {query} from '../dist/application/queries.js';
import {publicBuilding} from '../dist/domain/marketplace.js';
import {checkedGeocodingResult} from '../dist/application/geocoding.js';
import {NominatimGeocoding} from '../dist/infrastructure/geocoding/nominatim-geocoding.js';
import {D1RequestLimits} from '../dist/infrastructure/d1/d1-request-limits.js';
import {D1GeocodingCache} from '../dist/infrastructure/d1/d1-geocoding-cache.js';
import {LocalDatabase} from './f3-d1-harness.mjs';
const point={latitude:12.9236,longitude:100.8825};
test('R66 D07 new/changed addresses require street and point; building is optional and legacy remains readable',async()=>{
  const h=harness(),draft={items:[scope(h.fixture)],cep:1000n,publicAddress:'Soi 12, Pattaya, Chon Buri, 20150',address:'PRIVATE FLOOR 7 ROOM 17',point,details:{floor:'7',unit:'17'}};
  const invalidItems=structuredClone(draft.items);
  for(const item of invalidItems)for(const [key,ids] of Object.entries(item.photos))item.photos[key]=ids.map(id=>`negative-address:${id}`);
  await h.reject('client:client',{type:'new_job',id:'missing',draft:{...draft,items:invalidItems,point:undefined}},'InvalidScope');
  await h.reject('client:client',{type:'new_job',id:'missing',draft:{...draft,items:invalidItems,publicAddress:''}},'InvalidScope');
  await h.ok('client:client',{type:'new_job',id:'address',draft});assert.deepEqual(h.repository.state.jobs.address.draft.point,point);
  await h.reject('client:client',{type:'edit_draft',jobId:'address',draft:{...draft,details:{building:' '}}},'InvalidScope');
  await h.reject('client:client',{type:'edit_draft',jobId:'address',draft:{...draft,point:undefined}},'InvalidScope');
  delete h.repository.state.jobs.address.draft.point;
  const old=await query(h.repository,h.ports.auth,h.clock,'client:client',{type:'job',jobId:'address'},h.ports);assert.equal(old.ok,true);assert.equal(old.value.job.point,undefined);
  await h.reject('client:client',{type:'publish_job',jobId:'address'},'InvalidScope');
  await h.ok('client:client',{type:'edit_draft',jobId:'address',draft});await h.ok('client:client',{type:'publish_job',jobId:'address'});
});
test('R50 D07 guest and admitted master share public building/point without private/legacy fields; reservation does not grant private scope',async()=>{
  const h=harness(),draft={items:[scope(h.fixture)],cep:1000n,publicAddress:'Thap Phraya Soi 5, Pattaya, Chon Buri, 20150',address:'PRIVATE FULL ADDRESS',point,details:{building:'PUBLIC BUILDING 12',floor:'PRIVATE FLOOR',unit:'PRIVATE UNIT',legacyAddress:'PRIVATE LEGACY'}};
  await h.ok('client:client',{type:'new_job',id:'address',draft});await h.ok('client:client',{type:'publish_job',jobId:'address'});
  const read=(session,input)=>query(h.repository,h.ports.auth,h.clock,session,input,h.ports);
  for(const session of ['', 'master:master']){const result=await read(session,{type:'job',jobId:'address'});assert.equal(result.ok,true);assert.equal(result.value.job.building,draft.details.building);assert.deepEqual(result.value.job.point,point);assert.equal(result.value.job.details,undefined);assert.equal(result.value.job.address,null);assert.ok(!JSON.stringify(result.value,(_,value)=>typeof value==='bigint'?String(value):value).includes('PRIVATE'));}
  const guestJob=await read('',{type:'job',jobId:'address'});assert.deepEqual(guestJob.value.job.items,[]);assert.equal(guestJob.value.job.chatId,null);
  const masterJob=await read('master:master',{type:'job',jobId:'address'});assert.deepEqual(masterJob.value.job.items,draft.items);
  const guest=await read('',{type:'public_jobs'}),feed=await read('master:master',{type:'feed'});assert.equal(guest.value.jobs[0].building,feed.value.jobs[0].building);assert.deepEqual(guest.value.jobs[0].point,point);
  await h.reserved('address');assert.equal((await read('',{type:'job',jobId:'address'})).ok,false);
  const reserved=await read('master:master',{type:'job',jobId:'address'});assert.equal(reserved.value.job.details,undefined);assert.equal(reserved.value.job.address,null);
  await h.ok('client:client',{type:'cash',jobId:'address'});assert.equal((await read('master:master',{type:'job',jobId:'address'})).value.job.details.floor,'PRIVATE FLOOR');
});
test('R50 D07 one versioned direct/reverse geocoder normalizes EN/RU and TH without fake geography, separates building and caches results larger than a field',async t=>{
  const db=new LocalDatabase();t.after(()=>db.close());let now=100000;const calls=[];
  const provider=new NominatimGeocoding('https://nominatim.openstreetmap.org/reverse',new D1RequestLimits(db,{geocoding:{requests:10,windowMs:1000,concurrent:1,minSpacingMs:0}},()=>now),new D1GeocodingCache(db),60000,async url=>{
    calls.push(new URL(url));const th=new URL(url).searchParams.get('accept-language')==='th';const object={lat:'12.9236',lon:'100.8825',address:th?{road:'ซอยทัพพระยา 5',city:'พัทยา',state:'ชลบุรี',postcode:'20150',building:'อาคารทดสอบ',house_number:'12',room:'PRIVATE'}:{road:'Thappraya Soi 5',city:'Pattaya',state:'Chonburi',postcode:'20150',building:'TEST BUILDING '.repeat(15).trim(),house_number:'12',floor:'PRIVATE',country:'PRIVATE COUNTRY'}};return Response.json(new URL(url).pathname.endsWith('/search')?[object]:object);
  });
  const first=await provider.reverse(point,'ru');assert.equal(first.ok,true);assert.equal(first.value.publicAddress,'Thap Phraya Soi 5, Pattaya, Chon Buri, 20150');assert.ok(first.value.building.endsWith('12'));assert.ok(!JSON.stringify(first.value).includes('PRIVATE'));
  assert.deepEqual(await provider.reverse(point,'en'),first);assert.equal(calls.length,1);assert.equal(calls[0].searchParams.get('accept-language'),'en');
  now++;const found=await provider.search('TEST PUBLIC PLACE','en');assert.equal(found.ok,true);assert.deepEqual(found.value.point,point);assert.ok(JSON.stringify(found.value).length>240);assert.deepEqual(await provider.search('TEST PUBLIC PLACE','ru'),found);
  const thai=await provider.reverse(point,'th');assert.equal(thai.ok,true);assert.equal(thai.value.publicAddress,'ซอยทัพพระยา 5, พัทยา, ชลบุรี, 20150');assert.equal(thai.value.building,'อาคารทดสอบ 12');
});

test('D07 public building cannot carry explicit private unit or floor markers',async()=>{
  const h=harness(),draft={items:[scope(h.fixture)],cep:1000n,publicAddress:'Soi 12, Pattaya',address:'PRIVATE ADDRESS',point,details:{building:'TEST BUILDING 12'}};
  await h.ok('client:client',{type:'new_job',id:'address',draft});
  for(const building of ['Building 12, floor 7','Hotel, room 17','Condo, unit #12','Hotel, этаж 7','Hotel, ห้อง 12']){
    assert.equal(publicBuilding({building}),undefined);
    await h.reject('client:client',{type:'edit_draft',jobId:'address',draft:{...draft,details:{building}}},'InvalidScope');
  }
  assert.equal(publicBuilding(draft.details),'TEST BUILDING 12');
  assert.deepEqual(checkedGeocodingResult({ok:true,value:{publicAddress:'Soi 12, Pattaya',building:'Hotel, room 17'}}),{ok:true,value:{publicAddress:'Soi 12, Pattaya'}});
  assert.equal(checkedGeocodingResult({ok:true,value:{publicAddress:'Main Road, floor 7'}}).ok,false);
});
