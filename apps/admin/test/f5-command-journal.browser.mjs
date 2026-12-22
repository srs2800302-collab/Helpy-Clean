import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm,readFile,mkdir,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';

const root=path.resolve(import.meta.dirname,'../../..');
const source=String.raw`
import { BrowserApi } from '/src/infrastructure/browser-api.ts';
import { BrowserCommandJournal } from '/src/infrastructure/browser-command-journal.ts';
import { CatalogWorkspace } from '/src/application/catalog-workspace.ts';
import { LanguageSettings } from '/src/application/language-settings.ts';
import { mountAdmin } from '/src/presentation/mount-admin.ts';
import { capacityDraft } from '/__f5_test/capacity.js';
import { qualifyR60 } from '/__f5_test/r60.js';
const phase=Number(new URL(location.href).searchParams.get('phase'));
const check=(condition,label)=>{if(!condition)throw new Error(label);};
const wait=async condition=>{for(let i=0;i<500;i++){if(await condition())return;await new Promise(resolve=>setTimeout(resolve,20));}throw new Error('Pending recovery UI timeout');};
const fingerprint=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),byte=>byte.toString(16).padStart(2,'0')).join('');
const token=async fixture=>{const response=await fetch('/api/v1/test/session',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fixture})});const value=await response.json();if(!value.ok)throw new Error('Fixture session unavailable');return value.value.token;};
const inspect=()=>new Promise((resolve,reject)=>{
  const request=indexedDB.open('helpy-admin-intents-v1',2);request.onerror=()=>reject(new Error('IDB inspection failed'));
  request.onsuccess=()=>{const db=request.result,transaction=db.transaction(['keys','commands'],'readonly'),keys=transaction.objectStore('keys').getAll(),commands=transaction.objectStore('commands').getAll();
    transaction.oncomplete=()=>{db.close();resolve({keys:keys.result,commands:commands.result});};transaction.onerror=()=>reject(new Error('IDB inspection failed'));};
});
let owner=JSON.stringify([location.origin,'super','admin']);
let dispose;
try {
  const observed={puts:[],commands:[],translations:[],administrative:[]},transport=async(url,options)=>{if(options.method==='PUT')observed.puts.push({url,operationId:options.headers['idempotency-key']});if(url==='/api/v1/commands')observed.commands.push(JSON.parse(options.body));if(url==='/api/v1/admin/access')observed.administrative.push(JSON.parse(options.body));if(url.startsWith('/api/v1/translations/'))observed.translations.push(url);const response=await fetch(url,options);if(url==='/api/v1/queries'&&JSON.parse(options.body).query.type==='session'){const value=await response.clone().json();if(value.ok&&value.value.userId==='super')owner=JSON.stringify([location.origin,'super','admin',value.value.accessGeneration]);}return response;};
  const journal=new BrowserCommandJournal(indexedDB,crypto),api=new BrowserApi(transport,10000,16*1024*1024,journal);
  if(phase>=17){
    const rootToken=await token('superadmin'),expected=new Map(Object.entries(phase>17?await (await fetch('/__f5_test/res06-state',{cache:'no-store'})).json():{}));
    const manage=async action=>{const response=await fetch('/api/v1/test/admin-access',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+rootToken},body:JSON.stringify(action)});check(response.ok,'RES-06 authority action failed');};
    const scopeFor=identity=>JSON.stringify([location.origin,identity.userId,'admin',identity.accessGeneration]);
    if(phase===17){
      await manage({action:'assign',userId:'employee-policy',permissions:['support']});
      const oldToken=await token('employee-policy');api.open(oldToken);const identity=await api.query({type:'session'}),scope=scopeFor(identity);
      await journal.saveDraft(scope,'retired-chat','PRIVATE COLD DRAFT');
      await journal.save(scope,{operationId:crypto.randomUUID(),command:{type:'close_support',chatId:'retired-chat'}});
      await journal.saveDraft(JSON.stringify([location.origin,identity.userId,'admin']),'legacy-chat','PRIVATE LEGACY DRAFT');
      await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,oldToken,scope})});
    }else if(phase===18){
      await manage({action:'revoke',userId:'employee-policy'});await manage({action:'assign',userId:'employee-policy',permissions:['support']});
      api.open(await token('employee-policy'));const currentScope=scopeFor(await api.query({type:'session'}));await journal.saveDraft(currentScope,'allowed-chat','AUTHORIZED COLD DRAFT');
      const coldJournal=new BrowserCommandJournal(indexedDB,crypto),cold=new BrowserApi(transport,10000,16777216,coldJournal);cold.open(expected.get('oldToken'));
      const transaction=IDBDatabase.prototype.transaction;let injected=true;IDBDatabase.prototype.transaction=function(...args){if(injected&&args[1]==='readwrite'){injected=false;throw new DOMException('Injected cleanup failure','UnknownError');}return transaction.apply(this,args);};
      try{let failed=false;try{await cold.pendingCommands();}catch(error){failed=error.kind==='storage';}check(failed,'Cold cleanup failure was not typed');}finally{IDBDatabase.prototype.transaction=transaction;}
      check((await coldJournal.loadMedia(expected.get('scope'))).drafts.length===0,'Failed cleanup exposed a revoked draft');
      let blocked=false;try{await coldJournal.saveDraft(expected.get('scope'),'retired-chat','LATE');}catch{blocked=true;}check(blocked,'Failed cleanup admitted a late write');
      check((await journal.loadMedia(currentScope)).drafts.some(value=>value.text==='AUTHORIZED COLD DRAFT'),'Failed old cleanup erased allowed state');check(observed.commands.length===0,'Cleanup sent a business command');
      await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,oldToken:expected.get('oldToken'),scope:expected.get('scope'),currentScope})});
    }else{
      // A third Chrome process retries authority-confirmed deletion without
      // reading the old generation, even after the first deletion failed.
      const cold=new BrowserApi(transport,10000,16777216,new BrowserCommandJournal(indexedDB,crypto));cold.open(expected.get('oldToken'));
      let denied=false;try{await cold.pendingCommands();}catch(error){denied=error.code==='Unauthorized';}check(denied,'Cold revoked token admitted');
      const stored=await inspect(),hash=await fingerprint(expected.get('scope')),legacy=await fingerprint(JSON.stringify([location.origin,'employee-policy','admin']));
      check(!stored.keys.some(row=>row.scope===hash||row.scope===legacy)&&!stored.commands.some(row=>row.scope===hash||row.scope===legacy),'Cold revoke retained ciphertext/key');
      check((await journal.loadMedia(expected.get('currentScope'))).drafts.some(value=>value.text==='AUTHORIZED COLD DRAFT'),'Restarted cleanup erased authorized draft');
      const superFirst=await token('superadmin'),superSecond=await token('superadmin');
      const expiring=new BrowserApi(transport,10000,16777216,new BrowserCommandJournal(indexedDB,crypto)),valid=new BrowserApi(transport,10000,16777216,new BrowserCommandJournal(indexedDB,crypto));
      expiring.open(superFirst);valid.open(superSecond);const shared=scopeFor(await expiring.query({type:'session'}));check(scopeFor(await valid.query({type:'session'}))===shared,'Sessions do not share the generation');
      await journal.saveDraft(shared,'shared-chat','AUTHORIZED SHARED DRAFT');
      const expired=await fetch('/api/v1/test/expire-session',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+superFirst},body:'{}'});check(expired.ok,'Fixture expiry failed');
      denied=false;try{await expiring.pendingCommands();}catch(error){denied=error.code==='Unauthorized';}check(denied,'Expired credential retained access');
      check(scopeFor(await valid.query({type:'session'}))===shared,'Session expiry rotated the shared generation');check((await journal.loadMedia(shared)).drafts.some(value=>value.text==='AUTHORIZED SHARED DRAFT'),'Session expiry destroyed another session draft');
      // Delay a real authority-issued old identity across a transport credential
      // handoff. Neither response's identity or capabilities are fabricated.
      await manage({action:'assign',userId:'employee-catalog',permissions:['support']});let credential=await token('employee-catalog'),hold=false,release,started;
      const began=new Promise(resolve=>{started=resolve;}),client=new BrowserApi(async(url,options)=>{const response=await transport(url,{...options,headers:{...options.headers,authorization:'Bearer '+credential}});if(hold){hold=false;started();await new Promise(resolve=>{release=resolve;});}return response;},10000,16777216,new BrowserCommandJournal(indexedDB,crypto));
      client.open(credential);const old=await client.query({type:'session'}),oldScope=scopeFor(old);await journal.saveDraft(oldScope,'old-response','PRIVATE OLD RESPONSE');hold=true;const pending=client.query({type:'session'});await began;
      await manage({action:'assign',userId:'employee-catalog',permissions:['finance']});credential=await token('employee-catalog');const current=await client.query({type:'session'}),newScope=scopeFor(current);check(newScope!==oldScope&&current.capabilities.finance&&!current.capabilities.support,'Authority did not change capabilities');await journal.saveDraft(newScope,'new-response','AUTHORIZED NEW RESPONSE');
      release();const late=await pending;check(late.accessGeneration===current.accessGeneration&&late.capabilities.finance&&!late.capabilities.support,'Late session restored old authority');check(scopeFor(await client.query({type:'session'}))===newScope,'Late session replaced current identity');
      check((await journal.loadMedia(newScope)).drafts.some(value=>value.text==='AUTHORIZED NEW RESPONSE'),'Late response erased authorized draft');
      check((await journal.loadMedia(oldScope)).drafts.length===0,'Old generation restored');check(observed.commands.length===0,'RES-06 cleanup repeated a business command');
      await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,coldRestarts:2,expiryPreserved:true,latePreserved:true,businessCommands:0})});
    }
  }else if(phase===16){
    const bearer=await token('superadmin');api.open(bearer);await api.query({type:'session'});
    const peer=window.open('/__f5_test/peer','helpy-pass5-peer');check(peer,'Second tab was refused');
    try{
      await wait(()=>peer.journal&&peer.api);peer.api.open(await token('superadmin'));check((await peer.api.query({type:'session'})).userId==='super','Second session is not the same authorized scope');
      let pause=false,release,started;const delayedSubtle=new Proxy(crypto.subtle,{get(target,key){const value=Reflect.get(target,key,target);if(key==='digest')return async(...args)=>{if(pause){pause=false;started?.();await new Promise(resolve=>{release=resolve;});}return value.apply(target,args);};return typeof value==='function'?value.bind(target):value;}}),delayedCrypto=new Proxy(crypto,{get(target,key){if(key==='subtle')return delayedSubtle;const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
      const old=new BrowserCommandJournal(indexedDB,delayedCrypto),other=peer.journal;
      const previous={operationId:crypto.randomUUID(),command:{type:'close_support',chatId:'old-tab-resource'}},fresh={operationId:crypto.randomUUID(),command:{type:'close_support',chatId:'new-tab-resource'}};
      await old.save(owner,previous);pause=true;const began=new Promise(resolve=>{started=resolve;}),clearing=old.clear(owner);await began;await other.save(owner,peer.JSON.parse(JSON.stringify(fresh)));release();await clearing;
      check((await other.load(owner,['support'],['support'])).some(value=>value.operationId===fresh.operationId),'Old tab cleanup erased a new pending command');
      check(!(await other.load(owner,['support'],['support'])).some(value=>value.operationId===previous.operationId),'Old closed record survived its exact cleanup');
      check((await other.load(JSON.stringify([location.origin,'foreign','admin']),['support'],['support'])).length===0,'Foreign scope recovered the new intent');
      await old.saveDraft(owner,'same-chat','old text');pause=true;const beganDraft=new Promise(resolve=>{started=resolve;}),discard=old.saveDraft(owner,'same-chat','').then(()=>false,()=>true);await beganDraft;await other.loadMedia(owner);await other.saveDraft(owner,'same-chat','new text');release();check(await discard,'Stale draft deletion did not report its conflict');check((await other.loadMedia(owner)).drafts.some(value=>value.text==='new text'),'Late deletion erased another tab draft');
      await other.load(owner,['support'],['support']);await other.loadMedia(owner);await other.clear(owner);
      const master=await token('master'),client=await token('client'),feedbackId=crypto.randomUUID(),caseId=crypto.randomUUID();
      const userCommand=async(token,command)=>{const response=await fetch('/api/v1/commands',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({operationId:crypto.randomUUID(),command})});check(response.ok,'User fixture command failed: '+await response.text());};
      await userCommand(master,{type:'feedback',id:feedbackId,original:'SYNTHETIC FEEDBACK <img src=x>'});await userCommand(client,{type:'open_resolution',jobId:'address-working',id:caseId,evidence:[]});
      const before=await api.query({type:'debt',masterId:'master'}),inbox=await api.query({type:'platform_inbox',cursor:null,limit:50}),feedback=inbox.events.find(value=>value.type==='feedback_received'&&value.resource?.id===feedbackId),resolution=inbox.events.find(value=>value.type==='resolution_opened'&&value.resource?.id==='address-working');check(feedback&&resolution,'Exact addressed resources missing from Inbox');
      const workspace=new CatalogWorkspace(api,true),host=document.querySelector('main');dispose=mountAdmin(host,new LanguageSettings({read:()=> 'en',write(){}}),workspace);await workspace.connect(bearer);host.querySelector('[data-action=platformInbox]').click();await wait(()=>host.querySelector('[data-inbox-event="'+feedback.id+'"]'));
      host.querySelector('[data-inbox-event="'+feedback.id+'"] [data-activity-action=openRequest]').click();await wait(()=>host.querySelector('[data-inbox-resource="'+feedbackId+'"]'));check(host.textContent.includes('SYNTHETIC FEEDBACK <img src=x>')&&!host.querySelector('[data-inbox-resource="'+feedbackId+'"] img'),'Feedback text was hidden or interpreted as HTML');
      host.querySelector('[data-inbox-event="'+resolution.id+'"] [data-activity-action=reviewRequest]').click();await wait(()=>host.querySelector('[data-activity-action=inspectCase]'));host.querySelector('[data-activity-action=inspectCase]').click();await wait(()=>host.querySelector('[data-resolution-inspection="'+caseId+'"]'));
      await wait(()=>host.querySelector('[data-resolution-inspection] .photo-thumbnail img'));host.querySelector('[data-resolution-inspection] .photo-thumbnail').click();await wait(()=>document.querySelector('dialog.photo-viewer'));document.querySelector('[data-photo-close]').click();
      check((await api.query({type:'debt',masterId:'master'})).view.outstandingDebt===before.view.outstandingDebt,'Inspection changed money');
      const audit=await api.query({type:'admin_audit',from:0,to:Math.floor(Date.now()/1000)+60,operation:null,status:null,identifier:caseId,cursor:null,limit:50});check(audit.rows.some(value=>value.type==='resolution_inspected'),'Inspection read has no audit');
      if(new URL(location.href).searchParams.get('capture')==='true')await fetch('/__f5_test/capture',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'pass5-resolution-materials'})});
      const manage=async action=>{const response=await fetch('/api/v1/test/admin-access',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+bearer},body:JSON.stringify(action)});check(response.ok,'Administrative fixture action failed: '+await response.text());};
      for(const action of ['assign','revoke']){
        await manage({action:'assign',userId:'employee-catalog',permissions:['support']});
        const firstToken=await token('employee-catalog'),secondToken=await token('employee-catalog'),first=new BrowserApi(transport,10000,16777216,new BrowserCommandJournal(indexedDB,crypto)),second=peer.api;
        first.open(firstToken);second.open(secondToken);const identity=await first.query({type:'session'});await second.query({type:'session'});
        const scope=JSON.stringify([location.origin,identity.userId,'admin',identity.accessGeneration]);
        const legacyScope=JSON.stringify([location.origin,identity.userId,'admin']);
        const envelope={operationId:crypto.randomUUID(),command:{type:'close_support',chatId:'revoked-resource-'+action}};
        await peer.journal.save(scope,peer.JSON.parse(JSON.stringify(envelope)));
        if(action==='assign')await peer.journal.save(legacyScope,peer.JSON.parse(JSON.stringify({...envelope,operationId:crypto.randomUUID()})));
        let forbidden=false;try{await first.query({type:'administrative_resource',kind:'resolution',id:caseId});}catch(error){forbidden=error.code==='Forbidden';}check(forbidden,'Resource denial did not remain Forbidden');
        check((await first.query({type:'session'})).accessGeneration===identity.accessGeneration,'Resource denial changed the session generation');
        check((await new BrowserCommandJournal(indexedDB,crypto).load(scope,['support'],['support'])).length===1,'Resource denial erased authorized recovery');
        const commands=observed.commands.length;
        await manage(action==='assign'?{action,userId:'employee-catalog',permissions:['finance']}:{action,userId:'employee-catalog'});
        await manage({action:'assign',userId:'employee-catalog',permissions:['support']});
        const permitted=new BrowserApi(transport,10000,16777216,new BrowserCommandJournal(indexedDB,crypto));permitted.open(await token('employee-catalog'));
        const next=await permitted.query({type:'session'}),nextScope=JSON.stringify([location.origin,next.userId,'admin',next.accessGeneration]);check(nextScope!==scope,'Reassignment reused a revoked generation');
        const current={operationId:crypto.randomUUID(),command:{type:'close_support',chatId:'permitted-resource-'+action}};await journal.save(nextScope,current);
        for(const client of [first,second]){let denied=false;try{await client.pendingCommands();}catch(error){denied=error.code==='Unauthorized';}check(denied,'Revoked peer recovered a journal');}
        const stored=await inspect(),hash=await fingerprint(scope);check(!stored.commands.some(row=>row.scope===hash)&&!stored.keys.some(row=>row.scope===hash),'Revoked generation left rows or keys without prior reads');
        const legacyHash=await fingerprint(legacyScope);check(!stored.commands.some(row=>row.scope===legacyHash)&&!stored.keys.some(row=>row.scope===legacyHash),'Revocation retained the pre-generation journal or its key');
        let denied=false;try{await peer.journal.save(scope,peer.JSON.parse(JSON.stringify(envelope)));}catch{denied=true;}check(denied,'Late peer write reopened a revoked generation');
        check((await new BrowserCommandJournal(indexedDB,crypto).load(scope,['support'],['support'])).length===0,'Recreation restored a revoked generation');
        check((await journal.load(nextScope,['support'],['support'])).some(value=>value.operationId===current.operationId),'Old cleanup erased a newly authorized generation');
        check(observed.commands.length===commands,'Revocation or recovery sent a business command');await journal.clear(nextScope);
      }
      const lateScope=JSON.stringify([location.origin,'late','admin','retired']),otherScope=JSON.stringify([location.origin,'foreign','admin','allowed']);
      let releaseWrite,writeStarted;const startedWrite=new Promise(resolve=>{writeStarted=resolve;}),slowSubtle=new Proxy(crypto.subtle,{get(target,key){const value=Reflect.get(target,key,target);if(key==='encrypt')return async(...args)=>{writeStarted();await new Promise(resolve=>{releaseWrite=resolve;});return value.apply(target,args);};return typeof value==='function'?value.bind(target):value;}}),slowCrypto=new Proxy(crypto,{get(target,key){if(key==='subtle')return slowSubtle;const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
      const late=new BrowserCommandJournal(indexedDB,slowCrypto),writing=late.saveDraft(lateScope,'late-chat','PRIVATE LATE TEXT').then(()=>false,()=>true);await startedWrite;
      await new BrowserCommandJournal(indexedDB,crypto).revoke(lateScope);await journal.saveDraft(otherScope,'foreign-chat','AUTHORIZED TEXT');releaseWrite();check(await writing,'In-flight ciphertext survived revocation');
      await journal.revoke(lateScope);check((await journal.loadMedia(otherScope)).drafts.length===1,'Idempotent revocation cleared foreign scope');await journal.clear(otherScope);
      const failedScope=JSON.stringify([location.origin,'failed-cleanup','admin','retired']);await journal.saveDraft(failedScope,'failed-chat','PRIVATE TEXT');
      const transaction=IDBDatabase.prototype.transaction;let injected=true;IDBDatabase.prototype.transaction=function(...args){if(injected&&args[1]==='readwrite'){injected=false;throw new DOMException('Injected cleanup failure','UnknownError');}return transaction.apply(this,args);};
      try{let failed=false;try{await journal.revoke(failedScope);}catch{failed=true;}check(failed,'Cleanup failure was swallowed');check((await journal.loadMedia(failedScope)).drafts.length===0,'Failed cleanup restored a revoked draft');let denied=false;try{await journal.saveDraft(failedScope,'failed-chat','LATE TEXT');}catch{denied=true;}check(denied,'Failed cleanup permitted a local late write');await journal.revoke(failedScope);}finally{IDBDatabase.prototype.transaction=transaction;}
      await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,independentTabs:2,feedbackId,caseId})});
    }finally{peer.close();}
  }else if(phase>=13){
    const workspace=new CatalogWorkspace(api,true),host=document.querySelector('main');dispose=mountAdmin(host,new LanguageSettings({read:()=> 'en',write(){}}),workspace);await workspace.connect(await token('superadmin'));
    const result=await qualifyR60({api,journal,token,check,wait,host,workspace,phase,expected:Object.fromEntries(new URL(location.href).searchParams),owner,observed,capture:async name=>{const response=await fetch('/__f5_test/capture',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name})});check(response.ok,'Screenshot failed: '+await response.text());}});
    await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(result)});
  }else if(phase===12){
    // The seeded support chat belongs to master; use an independent master for the Inbox contact.
    const master=await token('master2'),id=crypto.randomUUID(),created=await fetch('/api/v1/commands',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+master},body:JSON.stringify({operationId:id,command:{type:'request_support',id,reason:'SYNTHETIC INBOX CONTACT',photoIds:[],attachmentSetId:null}})});
    const body=await created.json();check(created.ok&&body.ok&&body.value.kind==='support_request'&&body.value.id===id,'User contact fixture was not created through the common API: '+created.status+' '+JSON.stringify(body));
    const workspace=new CatalogWorkspace(api,true),host=document.querySelector('main');dispose=mountAdmin(host,new LanguageSettings({read:()=> 'en',write(){}}),workspace);await workspace.connect(await token('superadmin'));
    const contact=(await api.query({type:'platform_inbox',cursor:null,limit:50})).events.find(value=>value.type==='contact_requested'&&value.resource?.id===id);check(contact,'Created contact is missing from Inbox');
    const before=await api.query({type:'dialogs'}),commands=observed.commands.length;host.querySelector('[data-action=platformInbox]').click();await wait(()=>host.querySelector('[data-inbox-event="'+contact.id+'"]'));
    const ids=()=>[...host.querySelectorAll('[data-inbox-event]')].map(node=>node.dataset.inboxEvent),original=ids(),titles=[];check(new Set(original).size===original.length,'Inbox duplicates events');
    for(const locale of ['th','ru','en']){const menu=host.querySelector('#interface-language');menu.value=locale;menu.dispatchEvent(new Event('change'));titles.push(host.querySelector('h1').textContent);check(JSON.stringify(ids())===JSON.stringify(original),'Locale change changed Inbox identities');}
    check(new Set(titles).size===3,'Inbox heading did not localize');check(observed.commands.length===commands&&observed.translations.length===0,'Inbox redisplay sent a mutation or a machine translation');
    check(JSON.stringify((await api.query({type:'dialogs'})).dialogs.map(value=>value.id))===JSON.stringify(before.dialogs.map(value=>value.id)),'Inbox created a support chat');workspace.disconnect();check(!host.querySelector('[data-inbox-event]'),'Sign out retained Inbox data');
    await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase})});
  }else if(phase===11){
    const workspace=new CatalogWorkspace(api,true),host=document.querySelector('main');dispose=mountAdmin(host,new LanguageSettings({read:()=> 'en',write(){}}),workspace);await workspace.connect(await token('superadmin'));
    host.querySelector('[data-action=systemSettings]').click();await wait(()=>host.querySelector('[data-publish-policy]')&&!host.querySelector('[data-policy-field=effectiveAt]').disabled);check(host.querySelector('[data-publish-policy]').disabled,'Clean policy can publish');
    const before=await api.query({type:'admin_policy'});check(before.current.financialRetention.value===1,'Unexpected financial retention origin');
    const input=host.querySelector('[data-policy-field=financialRetention]');input.value='2';input.dispatchEvent(new Event('input'));check(!host.querySelector('[data-publish-policy]').disabled,'Changed policy cannot publish');
    const effective=host.querySelector('[data-policy-field=effectiveAt]'),now=new Date(),local=new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,19);effective.value=local;effective.dispatchEvent(new Event('input'));
    for(const locale of ['th','ru','en']){const menu=host.querySelector('#interface-language');menu.value=locale;menu.dispatchEvent(new Event('change'));check(host.querySelector('[data-policy-field=financialRetention]').value==='2','Policy draft lost across locale change');}
    const count=observed.commands.length;window.confirm=()=>false;host.querySelector('.system-settings-form').requestSubmit();await new Promise(resolve=>setTimeout(resolve,100));check(observed.commands.length===count,'Cancel published a Policy');
    window.confirm=()=>true;host.querySelector('.system-settings-form').requestSubmit();await wait(async()=> (await api.query({type:'admin_policy'})).current.financialRetention.value===2);
    const published=await api.query({type:'admin_policy'});check(published.current.financialRetention.unit==='years'&&published.revisions.length===before.revisions.length+1,'Visual retention publication was not saved');
    check(host.querySelectorAll('[data-policy-setting]').length===29,'Policy control inventory is incomplete');
    await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase})});
  }else if(phase===10){
    const workspace=new CatalogWorkspace(api,true),host=document.querySelector('main');dispose=mountAdmin(host,new LanguageSettings({read:()=> 'en',write(){}}),workspace);await workspace.connect(await token('superadmin'));
    const current=workspace.current,candidate=workspace.candidate(),draft=capacityDraft(current);await workspace.save(draft,candidate);check(workspace.status==='saved','Capacity draft was not saved');
    host.querySelector('[data-draft-select]').click();await wait(()=>host.querySelector('#approval-confirmation'));
    host.querySelector('#approval-confirmation').click();host.querySelector('[data-action=approveSet]').click();await wait(()=>!workspace.busy&&!host.querySelector('[data-action=publish]').disabled);
    host.querySelector('[data-action=publish]').click();host.querySelector('dialog [data-action=publish]').click();await wait(()=>!workspace.busy&&workspace.current.version===draft.version);
    check(workspace.current.categories.length===current.categories.length+50,'Admin lost synthetic roots');
    const catalogue=await api.query({type:'public_catalog'});for(const locale of ['th','ru','en'])for(let index=0;index<50;index++)check(catalogue.catalog.texts.find(value=>value.id==='capacity-'+index+'-title').editions[locale]==='SYNTHETIC '+locale+' capacity-'+index,'Capacity localization lost');
    await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,roots:workspace.current.categories.length})});
  }else if(phase===9){
    const superadmin=await token('superadmin');
    const assigned=await fetch('/api/v1/test/admin-access',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+superadmin},body:JSON.stringify({action:'assign',userId:'employee-catalog',permissions:['audit']})});check(assigned.ok,'Audit permission assignment failed');
    const workspace=new CatalogWorkspace(api,true),host=document.querySelector('main');host.style.width='320px';dispose=mountAdmin(host,new LanguageSettings({read:()=> 'en',write(){}}),workspace);await workspace.connect(await token('employee-catalog'));
    await wait(()=>host.querySelector('[data-audit-record]'));check(observed.commands.length===0,'Read-only audit page sent a command');
    const identifier=host.querySelector('[data-audit-field=identifier]');identifier.value='UNSENT IDENTIFIER FILTER';identifier.dispatchEvent(new Event('input'));
    const titles=[];for(const locale of ['th','ru','en']){const menu=host.querySelector('#interface-language');menu.value=locale;menu.dispatchEvent(new Event('change'));titles.push(host.querySelector('h1').textContent);check(host.querySelector('[data-audit-field=identifier]').value==='UNSENT IDENTIFIER FILTER','Audit locale change lost a filter');}
    check(new Set(titles).size===3,'Audit heading did not localize');check(host.querySelector('textarea')===null,'Audit exposes an editor');check(host.querySelector('[data-audit-filter]').getBoundingClientRect().right<=host.getBoundingClientRect().right,'Audit filter overflows narrow Admin layout');
    const field=host.querySelector('[data-audit-field=identifier]');field.value='';field.dispatchEvent(new Event('input'));
    [...host.querySelectorAll('button')].find(button=>button.textContent==='Technical diagnostics').click();await wait(()=>host.querySelector('[data-diagnostic-record]'));
    for(const marker of ['onerror=alert','PRIVATE FULL ADDRESS','PRIVATE ORIGINAL','verifier'])check(!host.textContent.includes(marker),'Private data reached diagnostic UI');
    check(observed.commands.length===0,'Diagnostics exposes a mutation path');
    const revoked=await fetch('/api/v1/test/admin-access',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+superadmin},body:JSON.stringify({action:'revoke',userId:'employee-catalog'})});check(revoked.ok,'Audit revocation failed');await workspace.refresh();check(!host.querySelector('[data-audit-record]')&&!host.querySelector('[data-diagnostic-record]'),'Revocation retained closed audit data');
    await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase})});
  }else if(phase>=6){
    const bearer=await token('superadmin');
    if(phase===6){
      api.open(bearer);const envelope={operationId:crypto.randomUUID(),command:{type:'agree_repayment',requestId:'support-repayment',amount:'100',method:'bank_transfer',agreementId:crypto.randomUUID()}};
      await fetch('/api/v1/test/drop-next-response',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
      let uncertain=false;try{await api.command(envelope);}catch(error){uncertain=error.outcomeUnknown===true;}check(uncertain,'Agreement result must be uncertain');
      const saved=await api.pendingCommands();check(saved.length===1&&saved[0].operationId===envelope.operationId,'Financial envelope was not saved');
      await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,operationId:envelope.operationId})});
    }else{
      const expected=new URL(location.href).searchParams,workspace=new CatalogWorkspace(api,true),host=document.querySelector('main');host.style.width='320px';
      dispose=mountAdmin(host,new LanguageSettings({read:()=> 'en',write(){}}),workspace);await workspace.connect(bearer);
      check(workspace.recovered.length===1&&workspace.recovered[0].operationId===expected.get('operationId'),'Original financial intent was not restored');
      check(observed.commands.length===0,'Financial restore sent a command');host.querySelector('[data-recovered-operation] button').click();await wait(()=>workspace.recovered.length===0);
      if(phase===7){
        await wait(()=>host.querySelector('[data-financial-record="repayment:support-repayment"] input[type=checkbox]'));
        const row=()=>host.querySelector('[data-financial-record="repayment:support-repayment"]'),evidence='SYNTHETIC RECEIPT '+crypto.randomUUID();
        check(!row().querySelector('[data-activity-field=repaymentAmount]'),'Receipt phase exposes an independently editable agreed amount');
        const evidenceInput=row().querySelector('[data-activity-field=financeEvidence]');evidenceInput.value=evidence;evidenceInput.dispatchEvent(new Event('input'));
        const before=observed.commands.length;row().querySelector('form').requestSubmit();await new Promise(resolve=>setTimeout(resolve,100));check(observed.commands.length===before,'Receipt sent without actual-received confirmation');
        for(const locale of ['th','ru','en']){const menu=host.querySelector('#interface-language');menu.value=locale;menu.dispatchEvent(new Event('change'));check(row().querySelector('[data-activity-field=financeEvidence]').value===evidence,'Locale change lost the receipt draft');check(!row().querySelector('input[type=checkbox]').checked,'Locale change invented actual-received confirmation');}
        check(row().getBoundingClientRect().right<=host.getBoundingClientRect().right,'Financial controls overflow narrow Admin layout');
        const confirm=row().querySelector('input[type=checkbox]');confirm.checked=true;confirm.dispatchEvent(new Event('change'));
        await fetch('/api/v1/test/drop-next-response',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});row().querySelector('form').requestSubmit();
        await wait(async()=> (await api.pendingCommands()).some(value=>value.command.type==='receive_repayment'));
        const receipt=(await api.pendingCommands()).find(value=>value.command.type==='receive_repayment');
        await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,operationId:receipt.operationId,receiptId:receipt.command.receiptId})});
      }else{
        const view=await api.query({type:'financial_overview',masterId:'master',cursor:null,limit:50}),receipts=view.records.filter(value=>value.receipt?.id===expected.get('receiptId'));
        check(receipts.length===1&&receipts[0].receipt.amount==='100'&&view.debt.outstandingDebt==='200','Receipt replay changed the debt twice or lost exact financial facts');
        check((await api.pendingCommands()).length===0,'Acknowledged receipt remained pending');
        await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase})});
      }
    }
  }else if(phase>=3){
    const bearer=await token('superadmin'),workspace=new CatalogWorkspace(api,true),host=document.querySelector('main');
    host.style.width='320px';
    dispose=mountAdmin(host,new LanguageSettings({read:()=> 'en',write(){}}),workspace);await workspace.connect(bearer);
    const expected=new URL(location.href).searchParams;
    if(phase===5){
      check(workspace.recovered.length===1&&workspace.recovered[0].operationId===expected.get('operationId'),'Photo-message envelope lost across process recreation');
      check(observed.puts.length===0&&observed.commands.length===0,'Restore sent a mutation');
      host.querySelector('[data-recovered-operation] button').click();await wait(()=>workspace.recovered.length===0);
      const history=await api.query({type:'chat_history',chatId:'fixture-support'});check(history.messages.filter(message=>message.id===expected.get('messageId')&&message.photoIds.includes(expected.get('photoId'))).length===1,'Photo-message replay duplicated or lost the photo');
      const media=await api.pendingMedia();check(media.photos.length===0&&media.drafts.length===0,'Confirmed message retained unsent media/source records');
      await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase})});
    }else{
      host.querySelector('[data-action=dialogs]').click();await wait(()=>host.querySelector('[data-dialog=fixture-support]'));host.querySelector('[data-dialog=fixture-support]').click();await wait(()=>{const picker=host.querySelector('[data-photo-picker]');return picker&&!picker.disabled;});
      check(host.querySelector('[data-photo-picker]').getBoundingClientRect().right<=host.getBoundingClientRect().right,'Picker overflows narrow Admin layout');
      if(phase===3){
        const draft=host.querySelector('[data-conversation-text]');draft.value='SYNTHETIC MEDIA DRAFT '+crypto.randomUUID();draft.dispatchEvent(new Event('input'));
        await wait(async()=> (await api.pendingMedia()).drafts.some(value=>value.chatId==='fixture-support'&&value.text===draft.value));
        const image=await (await fetch('/__f5_test/image')).json(),bytes=Uint8Array.from(atob(image.base64),character=>character.charCodeAt(0)),files=new DataTransfer();files.items.add(new File([bytes],'synthetic.png',{type:'image/png'}));
        await fetch('/api/v1/test/drop-next-response',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
        await wait(()=>{const picker=host.querySelector('[data-photo-picker]');return picker&&!picker.disabled;});
        const picker=host.querySelector('[data-photo-picker]');picker.files=files.files;picker.dispatchEvent(new Event('change'));await wait(()=>host.querySelector('[data-retry-upload]'));
        const media=await api.pendingMedia(),photo=media.photos[0];check(photo&&!photo.registered&&observed.puts.length===1,'Uncertain photo source not retained');
        const stored=await inspect();check(!JSON.stringify(stored).includes(image.base64)&&!JSON.stringify(stored).includes(draft.value),'Media source/draft persisted as plaintext');
        const history=await api.query({type:'chat_history',chatId:'fixture-support'});check(!history.messages.some(message=>message.photoIds.includes(photo.id)),'Picker sent a chat message');
        await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,photoId:photo.id,uploadOperationId:photo.operationId,draftDigest:await fingerprint(draft.value)})});
      }else{
        const media=await api.pendingMedia(),photo=media.photos.find(value=>value.id===expected.get('photoId'));check(photo&&!photo.registered&&photo.operationId===expected.get('uploadOperationId'),'Original upload identity changed');
        check(observed.puts.length===0&&observed.commands.length===0,'Media restore sent a mutation');check(await fingerprint(host.querySelector('[data-conversation-text]').value)===expected.get('draftDigest'),'Composer draft was not restored');
        await wait(()=>{const retry=host.querySelector('[data-retry-upload]');return retry&&!retry.disabled;});host.querySelector('[data-retry-upload]').click();await wait(async()=> (await api.pendingMedia()).photos.some(value=>value.id===photo.id&&value.registered));
        check(observed.puts.length===1&&observed.puts[0].operationId===photo.operationId,'Upload retry did not retain the idempotency key');
        const persisted=await journal.loadMedia(owner);check(persisted.photos[0].source===null&&persisted.photos[0].photo.present,'Confirmed upload retained the original binary source');
        await wait(()=>{const view=host.querySelector('[data-attachment] [data-photo]');return view&&!view.disabled;});host.querySelector('[data-attachment] [data-photo]').click();await wait(()=>host.querySelector('[data-attachment] img'));check(host.querySelector('[data-attachment] img').src.startsWith('blob:'),'Private preview exposed a public media URL');
        await fetch('/api/v1/test/drop-next-response',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});host.querySelector('[data-send-message]').closest('form').requestSubmit();
        await wait(async()=> (await api.pendingCommands()).some(value=>value.command.type==='message'&&value.command.photoIds.includes(photo.id)));
        const command=(await api.pendingCommands()).find(value=>value.command.type==='message'&&value.command.photoIds.includes(photo.id));
        check(command&&observed.commands.length===1,'Photo message was not saved before send');
        await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,photoId:photo.id,operationId:command.operationId,messageId:command.command.id})});
      }
    }
  }else if(phase===1){
    const bearer=await token('superadmin');api.open(bearer);
    const original='<img src=x onerror=alert(1)> SYNTHETIC '+crypto.randomUUID(),envelope={operationId:crypto.randomUUID(),command:{type:'message',id:crypto.randomUUID(),chatId:'fixture-support',original,photoIds:[],sender:'helpy'}};
    await fetch('/api/v1/test/drop-next-response',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
    let uncertain=false;try{await api.command(envelope);}catch(error){uncertain=error.outcomeUnknown===true;}check(uncertain,'Expected uncertain committed message');
    const pending=await api.pendingCommands();check(pending.length===1&&pending[0].operationId===envelope.operationId,'Original command not recoverable');
    const stored=await inspect();check(stored.keys.length===1&&stored.keys[0].key.extractable===false,'Journal key must be nonextractable');
    check(stored.commands.length===1&&!JSON.stringify(stored.commands).includes(original),'Private original was stored as plaintext');
    check(!JSON.stringify(stored).includes(bearer),'Session reached IndexedDB');check(!JSON.stringify([Object.entries(localStorage),Object.entries(sessionStorage)]).includes(bearer),'Session reached Web Storage');
    await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,operationId:envelope.operationId,messageId:envelope.command.id})});
  }else{
    let denied=false;try{await api.pendingCommands();}catch(error){denied=error.code==='Unauthorized';}check(denied,'Anonymous journal recovery was allowed');
    const bearer=await token('superadmin');
    const assigned=await fetch('/api/v1/test/admin-access',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+bearer},body:JSON.stringify({action:'assign',userId:'employee-catalog',permissions:['catalog']})});check(assigned.ok,'Confirmed employee assignment failed');
    const foreign=new BrowserApi(undefined,10000,16*1024*1024,new BrowserCommandJournal(indexedDB,crypto));foreign.open(await token('employee-catalog'));
    check((await foreign.pendingCommands()).length===0,'Foreign principal recovered another journal');
    const workspace=new CatalogWorkspace(api,true),host=document.querySelector('main');
    dispose=mountAdmin(host,new LanguageSettings({read:()=> 'en',write(){}}),workspace);await workspace.connect(bearer);
    check(workspace.recovered.length===1,'Process recreation lost the command');
    const envelope=workspace.recovered[0],expected=new URL(location.href).searchParams;
    check(envelope.operationId===expected.get('operationId')&&envelope.command.id===expected.get('messageId'),'Original operation/message identity changed');
    const row=host.querySelector('[data-recovered-operation]');check(row&&row.textContent.includes(envelope.command.original)&&!row.querySelector('img'),'Recovery text was lost or interpreted as HTML');
    const before=await api.query({type:'chat_history',chatId:'fixture-support'});check(before.messages.filter(message=>message.id===envelope.command.id).length===1,'Restore resent the mutation');
    row.querySelector('button').click();await wait(()=>!workspace.busy&&workspace.recovered.length===0);
    const after=await api.query({type:'chat_history',chatId:'fixture-support'});check(after.messages.filter(message=>message.id===envelope.command.id).length===1,'Explicit retry duplicated the message');
    dispose();dispose=undefined;
    const a={operationId:crypto.randomUUID(),command:{type:'close_support',chatId:'fixture-support'}},b={...a,operationId:crypto.randomUUID()};
    const parallel=await Promise.allSettled([journal.save(owner,a),new BrowserCommandJournal(indexedDB,crypto).save(owner,b)]);
    check(parallel.filter(value=>value.status==='fulfilled').length===1,'Independent journal instances overwrote an unresolved resource');
    const saved=await inspect();check(saved.commands.length===1,'Concurrent journal state is invalid');
    await new Promise((resolve,reject)=>{const request=indexedDB.open('helpy-admin-intents-v1',2);request.onsuccess=()=>{const db=request.result,transaction=db.transaction('commands','readwrite'),record=saved.commands[0];record.ciphertext[0]^=1;transaction.objectStore('commands').put(record);transaction.oncomplete=()=>{db.close();resolve();};transaction.onerror=()=>reject(new Error('Corruption fixture failed'));};});
    let corrupted=false;try{await api.pendingCommands();}catch(error){corrupted=error.kind==='storage';}check(corrupted,'Corrupt ciphertext was accepted');await journal.clear(owner);
    await journal.save(owner,{operationId:crypto.randomUUID(),command:{type:'close_support',chatId:'fixture-support'}});
    await fetch('/api/v1/test/revoke-session',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+bearer},body:'{}'});
    denied=false;try{await api.pendingCommands();}catch(error){denied=error.code==='Unauthorized';}check(denied,'Revoked session recovered a command');
    check((await journal.load(owner,['support'],['support'])).length===1,'Individual revocation erased another authorized session journal');
    await journal.clear(owner);check((await inspect()).keys.length===0,'Explicit cleanup did not destroy the old journal key');
    Object.defineProperty(window,'indexedDB',{configurable:true,get(){throw new DOMException('Denied','SecurityError');}});
    document.querySelector('main').id='app';await import('/src/main.ts');
    check(document.querySelector('#interface-language')&&document.querySelector('#session-token'),'Unavailable storage prevented the localized shell');
    await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:true,phase,operationId:envelope.operationId,messageId:envelope.command.id})});
  }
}catch(error){dispose?.();await fetch('/__f5_test/result',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ok:false,phase,error:String(error?.stack??error)})});}
`;

