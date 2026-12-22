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

test('R70 local Workerd native D1: information and address lookups only', async t => {
  const platform = await getPlatformProxy({configPath: new URL('../wrangler.jsonc', import.meta.url).pathname,
    persist: false, remoteBindings: false, envFiles: []});
  t.after(() => platform.dispose());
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
  const point = {latitude: 12.9351487, longitude: 100.8837672};
  await h.ok('client:client', {type:'new_job', id:'r70-draft', draft:{items:[scope(h.fixture)], cep:1000n,
    publicAddress:'Soi Pattaya 9, Pattaya City', address:'Soi Pattaya 9, Pattaya City', point}});
  assert.equal((await repository.transact('r70-seed', 'fixture', 'seed', 'return', state => {
    Object.assign(state, structuredClone(h.repository.state));
    return {ok:true, value:null};
  })).ok, true);
  await apply(last);
  await repository.read();
  let now = 100000, providerCalls = 0;
  const geocoding = new NominatimGeocoding('https://nominatim.openstreetmap.org/reverse',
    new D1RequestLimits(db, {geocoding:{requests:1, windowMs:1000, concurrent:1, minSpacingMs:1000}}, () => now),
    new D1GeocodingCache(db), 60000, async url => {
      providerCalls++;
      const street = {category:'highway', type:'residential', addresstype:'residential',
        lat:String(point.latitude), lon:String(point.longitude), namedetails:{name:'ซอยพัทยา 9'},
        address:{road:'Soi Pattaya 9', city:'Pattaya City'}};
      return Response.json(url.pathname.endsWith('/search') ? [street] : street);
    }, 1000, () => now);
  const app = {ports:{...h.ports, repository}, core:h.core, photos:{}, geocoding};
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
    return {value:response.body.value, rows_written};
  }
  const information = {type:'information', catalogKey:'test-catalog:1', targets:[], locale:'ru'};
  const client = await measure('information client', information, 'client:client', 200);
  const master = await measure('information master', information, 'master:master', 200);
  assert.ok(client.value.blocks.some(block => block.id === 'rule:safe-client'));
  assert.ok(client.value.blocks.some(block => block.id === 'rule:packaging'));
  assert.ok(!client.value.blocks.some(block => block.id === 'rule:compatibility'));
  assert.ok(master.value.blocks.some(block => block.id === 'rule:compatibility'));
  assert.ok(!master.value.blocks.some(block => ['rule:safe-client','rule:packaging'].includes(block.id)));
  const context = await measure('information contextual master', {...information, locale:'th',
    targets:[{categoryId:'air', entityId:'air-service', scenarioId:'air-service:service'}]}, 'master:master', 200);
  assert.ok(context.value.blocks.some(block => block.id === 'rule:air'));
  const catalog = h.repository.state.published[information.catalogKey];
  for (const result of [client, master, context]) {
    assert.equal(result.rows_written, 0);
    const ids = result.value.blocks.map(block => block.id);
    assert.deepEqual(ids, [...new Set(ids)].sort((a,b) => catalog.blocks.findIndex(block => block.id === a) - catalog.blocks.findIndex(block => block.id === b)));
  }
  assert.equal((await measure('information guest', information, '', 401)).rows_written, 0);
  const reverse = {type:'reverse_geocode', jobId:'r70-draft', point, locale:'en'};
  const search = {type:'search_place', jobId:'r70-draft', text:'Soi Pattaya 9', locale:'en'};
  const owner = 'client:client';
  const coldReverse = await measure('reverse cold', reverse, owner, 200);
  assert.ok(coldReverse.rows_written > 0);
  assert.equal(coldReverse.value.building, undefined);
  const warmReverse = await measure('reverse warm RU', {...reverse, locale:'ru'}, owner, 200);
  assert.equal(warmReverse.rows_written, 0);
  assert.deepEqual(warmReverse.value, coldReverse.value);
  assert.equal((await measure('search limited', search, owner, 429)).rows_written, 0);
  now += 1000;
  const coldSearch = await measure('search cold', search, owner, 200);
  assert.ok(coldSearch.rows_written > 0);
  const warmSearch = await measure('search warm RU', {...search, locale:'ru'}, owner, 200);
  assert.equal(warmSearch.rows_written, 0);
  assert.deepEqual(warmSearch.value, coldSearch.value);
  assert.deepEqual(coldSearch.value.point, point);
  assert.equal(providerCalls, 2);
});
