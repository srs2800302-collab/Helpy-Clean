import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { scope } from './f2-fixtures.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { handleHttp } from '../dist/transport/http-handler.js';
import { D1RequestLimits } from '../dist/infrastructure/d1/d1-request-limits.js';
import { D1GeocodingCache } from '../dist/infrastructure/d1/d1-geocoding-cache.js';
import { NominatimGeocoding } from '../dist/infrastructure/geocoding/nominatim-geocoding.js';

const point = { latitude: 13.7563, longitude: 100.5018 };
const rule = { geocoding: { requests: 1, windowMs: 1000, concurrent: 1, minSpacingMs: 1000 } };
const response = () => Response.json({ display_name: 'PRIVATE FULL PROVIDER ADDRESS', address: {
  city: 'Bangkok', road: 'Main Street', building: 'PUBLIC HOTEL', house_number: '12', floor: '17', room: 'PRIVATE UNIT',
} });
async function setup(t, transport = async () => response(), timeout = 1000) {
  const h = harness(), db = new LocalDatabase(); t.after(() => db.close()); let now = 100000;
  const draft = { items: [scope(h.fixture)], cep: 1000n, publicAddress: 'Bangkok, Main Street', address: 'PRIVATE ROOM', point, details: { building: 'Synthetic building', unit: 'PRIVATE UNIT' } };
  await h.ok('client:client', { type: 'new_job', id: 'job', draft });
  const provider = new NominatimGeocoding('https://nominatim.openstreetmap.org/reverse', new D1RequestLimits(db, rule, () => now), new D1GeocodingCache(db), 60000, transport, timeout, () => now);
  const app = { ports: h.ports, core: h.core, photos: {}, geocoding: provider };
  const post = async (input = { type: 'reverse_geocode', jobId: 'job', point, locale: 'en' }, token = 'client:client') => handleHttp({ method: 'POST', path: '/api/v1/queries',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: new TextEncoder().encode(JSON.stringify({ query: input })) }, app);
  return { h, db, draft, provider, app, post, advance: ms => { now += ms; } };
}

test('F5 ADR-02/04/09 API-13 reverse-geocoding sends only point/locale, projects district/street, caches and obeys the shared public limit', async t => {
  const calls = [];
  const f = await setup(t, async (url, options) => { calls.push({ url: String(url), options }); return response(); });
  const before = await f.h.repository.read();
  assert.equal((await f.post(undefined, '')).status, 401); assert.equal((await f.post(undefined, 'stranger:client')).status, 403);
  const malformed = { type: 'reverse_geocode', jobId: 'job', point: { ...point, unit: 'PRIVATE UNIT' }, locale: 'en' };
  assert.equal((await f.post(malformed)).status, 400); assert.equal(calls.length, 0);
  const result = await f.post(); assert.equal(result.status, 200); assert.equal(result.body.value.publicAddress, 'Main Street, Bangkok');
  assert.equal(result.body.value.building, 'PUBLIC HOTEL 12');
  assert.deepEqual(result.body.value.point, point);
  for (const call of calls) {
    const url = new URL(call.url); assert.deepEqual([...url.searchParams.keys()].sort(), ['accept-language','addressdetails','format','lat','lon','namedetails'].sort());
    assert.equal(url.searchParams.get('lat'), String(point.latitude)); assert.equal(url.searchParams.get('lon'), String(point.longitude));
    assert.equal(call.options.redirect, 'error'); assert.equal(call.options.headers.authorization, undefined); assert.match(call.options.headers['user-agent'], /HELPY/);
    assert.ok(!JSON.stringify(call).includes('PRIVATE'));
  }
  assert.ok(!JSON.stringify(result.body).includes('PRIVATE'));
  assert.equal((await f.post()).status, 200); assert.equal(calls.length, 1);
  const different = { type: 'reverse_geocode', jobId: 'job', point: { ...point, latitude: 14 }, locale: 'en' };
  assert.equal((await f.post(different)).status, 429); assert.equal(calls.length, 1);
  f.advance(1000); assert.equal((await f.post(different)).status, 200); assert.equal(calls.length, 2);
  assert.deepEqual(await f.h.repository.read(), before);
  const rows = f.db.sqlite.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key LIKE 'geocoding:%'").all();
  assert.ok(rows.every(row => !row.value_payload.includes('PRIVATE') && !row.value_payload.includes('latitude')));
});

test('F5 ADR-03/09 geocoder faults and response limits leave the confirmed point and draft unchanged', async t => {
  for (const [name, transport] of [
    ['timeout', async () => new Promise(() => {})],
    ['malformed', async () => Response.json({ display_name: 'PRIVATE NAME WITHOUT COARSE FIELDS' })],
    ['redirect', async () => new Response(null, { status: 307 })],
    ['oversize', async () => new Response('x'.repeat(65537))],
  ]) {
    const f = await setup(t, transport, 20), before = await f.h.repository.read();
    const result = await f.post(); assert.equal(result.status, 503, name); assert.deepEqual(await f.h.repository.read(), before, name);
  }
});

