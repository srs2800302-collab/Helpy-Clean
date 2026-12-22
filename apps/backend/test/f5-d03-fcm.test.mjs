import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isApiQueryValue, notificationPriority, notificationSignal, uiText } from '@helpy/contracts';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { DomainCore } from '../dist/application/domain-core.js';
import { registerPush } from '../dist/application/device-push.js';
import { query } from '../dist/application/queries.js';
import { validateLogicalState } from '../dist/application/logical-transfer.js';
import { notificationTypes } from '../dist/domain/core.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1PushBindings } from '../dist/infrastructure/d1/d1-push-bindings.js';
import {pushIdentity} from '../dist/infrastructure/push-identity.js';
import {repaymentFormats} from '../dist/infrastructure/payment-formats.js';
import { FcmHttpV1 } from '../dist/infrastructure/cloudflare/fcm-http-v1.js';
import { composeBackground } from '../dist/infrastructure/cloudflare/background-composition.js';
import { handleHttp } from '../dist/transport/http-handler.js';

const ok=value=>({ok:true,value});
const device=n=>n.toString(16).padStart(64,'0');
const token=n=>`fixture-device-token-${n}`;

async function setup(t){
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-d03-'));
  const file=path.join(directory,'core.sqlite');
  const effects=[],calls=[],behaviour=new Map();
  const server=createServer(async(req,res)=>{
    const body=[];for await(const chunk of req)body.push(chunk);
    const parsed=JSON.parse(Buffer.concat(body)),{message}=parsed;
    calls.push({path:req.url,authorization:req.headers.authorization,body:parsed});
    const mode=behaviour.get(message.token);
    if(mode==='drop-before'){res.destroy();return;}
    if(mode==='invalid'){res.writeHead(404,{'content-type':'application/json'});res.end(JSON.stringify({error:{code:404,status:'NOT_FOUND',details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:'UNREGISTERED'}]}}));return;}
    if(mode==='retry'){res.writeHead(429,{'content-type':'application/json','retry-after':'120'});res.end(JSON.stringify({error:{code:429,status:'RESOURCE_EXHAUSTED'}}));return;}
    effects.push(message);
    if(mode==='drop-after'){res.destroy();return;}
    res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({name:`projects/helpy-local-test/messages/${effects.length}`}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const controlled=FcmHttpV1.localTest((url,init)=>{
    const original=new URL(url);assert.equal(original.origin,'https://fcm.googleapis.com');
    return fetch(`http://127.0.0.1:${server.address().port}${original.pathname}`,init);
  });
  const h=harness();
  await h.ok('client:client',{type:'preferences',preference:{userId:'client',role:'client',channels:[],eventTypes:['chat_message'],soundRequested:true}});
  await h.ok('client:client',{type:'request_support',id:'request',reason:'Synthetic',photoIds:[],attachmentSetId:null});
  await h.ok('admin',{type:'support',id:'support',userId:'client',userRole:'client',basis:'contact',basisId:'request'});
  await h.ok('admin',{type:'message',id:'history',chatId:'support',original:'PRIVATE TEXT',photoIds:[],sender:'helpy'});
  let db=new LocalDatabase(file,{f5:true}),repository=new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok,true);
  const auth={...h.ports.auth},revoked=new Set();
  auth.authenticate=async session=>revoked.has(session)?{ok:false,error:{code:'Unauthorized',detail:'Unauthorized'}}:h.ports.auth.authenticate(session);
  const providerId='localTest:fcm:qualification',key='06'.repeat(32);
  let bindings=new D1PushBindings(db,providerId,key);
  const provider={providerId,notBefore:90,ready:()=>controlled.ready(),send:(...args)=>controlled.send(...args)};
  const notifications={supportedChannels:['fcm'],push:{provider,bindings,auth,identity:pushIdentity},deliver:()=>{throw Error('Legacy delivery must not run');},capability:async()=>ok({providerId,kind:'push',channel:'fcm',available:true,authenticatedOutcomes:true,idempotentDelivery:false,reconciliation:false,safeRetry:true,maxAttempts:2,retrySeconds:120})};
  const ports={...h.ports,repository,notifications,auth};
  let core=new DomainCore(ports);
  const register=async(n,session='client:client',value=token(n))=>handleHttp({method:'POST',path:'/api/v1/notifications/device',headers:{authorization:`Bearer ${session}`,'content-type':'application/json'},
    body:Buffer.from(JSON.stringify({device:device(n),token:value}))},{ports,core,photos:{}});
  const message=async(id)=>{
    const saved=await core.execute('admin',`write-${id}`,{type:'message',id,chatId:'support',original:'PRIVATE TEXT',photoIds:[],sender:'helpy'});
    assert.equal(saved.ok,true,JSON.stringify(saved));return saved.value.events.find(record=>record.type==='chat_message');
  };
  const get=async(input,session='client:client')=>query(repository,auth,h.clock,session,input,ports);
  t.after(async()=>{db.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(directory,{force:true,recursive:true});});
  return {h,effects,calls,behaviour,register,message,get,provider,ports,revoked,get core(){return core;},get repository(){return repository;},get db(){return db;},
    async reopen(){db.close();db=new LocalDatabase(file,{f5:true,openExisting:true});repository=new D1AtomicRepository(db);bindings=new D1PushBindings(db,providerId,key);ports.repository=repository;ports.notifications.push.bindings=bindings;core=new DomainCore(ports);}};
}

