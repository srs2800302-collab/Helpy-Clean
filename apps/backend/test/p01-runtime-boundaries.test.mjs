import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import fixture from '../../../packages/contracts/fixtures/payment-qr.json' with {type:'json'};
import {DomainCore} from '../dist/application/domain-core.js';
import {query} from '../dist/application/queries.js';
import {validateLogicalState} from '../dist/application/logical-transfer.js';
import {materialize,project} from '../dist/infrastructure/d1/d1-projection.js';
import {paymentQr,repaymentFormats,validActionUrl} from '../dist/infrastructure/payment-formats.js';
import {pushDigest,pushIdentity} from '../dist/infrastructure/push-identity.js';
import {harness} from './f2-harness.mjs';

const superadmin={userId:'root',role:'admin',administrativeLevel:'superadmin',permissions:[]};
const setup=()=>{
  const h=harness();
  const auth={...h.ports.auth,async authenticate(){return {ok:true,value:superadmin};}};
  const ports={...h.ports,auth,repaymentMethods:[]};
  return {...h,auth,ports,core:new DomainCore(ports)};
};
const wallet=actionUrl=>({method:'wallet',revision:'wallet-v1',instruction:'TEST ONLY',actionUrl});
const promptpay={method:'promptpay',revision:'qr-v1',recipient:'SYNTHETIC',promptPayId:'TEST ONLY',instruction:'TEST ONLY',qrPng:fixture.valid};
const configure=configuration=>({type:'configure_repayment_method',configuration,expectedRevision:null});

test('P01 format port preserves exact HTTPS parsing and rejects credentials, wrong protocols and malformed hosts',()=>{
  for(const [url,expected] of [
    ['https://payments.example.invalid/wallet',true],['HTTPS://payments.example.invalid:443/a?b=c#d',true],
    ['https://[::1]:443/a',true],['https://пример.рф/a',true],['http://example.invalid/a',false],
    ['https://user@example.invalid/a',false],['https://:password@example.invalid/a',false],
    ['https://example.invalid:99999/a',false],['https://[bad]/',false],['https://',false],
    ['javascript:alert(1)',false],['//example.invalid/a',false]
  ])assert.equal(validActionUrl(url),expected,url);
});
test('P01 payment configuration fails closed without the format adapter and never writes an invalid URL',async()=>{
  const h=setup(),before=structuredClone(h.repository.state);
  for(const url of ['http://example.invalid/','https://user@example.invalid/','https://example.invalid:99999/']){
    const result=await h.core.execute('root',`invalid-${url}`,configure(wallet(url)));
    assert.equal(result.ok,false);assert.equal(result.error.code,'InvalidConfiguration');
    assert.deepEqual(h.repository.state,before);
  }
  const {repaymentFormats:unused,...withoutFormats}=h.ports;
  const core=new DomainCore(withoutFormats);
  for(const configuration of [wallet('https://payments.example.invalid/'),promptpay]){
    const result=await core.execute('root',`no-adapter-${configuration.method}`,configure(configuration));
    assert.equal(result.ok,false);assert.equal(result.error.code,'InvalidConfiguration');
    assert.deepEqual(h.repository.state,before);
  }
  const result=await h.core.execute('root','valid-url',configure(wallet('https://payments.example.invalid/')));
  assert.equal(result.ok,true);
  const replay=await h.core.replayCommand('root','valid-url',configure(wallet('https://payments.example.invalid/')));
  assert.equal(replay.ok,true);
});
test('P01 invalid persisted payment links are rejected by projection, finance settings and logical-state validation',async()=>{
  const h=setup();
  assert.equal((await h.core.execute('root','valid-url',configure(wallet('https://payments.example.invalid/')))).ok,true);
  const valid=structuredClone(h.repository.state);
  assert.doesNotThrow(()=>materialize(project(valid)));
  assert.doesNotThrow(()=>validateLogicalState(valid,h.clock,[],repaymentFormats));
  const changed=structuredClone(valid);
  const proof=changed.events.find(event=>event.proof?.kind==='repayment_method').proof;
  proof.configuration.actionUrl='https://user@example.invalid/';
  assert.throws(()=>materialize(project(changed)));
  assert.throws(()=>validateLogicalState(changed,h.clock,[],repaymentFormats));
  h.repository.state=changed;
  assert.equal((await query(h.repository,h.auth,h.clock,'root',{type:'repayment_methods'},h.ports)).ok,false);
});
test('P01 moved PNG parser still rejects noncanonical Base64 and retains the exact accepted image',()=>{
  const encoded=fixture.valid.slice(22),alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  assert.deepEqual(paymentQr(fixture.valid).bytes,Uint8Array.from(Buffer.from(encoded,'base64')));
  const padding=encoded.endsWith('==')?2:encoded.endsWith('=')?1:0;
  assert.ok(padding>0);
  const pos=encoded.length-padding-1;
  const noncanonical=encoded.slice(0,pos)+alphabet[alphabet.indexOf(encoded[pos])+1]+encoded.slice(pos+1);
  assert.deepEqual(Buffer.from(noncanonical,'base64'),Buffer.from(encoded,'base64'));
  assert.equal(paymentQr('data:image/png;base64,'+noncanonical),null);
});
test('P01 push identity preserves SHA-256 UTF-8 bytes and unique binding IDs',async()=>{
  for(const value of ['', 'token', 'Текст ไทย', JSON.stringify(['delivery','binding'])])
    assert.equal(await pushDigest(value),createHash('sha256').update(value,'utf8').digest('hex'));
  const values=await Promise.all(Array.from({length:16},()=>pushIdentity.newBindingId()));
  assert.equal(new Set(values).size,values.length);
  assert.ok(values.every(value=>/^[a-f0-9]{64}$/.test(value)));
});
