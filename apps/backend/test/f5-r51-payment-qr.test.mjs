import assert from 'node:assert/strict';
import test from 'node:test';
import {deflateSync} from 'node:zlib';
import fixture from '../../../packages/contracts/fixtures/payment-qr.json' with {type:'json'};
import {paymentQr,validPaymentQr} from '../dist/infrastructure/payment-formats.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {harness} from './f2-harness.mjs';

const chunk=(type,data)=>{
  const result=Buffer.alloc(data.length+12);result.writeUInt32BE(data.length);result.write(type,4);result.set(data,8);let crc=0xffffffff;
  for(const byte of result.subarray(4,-4)){crc^=byte;for(let bit=0;bit<8;bit++)crc=crc&1?0xedb88320^(crc>>>1):crc>>>1;}result.writeUInt32BE((crc^0xffffffff)>>>0,result.length-4);return result;
};
function png({width=1,height=width,stream=deflateSync(Buffer.from([0,0,0,0,255])),color=6,palette=null}={}){
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=color;
  return 'data:image/png;base64,'+Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),...(palette?[chunk('PLTE',palette)]:[]),chunk('IDAT',stream),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
test('R51 D06 PNG validates CRC, complete format, geometry and bounded stream rather than the data URI prefix',async()=>{
  assert.equal(await validPaymentQr(fixture.valid),true);assert.equal(await validPaymentQr(png()),true);
  for(const value of [null,'data:image/png;base64,!',fixture.invalidCrc,fixture.valid.slice(0,-8),fixture.valid+'AAAA',png({width:0}),png({width:1025}),png({height:2}),png({width:0xffffffff}),png({stream:Buffer.from([0,0,0,0])}),png({stream:deflateSync(Buffer.from([5,0,0,0,0]))}),png({stream:deflateSync(Buffer.alloc(1024*1024))})])assert.equal(await validPaymentQr(value),false);
  assert.ok(paymentQr(png({stream:Buffer.from([0,0,0,0])})),'A valid container alone does not prove a valid image');
  assert.equal(await validPaymentQr(png({color:3,palette:Buffer.from([0,0,0]),stream:deflateSync(Buffer.from([0,1]))})),false,'Indexed pixels must refer to the palette');
  assert.equal(await validPaymentQr(png({color:3,palette:Buffer.from([0,0,0]),stream:deflateSync(Buffer.from([0,0]))})),true);
});
test('R51 D06 invalid QR cannot be configured or recorded by an authorized settings command',async()=>{
  const h=harness(),auth={...h.ports.auth,async authenticate(){return {ok:true,value:{userId:'root',role:'admin',administrativeLevel:'superadmin',permissions:[]}};}},core=new DomainCore({...h.ports,auth,repaymentMethods:[]});
  const configuration={method:'promptpay',revision:'qr-v1',recipient:'TEST RECIPIENT',promptPayId:'TEST ONLY',instruction:'TEST ONLY',qrPng:png({stream:Buffer.from([0,0,0,0])})};
  const before=structuredClone(h.repository.state);assert.equal((await core.execute('root','invalid-qr',{type:'configure_repayment_method',configuration,expectedRevision:null})).error.code,'InvalidConfiguration');assert.deepEqual(h.repository.state,before);
  assert.equal((await core.execute('root','valid-qr',{type:'configure_repayment_method',configuration:{...configuration,qrPng:fixture.valid},expectedRevision:null})).ok,true);
});