test('D03 NOT-05–08: concurrent SQLite/D1 runner, distinct targets, FCM v1 accepted vs invalid, no historical replay',async t=>{
  const f=await setup(t);
  const a=await f.register(1),b=await f.register(2);
  assert.equal(a.status,200);assert.equal(b.status,200);assert.notEqual(a.body.value.bindingId,b.body.value.bindingId);
  assert.equal((await f.register(1)).body.value.bindingId,a.body.value.bindingId);
  assert.equal((await f.register(3,'stranger:client',token(1))).status,409);
  const settings=await f.get({type:'notification_settings'});assert.deepEqual(settings.value.preference.channels,['fcm']);
  const event=await f.message('new');f.behaviour.set(token(2),'invalid');
  const runners=[...Array(2)].map(()=>composeBackground(f.ports,f.db,32));
  await Promise.all(runners.map(runner=>runner.tick()));
  await runners[0].tick();
  assert.equal(f.calls.length,2);assert.equal(f.effects.length,1);
  assert.equal(f.calls[0].path,'/v1/projects/helpy-local-test/messages:send');
  assert.equal(f.calls[0].authorization,'Bearer helpy-local-test');
  assert.deepEqual(f.effects[0].data,{eventId:event.id,title:'New message',priority:'single',bindingId:a.body.value.bindingId,chatId:'support'});
  assert.ok(!JSON.stringify(f.calls).includes('PRIVATE TEXT'));
  const state=await f.repository.read();
  const delivery=Object.values(state.deliveries)[0];assert.equal(delivery.status,'accepted');assert.equal(Object.keys(state.deliveries).length,1);
  assert.equal((await f.ports.notifications.push.bindings.list('client','client')).length,1);
  assert.equal((await f.register(2)).status,409,'UNREGISTERED token cannot be registered again without rotation');
  validateLogicalState(state,f.h.clock,[],repaymentFormats);assert.ok(!JSON.stringify(state,(_,v)=>typeof v==='bigint'?String(v):v).includes(token(1)));
  const inbox=await f.get({type:'platform_inbox',cursor:null,limit:10});assert.ok(isApiQueryValue(inbox.value));
  const view=inbox.value.events.find(value=>value.id===event.id).deliveries[0];assert.deepEqual(view.targets.map(x=>x.status).sort(),['accepted','invalid']);
  assert.deepEqual((await f.get({type:'notification_target',eventId:event.id})).value.target,{kind:'support',id:'support'});
  assert.equal((await f.get({type:'notification_target',eventId:event.id},'stranger:client')).error.code,'NotFound');
  await f.reopen();await composeBackground(f.ports,f.db,32).tick();assert.equal(f.effects.length,1);assert.equal(f.calls.length,2);
});

