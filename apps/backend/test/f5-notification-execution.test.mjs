import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {harness} from './f2-harness.mjs';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {persistentNotifications} from './f5-persistent-notifications.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {query} from '../dist/application/queries.js';
import {D1RecipientLocales} from '../dist/infrastructure/d1/d1-recipient-locales.js';
import {handleHttp} from '../dist/transport/http-handler.js';
import {isApiQueryValue} from '@helpy/contracts';

const ok=value=>({ok:true,value});
async function setup(t,{email=false,verified=false}={}){
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-notifications-')),file=path.join(directory,'state.sqlite'),h=harness(),channel=email?'email':'test-channel',options={kind:email?'email':'test',channel,retrySeconds:5,maxAttempts:3};
  if(verified){h.claims.set('verified-email',{id:'claim-email',purpose:'bind',identity:{method:'email_otp',subject:h.repository.state.users.master.email},email:h.repository.state.users.master.email,phone:null,expiresAt:1000,ownerId:'master'});await h.ok('master:master',{type:'bind_contact',proof:'verified-email'});}
  h.ports.notifications.supportedChannels=[channel];
  await h.ok('master:master',{type:'preferences',preference:{userId:'master',role:'master',channels:[channel],eventTypes:[email?'payment_status':'job_published'],soundRequested:false}});
  if(email){await h.completed('card');await h.ok('admin',{type:'start_payout',jobId:'job',attemptId:'payout'});h.outcomes.set('payout-success',{operationId:'payout',amount:h.repository.state.payouts.job.amount,currency:'THB',status:'success'});await h.ok('admin',{type:'payout_outcome',jobId:'job',proof:'payout-success'});}else await h.published();
  let db=new LocalDatabase(file,{f5:true}),repository=new D1AtomicRepository(db),adapter=await persistentNotifications(path.join(directory,'effects'),options);const ports={...h.ports,repository,notifications:adapter};let core=new DomainCore(ports);
  assert.equal((await repository.transact('seed-notifications','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok,true);
  const event=(await repository.read()).events.findLast(event=>event.recipients.includes('master')&&event.type===(email?'payment_status':'job_published'));
  t.after(async()=>{if(db.sqlite.isOpen)db.close();await rm(directory,{recursive:true,force:true});});
  return {h,ports,event,channel,directory,send:()=>core.dispatchNotification('admin',event.id,'master',channel,'delivery'),get adapter(){return adapter;},get repository(){return repository;},async reopen(){db.close();db=new LocalDatabase(file,{openExisting:true,f5:true});repository=new D1AtomicRepository(db);adapter=await persistentNotifications(path.join(directory,'effects'),options);Object.assign(ports,{repository,notifications:adapter});core=new DomainCore(ports);}};
}

test('F5 NOT-06/07 unknown reply is reconciled from the persisted channel effect after reopen, never delivered again',async t=>{
  const f=await setup(t);f.adapter.control.dropNextReply=true;assert.equal((await f.send()).error.code,'RepositoryOutcomeUnknown');assert.equal(f.adapter.control.calls,1);assert.equal((await f.repository.read()).deliveries.delivery.status,'pending');
  await f.reopen();assert.equal((await f.send()).value,'delivered');assert.equal(f.adapter.control.calls,0);assert.equal((await f.repository.read()).deliveries.delivery.attempt,1);assert.equal((await readdir(path.join(f.directory,'effects'))).length,1);
  assert.equal((await f.send()).value,'delivered');assert.equal((await f.repository.read()).events.filter(event=>event.type==='operation:notification_result').length,1);
});

test('F5 NOT-07 authenticated failed delivery permits a bounded same-identity retry only after backoff; unknown does not start a new attempt',async t=>{
  const f=await setup(t);f.adapter.control.status='failed';assert.equal((await f.send()).value,'failed');assert.equal((await f.send()).value,'requested');assert.equal(f.adapter.control.calls,1);
  f.h.clock.value+=5;f.adapter.control.status='delivered';const retried=await f.send();assert.equal(retried.ok,true,JSON.stringify(retried));assert.equal(retried.value,'delivered');const state=await f.repository.read();assert.equal(state.deliveries.delivery.attempt,2);assert.equal(Object.keys(state.deliveries).length,1);assert.equal(f.adapter.control.calls,2);
  await assert.rejects(()=>f.repository.transact('forged-attempt','fixture','forged','return',value=>{value.deliveries.delivery={...value.deliveries.delivery,attempt:3};return ok(null);}));assert.equal((await f.repository.read()).deliveries.delivery.attempt,2);
  const pending=await setup(t);pending.adapter.control.status='unknown';assert.equal((await pending.send()).error.code,'RepositoryOutcomeUnknown');
  for(let index=0;index<10;index++){assert.equal((await pending.send()).value,'requested');pending.h.clock.value+=5;}
  const unknown=await pending.repository.read();assert.equal(unknown.deliveries.delivery.attempt,1);assert.equal(unknown.deliveries.delivery.status,'pending');assert.equal(unknown.events.filter(event=>event.type==='operation:notification_reconcile').length,3);assert.equal(pending.adapter.control.calls,1);
});

test('F5 NOT-03/08 financial email needs a canonical verified contact, not a nonempty profile email; Inbox is independent',async t=>{
  const unverified=await setup(t,{email:true}),before=await unverified.repository.read();assert.equal((await unverified.send()).error.code,'ContactUnverified');assert.equal(unverified.adapter.control.calls,0);assert.deepEqual((await unverified.repository.read()).deliveries,before.deliveries);
  const inbox=await query(unverified.repository,unverified.ports.auth,unverified.h.clock,'master:master',{type:'platform_inbox',cursor:null,limit:50});assert.equal(inbox.ok,true);assert.ok(inbox.value.events.some(event=>event.id===unverified.event.id));
  const verified=await setup(t,{email:true,verified:true});assert.equal((await verified.send()).value,'delivered');assert.equal(verified.adapter.control.calls,1);
  for(const name of await readdir(path.join(verified.directory,'effects'))){const stored=await readFile(path.join(verified.directory,'effects',name),'utf8');const object=JSON.parse(stored),payload=Buffer.from(object.bytes,'base64').toString('utf8');assert.ok(!payload.includes(verified.h.repository.state.users.master.email));assert.ok(!payload.includes('proof'));}
});

test('F5 NOT-05/07 missing capability, channel outage and changed provider binding cannot invoke or acknowledge a different external channel',async t=>{
  const f=await setup(t);f.adapter.control.available=false;assert.equal((await f.send()).error.code,'RouteUnavailable');assert.equal(f.adapter.control.calls,0);f.adapter.control.available=true;
  const original=f.ports.notifications;f.ports.notifications={supportedChannels:[f.channel],deliver:original.deliver};assert.equal((await f.send()).error.code,'RouteUnavailable');assert.equal(f.adapter.control.calls,0);f.ports.notifications=original;
  f.adapter.control.dropNextReply=true;await f.send();const capability=original.capability;
  original.capability=async channel=>{const value=await capability(channel);return value.ok?ok({...value.value,providerId:'different-provider-account'}):value;};assert.equal((await f.send()).error.code,'Conflict');assert.equal(f.adapter.control.calls,1);assert.equal((await f.repository.read()).deliveries.delivery.status,'pending');
});

test('F5 NOT-07 BG-04 concurrent reconciliation consumes one durable poll per backoff window across independent cores',async t=>{
  const f=await setup(t);f.adapter.control.status='unknown';await f.send();let calls=0;
  f.adapter.reconcile=async()=>{calls++;return ok('unknown');};
  const cores=Array.from({length:8},()=>new DomainCore({...f.ports,repository:new D1AtomicRepository(f.repository.db)}));
  for(let window=0;window<4;window++){
    await Promise.all(cores.map(core=>core.dispatchNotification('admin',f.event.id,'master',f.channel,'delivery')));
    assert.equal(calls,Math.min(window+1,3));
    const state=await f.repository.read();assert.equal(state.events.filter(event=>event.type==='operation:notification_reconcile').length,Math.min(window+1,3));
    await Promise.all(cores.map(core=>core.dispatchNotification('admin',f.event.id,'master',f.channel,'delivery')));
    assert.equal(calls,Math.min(window+1,3));f.h.clock.value+=5;
  }
  await f.reopen();assert.equal((await f.send()).value,'requested');assert.equal(f.adapter.control.calls,0);
});

test('PASS5 RES-03/09 authenticated interface choices order TH/RU/EN delivery by role, survive reopen and recheck preferences after claim',async t=>{
 const f=await setup(t),core=new DomainCore(f.ports);let locales=new D1RecipientLocales(f.repository.db);f.ports.recipientLocales=locales;
 const app=()=>({ports:f.ports,core,photos:{},recipientLocales:locales});
 for(const role of ['client','master']){
  const session=`${role}:${role}`,chat=`locale-${role}`,source=role.repeat(8);
  assert.equal((await core.execute(session,`request-${role}`,{type:'request_support',id:`request-${role}`,reason:'SYNTHETIC LOCALE REQUEST',photoIds:[],attachmentSetId:null})).ok,true);
  assert.equal((await core.execute('admin',`open-${role}`,{type:'support',id:chat,userId:role,userRole:role,basis:'contact',basisId:`request-${role}`})).ok,true);
  assert.equal((await core.execute(session,`preferences-${role}`,{type:'preferences',preference:{userId:role,role,channels:[f.channel],eventTypes:['chat_message'],soundRequested:true}})).ok,true);
  for(const [index,locale]of ['th','ru','en'].entries()){
   const headers={authorization:`Bearer ${session}`,'content-type':'application/json','x-helpy-interface-locale':locale,'x-helpy-interface-source':source,'x-helpy-interface-revision':String(index+1),'x-helpy-locale-sync':'true'};
   const response=await handleHttp({method:'POST',path:'/api/v1/queries',headers,body:Buffer.from(JSON.stringify({query:{type:'session'}}))},app());assert.equal(response.status,200);
   assert.equal((await locales.read(role,role)).value,locale);
   if(index===2){await locales.remember({userId:role,role,permissions:[]},'th',{source,revision:1});assert.equal((await locales.read(role,role)).value,'en');}
   const id=`payload-${role}-${index}`;assert.equal((await core.execute('admin',id,{type:'message',id,chatId:chat,original:'SYNTHETIC BODY NOT IN PAYLOAD',photoIds:[],sender:'helpy'})).ok,true);
   const event=(await f.repository.read()).events.find(value=>value.type==='chat_message'&&value.subjectId===id),calls=f.adapter.control.calls;
   let delivered;const deliver=f.ports.notifications.deliver;f.ports.notifications.deliver=async(...args)=>{delivered=args[1];return deliver(...args);};
   assert.equal((await core.dispatchNotification('admin',event.id,role,f.channel,id)).value,'delivered');assert.equal(delivered.locale,locale);assert.equal(delivered.recipientId,role);assert.equal(delivered.recipientRole,role);
   assert.equal((await core.dispatchNotification('admin',event.id,role,f.channel,id)).value,'delivered');assert.equal(f.adapter.control.calls,calls+1);
   f.ports.notifications.deliver=deliver;
  }
 }
 assert.equal((await locales.read('client','master')).value,null);assert.equal((await locales.read('admin','admin')).value,null);
 const invalid=await handleHttp({method:'POST',path:'/api/v1/queries',headers:{authorization:'Bearer invalid','content-type':'application/json','x-helpy-interface-locale':'th'},body:Buffer.from('{"query":{"type":"session"}}')},app());assert.equal(invalid.status,401);assert.equal((await locales.read('master','master')).value,'en');
 await f.reopen();locales=new D1RecipientLocales(f.repository.db);f.ports.recipientLocales=locales;assert.equal((await locales.read('client','client')).value,'en');assert.equal((await locales.read('master','master')).value,'en');
 const id='post-claim-withdrawal';await core.execute('admin',id,{type:'message',id,chatId:'locale-master',original:'SYNTHETIC WITHDRAWAL',photoIds:[],sender:'helpy'});
 const event=(await f.repository.read()).events.find(value=>value.type==='chat_message'&&value.subjectId===id),claim=f.repository.claimDelivery.bind(f.repository),calls=f.adapter.control.calls;
 f.repository.claimDelivery=async id=>{const result=await claim(id);await core.execute('master:master','disable-after-claim',{type:'preferences',preference:{userId:'master',role:'master',channels:[],eventTypes:[],soundRequested:false}});return result;};
 assert.equal((await core.dispatchNotification('admin',event.id,'master',f.channel,id)).error.code,'RouteUnavailable');assert.equal(f.adapter.control.calls,calls);
});

test('PASS5 RES-04 Feedback has one exact addressed Inbox resource and a minimal protected projection, never a support chat',async t=>{
 const f=await setup(t),core=new DomainCore(f.ports),before=await f.repository.read(),input={type:'feedback',id:'linked-feedback',original:'SYNTHETIC FEEDBACK <img src=x>'};
 assert.equal((await core.execute('client:client','feedback-operation',input)).ok,true);assert.equal((await core.execute('client:client','feedback-operation',input)).ok,true);
 const send=(token,query)=>handleHttp({method:'POST',path:'/api/v1/queries',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:Buffer.from(JSON.stringify({query}))},{ports:f.ports,core,photos:{}});
 const inbox=await send('admin',{type:'platform_inbox',cursor:null,limit:50}),event=inbox.body.value.events.find(value=>value.type==='feedback_received');assert.equal(event.resource.kind,'feedback');assert.equal(event.resource.id,input.id);assert.equal(event.resource.available,true);
 const detail=await send('admin',{type:'administrative_resource',kind:'feedback',id:input.id});assert.equal(detail.status,200);assert.equal(isApiQueryValue(detail.body.value),true);assert.deepEqual(detail.body.value.resource.feedback,{id:input.id,authorId:'client',original:input.original,at:f.h.clock.now()});
 assert.equal((await send('master:master',{type:'administrative_resource',kind:'feedback',id:input.id})).status,403);
 const authenticate=f.ports.auth.authenticate;f.ports.auth.authenticate=async token=>token==='other-support'?ok({userId:'other',role:'admin',permissions:['support']}):token==='oversight'?ok({userId:'oversight',role:'admin',administrativeLevel:'superadmin',permissions:[]}):authenticate(token);
 assert.equal((await send('other-support',{type:'administrative_resource',kind:'feedback',id:input.id})).status,403);
 const oversight=await send('oversight',{type:'platform_inbox',audience:'staff',cursor:null,limit:50});assert.equal(oversight.body.value.events.find(value=>value.type==='feedback_received').resource.available,false);assert.ok(!JSON.stringify(oversight).includes(input.original));
 f.ports.auth.authenticate=async token=>token==='admin'?ok({userId:'admin',role:'admin',permissions:[]}):authenticate(token);
 assert.equal((await send('admin',{type:'administrative_resource',kind:'feedback',id:input.id})).status,403);
 const after=await f.repository.read();assert.deepEqual(after.threads,before.threads);assert.deepEqual(after.ledger,before.ledger);assert.equal(after.events.filter(value=>value.type==='feedback_received'&&value.subjectId===input.id).length,1);
});

test('R6 RES-03 source high-water marks survive another device, concurrency, restart and failed writes without changing authority',async t=>{
 const f=await setup(t),actor={userId:'master',role:'master',permissions:[]},a='device_A_12345678',b='device_B_12345678';let locales=new D1RecipientLocales(f.repository.db);
 const select=(source,revision,locale)=>locales.remember(actor,locale,{source,revision});
 assert.equal((await select(a,1,'ru')).ok,true);assert.equal((await select(b,1,'en')).ok,true);
 assert.equal((await select(a,1,'ru')).ok,true);assert.equal((await locales.read('master','master')).value,'en');
 assert.equal((await select(a,1,'th')).error.code,'Conflict');assert.equal((await select(a,2,'ru')).ok,true);
 assert.equal((await locales.read('master','master')).value,'ru');
 const results=await Promise.all([select(a,3,'th'),select(b,2,'en')]);assert.ok(results.every(value=>value.ok));const confirmed=(await locales.read('master','master')).value;
 await select(a,2,'ru');await select(b,1,'en');assert.equal((await locales.read('master','master')).value,confirmed);
 await f.reopen();locales=new D1RecipientLocales(f.repository.db);await select(a,1,'ru');assert.equal((await locales.read('master','master')).value,confirmed);
 const core=new DomainCore({...f.ports,recipientLocales:locales}),app={ports:f.ports,core,photos:{},recipientLocales:locales};
 const request=(session,source,revision,locale)=>({method:'POST',path:'/api/v1/queries',headers:{authorization:'Bearer '+session,'content-type':'application/json','x-helpy-interface-source':source,'x-helpy-interface-revision':String(revision),'x-helpy-interface-locale':locale,'x-helpy-locale-sync':'true'},body:Buffer.from('{"query":{"type":"session"}}')});
 f.repository.db.fail=true;assert.equal((await handleHttp(request('master:master',b,3,'ru'),app)).status,503);f.repository.db.fail=false;
 assert.equal((await locales.read('master','master')).value,confirmed);assert.equal((await handleHttp(request('master:master',b,3,'ru'),app)).status,200);
 const restart=request('master:master','restarted_device_1234',1,'th');delete restart.headers['x-helpy-locale-sync'];assert.equal((await handleHttp(restart,app)).status,200);assert.equal((await locales.read('master','master')).value,'ru');
 restart.headers['x-helpy-locale-sync']='true';assert.equal((await handleHttp(restart,app)).status,200);assert.equal((await locales.read('master','master')).value,'th');
 await select(b,4,'ru');
 assert.equal((await handleHttp(request('client:client',a,1,'th'),app)).status,200);assert.equal((await locales.read('master','master')).value,'ru');assert.equal((await locales.read('client','client')).value,'th');
 assert.equal((await handleHttp(request('revoked',b,5,'en'),app)).status,401);assert.equal((await locales.read('master','master')).value,'ru');
 assert.equal((await handleHttp(request('master:master',b,0,'en'),app)).status,400);
 const before=await f.repository.read();assert.equal((await handleHttp(request('master:master',a,4,'th'),app)).status,200);const after=await f.repository.read();assert.deepEqual(after,before);
});
