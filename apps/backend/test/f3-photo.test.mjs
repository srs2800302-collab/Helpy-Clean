import assert from 'node:assert/strict';import test from 'node:test';
import { PhotoApplicationService } from '../dist/application/photo-service.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1PhotoMetadataStore } from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import { R2PhotoStore,photoMetadataLookup } from '../dist/infrastructure/media/r2-photo-store.js';
import { CloudflareImageProcessor } from '../dist/infrastructure/media/cloudflare-image-processor.js';
import { LocalDatabase } from './f3-d1-harness.mjs';import {harness} from './f2-harness.mjs';
import {bucket} from './f3-media-harness.mjs';
import {query} from '../dist/application/queries.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {createNodeServer} from '../dist/infrastructure/node-server.js';
import {once} from 'node:events';
import {scope,catalog} from './f2-fixtures.mjs';
import {LocalImages} from './f5-local-images.mjs';
import {syntheticPng} from './f5-image-fixture.mjs';
const ok=value=>({ok:true,value});
const digest=async bytes=>Buffer.from(await crypto.subtle.digest('SHA-256',bytes)).toString('hex');
async function fixture(h=harness()) {
 const db=new LocalDatabase(),repo=new D1AtomicRepository(db);await repo.transact('seed','fixture','seed','return',s=>{Object.assign(s,h.repository.state);return ok(null);});
 const metadata=new D1PhotoMetadataStore(repo),b=bucket(),objects=new R2PhotoStore(b),images={async process(){return ok(new Uint8Array([1,2,3]));}};
 const service=new PhotoApplicationService(repo,h.ports.auth,metadata,objects,images,digest,h.clock);return {h,db,repo,metadata,b,objects,images,service};
}
test('F3 photo registration/replay/content conflict/privacy and actual R2 head',async()=>{
 const f=await fixture(),ref={kind:'profile',id:'client'},source=new Uint8Array([1]);
 const store=()=>f.service.store('client:client','photo-op','photo',ref,'image/png',source);
 assert.equal((await store()).ok,true);assert.equal((await store()).ok,true);assert.equal(f.b.puts,1);
 assert.equal((await f.service.store('client:client','photo-op','photo',ref,'image/png',new Uint8Array([2]))).error.code,'Conflict');
 assert.equal((await f.service.read('stranger:client','photo')).error.code,'Unauthorized');
 assert.equal((await f.service.read('client:client','photo')).ok,true);
 f.b.data.clear();assert.equal((await photoMetadataLookup(f.metadata,f.objects).lookup(['photo'])).value[0].present,false);
 assert.equal((await f.service.read('client:client','photo')).error.code,'NotFound');
});
test('F3 photo orphan recovery uses same R2 object and no false registration',async()=>{
 const f=await fixture(),original=f.metadata.register.bind(f.metadata);let fail=true;
 f.metadata.register=async(...args)=>fail?{ok:false,error:{code:'RepositoryUnavailable',detail:'fixture'}}:original(...args);
 const store=()=>f.service.store('client:client','photo-op','photo',{kind:'profile',id:'client'},'image/png',new Uint8Array([1]));
 assert.equal((await store()).ok,false);assert.equal(await f.metadata.find('photo'),null);assert.equal(f.b.puts,1);
 fail=false;assert.equal((await store()).ok,true);assert.equal(f.b.puts,1);
});
test('F3 photo rejects future job, changed access, processor overflow and wrong owner',async()=>{
 const f=await fixture();let calls=0;f.images.process=async()=>{calls++;return ok(new Uint8Array(1572865));};
 assert.equal((await f.service.store('client:client','x','x',{kind:'job',id:'future'},'image/png',new Uint8Array([1]))).error.code,'NotFound');
 assert.equal(calls,0);
 assert.equal((await f.service.store('stranger:client','x','x',{kind:'profile',id:'client'},'image/png',new Uint8Array([1]))).error.code,'Unauthorized');
 assert.equal((await f.service.store('client:client','x','x',{kind:'profile',id:'client'},'image/png',new Uint8Array([1]))).error.code,'InvalidPhoto');
 assert.equal(f.b.puts,0);
});
test('F3 photo rechecks authentication after R2 I/O and before returning read bytes',async()=>{
 const f=await fixture(),authenticate=f.h.ports.auth.authenticate,put=f.b.put.bind(f.b);
 const revoked=async()=>({ok:false,error:{code:'Unauthorized',detail:'revoked'}});
 f.b.put=async(...args)=>{const result=await put(...args);f.h.ports.auth.authenticate=revoked;return result;};
 const store=()=>f.service.store('client:client','race-photo','race-photo',{kind:'profile',id:'client'},'image/png',new Uint8Array([1]));
 assert.equal((await store()).error.code,'Unauthorized');assert.equal(await f.metadata.find('race-photo'),null);assert.equal(f.b.puts,1);
 f.h.ports.auth.authenticate=authenticate;assert.equal((await store()).ok,true);assert.equal(f.b.puts,1);
 const read=f.objects.read.bind(f.objects);f.objects.read=async(...args)=>{const value=await read(...args);f.h.ports.auth.authenticate=revoked;return value;};
 assert.equal((await f.service.read('client:client','race-photo')).error.code,'Unauthorized');
});
test('F3 photo detaches source bytes before authentication and content hashing awaits',async()=>{
 const f=await fixture(),source=new Uint8Array([1]);f.images.process=async bytes=>{assert.equal(bytes[0],1);return ok(new Uint8Array([2]));};
 const pending=f.service.store('client:client','detached','detached',{kind:'profile',id:'client'},'image/png',source);source[0]=9;
 assert.equal((await pending).ok,true);
});
for(const role of ['client','master'])test(`F3 photo ${role} activation revocation follows accepted F2 job/chat access before replay or object I/O`,async()=>{
 const h=harness();await h.assigned();const f=await fixture(h),session=`${role}:${role}`,bytes=new Uint8Array([1]);
 const jobRef={kind:'job',id:'job'},chatRef={kind:'chat',id:'chat:job:master'};
 const store=()=>f.service.store(session,'role-job-photo','role-job-photo',jobRef,'image/png',bytes);
 assert.equal((await store()).ok,true);assert.equal((await f.service.store(session,'role-chat-photo','role-chat-photo',chatRef,'image/png',bytes)).ok,true);
 assert.equal((await f.repo.transact('revoke','fixture','revoke','return',s=>{s.users[role][`${role}Active`]=false;return ok(null);})).ok,true);
 const accepted=await query(f.repo,h.ports.auth,h.clock,session,{type:'job',jobId:'job'});assert.equal(accepted.error.code,'RoleInactive');
 let reads=0,processed=0;const read=f.objects.read.bind(f.objects);f.objects.read=async(...args)=>{reads++;return read(...args);};
 f.images.process=async()=>{processed++;return ok(new Uint8Array([2]));};
 const denied=result=>{assert.equal(result.ok,false,'A revoked role must not receive photo access');assert.equal(result.error.code,accepted.error.code);};
 for(const id of ['role-job-photo','role-chat-photo'])denied(await f.service.read(session,id));
 denied(await store());
 denied(await f.service.store(session,'new-photo','new-photo',jobRef,'image/png',bytes));
 assert.equal(reads,0);assert.equal(processed,0);assert.equal(f.b.puts,2);
 assert.equal((await f.service.store(session,'inactive-profile','inactive-profile',{kind:'profile',id:role},'image/png',bytes)).ok,true,'Profile preparation remains available before activation');
});
test('F5 CHAT-07 chat media refuses temporary upload, isolates unlinked working objects and keeps lawful closed-history replay',async()=>{
 const temporary=harness();await temporary.published();await temporary.offer();const blocked=await fixture(temporary);
 try {assert.equal((await blocked.service.store('client:client','temporary-photo','temporary-photo',{kind:'chat',id:'chat:job:master'},'image/png',new Uint8Array([1]))).error.code,'InvalidPhoto');assert.equal(blocked.b.puts,0);}finally{blocked.db.close();}
 const h=harness();await h.assigned();const f=await fixture(h),ref={kind:'chat',id:'chat:job:master'},bytes=new Uint8Array([1]);
 try {
  const store=()=>f.service.store('client:client','working-photo-operation','working-photo',ref,'image/png',bytes);
  assert.equal((await store()).ok,true);assert.equal((await f.service.read('master:master','working-photo')).error.code,'Unauthorized');
  const core=new DomainCore({...h.ports,repository:f.repo,photos:photoMetadataLookup(f.metadata,f.objects)});
  assert.equal((await core.execute('client:client','linked-photo-message',{type:'message',id:'linked-message',chatId:ref.id,original:'',photoIds:['working-photo'],sender:'user'})).ok,true);
  assert.equal((await f.service.read('master:master','working-photo')).ok,true);
  assert.equal((await core.execute('client:client','accept-photo-job',{type:'accept_work',jobId:'job',accepted:true,explanation:''})).ok,true);
  assert.equal((await core.execute('master:master','complete-photo-job',{type:'complete',jobId:'job'})).ok,true);
  assert.equal((await store()).ok,true);assert.equal((await f.service.read('master:master','working-photo')).ok,true);assert.equal(f.b.puts,1);
  assert.equal((await f.service.store('client:client','closed-new-photo','closed-new-photo',ref,'image/png',bytes)).error.code,'ChatClosed');
 }finally{f.db.close();}
});
test('F5 CHAT-07 support upload uses the existing attachment policy and a policy change during processing cannot register an object',async()=>{
 const h=harness();await h.completed();await h.ok('master:master',{type:'request_repayment',id:'request',amount:100n,confirmed:true});
 await h.ok('admin',{type:'support',id:'support',userId:'master',userRole:'master',basis:'repayment',basisId:'request'});
 const f=await fixture(h),service=new PhotoApplicationService(f.repo,h.ports.auth,f.metadata,f.objects,f.images,digest,h.clock,h.ports.supportAttachments),ref={kind:'chat',id:'support'};
 try {
  assert.equal((await service.store('master:master','support-photo','support-photo',ref,'image/png',new Uint8Array([1]))).error.code,'InvalidPhoto');assert.equal(f.b.puts,0);
  h.ports.supportAttachments.photosAllowed=()=>true;
  f.images.process=async()=>{h.ports.supportAttachments.photosAllowed=()=>false;return ok(new Uint8Array([1,2,3]));};
  assert.equal((await service.store('master:master','revoked-support-photo','revoked-support-photo',ref,'image/png',new Uint8Array([1]))).error.code,'InvalidPhoto');assert.equal(f.b.puts,0);
 }finally{f.db.close();}
});
test('F3 photo validates opaque authentication results and rejects malformed authority before processing',async()=>{
 const f=await fixture();let processed=0;f.images.process=async()=>{processed++;return ok(new Uint8Array([2]));};
 for(const value of [null,{ok:'true',value:{}},ok({userId:'client',role:'client'}),ok({userId:'client',role:'scheduler',permissions:[]}),ok({userId:'client',role:'admin',permissions:'accounts'})]){
  f.h.ports.auth.authenticate=async()=>value;
  const result=await f.service.store('opaque-session','bad-auth','bad-auth',{kind:'profile',id:'client'},'image/png',new Uint8Array([1]));
  assert.equal(result.ok,false);assert.equal(result.error.code,'Unauthorized');
 }
 assert.equal(processed,0);assert.equal(f.b.puts,0);assert.equal(await f.metadata.find('bad-auth'),null);
});