for(const mode of ['drop-before','drop-after'])test(`D03 NOT-06/07 ${mode}: unknown is persisted and never re-sent`,async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  const event=await f.message('unknown');f.behaviour.set(token(1),mode);
  const send=()=>f.core.dispatchNotification('admin',event.id,'client','fcm','unknown-delivery');
  assert.equal((await send()).value,'unknown');assert.equal(f.effects.length,mode==='drop-after'?1:0);
  await f.reopen();f.h.clock.value+=600;
  assert.equal((await send()).value,'unknown');assert.equal(f.calls.length,1);
});

test('D03 NOT-03/05/07: bounded proof-based retry, disable/re-enable, revocation after target claim, rotation and unbind',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  const event=await f.message('retry');f.behaviour.set(token(1),'retry');
  const send=()=>f.core.dispatchNotification('admin',event.id,'client','fcm','retry-delivery');
  assert.equal((await send()).value,'requested');assert.equal((await send()).value,'requested');assert.equal(f.calls.length,1);
  f.h.clock.value+=120;f.behaviour.delete(token(1));assert.equal((await send()).value,'accepted');assert.equal(f.calls.length,2);
  const set=async(channels,id)=>f.core.execute('client:client',id,{type:'preferences',preference:{userId:'client',role:'client',channels,eventTypes:['chat_message'],soundRequested:false}});
  assert.equal((await set([],'disable')).ok,true);const off=await f.message('disabled');assert.equal((await set(['fcm'],'enable')).ok,true);
  assert.equal((await f.core.dispatchNotification('admin',off.id,'client','fcm','disabled-delivery')).error.code,'RouteUnavailable');
  const rotate=await f.register(1,'client:client',token(11));assert.equal(rotate.status,200);
  assert.equal((await f.repository.read()).deliveries['retry-delivery'].status,'accepted');
  const revoked=await f.message('revoked');
  const sendPort=f.provider.send;f.provider.send=(payload,target)=>{f.revoked.add('client:client');return sendPort(payload,target);};
  assert.equal((await f.core.dispatchNotification('admin',revoked.id,'client','fcm','revoked-delivery')).value,'failed');
  assert.equal(f.calls.length,2);f.revoked.clear();
  assert.equal((await f.register(1,'stranger:client',null)).status,200);
  assert.equal((await f.ports.notifications.push.bindings.list('client','client')).length,1);
  assert.equal((await f.register(1,'client:client',null)).status,200);
  assert.deepEqual(await f.ports.notifications.push.bindings.list('client','client'),[]);
  assert.equal((await f.register(1,'client:client',token(11))).status,409,'Retired session cannot resurrect the binding');
});

test('D03 NOT-01–04: exhaustive priority and labels, Admin-only one-time quiet support close',async t=>{
  assert.deepEqual(Object.keys(notificationPriority).sort(),[...notificationTypes].sort());
  assert.deepEqual(Object.values(notificationPriority).reduce((a,p)=>({...a,[p]:(a[p]??0)+1}),{}),{double:19,single:15,silent:7});
  assert.equal(notificationSignal.duration,0.52);assert.equal(notificationSignal.repeatOffset+notificationSignal.duration,2.04);
  for(const locale of ['ru','th','en'])for(const type of notificationTypes){
    assert.notEqual(uiText(locale,`event_${type}`),uiText(locale,'systemEvent'),`${locale}:${type}`);
  }
  const f=await setup(t);f.ports.directory={async admins(){return ['admin','employee'];}};
  const previousAuthenticate=f.ports.auth.authenticate;
  f.ports.auth.authenticate=session=>session==='employee'?Promise.resolve(ok({userId:'employee',role:'admin',administrativeLevel:'administrator',permissions:['support']})):previousAuthenticate(session);
  const state=await f.repository.read();
  const baseline=(await f.get({type:'notification_updates',after:null},'admin')).value.after;assert.equal(baseline,String(state.events.length));
  const close={type:'close_support',chatId:'support'};
  for(const id of ['close','close','close-again'])assert.equal((await f.core.execute('client:client',id,close)).ok,true);
  const after=await f.repository.read(),events=after.events.filter(x=>x.type==='support_closed');assert.equal(events.length,1);
  assert.deepEqual(events[0].recipientRoles,{admin:'admin',employee:'admin'});
  for(const session of ['admin','employee']){
    const result=await f.get({type:'notification_updates',after:baseline},session);
    assert.deepEqual(result.value.events,[{id:events[0].id,priority:'silent',chatId:null}]);
    assert.equal((await f.get({type:'platform_inbox',cursor:null,limit:50,eventType:'support_closed',needsAction:true},session)).value.events.length,0);
    assert.deepEqual((await f.get({type:'notification_target',eventId:events[0].id},session)).value.target,{kind:'support',id:'support'});
  }
  assert.equal((await f.get({type:'platform_inbox',cursor:null,limit:50,eventType:'support_closed'})).value.events.length,0);
  assert.equal(FcmHttpV1.production({},fetch),null);
});

