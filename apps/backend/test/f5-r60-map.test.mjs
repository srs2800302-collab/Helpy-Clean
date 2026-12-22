import assert from 'node:assert/strict';
import test from 'node:test';
import { mapConfiguration } from '../dist/infrastructure/geocoding/map-configuration.js';

test('F5 R60 UX-18 service area center/zoom are validated configuration, independent of tile/geocoder provider',()=>{
  const config={MAP_INITIAL_LATITUDE:'12.9236',MAP_INITIAL_LONGITUDE:'100.8825',MAP_INITIAL_ZOOM:'13'};
  assert.deepEqual(mapConfiguration(config).initialCenter,{latitude:12.9236,longitude:100.8825});
  assert.equal(mapConfiguration(config).initialZoom,13);
  for(const invalid of [{...config,MAP_INITIAL_LATITUDE:''},{...config,MAP_INITIAL_LATITUDE:'NaN'},{...config,MAP_INITIAL_LONGITUDE:'181'},{...config,MAP_INITIAL_ZOOM:'20'},{MAP_INITIAL_LATITUDE:'12'}])assert.equal(mapConfiguration(invalid),null);
});
