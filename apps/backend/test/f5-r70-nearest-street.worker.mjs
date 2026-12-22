import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import test from 'node:test';
import {getPlatformProxy, unstable_splitSqlQuery} from 'wrangler';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1GeocodingCache} from '../dist/infrastructure/d1/d1-geocoding-cache.js';
import {D1RequestLimits} from '../dist/infrastructure/d1/d1-request-limits.js';
import {NominatimGeocoding} from '../dist/infrastructure/geocoding/nominatim-geocoding.js';
import {handleHttp} from '../dist/transport/http-handler.js';
import {harness} from './f2-harness.mjs';
import {scope} from './f2-fixtures.mjs';

async function openProfile(candidate) {
  const platform = await getPlatformProxy({configPath: new URL('../wrangler.jsonc', import.meta.url).pathname, persist:false, remoteBindings:false, envFiles:[]});
  try {
    const raw = platform.env.DB, measurements = [];
    const db = {
      prepare: sql => raw.prepare(sql),
      async batch(statements) {
        const result = await raw.batch(statements);
        measurements.push(...result);
        return result;
      },
    };
    const migrations = new URL('../migrations/', import.meta.url);
    async function apply(name) {
      const statements = unstable_splitSqlQuery(await readFile(new URL(name, migrations), 'utf8'));
      assert.ok((await raw.batch(statements.map(sql => raw.prepare(sql)))).every(row => row.success), name);
    }
    const last = '0009_p01_addressed_work.sql';
    for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql') && name < last).sort()) await apply(name);
    const h = harness(), repository = new D1AtomicRepository(db);
    const point = {latitude: 12.934694, longitude: 100.8834771};
    await h.ok('client:client', {type:'new_job', id:'r70-draft', draft:{items:[scope(h.fixture)], cep:1000n,
      publicAddress:'Soi Pattaya 9, Pattaya City', address:'Soi Pattaya 9, Pattaya City', point}});
    assert.equal((await repository.transact('r70-seed', 'fixture', 'seed', 'return', state => {
      Object.assign(state, structuredClone(h.repository.state));
      return {ok:true, value:null};
    })).ok, true);
    await apply(last);
    await repository.read();
    let providerCalls=0;
    const fixture=async name=>JSON.parse(await readFile(new URL('./fixtures/r70-nearest-street/'+name+'.json',import.meta.url),'utf8'));
    const geocoding=new NominatimGeocoding('https://nominatim.openstreetmap.org/reverse',
      new D1RequestLimits(db,{geocoding:{requests:1,windowMs:1000,concurrent:1,minSpacingMs:1000}}),
      new D1GeocodingCache(db),60000,async url=>{
        providerCalls++;
        const thai=url.searchParams.get('accept-language')==='th';
        return Response.json(await fixture(url.pathname.endsWith('/search')?'fresh-quick-search':url.searchParams.get('zoom')==='17'?(thai?'street-named-th':'fresh-quick-street'):(thai?'reverse-th':'reverse-en')));
      });
    const app={ports:{...h.ports,repository},core:h.core,photos:{},geocoding:candidate?{
      search:geocoding.searchWithNearbyStreet.bind(geocoding),reverse:geocoding.reverseWithNearbyStreet.bind(geocoding)
    }:geocoding};
    async function measure(label, query, token, expectedStatus) {
      measurements.length = 0;
      const response = await handleHttp({method:'POST', path:'/api/v1/queries',
        headers:{'content-type':'application/json', ...(token ? {authorization:`Bearer ${token}`} : {})},
        body:new TextEncoder().encode(JSON.stringify({query}))}, app);
      assert.equal(response.status, expectedStatus, label);
      for (const row of measurements) {
        assert.ok(Number.isSafeInteger(row.meta?.rows_read));
        assert.ok(Number.isSafeInteger(row.meta?.rows_written));
      }
      const rows_read = measurements.reduce((sum, row) => sum + row.meta.rows_read, 0);
      const rows_written = measurements.reduce((sum, row) => sum + row.meta.rows_written, 0);
      console.log(JSON.stringify({label, statements:measurements.length, rows_read, rows_written}));
      return {value:response.body.value, statements:measurements.length, rows_read, rows_written};
    }
    return {platform, measure, point, h, advance: () => new Promise(r=>setTimeout(r,1050)), providerCalls: () => providerCalls};
  } catch (error) {
    await platform.dispose();
    throw error;
  }
}


test('paired native D1 profile: building search and street relocalization',async ()=>{
  const report={};
  for(const [label, candidate] of [['R70',false],['candidate',true]]){
    const {platform,measure,point,advance,providerCalls}=await openProfile(candidate);
    const owner='client:client', common={jobId:'r70-draft'};
    const search={...common,type:'search_place',text:'Central Pattaya',locale:'en'};
    const rev={...common,type:'reverse_geocode',point};
    try{
      const results={};
      for(const [step,query] of [
        ['coldSearch',search],['warmSearch',{...search,locale:'ru'}],
        ['firstThai',{...rev,locale:'th'}],['firstEnglish',{...rev,locale:'en'}],
        ['warmThai',{...rev,locale:'th'}],['warmEnglish',{...rev,locale:'en'}],
      ]){
        const result=await measure(label+' '+step,query,owner,200);
        const {value,...stats}=result;
        assert.deepEqual(value.point,point);
        if(candidate)assert.doesNotMatch(value.publicAddress,/\b\d{5}\b/);
        results[step]=stats;
        await advance();
      }
      report[label]={results,provider_calls:providerCalls()};
    }finally{await platform.dispose();}
  }
  console.log('NATIVE_D1_PAIR '+JSON.stringify(report));
});