test('AUDIT: lost result persistence after external acceptance is recoverable as unknown without another effect',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  const event=await f.message('crash-after-provider');
  const original=f.repository.transact.bind(f.repository);
  f.repository.transact=async (id,...args)=>id.startsWith('push-result:')?{ok:false,error:{code:'RepositoryOutcomeUnknown',detail:'Injected persistence failure'}}:original(id,...args);
  const send=()=>f.core.dispatchNotification('admin',event.id,'client','fcm','audit-crash-delivery');
  const first=await send();assert.equal(first.ok,false);assert.equal(f.effects.length,1);
  await f.reopen();f.h.clock.value+=3600;
  const second=await send();
  const state=await f.repository.read();
  console.log('AUDIT result after reopen:',JSON.stringify(second),'delivery:',state.deliveries['audit-crash-delivery'].status,'effects:',f.effects.length);
  assert.equal(f.effects.length,1);assert.equal(state.deliveries['audit-crash-delivery'].status,'unknown');
});

test('AUDIT: production capability disables retry, and must not permit a second FCM send',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  f.ports.notifications.capability=async()=>ok({providerId:f.provider.providerId,channel:'fcm',kind:'push',available:true,authenticatedOutcomes:true,idempotentDelivery:false,reconciliation:false,safeRetry:false,maxAttempts:1,retrySeconds:0});
  const event=await f.message('disabled-retry');f.behaviour.set(token(1),'retry');
  const send=()=>f.core.dispatchNotification('admin',event.id,'client','fcm','audit-disabled-retry');
  await send();assert.equal(f.calls.length,1);
  f.h.clock.value+=120;f.behaviour.delete(token(1));
  const second=await send();console.log('AUDIT disabled retry:',JSON.stringify(second),'calls:',f.calls.length);
  assert.equal(f.calls.length,1);
});

test('AUDIT: Admin enabling a formerly disabled event does not sound accumulated events',async t=>{
  const f=await setup(t);
  const base=(await f.get({type:'notification_updates',after:null},'admin')).value.after;
  const set=async(eventTypes,id)=>f.core.execute('admin',id,{type:'preferences',preference:{userId:'admin',role:'admin',channels:[],eventTypes,soundRequested:true}});
  assert.equal((await set([],'audit-admin-off')).ok,true);
  const result=await f.core.execute('client:client','audit-admin-message',{type:'message',id:'audit-admin-message',chatId:'support',original:'Synthetic',photoIds:[],sender:'user'});
  assert.equal(result.ok,true);
  assert.equal((await set(['chat_message'],'audit-admin-on')).ok,true);
  const updates=await f.get({type:'notification_updates',after:base},'admin');
  console.log('AUDIT disabled event after re-enable:',JSON.stringify(updates));
  assert.equal(updates.value.events.length,0);
});

