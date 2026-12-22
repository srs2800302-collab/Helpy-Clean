import assert from 'node:assert/strict';import test from 'node:test';import {readFile} from 'node:fs/promises';
import {commandFields,queryFields,queryViewFields,modelFields,methodRoutes,publicJobFields,isApiCommand,isApiQuery,isApiQueryValue,isModel,decimalMoney,decodeCommandMoney} from '../dist/src/index.js';
import baseline from '../fixtures/f3-baseline-operations.json' with {type:'json'};
test('F3 shared wire maps all 55+15+5 operations and fixture variants',async()=>{
 const fixture=JSON.parse(await readFile(new URL('../fixtures/f3-api.json',import.meta.url),'utf8'));
  assert.deepEqual(fixture.commandFields,commandFields);assert.deepEqual(fixture.queryFields,queryFields);assert.deepEqual(fixture.methodRoutes,methodRoutes);
  assert.deepEqual(fixture.modelFields,modelFields);
   assert.equal(baseline.commands.length,55);assert.equal(baseline.queries.length,18);assert.equal(baseline.methods.length,5);
   for(const [names,fields] of [[baseline.commands,commandFields],[baseline.queries,queryFields],[baseline.methods,methodRoutes]])assert.ok(names.every(name=>Object.hasOwn(fields,name)));
   assert.equal(Object.keys(commandFields).length,fixture.commands.length);assert.equal(Object.keys(queryFields).length,fixture.queries.length);
 assert.ok(fixture.commands.every(isApiCommand));assert.ok(fixture.queries.every(isApiQuery));
  assert.deepEqual(fixture.queryViewFields,queryViewFields);assert.ok(fixture.queryViews.every(isApiQueryValue));
   assert.deepEqual(publicJobFields,{id:'string',state:'enum:draft|published|reserved|assigned|working|client_accepted|completed|expired|cancelled',items:'list:@ScopeItem',cep:'money',fap:'money?',publicAddress:'string',building:'optional:string',address:'string?',chatId:'string?',completedAt:'number?',acceptedAt:'number?',point:'optional:@GeoPoint',details:'optional:@PrivateAddressDetails'});
 assert.equal(isApiCommand({type:'complete',jobId:'j',admin:true}),false);
 assert.equal(isApiCommand({type:'threshold',masterId:'m',amount:0}),false);
 assert.equal(decodeCommandMoney({type:'threshold',masterId:'m',amount:decimalMoney('0')}).amount,0n);
 for(const input of [0,'01','1e3','-1','1.5',null])assert.throws(()=>decimalMoney(input));
});


test('P01 addressed resource preserves exact job chat ID without broadening Inbox resource schema',()=>{
 const resource={kind:'chat',id:'chat-one'};
 const value={type:'addressed_updates',after:'2',events:[{id:'event-one',type:'chat_message',at:100,resource}]};
 assert.equal(isApiQueryValue(value),true);
 assert.equal(isModel(resource,'NotificationResourceView'),false);
 assert.equal(isApiQueryValue({...value,events:[{...value.events[0],resource:{...resource,original:'not part of a change signal'}}]}),false);
});