test('PASS5 RES-01/02 actual HTTP/D1 metadata binds published scope photos and authorizes an eligible master without an Offer',async t=>{
 const h=harness();h.repository.state.users.master2.specialization={categoryIds:['cleaning'],entityIds:[]};
 for(const scenario of h.repository.state.published[h.repository.state.current].scenarios)for(const request of scenario.form.photos)request.formats=['image/webp'];
 const f=await fixture(h),processor=new CloudflareImageProcessor(new LocalImages());f.images.process=(...args)=>processor.process(...args);
 const ports={...h.ports,repository:f.repo,photos:photoMetadataLookup(f.metadata,f.objects)},core=new DomainCore(ports),server=createNodeServer({ports,core,photos:f.service});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});f.db.close();});
 const origin=`http://127.0.0.1:${server.address().port}`,item=scope(h.fixture),ids=Object.values(item.photos).flat(),draft={items:[item],cep:'1000',publicAddress:'SYNTHETIC PUBLIC STREET',address:'SYNTHETIC PRIVATE UNIT', point: { latitude: 13.7, longitude: 100.5 }, details: { building: 'SYNTHETIC BUILDING' }};
 const post=async(path,body,session='client:client')=>{const response=await fetch(origin+path,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${session}`},body:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
 const send=(operationId,command,session)=>post('/api/v1/commands',{operationId,command},session);
 const upload=async(id,ref)=>{const response=await fetch(origin+`/api/v1/photos/${encodeURIComponent(id)}`,{method:'PUT',headers:{authorization:'Bearer client:client','content-type':'image/png','idempotency-key':`upload:${id}`,'x-business-ref-kind':ref.kind,'x-business-ref-id':ref.id},body:syntheticPng});assert.equal(response.status,200,JSON.stringify(await response.json()));};
 assert.equal((await send('new-scope',{type:'new_job',id:'scope',draft})).status,200);
 for(const [index,id] of ids.entries())await upload(id,index===0?{kind:'profile',id:'client'}:{kind:'job',id:'scope'});
 const unbound=await f.repo.read();assert.equal((await send('bad-publish',{type:'publish_job',jobId:'scope'})).body.error.code,'InvalidPhoto');assert.deepEqual(await f.repo.read(),unbound);
 const replacement='correct-scope-photo';await upload(replacement,{kind:'job',id:'scope'});
 item.photos[Object.keys(item.photos)[0]][0]=replacement;ids[0]=replacement;
 await upload('portrait',{kind:'profile',id:'client'});await upload('outside-snapshot',{kind:'job',id:'scope'});
 const wrong=structuredClone(draft);wrong.items[0].photos[Object.keys(item.photos)[0]][0]='portrait';
 const before=await f.repo.read();assert.equal((await send('wrong-draft',{type:'edit_draft',jobId:'scope',draft:wrong})).body.error.code,'InvalidPhoto');assert.deepEqual(await f.repo.read(),before);
 assert.equal((await send('wrong-new',{type:'new_job',id:'unrelated',draft})).body.error.code,'InvalidPhoto');assert.deepEqual(await f.repo.read(),before);
 assert.equal((await send('correct-draft',{type:'edit_draft',jobId:'scope',draft})).status,200);
 assert.equal((await send('publish-scope',{type:'publish_job',jobId:'scope'})).status,200);
 const published=await f.repo.read();assert.deepEqual(published.jobs.scope.offers,{});
 const job=await post('/api/v1/queries',{query:{type:'job',jobId:'scope'}},'master:master');assert.equal(job.status,200);assert.equal(job.body.value.job.address,null);
 for(const id of ids){const response=await fetch(origin+`/api/v1/photos/${encodeURIComponent(id)}`,{headers:{authorization:'Bearer master:master'}});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'private, no-store');const bytes=Buffer.from(await response.arrayBuffer());assert.equal(bytes.toString('ascii',8,12),'WEBP');assert.deepEqual((await f.metadata.find(id)).businessRef,{kind:'job',id:'scope'});}
 for(const [id,session] of [[ids[0],'master2:master'],[ids[0],'stranger:client'],['outside-snapshot','master:master'],['portrait','master:master']]){
  const response=await fetch(origin+`/api/v1/photos/${encodeURIComponent(id)}`,{headers:{authorization:`Bearer ${session}`}});assert.equal(response.status,403);assert.equal((await response.json()).error.code,'Forbidden');
 }
 assert.equal((await fetch(origin+`/api/v1/photos/${encodeURIComponent(ids[0])}`)).status,401);
 assert.deepEqual(await f.repo.read(),published,'Photo and job reads cannot create offers/messages/financial facts');
 assert.equal((await send('offer-scope',{type:'initial_offer',jobId:'scope',id:'scope-offer',chatId:'scope-chat'},'master:master')).status,200);
 assert.equal((await send('temporary-new-photo',{type:'message',id:'temporary-new-photo',chatId:'scope-chat',original:'',photoIds:[ids[0]],sender:'user'})).body.error.code,'InvalidPhoto');
 assert.equal((await fetch(origin+`/api/v1/photos/${encodeURIComponent(ids[0])}`,{headers:{authorization:'Bearer master:master'}})).status,200);
 assert.equal((await send('publish-scope',{type:'publish_job',jobId:'scope'})).status,200);
 assert.equal((await f.repo.read()).events.filter(event=>event.type==='operation:publish_job'&&event.operationId==='publish-scope').length,1);
 assert.equal((await send('exclude-master',{type:'terminate_negotiation',jobId:'scope',masterId:'master',confirmed:true,reason:'Synthetic withdrawal'},'master:master')).status,200);
 assert.equal((await post('/api/v1/queries',{query:{type:'job',jobId:'scope'}},'master:master')).status,403);
 assert.equal((await fetch(origin+`/api/v1/photos/${encodeURIComponent(ids[0])}`,{headers:{authorization:'Bearer master:master'}})).status,403);
 assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('PASS5 RES-01 same-owner unrelated media cannot enter profile, working chat, result or cancellation; linked evidence remains lawful',async t=>{
 const h=harness();await h.assigned('cash','first');await h.assigned('cash','second');const f=await fixture(h);t.after(()=>f.db.close());
 const ports={...h.ports,repository:f.repo,photos:photoMetadataLookup(f.metadata,f.objects)},core=new DomainCore(ports);
 for(const [id,ref] of [['first-photo',{kind:'job',id:'first'}],['second-photo',{kind:'job',id:'second'}],['master-profile',{kind:'profile',id:'master'}]])assert.equal((await f.service.store('master:master',`upload:${id}`,id,ref,'image/png',new Uint8Array([1]))).ok,true);
 const refused=async(command)=>{const before=await f.repo.read(),result=await core.execute('master:master',`denied:${command.type}`,command);assert.equal(result.error.code,'InvalidPhoto');assert.deepEqual(await f.repo.read(),before);};
 await refused({type:'profile',displayName:'Master',photoId:'first-photo',specialization:{categoryIds:['appliance'],entityIds:[]}});
 await refused({type:'message',id:'wrong-message',chatId:'chat:first:master',original:'',photoIds:['second-photo'],sender:'user'});
 await refused({type:'submit_result',jobId:'first',explanation:'Result',photoIds:['second-photo']});
 await refused({type:'cancel',jobId:'first',id:'wrong-cancel',reason:'Review',explanation:'Review',classification:'partial',remainingWork:'Finish',evidence:['second-photo'],confirmed:true});
 const message={type:'message',id:'right-message',chatId:'chat:first:master',original:'',photoIds:['first-photo'],sender:'user'};
 assert.equal((await core.execute('master:master','right-message',message)).ok,true);
 assert.equal((await core.execute('master:master','right-result',{type:'submit_result',jobId:'first',explanation:'Result',photoIds:['first-photo']})).ok,true);
 assert.equal((await core.execute('master:master','right-profile',{type:'profile',displayName:'Master',photoId:'master-profile',specialization:{categoryIds:['appliance'],entityIds:[]}})).ok,true);
 assert.equal((await core.execute('client:client','linked-resolution',{type:'open_resolution',id:'linked-case',jobId:'first',evidence:['right-message']})).ok,true,'The other participant may reference allowed related evidence');
 assert.equal((await core.execute('master:master','right-message',message)).ok,true);
 assert.equal((await f.repo.read()).events.filter(event=>event.type==='chat_message'&&event.subjectId==='right-message').length,1);
 assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
function webp(chunks) {
 const body=Buffer.concat(chunks.map(([kind,data])=>{const h=Buffer.alloc(8);h.write(kind);h.writeUInt32LE(data.length,4);return Buffer.concat([h,data,data.length%2?Buffer.alloc(1):Buffer.alloc(0)]);}));
 const head=Buffer.alloc(12);head.write('RIFF');head.writeUInt32LE(body.length+4,4);head.write('WEBP',8);return new Uint8Array(Buffer.concat([head,body]));
}
test('F3 Images actual capability/MIME guard, bounded single WebP output, explicit EXIF/GPS/XMP removal',async()=>{
 let calls=0;const encoded=webp([['VP8X',Buffer.alloc(10,12)],['EXIF',Buffer.from('GPS synthetic')],['XMP ',Buffer.from('private')],['VP8 ',Buffer.from('encoded pixels')]]);
 const binding={
   async info(){return {format:'image/jpeg',width:600,height:800};},
   input(){return {
     transform(options){assert.deepEqual(options,{width:1920,height:1920,fit:'scale-down'});return this;},
     async output(options){
       calls++;assert.deepEqual(options,{format:'image/webp',quality:80});
       return {image(){return new ReadableStream({start(c){c.enqueue(encoded);c.close();}});}};
     },
   };},
 };
 const adapter=new CloudflareImageProcessor(binding),r=await adapter.process(new Uint8Array([1]),'image/jpeg',1572864);
 assert.equal(r.ok,true);const text=Buffer.from(r.value).toString();for(const marker of ['EXIF','GPS','XMP ','private'])assert.ok(!text.includes(marker));assert.equal(calls,1);
 assert.equal((await adapter.process(new Uint8Array([1]),'image/png',1572864)).ok,false);
 assert.equal((await adapter.process(new Uint8Array([1]),'image/svg+xml',1572864)).ok,false);
 assert.equal((await adapter.process(new Uint8Array([1]),'image/jpeg',4)).ok,false);
 binding.info=async()=>{throw Object.assign(new Error('invalid image'),{code:9412});};assert.equal((await adapter.process(new Uint8Array([1]),'image/jpeg',1572864)).error.code,'InvalidPhoto');
 binding.info=async()=>{throw new Error('provider unavailable');};assert.equal((await adapter.process(new Uint8Array([1]),'image/jpeg',1572864)).error.code,'InfrastructureUnavailable');
});

test('PASS5 RES-12 published scope, media and dialog labels survive a new catalog and the publication deadline',async t=>{
 const h=harness({initialDuration:10});
 const configurePhotos=c=>{for(const scenario of c.scenarios)for(const request of scenario.form.photos)request.formats=['image/webp'];return c;};
 configurePhotos(h.repository.state.published[h.repository.state.current]);
 const f=await fixture(h);f.images.process=async bytes=>ok(Uint8Array.from(bytes));
 const ports={...h.ports,repository:f.repo,photos:photoMetadataLookup(f.metadata,f.objects)},core=new DomainCore(ports),server=createNodeServer({ports,core,photos:f.service});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});f.db.close();});
 const origin=`http://127.0.0.1:${server.address().port}`,C='client:client',M='master:master',A='admin';
 const post=async(path,body,session)=>{const response=await fetch(origin+path,{method:'POST',headers:{authorization:`Bearer ${session}`,'content-type':'application/json'},body:JSON.stringify(body)});return {status:response.status,body:await response.json()};};
 const send=async(operationId,command,session)=>{const r=await post('/api/v1/commands',{operationId,command},session);assert.equal(r.status,200,JSON.stringify(r.body));return r.body.value;};
 const read=async(query,session)=>{const r=await post('/api/v1/queries',{query},session);assert.equal(r.status,200,JSON.stringify(r.body));return r.body.value;};
 const photoBytes=new Map();
 for(const id of ['protected','empty']){
  const item=scope(h.fixture,'washer','install_connect',id),draft={items:[item],cep:'1000',publicAddress:'SYNTHETIC PUBLIC STREET',address:'SYNTHETIC PRIVATE UNIT', point: { latitude: 13.7, longitude: 100.5 }, details: { building: 'SYNTHETIC BUILDING' }};
  await send(`new:${id}`,{type:'new_job',id,draft},C);
  for(const photoId of Object.values(item.photos).flat()){
   const bytes=new TextEncoder().encode(photoId);photoBytes.set(photoId,Buffer.from(bytes));
   assert.equal((await f.service.store(C,`upload:${photoId}`,photoId,{kind:'job',id},'image/png',bytes)).ok,true);
  }
  await send(`publish:${id}`,{type:'publish_job',jobId:id},C);
 }
 await send('offer-protected',{type:'initial_offer',jobId:'protected',id:'protected-offer',chatId:'protected-chat'},M);
 for(const [id,session] of [['c',C],['m',M]])await send(`message:${id}`,{type:'message',id:`message:${id}`,chatId:'protected-chat',original:'SYNTHETIC MESSAGE',photoIds:[],sender:'user'},session);
 const original=(await f.repo.read()).jobs.protected.snapshot,originalView=(await read({type:'job',jobId:'protected'},M)).job;
 const history=await read({type:'chat_history',chatId:'protected-chat'},M);assert.equal(history.messages.length,2);
 const active=(await read({type:'feed'},M)).jobs;assert.ok(['protected','empty'].every(id=>active.some(job=>job.id===id)));
 const oldLabels=(await read({type:'dialogs'},M)).dialogs.find(d=>d.id==='protected-chat').jobLabels;
 assert.equal(originalView.address,null);assert.ok(oldLabels.length===3&&oldLabels.every(label=>label.text.includes('entity:washer')));
 const revised=configurePhotos(catalog({approved:false,version:2}));
 const title=revised.texts.find(text=>text.id==='entity:washer');for(const edition of Object.values(title.editions))edition.text='SYNTHETIC REVISED WASHER';
 await send('catalog-save',{type:'save_catalog',draft:revised,expectedSequence:null},A);
 await send('catalog-approve',{type:'approve_content_set',key:'test-catalog:2',sequence:1,revisions:revised.texts.map(text=>({textId:text.id,revision:text.revision})),confirmed:true},A);
 await send('catalog-publish',{type:'publish_catalog',key:'test-catalog:2',sequence:2},A);
 const current=await f.repo.read();assert.equal(current.current,'test-catalog:2');
 assert.ok(Object.values(current.published[current.current].texts.find(text=>text.id==='entity:washer').editions).every(edition=>edition.text==='SYNTHETIC REVISED WASHER'));
 h.clock.value+=11;
 for(const id of ['protected','empty'])await send(`deadline:${id}`,{type:'publication_deadline',jobId:id,cycleIndex:0},A);
 const before=await f.repo.read();assert.deepEqual(before.jobs.protected.snapshot,original);assert.equal(before.jobs.empty.state,'expired');
 assert.deepEqual((await read({type:'job',jobId:'protected'},M)).job,originalView);
 assert.deepEqual(await read({type:'chat_history',chatId:'protected-chat'},M),history);
 const dialogs=(await read({type:'dialogs'},M)).dialogs,d=dialogs.find(item=>item.id==='protected-chat');assert.equal(d.canSend,true);assert.equal(d.canPhoto,false);assert.deepEqual(d.jobLabels,oldLabels);
 const events=(await read({type:'platform_inbox',cursor:null,limit:50},C)).events,offer=events.find(event=>event.type==='initial_offer_sent'&&event.resource?.id==='protected');assert.equal(offer.resource.chatId,'protected-chat');assert.deepEqual(offer.resource.jobLabels,oldLabels);
 const feed=(await read({type:'feed'},M)).jobs;assert.ok(!feed.some(job=>['protected','empty'].includes(job.id)));
 for(const id of Object.values(original.items[0].photos).flat()){
  const allowed=await fetch(origin+`/api/v1/photos/${encodeURIComponent(id)}`,{headers:{authorization:`Bearer ${M}`}});assert.equal(allowed.status,200);assert.deepEqual(Buffer.from(await allowed.arrayBuffer()),photoBytes.get(id));
  const denied=await fetch(origin+`/api/v1/photos/${encodeURIComponent(id)}`,{headers:{authorization:'Bearer master2:master'}});assert.equal(denied.status,403);
 }
 assert.equal((await post('/api/v1/queries',{query:{type:'job',jobId:'empty'}},M)).status,403);
 assert.deepEqual(await f.repo.read(),before);assert.deepEqual(f.db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
});
