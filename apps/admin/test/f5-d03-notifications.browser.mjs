import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { createServer } from 'vite';
import { harness } from '../../backend/test/f2-harness.mjs';
import { createNodeServer } from '../../backend/dist/infrastructure/node-server.js';

const source=`
import {CatalogWorkspace} from '/src/application/catalog-workspace.ts';
import {LanguageSettings} from '/src/application/language-settings.ts';
import {BrowserApi} from '/src/infrastructure/browser-api.ts';
import {mountAdmin} from '/src/presentation/mount-admin.ts';
import {NotificationSound} from '/src/presentation/notification-sound.ts';
import {readBrowserScenario,viewportGeometryScenario} from '/test/f5-d03-admin-read-browser.mjs';
const host=document.querySelector('#app');
const wait=async(f)=>{for(let i=0;i<200;i++){if(f())return;await new Promise(r=>setTimeout(r,25));}throw Error('DOM did not settle');};
window.suite=async(token,language)=>{
  const api=new BrowserApi(),workspace=new CatalogWorkspace(api,true);
  const dispose=mountAdmin(host,new LanguageSettings({read:()=>language,write(){}}),workspace);
  try{
    await workspace.connect(token);
    host.querySelector('[data-action=systemSettings]').click();
    await wait(()=>host.querySelector('[data-notification-field="soundRequested:sound"]'));
    if(host.querySelector('[data-policy-unit]'))throw Error('Personal settings granted system policy access');
    const sound=host.querySelector('[data-notification-field="soundRequested:sound"]');
    const events=host.querySelector('[data-notification-field="eventTypes:contact_requested"]');
    const route=host.querySelector('[data-notification-field="channels:test-channel"]');
    if(!sound.checked||!events.checked||!route.checked)throw Error('Wrong initial preferences');
    const section=host.querySelector('[data-notification-settings]');
    const summary=section.querySelector('summary');
    const save=section.querySelector('[data-notification-action=saveChanges]');
    const box=element=>{const {x,y,width,height}=element.getBoundingClientRect();return [x,y,width,height];};
    const controls=[sound,route,summary,save];
    const before=JSON.stringify(controls.map(box));
    if(events.getClientRects().length)throw Error('Collapsed event list is visible');
    if(window.captureNotification)await window.captureNotification('closed');
    summary.click();
    if(before!==JSON.stringify(controls.map(box)))throw Error('Opening notifications moved toolbar controls');
    if(!events.getClientRects().length || events.getBoundingClientRect().top<Math.max(...controls.map(item=>item.getBoundingClientRect().bottom)))throw Error('Event list does not expand below toolbar');
    if(window.captureNotification)await window.captureNotification('open');
    summary.click();
    if(before!==JSON.stringify(controls.map(box))||events.getClientRects().length)throw Error('Closing notifications changed geometry');
    summary.click();
    sound.click();host.querySelector('[data-notification-field="eventTypes:contact_requested"]').click();
    host.querySelector('[data-notification-field="channels:test-channel"]').click();
    host.querySelector('[data-notification-action=saveChanges]').click();
    await wait(()=>host.querySelector('[data-notification-action=saveChanges]:disabled')&&!host.querySelector('[data-notification-field="soundRequested:sound"]:disabled'));
    const saved=await api.query({type:'notification_settings'});
    if(saved.preference.soundRequested||saved.preference.eventTypes.includes('contact_requested')||saved.preference.channels.includes('test-channel'))throw Error('Independent settings not persisted');
    return true;
  }finally{dispose();}
};
window.readScenario=async()=>{await readBrowserScenario(host,'en','administrator');await viewportGeometryScenario(host);return true;};
window.prepareSound=async()=>{
  const api=new BrowserApi(),client=new BrowserApi(),stranger=new BrowserApi();
  api.open('admin');client.open('client:client');stranger.open('stranger:client');
  let openChat='sound-chat',last,replay=false;
  const audioTrace=[],contexts=[],NativeAudioContext=window.AudioContext;
  const mark=(event,extra={})=>audioTrace.push({event,at:performance.now(),...extra});
  const snapshot=()=>({focus:document.hasFocus(),hidden:document.hidden,
    contexts:contexts.map(ctx=>({state:ctx.state,currentTime:ctx.currentTime})),
    trace:audioTrace, events:last?.events?.map(e=>({id:e.id,chatId:e.chatId,priority:e.priority})),tones});
  window.soundDiagnostic=snapshot;
  window.AudioContext=new Proxy(NativeAudioContext,{construct(target,args){
    const ctx=Reflect.construct(target,args);contexts.push(ctx);
    mark('constructed',{state:ctx.state});ctx.addEventListener('statechange',()=>mark('statechange',{state:ctx.state}));
    return ctx;
  }});
  const resume=NativeAudioContext.prototype.resume;
  NativeAudioContext.prototype.resume=function(){
    mark('resume-called',{state:this.state});
    const promise=resume.call(this);
    promise.then(()=>mark('resume-resolved',{state:this.state}),error=>mark('resume-rejected',{name:error.name,message:error.message,state:this.state}));
    return promise;
  };
  document.addEventListener('keydown',event=>mark('key',{trusted:event.isTrusted,activation:navigator.userActivation?.isActive}),{capture:true});
  window.waitForAudio=async()=>{
    for(let i=0;i<100;i++){if(contexts.some(ctx=>ctx.state==='running'))return snapshot();await new Promise(r=>setTimeout(r,50));}
    return snapshot();
  };
  const sound=new NotificationSound(document,{query:async input=>replay?last:(last=await api.query(input))},()=>openChat);
  const start=OscillatorNode.prototype.start,tones=[];
  OscillatorNode.prototype.start=function(at){start.call(this,at);tones.push({at,hz:this.frequency.value});};
  const check=(condition,message)=>{if(!condition)throw Error(message+' AUDIO_DIAGNOSTIC '+JSON.stringify(snapshot()));};
  const send=(sender,id,who)=>sender.command({operationId:id,command:{type:'message',id,chatId:'sound-chat',original:'Synthetic browser sound qualification',photoIds:[],sender:who}});
  sound.setActive(true);
  await wait(()=>last);
  window.soundScenario=async()=>{
    try{
      check(document.hasFocus()&&!document.hidden,'Sound qualification tab is not focused');
      check(last.events.length===0&&tones.length===0,'Initial history produced a signal');
      await send(client,'same-chat','user');await sound.poll();
      check(last.events.length===1&&last.events[0].chatId==='sound-chat'&&tones.length===0,'Matching chat was not silent');
      openChat='another-chat';await send(client,'other-chat','user');await sound.poll();
      check(last.events.length===1&&tones.length===3,'Other chat did not schedule one signal');
      replay=true;await sound.poll();replay=false;
      check(tones.length===3,'Repeated update produced a second signal');
      await send(api,'own-message','helpy');await sound.poll();
      check(last.events.length===0&&tones.length===3,'Own message produced a signal');
      await stranger.command({operationId:'double-contact',command:{type:'request_support',id:'double-contact',reason:'Synthetic contact',photoIds:[],attachmentSetId:null}});
      await sound.poll();
      check(last.events.length===1&&last.events[0].priority==='double'&&tones.length===9,'New contact did not schedule two signals');
      const frequencies=[523.25,659.25,783.99],offsets=[0,0.12,0.24,1.52,1.64,1.76];
      check(tones.every(({hz},i)=>Math.abs(hz-frequencies[i%3])<0.01)&&tones.slice(3).every(({at},i)=>Math.abs(at-tones[3].at-offsets[i])<0.001),'Wrong Web Audio frequencies or timing');
      const {preference}=await api.query({type:'notification_settings'});
      await api.command({operationId:'mute-admin',command:{type:'preferences',preference:{...preference,soundRequested:false}}});
      await send(client,'muted-message','user');await sound.poll();
      check(last.events.length===1&&last.events[0].priority==='silent'&&tones.length===9,'Sound off did not preserve silent event');
      return true;
    }finally{window.finalAudioDiagnostic=snapshot();OscillatorNode.prototype.start=start;sound.dispose();NativeAudioContext.prototype.resume=resume;window.AudioContext=NativeAudioContext;}
  };
  return true;
};
`;

