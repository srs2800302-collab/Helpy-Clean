import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {startStand} from './f5-stand.mjs';
import {capacityDraft} from './f5-capacity-catalog.mjs';
import {BrowserApi} from '../../admin/src/infrastructure/browser-api.ts';

const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-capacity-ui-')),stand=await startStand(directory);
async function close(){await stand.stop();await rm(directory,{recursive:true,force:true});}
process.once('SIGTERM',()=>{void close();});process.once('SIGINT',()=>{void close();});
try{
  const api=new BrowserApi((url,options)=>fetch(stand.origin+url,options));api.open((await stand.control('session',{fixture:'superadmin'})).token);
  const {current}=await api.query({type:'admin_catalog'}),draft=capacityDraft(current),key=`${draft.id}:${draft.version}`;
  for(const [operationId,command]of [['capacity-ui-save',{type:'save_catalog',draft,expectedSequence:null}],['capacity-ui-approve',{type:'approve_content_set',key,sequence:1,revisions:draft.texts.map(value=>({textId:value.id,revision:value.revision})),confirmed:true}],['capacity-ui-publish',{type:'publish_catalog',key,sequence:2}]])await api.command({operationId,command});
  process.stdout.write(JSON.stringify({port:stand.port})+'\n');
}catch(error){await close();throw error;}