test('AUDIT: the former separate retirement failure cannot leave a persisted invalid outcome with a reusable token',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  f.behaviour.set(token(1),'invalid');
  const event=await f.message('invalid-retire');
  const bindings=f.ports.notifications.push.bindings;
  let separateRetirementCalls=0;
  bindings.remove=async()=>{separateRetirementCalls++;throw Error('Injected retirement storage failure');};
  const first=await f.core.dispatchNotification('admin',event.id,'client','fcm','audit-invalid-retire');
  assert.equal(first.value,'failed');assert.equal(f.calls.length,1);assert.equal(separateRetirementCalls,0);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) AS n FROM push_invalid_tokens').get().n,1);
  await f.reopen();
  const next=await f.message('after-invalid-retire');
  await f.core.dispatchNotification('admin',next.id,'client','fcm','audit-after-invalid');
  console.log('AUDIT invalid retirement failure: calls:',f.calls.length);
  assert.equal(f.calls.length,1);
});

test('AUDIT A01: a live claim is not resolved prematurely, expired claim fences a late sender',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  const event=await f.message('claim-fence');
  const original=f.provider.send;
  let enter,release;
  const entered=new Promise(resolve=>{enter=resolve;});
  const blocked=new Promise(resolve=>{release=resolve;});
  f.provider.send=async(...args)=>{enter();await blocked;return original(...args);};
  const send=()=>f.core.dispatchNotification('admin',event.id,'client','fcm','audit-claim-fence');
  const inFlight=send();
  try{
    await entered;
    f.h.clock.value+=299;
    assert.equal((await send()).value,'requested');
    assert.equal((await f.repository.read()).deliveries['audit-claim-fence'].status,'pending');
    f.h.clock.value+=1;
    assert.equal((await send()).value,'unknown');
  }finally{release();await inFlight;}
  assert.equal(f.calls.length,0,'Expired claim cannot initiate a late external request');
  assert.equal((await send()).value,'unknown');
  validateLogicalState(await f.repository.read(),f.h.clock,[],repaymentFormats);
});

test('AUDIT A01: runner resolves abandoned claim after unbind, preference disable and provider removal',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  const event=await f.message('abandoned');
  const original=f.repository.transact.bind(f.repository);
  f.repository.transact=async(id,...args)=>id.startsWith('push-result:')?{ok:false,error:{code:'RepositoryOutcomeUnknown',detail:'Injected failure'}}:original(id,...args);
  assert.equal((await f.core.dispatchNotification('admin',event.id,'client','fcm','audit-abandoned')).ok,false);
  await f.reopen();
  assert.equal((await f.register(1,'client:client',null)).status,200);
  assert.equal((await f.core.execute('client:client','disable-abandoned',{type:'preferences',preference:{userId:'client',role:'client',channels:[],eventTypes:[],soundRequested:false}})).ok,true);
  f.ports.notifications.supportedChannels=[];delete f.ports.notifications.push;
  f.h.clock.value+=3600;
  await composeBackground(f.ports,f.db,32).tick();
  assert.equal((await f.repository.read()).deliveries['audit-abandoned'].status,'unknown');
  assert.equal(f.effects.length,1);assert.equal(f.calls.length,1);
  validateLogicalState(await f.repository.read(),f.h.clock,[],repaymentFormats);
});

test('AUDIT A02: durable retry permission cannot expand and current capability can revoke it',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  const allowed=f.ports.notifications.capability;
  const disabled=async()=>ok({...((await allowed()).value),safeRetry:false,maxAttempts:1,retrySeconds:0});
  f.behaviour.set(token(1),'retry');
  const a=await f.message('retry-revoked');
  const send=(event,id)=>f.core.dispatchNotification('admin',event.id,'client','fcm',id);
  assert.equal((await send(a,'audit-retry-revoked')).value,'requested');
  f.ports.notifications.capability=disabled;f.h.clock.value+=120;
  assert.equal((await send(a,'audit-retry-revoked')).value,'failed');
  assert.equal(f.calls.length,1);
  const b=await f.message('retry-pinned');
  assert.equal((await send(b,'audit-retry-pinned')).value,'failed');
  f.ports.notifications.capability=allowed;f.h.clock.value+=120;
  assert.equal((await send(b,'audit-retry-pinned')).value,'failed');
  assert.equal(f.calls.length,2);
  validateLogicalState(await f.repository.read(),f.h.clock,[],repaymentFormats);
});

