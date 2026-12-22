import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {harness} from './f2-harness.mjs';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {persistentBucket} from './f5-persistent-media.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1PhotoMetadataStore} from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import {R2PhotoStore} from '../dist/infrastructure/media/r2-photo-store.js';
import {PhotoApplicationService} from '../dist/application/photo-service.js';
import {query} from '../dist/application/queries.js';
import {persistentNotifications} from './f5-persistent-notifications.mjs';
import {DomainCore} from '../dist/application/domain-core.js';
import {BackgroundRunner} from '../dist/application/background-runner.js';
import {BackgroundTranslations} from '../dist/application/background-translations.js';
const ok=value=>({ok:true,value});
test('AUD-01/02: trace authenticated photo registration to its real actor and scope',async t=>{
 const h=harness();await h.published();
 const dir=await mkdtemp(path.join(tmpdir(),'helpy-independent-photo-audit-'));
 const db=new LocalDatabase(path.join(dir,'state.sqlite'),{f5:true}),repository=new D1AtomicRepository(db);
 t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
 assert.equal((await repository.transact('seed-photo-audit','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return ok(null);})).ok,true);
 const auth={...h.ports.auth,async authenticate(token){if(token==='audit-only')return ok({userId:'audit-only',role:'admin',permissions:['audit']});if(token==='audit-resolution')return ok({userId:'audit-resolution',role:'admin',permissions:['audit','resolution']});return h.ports.auth.authenticate(token);}};
 const metadata=new D1PhotoMetadataStore(repository,h.clock),objects=new R2PhotoStore(await persistentBucket(path.join(dir,'objects')));
  const app=new PhotoApplicationService(repository,auth,metadata,objects,{async process(){return ok(new Uint8Array([1,2,3]));}},async bytes=>createHash('sha256').update(bytes).digest('hex'),h.clock);
 const photoId='independent-job-photo',op='independent-photo-upload';
 const saved=await app.store('client:client',op,photoId,{kind:'job',id:'job'},'image/png',new Uint8Array([255]));
 assert.equal(saved.ok,true);
 const state=await repository.read();
 const events=state.events.filter(e=>e.subjectId===photoId);

 const audit=await query(repository,auth,h.clock,'audit-only',{type:'admin_audit',from:0,to:1000,operation:null,status:null,identifier:photoId,cursor:null,limit:10});
 assert.equal(audit.ok,true);

 assert.equal(events.length,2);
 assert.ok(events.every(e=>e.context.kind==='job'&&e.context.jobId==='job'&&e.facts.mediaPermission==='resolution'));
 assert.equal(audit.value.rows.length,0,'Audit permission alone must not disclose job photo identifiers');
 const allowed=await query(repository,auth,h.clock,'audit-resolution',{type:'admin_audit',from:0,to:1000,operation:null,status:null,identifier:photoId,cursor:null,limit:10});
 assert.equal(allowed.ok,true,JSON.stringify(allowed));assert.equal(allowed.value.rows.length,2);
 assert.ok(events.every(e=>e.actorId==='client'&&e.actorRole==='client'),'Upload audit must preserve authenticated actor and role');
});

test('BG-05/NOT-05: do not deliver an obsolete negotiation reminder after assignment',async t=>{
 const h=harness();
 for(const actor of ['client','master'])await h.ok(actor+':'+actor,{type:'preferences',preference:{userId:actor,role:actor,channels:['test-channel'],eventTypes:['negotiation_reminder'],soundRequested:false}});
 await h.published();await h.offer();await h.message('client:client','SYNTHETIC REQUEST');
 h.clock.value=h.repository.state.threads['chat:job:master'].reminder.deadline;
 await h.ok('admin',{type:'reminders',jobId:'job'});
 const event=h.repository.state.events.find(e=>e.type==='negotiation_reminder');
 assert.ok(event);assert.equal(event.recipients.length,1);
 await h.assigned('cash');
 assert.equal(h.repository.state.jobs.job.state,'assigned');
 const dir=await mkdtemp(path.join(tmpdir(),'helpy-independent-reminder-'));
 const db=new LocalDatabase(path.join(dir,'state.sqlite'),{f5:true}),repository=new D1AtomicRepository(db);
 t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
 assert.equal((await repository.transact('seed-reminder','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return ok(null);})).ok,true);
 const adapter=await persistentNotifications(path.join(dir,'effects'),{kind:'test',channel:'test-channel',retrySeconds:5,maxAttempts:3});
 const core=new DomainCore({...h.ports,repository,notifications:adapter});
 const result=await core.dispatchNotification('admin',event.id,event.recipients[0],'test-channel','stale-reminder-delivery');

 assert.equal(result.error.code,'RouteUnavailable');
 assert.equal(adapter.control.calls,0,'A pending historical negotiation notification must not be sent after assignment');
});
test('BG-05/NOT-05: deliver a still-current negotiation reminder once',async t=>{
 const h=harness();
 for(const actor of ['client','master'])await h.ok(actor+':'+actor,{type:'preferences',preference:{userId:actor,role:actor,channels:['test-channel'],eventTypes:['negotiation_reminder'],soundRequested:false}});
 await h.published();await h.offer();await h.message('client:client','SYNTHETIC REQUEST');
 h.clock.value=h.repository.state.threads['chat:job:master'].reminder.deadline;
 await h.ok('admin',{type:'reminders',jobId:'job'});
 const event=h.repository.state.events.find(e=>e.type==='negotiation_reminder');
 assert.ok(event);assert.equal(event.recipients.length,1);
 assert.equal(h.repository.state.jobs.job.state,'published');
 const dir=await mkdtemp(path.join(tmpdir(),'helpy-independent-reminder-'));
 const db=new LocalDatabase(path.join(dir,'state.sqlite'),{f5:true}),repository=new D1AtomicRepository(db);
 t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
 assert.equal((await repository.transact('seed-reminder','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return ok(null);})).ok,true);
 const adapter=await persistentNotifications(path.join(dir,'effects'),{kind:'test',channel:'test-channel',retrySeconds:5,maxAttempts:3});
 const core=new DomainCore({...h.ports,repository,notifications:adapter});
 const result=await core.dispatchNotification('admin',event.id,event.recipients[0],'test-channel','stale-reminder-delivery');

 assert.equal(result.value,'delivered',JSON.stringify(result));
 assert.equal((await core.dispatchNotification('admin',event.id,event.recipients[0],'test-channel','stale-reminder-delivery')).value,'delivered');
 assert.equal(adapter.control.calls,1);
});
const hash=async s=>createHash('sha256').update(s).digest('hex');
test('F5 BG-05 selected portion bounds recipient lookup and advances the cursor',async()=>{
for(const size of [1,100,500]){
 const state={events:[],receipts:{},messages:{},threads:{thread:{context:{type:'support'}}},users:{user:{locale:'en'}},jobs:{},deliveries:{},preferences:{}};
 for(let i=0;i<size;i++){state.events.push({type:'chat_message',subjectId:'m'+i,recipients:['user'],recipientRoles:{user:'client'}});state.messages['m'+i]={id:'m'+i,original:'Hello',originalLanguage:'en',chatId:'thread'};}
 let reads=0,executed=0;
 const repo={read:async()=>state};
 const clock={now:()=>1000};
 let checkpoint={revision:0,cursor:null};const progress={read:async()=>checkpoint,advance:async(revision,cursor)=>{assert.equal(revision,checkpoint.revision);checkpoint={revision:revision+1,cursor};return true;}};
 const work=new BackgroundTranslations(repo,clock,{fingerprint:hash,providerVersion:'test'},hash,async()=>{executed++;return {ok:true,value:'applied'};},30,3,{read:async()=>{reads++;return {ok:true,value:'en'};}});
 const runner=new BackgroundRunner(repo,clock,progress,hash,async()=>{throw Error('unexpected command');},1,{channels:()=>[]},undefined,work);
 const result=await runner.tick();
 assert.equal(result.status,'completed');assert.equal(reads,1);assert.equal(executed,0);assert.match(checkpoint.cursor,/^[a-f0-9]{64}$/);
 const first=checkpoint.cursor;await runner.tick();assert.equal(reads,2);if(size>1)assert.notEqual(checkpoint.cursor,first);
}
});