test('D07 direct and reverse use published locale names, omit private and non-address components, and share RU/EN cache', async t => {
  const calls = [];
  const f = await setup(t, async url => {
    const search = url.pathname.endsWith('/search');
    calls.push(url.searchParams.get('accept-language'));
    const value = {lat:'13.7',lon:'100.5', category:'shop', type:'mall', addresstype:'shop', name:'ศูนย์การค้าทดสอบ', namedetails:{name:'ศูนย์การค้าทดสอบ','name:en':'Sample Mall','name:th':'ศูนย์การค้าทดสอบ'}, address:{
      road:'ซอยทดสอบ', 'road:en':'Sample Soi', city:'เมืองทดสอบ', 'city:en':'Sample City', province:'จังหวัดทดสอบ', 'province:en':'Sample Province', postcode:'12345', country:'Thailand', floor:'private', room:'private', house_number:'12',
    }};
    if (url.searchParams.get('q') === 'Other') return Response.json([{...value, category:'highway',type:'residential',addresstype:'road', name:'7P28+R9', address:{road:'ซอยอื่น', city:'เมืองอื่น', house_number:'13.7, 100.5', building:'7P28+R9'}}]);
    return Response.json(search ? [value] : value);
  });
  const publicAddress = 'Sample Soi, Sample City, Sample Province, 12345', building = 'ศูนย์การค้าทดสอบ 12';
  const english = await f.provider.reverse(point,'en');
  assert.deepEqual(english.value,{publicAddress,building});
  assert.deepEqual(await f.provider.reverse(point,'ru'),english);
  assert.deepEqual(calls,['en']);
  f.advance(1000);
  const direct = await f.provider.search('Sample Mall','ru');
  assert.deepEqual(direct.value,{publicAddress,building,point:{latitude:13.7,longitude:100.5},verifiedInput:'building'});
  f.advance(1000);
  assert.deepEqual((await f.provider.reverse(point,'th')).value,{publicAddress:'ซอยทดสอบ, เมืองทดสอบ, จังหวัดทดสอบ, 12345',building:'ศูนย์การค้าทดสอบ 12'});
  f.advance(1000);
  assert.equal((await f.provider.search('Other','en')).error.code,'InfrastructureUnavailable');
  assert.deepEqual(calls,['en','en','th','en']);
});

test('R66 distinguishes accommodation, ordinary POIs, and ambiguous results using the same address normalizer',async t=>{
  const f=await setup(t,async url=>{
    const thai=url.searchParams.get('accept-language')==='th';
    const place={lat:'12.9',lon:'100.8',category:'tourism',type:'guest_house',addresstype:'tourism',name:'Aya Place',address:{tourism:'Aya Place',road:thai?'ซอยทัพพระยา 5':'Thap Phraya Soi 5',city:thai?'พัทยา':'Pattaya',state:thai?'ชลบุรี':'Chon Buri'}};
    switch(url.searchParams.get('q')){
      case 'Aya Place':return Response.json([place]);
      case 'Park':return Response.json([{...place,category:'leisure',type:'park',addresstype:'leisure',name:'Park'}]);
      case 'Ambiguous':return Response.json([place,{...place,lat:'12.95'}]);
      case 'Missing':return Response.json([]);
      default:return Response.json(place);
    }
  });
  assert.equal((await f.provider.search('Aya Place','ru')).value.building,'Aya Place');
  f.advance(1000);assert.equal((await f.provider.reverse(point,'th')).value.building,'Aya Place');
  f.advance(1000);assert.equal((await f.provider.search('Park','ru')).value.building,undefined);
  f.advance(1000);assert.equal((await f.provider.search('Ambiguous','ru')).ok,false);
  f.advance(1000);assert.equal((await f.provider.search('Missing','ru')).ok,false);
});

test('F5 API-05 ADR-03 geocoder completion cannot return revoked access or overwrite a concurrently edited draft', async t => {
  for (const mode of ['revoked', 'edited']) {
    let begin, finish; const started = new Promise(resolve => { begin = resolve; }), released = new Promise(resolve => { finish = resolve; });
    const f = await setup(t, async () => { begin(); await released; return response(); });
    const pending = f.post(); await started;
    if (mode === 'revoked') {
      const authenticate = f.h.ports.auth.authenticate;
      f.h.ports.auth.authenticate = async session => session === 'client:client' ? { ok: false, error: { code: 'Unauthorized', detail: 'Unauthorized' } } : authenticate(session);
    } else await f.h.ok('client:client', { type: 'edit_draft', jobId: 'job', draft: { ...f.draft, address: 'NEW PRIVATE MANUAL ADDRESS' } });
    finish(); const result = await pending; assert.equal(result.status, mode === 'revoked' ? 401 : 409);
    assert.ok(!JSON.stringify(result.body).includes('Main Street'));
  }
});