test('AUDIT A03: historical mute stays silent, later category disable suppresses signal without removing Inbox',async t=>{
  const f=await setup(t);
  const base=(await f.get({type:'notification_updates',after:null},'admin')).value.after;
  const set=(eventTypes,soundRequested,id)=>f.core.execute('admin',id,{type:'preferences',preference:{userId:'admin',role:'admin',channels:[],eventTypes,soundRequested}});
  const send=async id=>{const result=await f.core.execute('client:client',id,{type:'message',id,chatId:'support',original:'Synthetic',photoIds:[],sender:'user'});assert.equal(result.ok,true);return result.value.events.find(record=>record.type==='chat_message');};
  await set(['chat_message'],false,'mute');const muted=await send('muted');
  await set(['chat_message'],true,'unmute');
  const updates=await f.get({type:'notification_updates',after:base},'admin');
  assert.deepEqual(updates.value.events,[{id:muted.id,priority:'silent',chatId:'support'}]);
  const second=await send('before-disable');await set([],true,'off');await set(['chat_message'],true,'on');
  const third=await send('after-enable');
  const fresh=await f.get({type:'notification_updates',after:updates.value.after},'admin');
  assert.deepEqual(fresh.value.events,[{id:third.id,priority:'single',chatId:'support'}]);
  const inbox=await f.get({type:'platform_inbox',cursor:null,limit:50},'admin');
  assert.ok(inbox.value.events.some(event=>event.id===second.id));
});

test('AUDIT A04: invalid result and local retirement commit atomically, lost commit acknowledgement does not restore token',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);assert.equal((await f.register(2)).status,200);
  f.behaviour.set(token(1),'invalid');
  let lost=false;
  f.db.afterCommit=statements=>{if(!lost&&statements.some(statement=>statement.sql.startsWith('INSERT OR IGNORE INTO push_invalid_tokens'))){lost=true;throw Error('Injected lost retirement acknowledgement');}};
  const event=await f.message('invalid-atomic');
  const result=await f.core.dispatchNotification('admin',event.id,'client','fcm','audit-invalid-atomic');
  assert.equal(lost,true);assert.equal(result.value,'accepted');
  await f.reopen();
  assert.equal((await f.register(1)).status,409);
  assert.equal((await f.register(1,'client:client',token(11))).status,200);
  const next=await f.message('invalid-atomic-next');
  assert.equal((await f.core.dispatchNotification('admin',next.id,'client','fcm','audit-invalid-atomic-next')).value,'accepted');
  assert.equal(f.calls.filter(call=>call.body.message.token===token(1)).length,1);
  assert.equal(f.calls.filter(call=>call.body.message.token===token(2)).length,2);
  assert.equal(f.calls.filter(call=>call.body.message.token===token(11)).length,1);
  validateLogicalState(await f.repository.read(),f.h.clock,[],repaymentFormats);
});

test('AUDIT A04: failed retirement batch cannot commit only the invalid result',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  f.behaviour.set(token(1),'invalid');
  f.db.beforeCommit=statements=>{if(statements.some(statement=>statement.sql.startsWith('INSERT OR IGNORE INTO push_invalid_tokens')))throw Error('Injected atomic retirement rollback');};
  const event=await f.message('invalid-rollback');
  assert.equal((await f.core.dispatchNotification('admin',event.id,'client','fcm','audit-invalid-rollback')).ok,false);
  await f.reopen();const state=await f.repository.read();
  assert.equal(state.deliveries['audit-invalid-rollback'].status,'pending');
  assert.ok(!state.events.some(record=>record.type==='operation:push_result'&&record.subjectId==='audit-invalid-rollback'));
  assert.equal(f.db.sqlite.prepare('SELECT count(*) AS n FROM push_invalid_tokens').get().n,0);
  assert.equal(f.calls.length,1);
  f.h.clock.value+=3600;
  assert.equal((await f.core.dispatchNotification('admin',event.id,'client','fcm','audit-invalid-rollback')).value,'unknown');
  assert.equal(f.calls.length,1);
});

