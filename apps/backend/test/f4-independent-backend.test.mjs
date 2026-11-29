import assert from 'node:assert/strict';
import test from 'node:test';
import {harness} from './f2-harness.mjs';
import {query} from '../dist/application/queries.js';
test('O-D01: public catalogue remains readable after valid publication sharing a title with a restricted block',async()=>{
 const h=harness();
 const draft={...structuredClone(h.fixture),version:2,sequence:1,status:'draft'};
 for(const t of draft.texts)for(const e of Object.values(t.editions))e.approvedBy=null;
 draft.blocks.push({id:'audit-restricted',revision:1,textId:draft.categories[0].title,roles:['client'],enabled:true});
 await h.ok('admin',{type:'save_catalog',draft,expectedSequence:null});
 await h.ok('admin',{type:'approve_content_set',key:'test-catalog:2',sequence:1,confirmed:true,revisions:draft.texts.map(t=>({textId:t.id,revision:t.revision}))});
 await h.ok('admin',{type:'publish_catalog',key:'test-catalog:2',sequence:2});
 const result=await query(h.ports.repository,h.ports.auth,h.clock,'',{type:'public_catalog'});
 console.log('actual:',JSON.stringify(result));
 assert.equal(result.ok,true,'A successfully published valid catalog must remain publicly readable');
 assert.ok(!result.value.catalog.blocks.some(b=>b.id==='audit-restricted'));
});