test('F5 Admin durable command journal uses real Chrome IndexedDB/WebCrypto, survives browser process recreation, explicitly reconciles one D1 effect and enforces current access', {timeout:480000}, async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-f5-admin-journal-')),profile=path.join(directory,'profile');
  const backend=spawn(process.execPath,['apps/backend/test/f5-mobile-address-server.mjs'],{cwd:root,env:{...process.env,NODE_ENV:'test',HELPY_F5_TEST_ONLY:'true',HELPY_F5_SUPPORT_PHOTOS:'true',HELPY_F5_STORAGE:path.join(directory,'backend'),PORT:'0'},stdio:['ignore','pipe','pipe']});
  t.after(async()=>{backend.kill('SIGTERM');await Promise.race([once(backend,'exit'),new Promise(resolve=>setTimeout(resolve,5000))]);if(backend.exitCode===null)backend.kill('SIGKILL');backend.stdout.destroy();backend.stderr.destroy();await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  const port=await new Promise((resolve,reject)=>{let output='';const timeout=setTimeout(()=>reject(new Error('Controlled stand startup timeout')),30000);backend.stdout.on('data',bytes=>{output+=bytes;const line=output.split('\n')[0];try{const ready=JSON.parse(line);clearTimeout(timeout);resolve(ready.port);}catch{}});backend.once('exit',()=>{clearTimeout(timeout);reject(new Error('Controlled stand exited'));});});
  let received,waiting,captureBrowser,res06State={};
  const local=process.env.HELPY_LOCAL_TEST,origin=process.env.HELPY_BACKEND_URL;
  process.env.HELPY_LOCAL_TEST='true';process.env.HELPY_BACKEND_URL=`http://127.0.0.1:${port}`;
  const vite=await createServer({root:path.join(root,'apps/admin'),configFile:path.join(root,'apps/admin/vite.config.ts'),server:{host:'127.0.0.1',port:0},plugins:[{name:'f5-journal-test-only',configureServer(server){server.middlewares.use((request,response,next)=>{
    if(request.url==='/__f5_test/res06-state'){response.setHeader('content-type','application/json');response.setHeader('cache-control','no-store');response.end(JSON.stringify(res06State));}
    else if(request.url?.startsWith('/__f5_test/page')){response.setHeader('content-type','text/html; charset=utf-8');response.end('<!doctype html><link rel="stylesheet" href="/src/style.css"><main></main><script type="module" src="/__f5_test/journal.js"></script>');}
    else if(request.url==='/__f5_test/peer'){response.setHeader('content-type','text/html');response.end('<!doctype html><script type="module">import {BrowserCommandJournal} from "/src/infrastructure/browser-command-journal.ts";import {BrowserApi} from "/src/infrastructure/browser-api.ts";window.journal=new BrowserCommandJournal(indexedDB,crypto);window.api=new BrowserApi(undefined,10000,16777216,window.journal);</script>');}
    else if(request.url==='/__f5_test/journal.js'){response.setHeader('content-type','text/javascript');response.end(source);}
    else if(request.url==='/__f5_test/r60.js'){void readFile(path.join(root,'apps/admin/test/f5-r60-browser-scenarios.mjs'),'utf8').then(source=>{response.setHeader('content-type','text/javascript');response.end(source);});}
    else if(request.url==='/__f5_test/capture'){void(async()=>{const chunks=[];for await(const chunk of request)chunks.push(chunk);const {name}=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!/^[a-z0-9-]+$/.test(name))throw new Error('Invalid screenshot name');if(process.env.HELPY_BROWSER_EVIDENCE){await captureBrowser(name);}response.end('ok');})().catch(error=>{response.statusCode=500;response.end(error.message);});}
    else if(request.url==='/__f5_test/capacity.js'){void readFile(path.join(root,'apps/backend/test/f5-capacity-catalog.mjs'),'utf8').then(source=>{response.setHeader('content-type','text/javascript');response.end(source);});}
    else if(request.url==='/__f5_test/image'){void import('../../backend/test/f5-image-fixture.mjs').then(({syntheticPng})=>{response.setHeader('content-type','application/json');response.end(JSON.stringify({base64:syntheticPng.toString('base64')}));});}
    else if(request.url==='/__f5_test/result'){void(async()=>{const chunks=[];let bytes=0;for await(const chunk of request){bytes+=chunk.length;if(bytes>16384)throw new Error('Oversized test result');chunks.push(chunk);}received=JSON.parse(Buffer.concat(chunks).toString('utf8'));response.end('ok');waiting?.(received);})().catch(error=>{response.statusCode=500;response.end();waiting?.({ok:false,error:error.message});});}
    else next();
  });}}]});
  if(local===undefined)delete process.env.HELPY_LOCAL_TEST;else process.env.HELPY_LOCAL_TEST=local;if(origin===undefined)delete process.env.HELPY_BACKEND_URL;else process.env.HELPY_BACKEND_URL=origin;
  await vite.listen();t.after(()=>vite.close());const address=vite.httpServer.address(),base=`http://127.0.0.1:${address.port}`;
  const run=async(phase,previous={})=>{
    const phaseStarted=Date.now();
    received=undefined;const url=new URL('/__f5_test/page',base);url.search=new URLSearchParams({...previous,phase:String(phase)}).toString();
    // Access-retirement cases need their own initial legacy journal: earlier
    // business phases legitimately leave permanent revocation tombstones.
    // Phases 16–19 share this profile across their real process restarts.
    const phaseProfile=phase>=16?path.join(directory,'access-profile'):profile;
    const chrome=spawn('/usr/bin/google-chrome',['--headless=new','--disable-gpu','--disable-popup-blocking','--no-first-run','--password-store=basic',phase>=13?'--window-size=1600,1000':'--window-size=390,844','--remote-debugging-port=0',`--user-data-dir=${phaseProfile}`,url.href],{detached:true,stdio:['ignore','ignore','pipe']});let debugResolve;const debugAddress=new Promise(resolve=>{debugResolve=resolve;});let debugOutput='';chrome.stderr.on('data',bytes=>{debugOutput+=bytes;const match=/DevTools listening on (ws:\/\/[^\s]+)/.exec(debugOutput);if(match)debugResolve(match[1]);});
    let socket;
    captureBrowser=async name=>{
      if(!socket){const address=await debugAddress;socket=new WebSocket(address);await once(socket,'open');}
      let id=0;const call=(method,params={})=>new Promise((resolve,reject)=>{const current=++id;const listen=event=>{const message=JSON.parse(event.data);if(message.id!==current)return;socket.removeEventListener('message',listen);if(message.error)reject(new Error(JSON.stringify(message.error)));else resolve(message.result);};socket.addEventListener('message',listen);socket.send(JSON.stringify({id:current,method,params}));});
      const targets=await call('Target.getTargets'),target=targets.targetInfos.find(value=>value.type==='page'&&value.url.startsWith(base+'/__f5_test/page'));assert.ok(target);
      const {sessionId}=await call('Target.attachToTarget',{targetId:target.targetId,flatten:true});
      const pageCall=(method,params={})=>new Promise((resolve,reject)=>{const current=++id;const listen=event=>{const message=JSON.parse(event.data);if(message.id!==current)return;socket.removeEventListener('message',listen);if(message.error)reject(new Error(JSON.stringify(message.error)));else resolve(message.result);};socket.addEventListener('message',listen);socket.send(JSON.stringify({id:current,method,params,sessionId}));});
      await pageCall('Emulation.setDeviceMetricsOverride',{width:1600,height:900,deviceScaleFactor:1,mobile:false});
      const metrics=await pageCall('Page.getLayoutMetrics'),clip={x:0,y:0,width:1600,height:Math.min(metrics.cssContentSize.height,5000),scale:1},shot=await pageCall('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip});
      const directory=path.join(process.env.HELPY_BROWSER_EVIDENCE,'r60');await mkdir(directory,{recursive:true});await writeFile(path.join(directory,name+'.png'),Buffer.from(shot.data,'base64'));await call('Target.detachFromTarget',{sessionId});console.log('Chrome phase '+phase+': captured '+name+' at '+(Date.now()-phaseStarted)+'ms');
    };
    try{
      // The full capacity catalogue plus 38 captures exceeded 180s after the
      // last screenshot; the same functional phase passes without captures.
      const phaseTimeoutMs = phase === 13 ? process.env.HELPY_BROWSER_EVIDENCE?300000:180000 : 60000;
      const result=await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error('Chrome journal scenario timeout, phase '+phase)),phaseTimeoutMs);waiting=value=>{clearTimeout(timeout);resolve(value);};if(received)waiting(received);chrome.once('error',()=>{clearTimeout(timeout);reject(new Error('Chrome unavailable'));});});
      console.log('Chrome phase '+phase+': '+(result.ok?'PASS':'FAIL')+' in '+(Date.now()-phaseStarted)+'ms');assert.equal(result.phase,phase);assert.equal(result.ok,true,result.error);if(phase===17||phase===18)res06State=result;return result;
    }finally{socket?.close();captureBrowser=undefined;waiting=undefined;try{process.kill(-chrome.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}await Promise.race([chrome.exitCode===null?once(chrome,'exit'):Promise.resolve(),new Promise(resolve=>setTimeout(resolve,3000))]);try{process.kill(-chrome.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}chrome.stderr.destroy();}
  };
  if(process.env.HELPY_RES06_ONLY==='true'){await run(16);await run(17);await run(18);await run(19);return;}
  if(process.env.HELPY_PASS5_ONLY==='true'){await run(16,{capture:process.env.HELPY_BROWSER_EVIDENCE?'true':'false'});return;}
  if(process.env.HELPY_R60_ONLY==='true'){const administrative=await run(13);const preferences=await run(14,{operationId:administrative.operationId});await run(15,{operationId:preferences.operationId});await run(16);return;}
  const first=await run(1);const second=await run(2,{operationId:first.operationId,messageId:first.messageId});assert.equal(first.operationId,second.operationId);
  const upload=await run(3),message=await run(4,{photoId:upload.photoId,uploadOperationId:upload.uploadOperationId,draftDigest:upload.draftDigest});await run(5,{photoId:message.photoId,operationId:message.operationId,messageId:message.messageId});
  const agreement=await run(6),receipt=await run(7,{operationId:agreement.operationId});await run(8,{operationId:receipt.operationId,receiptId:receipt.receiptId});
  await run(9);
  await run(10);
  await run(11);
  await run(12);
  const administrative=await run(13),preferences=await run(14,{operationId:administrative.operationId});await run(15,{operationId:preferences.operationId});
  await run(16);
  await run(17);await run(18);await run(19);
});
