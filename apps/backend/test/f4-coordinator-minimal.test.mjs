import test from 'node:test';
import assert from 'node:assert/strict';
import {harness,admin} from './f2-harness.mjs';
import {query} from '../dist/application/queries.js';

for(const mode of ['session','permission','identity','allowed']) test('F4 Admin final read authorization: '+mode,async()=>{
 const h=harness();
 const draft={...structuredClone(h.fixture),version:2,sequence:1,status:'draft'};
 for(const t of draft.texts)for(const e of Object.values(t.editions))e.approvedBy=null;
 await h.ok('admin',{type:'save_catalog',draft,expectedSequence:null});
 const auth=h.ports.auth.authenticate.bind(h.ports.auth),read=h.repository.read.bind(h.repository);
 let reads=0,revoked=false;
 h.ports.auth.authenticate=async token=>!revoked||mode==='allowed'?auth(token):mode==='session'?{ok:false,error:{code:'Unauthorized'}}:{ok:true,value:{...admin,...(mode==='permission'?{permissions:['finance']}:{userId:'different-admin'})}};
 h.repository.read=async()=>{if(++reads===2)revoked=true;return read()};
 const result=await query(h.repository,h.ports.auth,h.clock,'admin',{type:'admin_catalog'});
 console.log('reads',reads,'revoked',revoked,'ok',result.ok,'drafts',result.ok?result.value.drafts.length:0);
 assert.equal(result.ok,mode==='allowed');
 if(!result.ok) assert.equal(result.error.code,'Unauthorized');
 else assert.equal(result.value.drafts.length,1);
});