test('R70 Soi Pattaya 9 is a road, not a residential building, in direct and reverse lookups', async t => {
  const road = {
    lat: '12.9351487', lon: '100.8837672',
    category: 'highway', type: 'residential', addresstype: 'residential',
    name: 'ซอยพัทยา 9', namedetails: {name: 'ซอยพัทยา 9', 'name:en': 'Soi Pattaya 9'},
    address: {road: 'ซอยพัทยา 9', 'road:en': 'Soi Pattaya 9', city: 'เมืองพัทยา', 'city:en': 'Pattaya City'},
  };
  const f = await setup(t, async url => Response.json(url.pathname.endsWith('/search') ? [road] : road));
  assert.deepEqual((await f.provider.reverse(point, 'th')).value, {publicAddress: 'ซอยพัทยา 9, เมืองพัทยา'});
  f.advance(1000);
  assert.deepEqual((await f.provider.search('Soi Pattaya 9', 'en')).value, {
    publicAddress: 'Soi Pattaya 9, Pattaya City', point: {latitude: 12.9351487, longitude: 100.8837672}, verifiedInput:'street',
  });
  f.advance(1000);
  road.address = {city: 'เมืองพัทยา', 'city:en': 'Pattaya City'};
  assert.equal((await f.provider.reverse(point, 'en')).ok, false);
});

test('F5 API-02 invalid replacement geocoder results never become a successful address or disclose provider payload', async t => {
  const f = await setup(t), before = await f.h.repository.read();
  for (const value of [null, { ok: 'true', value: { publicAddress: 'PRIVATE PROVIDER PAYLOAD' } }, { ok: true, value: {} },
    { ok: true, value: { publicAddress: 'valid street', secret: 'PRIVATE PROVIDER PAYLOAD' } }, { ok: false, error: { code: 'unknown', detail: 'PRIVATE PROVIDER PAYLOAD' } }]) {
    f.app.geocoding = { async reverse() { return value; } };
    const result = await f.post(); assert.equal(result.status, 503); assert.ok(!JSON.stringify(result.body).includes('PRIVATE PROVIDER PAYLOAD'));
    assert.deepEqual(await f.h.repository.read(), before);
  }
});

test('R70 correction ADR-01 verifies source street and building alias separately from the nearest-street projection', async t=>{
  let calls=0;
  const db=new LocalDatabase();t.after(()=>db.close());
  const provider=new NominatimGeocoding('https://nominatim.openstreetmap.org/reverse',
    new D1RequestLimits(db,rule,Date.now),new D1GeocodingCache(db),60000,async url=>{
      calls++;
      const mall={lat:'12.934694',lon:'100.8834771',category:'shop',type:'mall',addresstype:'shop',
        name:'ศูนย์การค้าทดสอบ',namedetails:{name:'ศูนย์การค้าทดสอบ','name:en':'Sample Mall'},
        address:{road:'Pattaya Sai Song Road',city:'Pattaya City',province:'Chon Buri Province',house_number:'12',postcode:'20210',floor:'PRIVATE',room:'PRIVATE'}};
      const street={category:'highway',type:'residential',address:{road:'Soi Pattaya 9',city:'Pattaya City',province:'Chon Buri Province',postcode:'20210'}};
      return Response.json(url.pathname.endsWith('/search')?[mall]:street);
    },5000,Date.now);
  for(const [input,match] of [['Pattaya Sai Song Road, Sample Mall','street_and_building'],['Sample Mall','building'],['ศูนย์การค้าทดสอบ','building'],['Unrelated Road, Sample Mall',undefined],['PRIVATE',undefined]]){
    const found=await provider.searchWithNearbyStreet(input,'en');
    assert.equal(found.ok,true,input);
    assert.deepEqual(found.value.point,{latitude:12.934694,longitude:100.8834771});
    assert.equal(found.value.publicAddress,'Soi Pattaya 9, Pattaya City, Chon Buri Province');
    assert.equal(found.value.building,'ศูนย์การค้าทดสอบ 12');
    assert.equal(found.value.verifiedInput,match,input);
    assert.ok(!JSON.stringify(found).includes('PRIVATE'));
    const count=calls;assert.deepEqual(await provider.searchWithNearbyStreet(input,'ru'),found);assert.equal(calls,count);
    await new Promise(resolve=>setTimeout(resolve,1100));
  }
});