test('AUDIT A01: a persisted claim without an external call resolves after restart',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  const event=await f.message('claim-no-effect');
  const original=f.repository.transact.bind(f.repository);
  f.repository.transact=async(id,...args)=>{
    const result=await original(id,...args);
    if(id.startsWith('push-claim:')&&result.ok)return {ok:false,error:{code:'RepositoryOutcomeUnknown',detail:'Lost durable claim acknowledgement'}};
    return result;
  };
  const send=()=>f.core.dispatchNotification('admin',event.id,'client','fcm','audit-claim-no-effect');
  assert.equal((await send()).ok,false);assert.equal(f.calls.length,0);
  await f.reopen();f.h.clock.value+=300;
  assert.equal((await send()).value,'unknown');assert.equal(f.calls.length,0);
  validateLogicalState(await f.repository.read(),f.h.clock,[],repaymentFormats);
});

test('AUDIT A02: a longer live retry interval fences an already claimed retry before HTTP',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  f.behaviour.set(token(1),'retry');
  const event=await f.message('retry-delay');
  const send=()=>f.core.dispatchNotification('admin',event.id,'client','fcm','audit-retry-delay');
  assert.equal((await send()).value,'requested');
  const allowed=f.ports.notifications.capability;
  const original=f.provider.send;
  f.provider.send=async(...args)=>{f.ports.notifications.capability=async()=>ok({...((await allowed()).value),retrySeconds:240});return original(...args);};
  f.h.clock.value+=120;f.behaviour.delete(token(1));
  assert.equal((await send()).value,'failed');
  assert.equal(f.calls.length,1);
  validateLogicalState(await f.repository.read(),f.h.clock,[],repaymentFormats);
});

test('AUDIT A04: a transient atomic retirement rollback is retried locally; concurrent token rotation survives',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);assert.equal((await f.register(2)).status,200);
  f.behaviour.set(token(1),'invalid');
  const original=f.provider.send;
  f.provider.send=async(...args)=>{
    const outcome=await original(...args);
    if(outcome==='invalid')assert.equal((await f.register(1,'client:client',token(11))).status,200);
    return outcome;
  };
  let rollbacks=0;
  f.db.beforeCommit=statements=>{if(rollbacks===0&&statements.some(statement=>statement.sql.startsWith('INSERT OR IGNORE INTO push_invalid_tokens'))){rollbacks++;throw Error('Injected transient rollback');}};
  const event=await f.message('invalid-rotate');
  assert.equal((await f.core.dispatchNotification('admin',event.id,'client','fcm','audit-invalid-rotate')).value,'accepted');
  assert.equal(rollbacks,1);assert.equal(f.calls.length,2);
  await f.reopen();
  assert.equal((await f.register(1,'client:client',token(1))).status,409);
  assert.deepEqual((await f.ports.notifications.push.bindings.list('client','client')).map(binding=>binding.token).sort(),[token(11),token(2)].sort());
  const next=await f.message('invalid-rotate-next');
  assert.equal((await f.core.dispatchNotification('admin',next.id,'client','fcm','audit-invalid-rotate-next')).value,'accepted');
  assert.equal(f.calls.filter(call=>call.body.message.token===token(1)).length,1);
  assert.equal(f.calls.filter(call=>call.body.message.token===token(11)).length,1);
  validateLogicalState(await f.repository.read(),f.h.clock,[],repaymentFormats);
});

