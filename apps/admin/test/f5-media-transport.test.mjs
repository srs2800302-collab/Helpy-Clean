import assert from 'node:assert/strict';
import test from 'node:test';
import { BrowserApi } from '../src/infrastructure/browser-api.ts';

test('F5 API-02/09 Admin photo read reuses bounded authenticated transport and rejects unsafe media responses', async () => {
  for (const variant of ['valid', 'cache', 'mime', 'large', 'redirect']) {
    let observed;
    const api = new BrowserApi(async (path, options) => {
      observed = { path, options };
      const bytes = Buffer.from(variant === 'large' ? 'x'.repeat(129) : 'RIFF0000WEBP');
      return new Response(bytes, { status: variant === 'redirect' ? 307 : 200, headers: {
        'content-type': variant === 'mime' ? 'image/png' : 'image/webp', ...(variant === 'cache' ? {} : { 'cache-control': 'private, no-store' }),
      } });
    }, 10000, 128);
    api.open('synthetic-session');
    if (variant === 'valid') assert.equal((await api.photo('photo:id/one')).byteLength, 12);
    else await assert.rejects(api.photo('photo:id/one'), error => error.kind === 'invalid');
    assert.equal(observed.path, '/api/v1/photos/photo%3Aid%2Fone'); assert.equal(observed.options.method, 'GET');
    assert.equal(observed.options.redirect, 'error'); assert.equal(observed.options.cache, 'no-store');
    assert.equal(observed.options.headers.authorization, 'Bearer synthetic-session'); assert.equal(observed.options.body, undefined);
  }
});

test('F5 API-01/03 Admin photo PUT shares transport, detaches source/reference and checks confirmed metadata',async()=>{
  const expected={kind:'chat',id:'support'},source=new Uint8Array([1,2,3]),reference={...expected};let observed,finish;
  const api=new BrowserApi(async(path,options)=>{observed={path,options};await new Promise(resolve=>{finish=resolve;});return Response.json({ok:true,value:{id:'photo:id/one',ownerId:'super',format:'image/webp',businessRef:expected,present:true}});});
  api.open('synthetic-session');const pending=api.uploadPhoto('photo:id/one','original-upload-operation',reference,'image/png',source);
  source[0]=255;reference.id='changed';assert.deepEqual([...observed.options.body],[1,2,3]);assert.equal(observed.options.headers['x-business-ref-id'],'support');finish();
  assert.equal((await pending).businessRef.id,'support');assert.equal(observed.path,'/api/v1/photos/photo%3Aid%2Fone');assert.equal(observed.options.method,'PUT');
  assert.equal(observed.options.redirect,'error');assert.equal(observed.options.cache,'no-store');assert.equal(observed.options.headers.authorization,'Bearer synthetic-session');assert.equal(observed.options.headers['idempotency-key'],'original-upload-operation');
  for(const value of [null,{id:'wrong',ownerId:'super',format:'image/webp',businessRef:expected,present:true},{id:'photo',ownerId:'super',format:'image/webp',businessRef:expected,present:false}]){
    const invalid=new BrowserApi(async()=>Response.json({ok:true,value}));await assert.rejects(invalid.uploadPhoto('photo','operation',expected,'image/png',new Uint8Array([1])),error=>error.kind==='invalid'&&error.outcomeUnknown);
  }
});

test('F5 API-02 Admin rejects invalid source before PUT and preserves uncertain transport outcomes for media',async()=>{
  let calls=0;const api=new BrowserApi(async()=>{calls++;throw new TypeError('Lost PUT response');});
  for(const [mime,bytes] of [['image/gif',new Uint8Array([1])],['image/png',new Uint8Array()],['image/png',new Uint8Array(10485761)]])await assert.rejects(api.uploadPhoto('photo','operation',{kind:'chat',id:'support'},mime,bytes),error=>error.kind==='invalid'&&!error.outcomeUnknown);
  assert.equal(calls,0);await assert.rejects(api.uploadPhoto('photo','operation',{kind:'chat',id:'support'},'image/png',new Uint8Array([1])),error=>error.kind==='network'&&error.outcomeUnknown);assert.equal(calls,1);
  const timeout=new BrowserApi(async()=>new Promise(()=>{}),10000,1024,undefined,'isolated-admin',5);
  await assert.rejects(timeout.uploadPhoto('photo','operation',{kind:'chat',id:'support'},'image/png',new Uint8Array([1])),error=>error.kind==='timeout'&&error.outcomeUnknown);
});
