import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {JSDOM} from 'jsdom';
import {CatalogWorkspace} from '../src/application/catalog-workspace.ts';
import {mountAdmin} from '../src/presentation/mount-admin.ts';
import {LanguageSettings} from '../src/application/language-settings.ts';
import {harness} from '../../backend/test/f2-harness.mjs';
import {BrowserApi} from '../src/infrastructure/browser-api.ts';
import {createNodeServer} from '../../backend/dist/infrastructure/node-server.js';
test('O-D02: edit during delayed save cannot disappear',async t=>{
 const h=harness(),server=createNodeServer({core:h.core,ports:h.ports,photos:{}});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close()});
 let hold=false,release,arrived;
 const api=new BrowserApi(async(path,o)=>{const r=await fetch('http://127.0.0.1:'+server.address().port+path,o);if(hold&&path.endsWith('/commands'))await new Promise(resolve=>{release=resolve;arrived()});return r});
 const w=new CatalogWorkspace(api);await w.connect('admin');const d=w.candidate();await w.save(d,d);
 const dom=new JSDOM('<div id="app"></div>');t.after(()=>dom.window.close());
 const root=dom.window.document.getElementById('app');const dispose=mountAdmin(root,new LanguageSettings({read:()=> 'en',write(){}}),w);t.after(dispose);
 [...root.querySelectorAll('button')].find(b=>b.textContent.includes('2 / 1')).click();
 function edit(s){const e=root.querySelector('textarea[lang=en]');e.value=s;e.dispatchEvent(new dom.window.Event('input'));}
 edit('first edit');hold=true;const waiting=new Promise(r=>arrived=r);root.querySelector('[data-action=saveDraft]').click();await waiting;
 const blocked=root.querySelector('textarea[lang=en]').disabled;
 if(!blocked)edit('second edit during save');
 release();for(let i=0;i<200&&w.busy;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(w.busy,false);
 const actual=root.querySelector('textarea[lang=en]').value;
 console.log({blocked,actual});
 if(!blocked)assert.equal(actual,'second edit during save');
});
test('O-D02: concurrent refresh cannot strand a successfully completed command',async()=>{
 let finish;
 const w=new CatalogWorkspace({open(){},async query(){return {type:'admin_catalog',current:null,drafts:[]}},command(){return new Promise(r=>finish=r)}});
 await w.connect('admin');const cmd=w.execute({type:'publish_catalog',key:'x:1',sequence:1});
 await w.refresh();finish({kind:'published',id:null});await cmd;
 console.log({pending:w.pending,status:w.status,busy:w.busy});
 assert.equal(w.pending,null);
});