test('AUDIT A04: late UNREGISTERED retires the token without rewriting a recovered unknown outcome',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);
  f.behaviour.set(token(1),'invalid');
  const event=await f.message('late-invalid');
  const original=f.provider.send;
  let enter,release;
  const entered=new Promise(resolve=>{enter=resolve;});const blocked=new Promise(resolve=>{release=resolve;});
  f.provider.send=async(...args)=>{const outcome=await original(...args);enter();await blocked;return outcome;};
  const send=()=>f.core.dispatchNotification('admin',event.id,'client','fcm','audit-late-invalid');
  const inFlight=send();
  try{await entered;f.h.clock.value+=300;assert.equal((await send()).value,'unknown');}
  finally{release();await inFlight;}
  await f.reopen();
  assert.equal((await f.register(1)).status,409);
  assert.equal((await send()).value,'unknown');assert.equal(f.calls.length,1);
  validateLogicalState(await f.repository.read(),f.h.clock,[],repaymentFormats);
});

test('AUDIT A04: pre-fix persisted invalid result is repaired before reuse or re-registration',async t=>{
  const f=await setup(t);assert.equal((await f.register(1)).status,200);assert.equal((await f.register(2)).status,200);
  f.behaviour.set(token(1),'invalid');
  // Reproduce the old durable half-state, with its exact historical audit facts.
  f.repository.transactWithPushRetirement=(id,actor,signature,update)=>f.repository.transact(id,actor,signature,'return',state=>{
    const result=update(state);
    const fact=state.events.findLast(record=>record.type==='operation:push_result'&&record.facts.status==='invalid');
    if(fact)delete fact.facts.retiredAtomically;
    return result;
  });
  const first=await f.message('legacy-invalid');
  assert.equal((await f.core.dispatchNotification('admin',first.id,'client','fcm','audit-legacy-invalid')).value,'accepted');
  await f.reopen();
  assert.equal((await f.ports.notifications.push.bindings.list('client','client')).length,2);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) AS n FROM push_invalid_tokens').get().n,0);
  f.db.beforeCommit=statements=>{if(statements.some(statement=>statement.sql.startsWith('INSERT OR IGNORE INTO push_invalid_tokens')))throw Error('Legacy repair unavailable');};
  const next=await f.message('legacy-invalid-next');
  assert.equal((await f.core.dispatchNotification('admin',next.id,'client','fcm','audit-legacy-invalid-next')).value,'accepted');
  assert.equal(f.calls.filter(call=>call.body.message.token===token(1)).length,1);
  assert.equal(f.calls.filter(call=>call.body.message.token===token(2)).length,2);
  await f.reopen();
  assert.equal((await f.register(1)).status,409);
  assert.equal((await f.register(1,'client:client',token(11))).status,200);
  assert.equal(f.db.sqlite.prepare('SELECT count(*) AS n FROM push_invalid_tokens').get().n,1);
  validateLogicalState(await f.repository.read(),f.h.clock,[],repaymentFormats);
});

test('R70 exact repeated registration is read-only, addressed, and preserves durable binding identity',async t=>{
  const f=await setup(t);
  const original=await registerPush(f.ports,'client:client',device(1),token(1));
  assert.equal(original.ok,true);
  const before=f.db.sqlite.prepare('SELECT total_changes() AS n').get().n;
  const read=f.repository.read.bind(f.repository);
  f.repository.read=async()=>{throw new Error('Global snapshot is forbidden for an addressed registration');};
  try{
    const repeat=await registerPush(f.ports,'client:client',device(1),token(1));
    assert.deepEqual(repeat,original);
    assert.equal(f.db.sqlite.prepare('SELECT total_changes() AS n').get().n,before,'unchanged binding must not write');
  }finally{f.repository.read=read;}
  await f.reopen();
  assert.deepEqual(await registerPush(f.ports,'client:client',device(1),token(1)),original);
  const rotated=await registerPush(f.ports,'client:client',device(1),token(2));
  assert.equal(rotated.ok,true); assert.notEqual(rotated.value.bindingId,original.value.bindingId);
  f.revoked.add('client:client');
  assert.equal((await registerPush(f.ports,'client:client',device(1),token(2))).error.code,'Unauthorized');
});