function protocol(socket){
  let sequence=0;const pending=new Map();
  socket.addEventListener('message',({data})=>{
    const message=JSON.parse(data),job=pending.get(message.id);if(!job)return;
    pending.delete(message.id);clearTimeout(job.timer);if(message.error)job.reject(Error(JSON.stringify(message)));else job.resolve(message.result);
  });
  return (method,params={},sessionId)=>new Promise((resolve,reject)=>{
    const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error(`Browser timeout: ${method}`));},30000);
    pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));
  });
}

for(const browser of ['chrome','firefox'])test(`D03 ${browser}: real Admin personal settings against Backend are role-independent`,{timeout:100000},async t=>{
  const h=harness();
  await h.ok('client:client',{type:'request_support',id:'sound-request',reason:'Synthetic contact',photoIds:[],attachmentSetId:null});
  await h.ok('admin',{type:'support',id:'sound-chat',userId:'client',userRole:'client',basis:'contact',basisId:'sound-request'});
  await h.ok('client:client',{type:'message',id:'sound-history',chatId:'sound-chat',original:'Synthetic history',photoIds:[],sender:'user'});
  const base=h.ports.auth.authenticate;
  h.ports.auth.authenticate=async token=>['employee','super','employee-en'].includes(token)?{ok:true,value:{userId:token,role:'admin',permissions:['support'],administrativeLevel:token==='super'?'superadmin':'administrator'}}:base(token);
  const backend=createNodeServer({core:h.core,ports:h.ports,photos:{}});
  await new Promise(resolve=>backend.listen(0,'127.0.0.1',resolve));
  const profile=await mkdtemp(path.join(tmpdir(),'helpy-d03-admin-'));
  const root=path.resolve(import.meta.dirname,'..');
  const frontend=await createServer({root,configFile:path.join(root,'vite.config.ts'),server:{host:'127.0.0.1',port:0,proxy:{'/api':`http://127.0.0.1:${backend.address().port}`}},plugins:[{name:'d03-fixture',configureServer(server){server.middlewares.use((request,response,next)=>{
    if(request.url==='/qualification.html'){response.setHeader('content-type','text/html');response.end('<!doctype html><link rel="stylesheet" href="/src/style.css"><div id="app"></div><script type="module" src="/qualification.js"></script>');}
    else if(request.url==='/qualification.js'){response.setHeader('content-type','text/javascript');response.end(source);}else next();
  });}}]});
  let child,socket;
  t.after(async()=>{
    socket?.close();
    if(child?.exitCode===null){try{process.kill(-child.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}await Promise.race([once(child,'exit'),sleep(3000)]);}
    await frontend.close();backend.closeAllConnections();await new Promise(resolve=>backend.close(resolve));await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  });
  await frontend.listen();const url=`http://127.0.0.1:${frontend.httpServer.address().port}/qualification.html`;
  child=spawn(browser==='chrome'?'/usr/bin/google-chrome':'/usr/bin/firefox',browser==='chrome'?
    ['--headless=new','--disable-gpu','--no-first-run','--password-store=basic','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank']:
    ['--headless','--no-remote','--profile',profile,'--remote-debugging-port','0','about:blank'],{env:{...process.env,MOZ_ENABLE_WAYLAND:'0'},detached:true,stdio:['ignore','ignore','pipe']});
  const address=await new Promise((resolve,reject)=>{
    let output='';const timer=setTimeout(()=>reject(Error(output||'Browser startup timeout')),20000);
    child.stderr.on('data',data=>{output+=data;const match=/(?:DevTools listening on|WebDriver BiDi listening on) (ws:\/\/[^\s]+)/.exec(output);if(match){clearTimeout(timer);resolve(match[1]);}});
    child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);reject(Error(`Browser exited ${code}: ${output}`));});
  });
  socket=new WebSocket(browser==='firefox'?new URL('/session',address):address);await once(socket,'open');const call=protocol(socket);
  let evaluate,gesture,screenshot;
  if(browser==='chrome'){
    const target=await call('Target.createTarget',{url}),{sessionId}=await call('Target.attachToTarget',{targetId:target.targetId,flatten:true});
    await call('Target.activateTarget',{targetId:target.targetId});
    await call('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false},sessionId);
    evaluate=async expression=>{const value=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);if(value.exceptionDetails)throw Error(JSON.stringify(value.exceptionDetails));return value.result.value;};
    screenshot=async()=> (await call('Page.captureScreenshot',{format:'png'},sessionId)).data;
    gesture=async()=>{for(const type of ['keyDown','keyUp'])await call('Input.dispatchKeyEvent',{type,key:'a',code:'KeyA'},sessionId);};
  }else{
    await call('session.new',{capabilities:{alwaysMatch:{}}});const {context}=await call('browsingContext.create',{type:'tab'});await call('browsingContext.navigate',{context,url,wait:'complete'});
    await call('browsingContext.activate',{context});
    await call('browsingContext.setViewport',{context,viewport:{width:1440,height:1000},devicePixelRatio:1});
    evaluate=async expression=>{const value=await call('script.evaluate',{expression,target:{context},awaitPromise:true,resultOwnership:'none'});if(value.type==='exception')throw Error(JSON.stringify(value.exceptionDetails));return value.result.value;};
    screenshot=async()=> (await call('browsingContext.captureScreenshot',{context})).data;
    gesture=()=>call('input.performActions',{context,actions:[{type:'key',id:'helpy-key',actions:[{type:'keyDown',value:'a'},{type:'keyUp',value:'a'}]}]});
  }
  for(let i=0;i<250&&!await evaluate('typeof window.suite==="function"');i++)await sleep(20);
  for(const [token,language] of [['employee','ru'],['super','th'],['employee-en','en']]){
    const directory=process.env.HELPY_R70_ADMIN_VISUAL;
    if(directory){
      await mkdir(directory,{recursive:true});
      await evaluate(`window.captureNotification=async state=>{window.captureState=state;await new Promise(resolve=>{window.captureResume=resolve;});window.captureState=null;};true`);
    }
    const run=evaluate(`window.suite(${JSON.stringify(token)},${JSON.stringify(language)})`);
    // Consume rejections even if a capture fails first.
    run.catch(()=>{});
    if(directory)for(const state of ['closed','open']){
      let reached=false;
      for(let i=0;i<200&&!reached;i++){
        reached=await evaluate(`window.captureState===${JSON.stringify(state)}`);
        if(!reached)await sleep(25);
      }
      if(!reached){await run;assert.fail(`Notification capture not reached: ${state}`);}
      await writeFile(path.join(directory,`${browser}-${language}-${state}.png`),Buffer.from(await screenshot(),'base64'));
      await evaluate('window.captureResume();true');
    }
    assert.equal(await run,true);
  }
  assert.equal(await evaluate('window.prepareSound()'),true);
  await gesture();
  if(process.env.HELPY_AUDIO_WAIT==='1')console.log('AUDIO_WAIT_RESULT',JSON.stringify(await evaluate('window.waitForAudio()')));
  try{assert.equal(await evaluate('window.soundScenario()'),true);}
  finally{console.log('AUDIO_FINAL',JSON.stringify(await evaluate('window.finalAudioDiagnostic??window.soundDiagnostic()')));}
  assert.equal(await evaluate('window.readScenario()'),true);
  assert.equal((await h.repository.read()).preferences['employee:admin'].soundRequested,false);
  assert.equal((await h.repository.read()).preferences['super:admin'].soundRequested,false);
});
