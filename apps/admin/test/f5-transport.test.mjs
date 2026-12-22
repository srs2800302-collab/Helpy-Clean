import assert from 'node:assert/strict';
import test from 'node:test';
import { BrowserApi } from '../src/infrastructure/browser-api.ts';

const query = { type: 'public_jobs' };
const response = () => Response.json({ ok: true, value: { type: 'public_jobs', jobs: [] } });

test('R6 RES-03 initial Admin locale is not a new selection; explicit reselection advances its replay fence',async()=>{
 const headers=[],api=new BrowserApi(async(_,options)=>{headers.push(options.headers);return response();});
 api.setInterfaceLanguage('ru',false);await api.query(query);api.setInterfaceLanguage('ru');await api.query(query);await api.query(query);api.setInterfaceLanguage('ru');await api.query(query);
 assert.deepEqual(headers.map(value=>value['x-helpy-locale-sync']),[undefined,'true','true','true']);assert.deepEqual(headers.map(value=>value['x-helpy-interface-revision']),['1','2','2','3']);assert.equal(new Set(headers.map(value=>value['x-helpy-interface-source'])).size,1);
});

test('R79 RE34 a resource Forbidden preserves the token and unrelated pending reads',async()=>{
  const tokens=[];let release;
  const api=new BrowserApi(async(_,options)=>{tokens.push(options.headers.authorization);const input=JSON.parse(options.body);if(input.query.type==='admin_catalog')return Response.json({ok:false,error:{code:'Forbidden'}},{status:403});return new Promise(resolve=>{release=resolve;});});
  api.open('valid');const other=api.query(query);
  await assert.rejects(api.query({type:'admin_catalog'}),error=>error.code==='Forbidden');
  release(response());assert.deepEqual(await other,{type:'public_jobs',jobs:[]});
  assert.deepEqual(tokens,['Bearer valid','Bearer valid']);
});

test('F5 API-02 Admin bounds declared and chunked response bytes before JSON parsing', async () => {
  for (const declared of [false, true]) {
    let cancelled = false;
    const api = new BrowserApi(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(65)); },
      cancel() { cancelled = true; return new Promise(() => {}); },
    }), { headers: declared ? { 'content-length': '65' } : {} }), 100, 64);
    await assert.rejects(api.query(query), error => error.kind === 'invalid');
    assert.equal(cancelled, true);
  }
  const bytes = new TextEncoder().encode(JSON.stringify({ ok: true, value: { type: 'public_jobs', jobs: [] } }));
  assert.deepEqual(await new BrowserApi(async () => new Response(bytes), 100, bytes.length).query(query), { type: 'public_jobs', jobs: [] });
  await assert.rejects(new BrowserApi(async () => new Response(bytes), 100, bytes.length - 1).query(query), error => error.kind === 'invalid');
});

test('F5 API-02 Admin rejects malformed UTF-8, envelopes, nested values and false success status', async () => {
  for (const value of [
    new Response(new Uint8Array([0xff])),
    Response.json({ ok: true, value: { type: 'public_jobs', jobs: [{}] } }),
    Response.json({ ok: true, value: { type: 'public_jobs', jobs: [] } }, { status: 503 }),
    Response.json({ ok: false, error: { code: 'unknown' } }),
    Response.json({ ok: true, value: { type: 'public_jobs', jobs: [] }, extra: true }),
  ]) await assert.rejects(new BrowserApi(async () => value).query(query), error => error.kind === 'invalid');
});

test('F5 API-05 Admin session change cancels the old request even when fetch ignores abort', async () => {
  let finish, signal, authorization;
  const api = new BrowserApi(async (_, options) => {
    signal = options.signal; authorization = options.headers.authorization;
    return new Promise(resolve => { finish = resolve; });
  });
  api.open('old-session');
  const pending = api.query(query);
  api.open('new-session');
  await assert.rejects(pending, error => error.code === 'Unauthorized');
  assert.equal(signal.aborted, true);
  assert.equal(authorization, 'Bearer old-session');
  finish(response());
  await new Promise(resolve => setImmediate(resolve));
});

test('F5 API-05 unauthorized response invalidates concurrent Admin requests', async () => {
  let denied;
  const api = new BrowserApi(async (_, options) => {
    const request = JSON.parse(options.body);
    if (request.query.type === 'admin_catalog') return new Promise(resolve => { denied = resolve; });
    return new Promise(() => {});
  });
  api.open('revoked');
  const first = api.query({ type: 'admin_catalog' }), other = api.query(query);
  denied(Response.json({ ok: false, error: { code: 'Unauthorized' } }, { status: 401 }));
  const results = await Promise.allSettled([first, other]);
  assert.ok(results.every(value => value.status === 'rejected' && value.reason.code === 'Unauthorized'));
});

test('F5 API-09 Admin refuses redirects and asks fetch to reject them before forwarding credentials', async () => {
  let options;
  const api = new BrowserApi(async (_, init) => { options = init; return new Response(null, { status: 307, headers: { location: 'https://foreign.invalid' } }); });
  api.open('private');
  await assert.rejects(api.query(query), error => error.kind === 'invalid');
  assert.equal(options.redirect, 'error');
  assert.equal(options.credentials, 'same-origin');
});

test('R6 RES-03.1 an explicit locale selection belongs to the current session, not the next signed-in account',async()=>{
 for(const disconnect of [false,true]){
  const headers=[],api=new BrowserApi(async(_,options)=>{headers.push(options.headers);return response();});
  api.setInterfaceLanguage('th');api.open('first');await api.query(query);
  api.setInterfaceLanguage('ru');await api.query(query);
  api.open('first');await api.query(query);
  if(disconnect)api.open('');
  api.open('second');await api.query(query);
  api.setInterfaceLanguage('ru');await api.query(query);
  assert.deepEqual(headers.map(value=>value['x-helpy-locale-sync']),[undefined,'true','true',undefined,'true']);
  assert.deepEqual(headers.map(value=>value['x-helpy-interface-locale']),['th','ru','ru','ru','ru']);
  assert.deepEqual(headers.map(value=>value.authorization),['Bearer first','Bearer first','Bearer first','Bearer second','Bearer second']);
  assert.deepEqual(headers.map(value=>value['x-helpy-interface-revision']),['1','2','2','2','3']);
  assert.equal(new Set(headers.map(value=>value['x-helpy-interface-source'])).size,1);
 }
});
