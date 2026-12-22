import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import test from 'node:test';
import {createServer} from 'vite';
import {policy} from '../../backend/test/f2-fixtures.mjs';
const current=JSON.stringify(policy({providerConfirmation:900,repaymentRoutes:['cash','bank_transfer']}),(_,v)=>typeof v==='bigint'?String(v):v);
const source=`import {renderScenario,navigationScenario,finalLayout} from '/test/f5-r54-corrective-browser.mjs';const host=document.querySelector('#app'),current=${current};window.renderScenario=lang=>renderScenario(host,lang,current);window.navigationScenario=(lang,role)=>navigationScenario(host,lang,current,role);window.finalLayout=(lang,screen)=>finalLayout(host,lang,current,screen);`;
function protocol(socket){
  let sequence=0;const pending=new Map();socket.addEventListener('message',({data})=>{const message=JSON.parse(data),job=pending.get(message.id);if(!job)return;pending.delete(message.id);clearTimeout(job.timer);if(message.error)job.reject(Error(JSON.stringify(message)));else job.resolve(message.result);});
  return (method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error(`Browser timeout: ${method}`));},30000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});
}
for(const browser of ['chrome','firefox'])test(`R54 M02–M07 ${browser}: state, navigation, scroll and diagnostic UI`,{timeout:180000},async t=>{
  const root=path.resolve(import.meta.dirname,'..'),profile=await mkdtemp(path.join(tmpdir(),'helpy-r54-browser-'));
  const frontend=await createServer({root,configFile:path.join(root,'vite.config.ts'),server:{host:'127.0.0.1',port:0},plugins:[{name:'r54-fixture',configureServer(server){server.middlewares.use((request,response,next)=>{
    if(request.url==='/qualification.html'){response.setHeader('content-type','text/html');response.end('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/src/style.css"><div id="app"></div><script type="module" src="/qualification.js"></script>');}
    else if(request.url==='/qualification.js'){response.setHeader('content-type','text/javascript');response.end(source);}else next();
  });}}]});let child,socket;
  t.after(async()=>{socket?.close();if(child?.exitCode===null){try{process.kill(-child.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}await Promise.race([once(child,'exit'),sleep(3000)]);}await frontend.close();await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  await frontend.listen();const url=`http://127.0.0.1:${frontend.httpServer.address().port}/qualification.html`;
  child=spawn(browser==='chrome'?'/usr/bin/google-chrome':'/usr/bin/firefox',browser==='chrome'?['--headless=new','--disable-gpu','--no-first-run','--password-store=basic','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank']:['--headless','--no-remote','--profile',profile,'--remote-debugging-port','0','about:blank'],{env:{...process.env,MOZ_ENABLE_WAYLAND:'0'},detached:true,stdio:['ignore','ignore','pipe']});
  const address=await new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>reject(Error(output||'Browser startup timeout')),20000);child.stderr.on('data',data=>{output+=data;const match=/(?:DevTools listening on|WebDriver BiDi listening on) (ws:\/\/[^\s]+)/.exec(output);if(match){clearTimeout(timer);resolve(match[1]);}});child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);reject(Error(`Browser exited ${code}: ${output}`));});});
  socket=new WebSocket(browser==='firefox'?new URL('/session',address):address);await once(socket,'open');const call=protocol(socket);let evaluate,resize,screenshot;
  if(browser==='chrome'){
    const target=await call('Target.createTarget',{url}),{sessionId}=await call('Target.attachToTarget',{targetId:target.targetId,flatten:true});await call('Target.activateTarget',{targetId:target.targetId});
    resize=width=>call('Emulation.setDeviceMetricsOverride',{width,height:740,deviceScaleFactor:1,mobile:false},sessionId);
    screenshot=()=>call('Page.captureScreenshot',{format:'png'},sessionId);
    evaluate=async expression=>{const value=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);if(value.exceptionDetails)throw Error(JSON.stringify(value.exceptionDetails));return value.result.value;};
  }else{
    await call('session.new',{capabilities:{alwaysMatch:{}}});const {context}=await call('browsingContext.create',{type:'tab'});await call('browsingContext.navigate',{context,url,wait:'complete'});await call('browsingContext.activate',{context});
    resize=width=>call('browsingContext.setViewport',{context,viewport:{width,height:740},devicePixelRatio:1});
    screenshot=()=>call('browsingContext.captureScreenshot',{context});
    evaluate=async expression=>{const value=await call('script.evaluate',{expression,target:{context},awaitPromise:true,resultOwnership:'none'});if(value.type==='exception')throw Error(JSON.stringify(value.exceptionDetails));return value.result.value;};
  }
  for(let i=0;i<250&&!await evaluate('typeof window.renderScenario==="function"');i++)await sleep(20);
  for(const width of [1445,390]){await resize(width);for(const language of ['ru','en','th']){
    assert.equal(await evaluate(`window.renderScenario(${JSON.stringify(language)})`),true);console.log(`M02/M05/M06/M07 ${browser} ${language} ${width}: PASS`);
    for(const role of ['superadmin','administrator']){assert.equal(await evaluate(`window.navigationScenario(${JSON.stringify(language)},${JSON.stringify(role)})`),true);console.log(`M03/M04 ${browser} ${language} ${role} ${width}: PASS`);}
  }}
  const output=process.env.HELPY_FINAL_ADMIN_VISUAL;
  if(output)await mkdir(output,{recursive:true});
  for(const width of [1445,950,390]){await resize(width);for(const language of ['ru','en','th'])for(const screen of ['finance','settings','payments']){
    assert.equal(await evaluate(`window.finalLayout(${JSON.stringify(language)},${JSON.stringify(screen)})`),true);
    if(output){await evaluate('document.fonts.ready.then(()=>true)');await writeFile(path.join(output,`${browser}-${width}-${language}-${screen}.png`),Buffer.from((await screenshot()).data,'base64'));}
    console.log(`UI-12/UI-29 ${browser} ${language} ${width} ${screen}: PASS`);
  }}
});
