import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startStand} from './f5-stand.mjs';
import {capacityDraft} from './f5-capacity-catalog.mjs';
import {BrowserApi} from '../../admin/src/infrastructure/browser-api.ts';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';

test('F5 PORT-05/06/09 fifty synthetic roots publish through the unchanged API; an independently composed module uses the same durable core and snapshots',{timeout:120000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-capacity-')),stand=await startStand(directory);t.after(async()=>{await stand.stop();await rm(directory,{recursive:true,force:true});});
  const api=new BrowserApi((url,options)=>fetch(stand.origin+url,options));api.open((await stand.control('session',{fixture:'superadmin'})).token);
  const before=await api.query({type:'admin_catalog'}),draft=capacityDraft(before.current),key=`${draft.id}:${draft.version}`,started=performance.now();
  await api.command({operationId:'capacity-save',command:{type:'save_catalog',draft,expectedSequence:null}});
  await api.command({operationId:'capacity-approve',command:{type:'approve_content_set',key,sequence:1,revisions:draft.texts.map(value=>({textId:value.id,revision:value.revision})),confirmed:true}});
  await api.command({operationId:'capacity-publish',command:{type:'publish_catalog',key,sequence:2}});
  const catalogue=await api.query({type:'public_catalog'});assert.equal(catalogue.catalog.categories.length,before.current.categories.length+50);
  for(const locale of ['th','ru','en'])for(let index=0;index<50;index++)assert.equal(catalogue.catalog.texts.find(value=>value.id===`capacity-${index}-title`).editions[locale],`SYNTHETIC ${locale} capacity-${index}`);
  const client=new BrowserApi((url,options)=>fetch(stand.origin+url,options));client.open((await stand.control('session',{fixture:'client'})).token);
  // A probe module composes the existing public command/query boundary. It
  // introduces no operation switch, persistence engine, SDK or domain rule.
  const module={async run(id){return client.command({operationId:id,command:{type:'locale',locale:'ru'}});},read:()=>client.query({type:'session'})};
  await Promise.all(Array.from({length:6},()=>module.run('probe-module-locale')));assert.equal((await module.read()).userId,'client');
  await stand.stop('SIGKILL');const db=new LocalDatabase(path.join(directory,'state.sqlite'),{openExisting:true,f5:true});
  try{const state=await new D1AtomicRepository(db).read();assert.equal(state.users.client.locale,'ru');assert.equal(state.published[key].categories.length,before.current.categories.length+50);assert.equal(state.jobs['conversation-job'].snapshot.catalogKey,`${before.current.id}:${before.current.version}`);assert.equal(state.events.filter(value=>value.operationId==='probe-module-locale').length,1);assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
    console.log(JSON.stringify({kind:'synthetic-local-capacity',roots:state.published[key].categories.length,publicationMs:Math.round(performance.now()-started),databaseBytes:db.sqlite.prepare('PRAGMA page_count').get().page_count*db.sqlite.prepare('PRAGMA page_size').get().page_size,concurrentModuleCalls:6,businessEffects:1}));
  }finally{db.close();}
});
