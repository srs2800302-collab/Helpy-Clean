import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {harness} from './f2-harness.mjs';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {composeBackground} from '../dist/infrastructure/cloudflare/background-composition.js';
import {translationWork} from '../dist/infrastructure/translation/translation-work.js';
import {D1RecipientLocales} from '../dist/infrastructure/d1/d1-recipient-locales.js';
import {handleHttp} from '../dist/transport/http-handler.js';

const ok=value=>({ok:true,value});
async function fixture(t){
  const h=harness();await h.published('temporary');await h.offer('temporary');await h.assigned('cash','working');await h.completed('cash','support-basis');
  await h.ok('master:master',{type:'request_repayment',id:'repayment',amount:100n,confirmed:true});await h.ok('admin',{type:'support',id:'support',userId:'master',userRole:'master',basis:'repayment',basisId:'repayment'});
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-auto-translation-')),file=path.join(directory,'state.sqlite');let db=new LocalDatabase(file,{f5:true}),repository=new D1AtomicRepository(db),calls=0;
  const control={fail:false,delay:null,source:'en'},translation={async detect(){return ok({language:control.source,reliable:true});},async translate(original,source,target){calls++;await control.delay?.();return control.fail?{ok:false,error:{code:'TranslationUnavailable',detail:'TranslationUnavailable'}}:ok(`${target}:${original}`);}};
  const ports={...h.ports,repository,translation,translationWork:translationWork('background-test-v1')};let core=new DomainCore(ports),locales=new D1RecipientLocales(db);
  assert.equal((await repository.transact('seed-auto-translation','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok,true);
  t.after(async()=>{if(db.sqlite.isOpen)db.close();await rm(directory,{recursive:true,force:true});});
  return {h,ports,control,get core(){return core;},get locales(){return locales;},get repository(){return repository;},get calls(){return calls;},runner:()=>composeBackground(ports,db,128,undefined,undefined,locales),async reopen(){db.close();db=new LocalDatabase(file,{openExisting:true,f5:true});repository=new D1AtomicRepository(db);ports.repository=repository;core=new DomainCore(ports);locales=new D1RecipientLocales(db);}};
}
test('F5 TR-01 BG-01/05 all six TH/RU/EN directions in temporary/working/support are discovered without clients, use the same saved translator and survive reopen',async t=>{
  const f=await fixture(t);let sequence=0;
  for(const [chatId,sender,senderType]of [['chat:temporary:master','client:client','user'],['chat:working:master','client:client','user'],['support','admin','helpy']]){
    for(const source of ['th','ru','en'])for(const target of ['th','ru','en'].filter(value=>value!==source)){
      f.control.source=source;const id=`automatic-${++sequence}`;
      assert.equal((await f.core.execute('master:master',`locale-${id}`,{type:'locale',locale:target})).ok,true);
      const before=f.calls,original=`SYNTHETIC ${source} ${id} 1200 THB`;
      assert.equal((await f.core.execute(sender,id,{type:'message',id,chatId,original,photoIds:[],sender:senderType})).ok,true);assert.equal(f.calls,before,'Sending does not await an external translation');
      const result=await f.runner().tick();assert.equal(result.status,'completed');
      const state=await f.repository.read(),saved=Object.values(state.savedTranslations).find(value=>value.resourceId===id&&value.target===target);
      assert.equal(saved?.translated,`${target}:${original}`);assert.equal(state.messages[id].original,original);
      assert.equal((await f.core.translateMessage('master:master',id,target)).value.translated,saved.translated);
      const after=f.calls;await f.runner().tick();assert.equal(f.calls,after);
    }
  }
  await f.reopen();const calls=f.calls;await f.runner().tick();assert.equal(f.calls,calls);
  const state=await f.repository.read();assert.equal(Object.values(state.messages).filter(value=>value.id.startsWith('automatic-')).length,18);
});
test('F5 TR-03 BG-04/06 concurrent triggers and an outage retain originals, apply bounded backoff and stop after the saved attempt limit',async t=>{
  const f=await fixture(t);await f.core.execute('master:master','recipient-locale',{type:'locale',locale:'ru'});
  await f.core.execute('client:client','retry-original',{type:'message',id:'retry-original',chatId:'chat:temporary:master',original:'SYNTHETIC RETRY ORIGINAL',photoIds:[],sender:'user'});
  f.control.fail=true;await Promise.all([f.runner().tick(),f.runner().tick()]);assert.equal(f.calls,1);
  for(let index=0;index<4;index++){await f.runner().tick();assert.equal(f.calls,Math.min(index+1,3));f.h.clock.value+=30;await f.runner().tick();}
  assert.equal(f.calls,3);await f.reopen();f.h.clock.value+=3600;await f.runner().tick();assert.equal(f.calls,3);assert.equal((await f.repository.read()).messages['retry-original'].original,'SYNTHETIC RETRY ORIGINAL');
});
test('F5 TR-06 automatic translation rechecks recipient locale and source deletion during I/O; no late representation is saved',async t=>{
  const f=await fixture(t);await f.core.execute('master:master','locale-guard',{type:'locale',locale:'ru'});await f.core.execute('client:client','guard-original',{type:'message',id:'guard-original',chatId:'chat:temporary:master',original:'SYNTHETIC GUARDED ORIGINAL',photoIds:[],sender:'user'});
  let release,begin;const begun=new Promise(resolve=>{begin=resolve;});f.control.delay=async()=>{begin();await new Promise(resolve=>{release=resolve;});};const tick=f.runner().tick();await begun;
  assert.equal((await f.core.execute('master:master','locale-changed',{type:'locale',locale:'th'})).ok,true);release();await tick;
  assert.ok(Object.values((await f.repository.read()).savedTranslations??{}).every(value=>value.translated===null));
  f.control.delay=null;await f.runner().tick();assert.ok(Object.values((await f.repository.read()).savedTranslations).some(value=>value.target==='th'&&value.status==='ready'));
});

test('F5 TR-01/02 current interface locale is authenticated and role-scoped, survives restart and supports Admin recipients without adding an account or granting permissions',async t=>{
  const f=await fixture(t),request=(token,locale)=>({method:'POST',path:'/api/v1/queries',headers:{authorization:`Bearer ${token}`,'content-type':'application/json','x-helpy-interface-locale':locale},body:new TextEncoder().encode(JSON.stringify({query:{type:'chat_history',chatId:'support'}}))});
  const app=()=>({ports:f.ports,core:f.core,recipientLocales:f.locales,photos:{}});
  assert.equal((await handleHttp(request('admin','th'),app())).status,200);
  assert.equal((await handleHttp(request('master:master','ru'),app())).status,200);
  assert.equal((await handleHttp(request('invalid','en'),app())).status,401);
  assert.equal((await f.locales.read('admin','admin')).value,'th');assert.equal((await f.locales.read('master','master')).value,'ru');assert.equal((await f.locales.read('master','client')).value,null);
  assert.equal((await f.repository.read()).users.master.locale,'en');assert.equal((await f.repository.read()).users.admin,undefined);
  await f.reopen();assert.equal((await f.locales.read('admin','admin')).value,'th');
  for(const [actor,sender,id]of [['master:master','user','to-admin'],['admin','helpy','to-master']])assert.equal((await f.core.execute(actor,id,{type:'message',id,chatId:'support',original:'SYNTHETIC CURRENT LOCALE',photoIds:[],sender})).ok,true);
  await f.runner().tick();const saved=Object.values((await f.repository.read()).savedTranslations);
  assert.ok(saved.some(value=>value.resourceId==='to-admin'&&value.target==='th'&&value.status==='ready'));assert.ok(saved.some(value=>value.resourceId==='to-master'&&value.target==='ru'&&value.status==='ready'));
  f.ports.directory.admins=async()=>[];await f.core.execute('master:master','revoked-admin-message',{type:'message',id:'revoked-admin-message',chatId:'support',original:'SYNTHETIC REVOKED ADMIN',photoIds:[],sender:'user'});
  const calls=f.calls;await f.runner().tick();assert.equal(f.calls,calls);
});

test('F5 independent regression: Admin role locale is unknown but Mobile account shares the user id',async t=>{
  const f=await fixture(t);
  f.ports.directory.admins=async()=>['client'];
  f.control.source='th';
  const id='independent-unknown-admin-locale';
  const result=await f.core.execute('master:master',id,{type:'message',id,chatId:'support',original:'SYNTHETIC UNKNOWN ADMIN LOCALE',photoIds:[],sender:'user'});
  assert.equal(result.ok,true);
  const known=await f.locales.read('client','admin');
  const before=await f.repository.read();
  const event=before.events.find(e=>e.type==='chat_message'&&e.subjectId===id);

  assert.equal(known.value,null);assert.equal(event.recipientRoles.client,'admin');
  const tick=await f.runner().tick(),after=await f.repository.read();
  const saved=Object.values(after.savedTranslations??{}).filter(v=>v.resourceId===id);

  assert.equal(tick.status,'completed');assert.equal(f.calls,0);
  assert.equal(saved.length,0,'Unknown Admin locale is not inferred from a Mobile account');
});
