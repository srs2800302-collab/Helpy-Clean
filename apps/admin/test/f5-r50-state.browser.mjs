import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { policy } from '../../backend/test/f2-fixtures.mjs';

const root=path.resolve(import.meta.dirname,'../../..');
const source=`
import {mountAdmin} from '/src/presentation/mount-admin.ts';
import {CatalogWorkspace} from '/src/application/catalog-workspace.ts';
import {LanguageSettings} from '/src/application/language-settings.ts';
import {renderWithStableControls} from '/src/presentation/stable-controls.ts';
import {renderFinance} from '/src/presentation/finance-page.ts';
import {renderRepaymentSettings} from '/src/presentation/repayment-settings-page.ts';
import {RepaymentSettings} from '/src/application/repayment-settings.ts';
import {ApiClientFailure} from '/src/application/catalog-workspace.ts';
const config=${JSON.stringify(policy(),(_key,value)=>typeof value==='bigint'?String(value):value)};
let dispose;const schedule=window.setInterval.bind(window);window.setInterval=(callback,delay,...args)=>{if(delay===5000)window.backgroundRead=callback;return schedule(callback,delay,...args);};
window.setup=async(language,page)=>{
  dispose?.();const root=document.querySelector('#app');root.replaceChildren();let revision=0,reads=0,contentReads=0;
  const request={id:'request',masterId:'master',masterName:'Master',amount:'100',requestedAt:100,agreedAmount:null,status:'requested',method:null,supportChatId:'support',agreementId:null,receiptId:null};
  const record={id:'repayment:request',kind:'repayment',jobId:null,beneficiaryId:'master',amount:'100',at:100,state:'requested',attempts:[],repayment:request,receipt:null};
  const api={open(){},async query(input){
    reads++;
    if(input.type==='session')return {type:'session',userId:'owner',role:'admin',displayName:'Owner',administrativeLevel:'superadmin',work:{support:0,finance:revision,inbox:revision},capabilities:{catalog:false,support:false,policy:true,settingsAdmitted:true,audit:true,finance:true,administration:false}};
    if(input.type==='addressed_updates')return {type:'addressed_updates',after:String(revision),events:input.after!==null&&Number(input.after)<revision&&(page==='finance'||page==='inbox')?[{id:'change-'+revision,type:page==='finance'?'debt_repayment_requested':'contact_requested',at:100,resource:{kind:page==='finance'?'repayment':'contact',id:'request'}}]:[]};
    if(['admin_policy','repayment_methods','notification_settings','platform_inbox','financial_overview','repayment','admin_audit'].includes(input.type))contentReads++;
    if(input.type==='admin_policy')return {type:'admin_policy',current:structuredClone(config),latestVersion:config.version,revisions:[{version:config.version,effectiveAt:config.effectiveAt}]};
    if(input.type==='notification_settings')return {type:input.type,preference:{userId:'owner',role:'admin',channels:[],eventTypes:[],soundRequested:false},channels:[],eventTypes:[]};
    if(input.type==='platform_inbox')return {type:input.type,events:revision%2?[]:[{id:'event-'+revision,type:'chat_message',at:100,resource:null,deliveries:[]}],messages:[],nextCursor:null,employees:['employee']};
    if(input.type==='financial_overview')return {type:input.type,masterId:input.masterId,masterName:'Master',debt:input.masterId?{outstandingDebt:'300',effectiveMasterDebtThreshold:'1000',cashAvailable:true,mode:'cash_and_noncash',currency:'THB',individualThreshold:null}:null,records:[record],repaymentRoutes:['cash','bank_transfer'],nextCursor:null};
    if(input.type==='repayment')return {type:input.type,request};
    if(input.type==='admin_audit')return {type:input.type,rows:[],nextCursor:null,operations:['operation:request_repayment','operation:close_support'],summary:{activeResolutionCases:0,negotiationSamples:0,negotiationTotalSeconds:0,cancellationSamples:0,cancellationTotalSeconds:0}};
    throw new Error(input.type);
  },async command(){throw new Error('Filter checks must not mutate');},async administration(){return {level:'superadmin',canManage:true,scope:[],expiresAt:null,stepUpUntil:0,seats:2,staff:[],email:null};}};
  const workspace=new CatalogWorkspace(api,true);dispose=mountAdmin(root,new LanguageSettings({read:()=>language,write(){}}),workspace);await workspace.connect('synthetic');
  const wait=async(predicate)=>{for(let i=0;i<200;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error('DOM did not settle');};
  const action={inbox:'platformInbox',finance:'finance',audit:'auditDiagnostics',settings:'systemSettings'}[page];
  root.querySelector('[data-action='+action+']').click();
  const selector={inbox:'[data-inbox-field=eventType]',finance:'[data-activity-field=repaymentMethod]',audit:'[data-audit-field=operation]',settings:'[data-policy-unit=initialDuration]'}[page];
  if(page==='finance'){await wait(()=>root.querySelector('[data-repayment-choice=request]'));root.querySelector('[data-repayment-select]').open=true;root.querySelector('[data-repayment-choice=request]').click();}
  const wanted=page==='inbox'?'chat_message':page==='audit'?'operation:request_repayment':null;
  await wait(()=>root.querySelector(selector)&&!root.querySelector(selector).disabled&&(!wanted||[...root.querySelector(selector).options].some(option=>option.value===wanted)));
  // Establish the initial cursor and reconcile the visible page before testing empty-window refresh.
  await window.backgroundRead();
  const select=root.querySelector(selector);if(wanted)select.value=wanted;
  select.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,30));
  window.control=root.querySelector(selector);window.control.focus();window.value=window.control.value;
  window.update=async(background=false)=>{const before=reads,contentBefore=contentReads;revision++;if(background)await window.backgroundRead();else root.querySelector('[data-action=refresh]').click();await wait(()=>reads>before&&!root.querySelector('[data-action=refresh]').disabled);await new Promise(resolve=>setTimeout(resolve,40));return {same:root.querySelector(selector)===window.control,connected:window.control.isConnected,value:root.querySelector(selector).value,expected:window.value,open:window.control.matches(':open'),contentUpdated:contentReads>contentBefore,eventId:root.querySelector('[data-inbox-event]')?.dataset.inboxEvent??null,revision};};
  window.control.scrollIntoView({block:'center'});const rect=window.control.getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2};
};
window.verifyBindings=async()=>{
  dispose?.();const host=document.querySelector('#app');host.replaceChildren();const commands=[];
  const request={id:'request',masterId:'master',amount:'100',requestedAt:100,agreedAmount:null,status:'requested',method:null,supportChatId:'support',agreementId:null};
  const record={id:'repayment:request',repayment:request,at:100,amount:'100',kind:'repayment',state:'requested'};
  const state={busy:false,pending:null,requests:new Map([['request',request]]),selectedRequestId:'request',drafts:new Map(),finance:{records:[record],repaymentRoutes:['cash','bank_transfer'],nextCursor:null},searchText:'',masters:[],execute:async command=>commands.push(command)};
  const draw=()=>renderFinance(host,state,'en',false);draw();
  const input=host.querySelector('[data-activity-field=repaymentAmount]'),form=input.closest('form'),oldDraft=state.drafts.get(record.id);
  state.finance={...state.finance,records:[structuredClone(record)]};state.drafts=new Map([[record.id,{...oldDraft}]]);
  renderWithStableControls(host,['.finance-selection','.repayment-form'],draw);
  if(host.querySelector('[data-activity-field=repaymentAmount]')!==input||!input.isConnected)throw new Error('Finance control disconnected');
  input.value='125';input.dispatchEvent(new Event('input',{bubbles:true}));form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  if(oldDraft.amount!=='100'||state.drafts.get(record.id).amount!=='125'||commands.length!==1||commands[0].amount!=='125')throw new Error('Stale finance handler/model');
  state.busy=true;renderWithStableControls(host,['.finance-selection','.repayment-form'],draw);form.dispatchEvent(new Event('submit',{cancelable:true}));
  if(commands.length!==1||!form.querySelector('button').disabled)throw new Error('Stale write guard');
  host.replaceChildren();let methods=[{method:'promptpay',revision:'p1',qrPng:'data:image/png;base64,OLD',recipient:'TEST',promptPayId:'TEST',instruction:'TEST'},{method:'cash',revision:'c1',instruction:'TEST'}];
  const settings=new RepaymentSettings({async query(){return {type:'repayment_methods',methods:structuredClone(methods)};},async command(envelope){commands.push(structuredClone(envelope));const command=envelope.command,current=methods.find(value=>value.method===command.configuration.method);if(command.expectedRevision!==(current?.revision??null))throw new ApiClientFailure('api','Conflict');methods=[...methods.filter(value=>value.method!==command.configuration.method),structuredClone(command.configuration)];return {kind:'recorded',id:command.configuration.method};}});
  await settings.load();const drawSettings=()=>renderRepaymentSettings(host,settings,'en');drawSettings();
  const refresh=()=>renderWithStableControls(host,['[data-repayment-settings]'],drawSettings),unsubscribe=settings.subscribe(refresh);
  const qr=host.querySelector('[data-repayment-method=promptpay] input[type=file]'),cash=host.querySelector('[data-repayment-method=cash] textarea'),formQr=qr.closest('form');
  const files=new DataTransfer();files.items.add(new File([new Uint8Array([137,80,78,71])],'fixture.png',{type:'image/png'}));qr.files=files.files;
  cash.value='Unsent cash draft';cash.dispatchEvent(new Event('input',{bubbles:true}));
  refresh();
  if(host.querySelector('input[type=file]')!==qr||qr.files.length!==1||host.querySelector('[data-repayment-method=cash] textarea')!==cash||cash.value!=='Unsent cash draft')throw new Error('Independent forms or file input lost');
  const NativeReader=window.FileReader,readers=[];
  // Controlled delayed FileReader, but real DOM, event handlers and model.
  window.FileReader=class {readAsDataURL(file){this.file=file;readers.push(this);}finish(value){this.result=value;this.onload();}};
  try{
    const instruction=formQr.querySelector('textarea');instruction.value='NEW INSTRUCTION';instruction.dispatchEvent(new Event('input',{bubbles:true}));
    const before=commands.length;qr.dispatchEvent(new Event('change',{bubbles:true}));
    if(!formQr.querySelector('[data-control=save]').disabled||host.querySelector('[data-repayment-method=cash] [data-control=save]').disabled)throw new Error('QR selection did not independently block submit');
    formQr.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));if(commands.length!==before)throw new Error('Submit sent old QR before read');
    const next=new DataTransfer();next.items.add(new File([new Uint8Array([137,80,78,72])],'next.png',{type:'image/png'}));qr.files=next.files;qr.dispatchEvent(new Event('change',{bubbles:true}));
    readers[0].finish('data:image/png;base64,STALE');if(settings.drafts.get('promptpay').qrPng!=='data:image/png;base64,OLD')throw new Error('Stale QR reader overwrote draft');
    readers[1].onerror();if(!formQr.querySelector('[data-control=save]').disabled)throw new Error('Failed QR permitted save');
    formQr.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));if(commands.length!==before)throw new Error('Failed QR submitted old value');
    for(const invalid of [new File(['bad'],'bad.txt',{type:'text/plain'}),new File([new Uint8Array(196609)],'oversize.png',{type:'image/png'}),null]){
      const selection=new DataTransfer();if(invalid)selection.items.add(invalid);qr.files=selection.files;qr.dispatchEvent(new Event('change',{bubbles:true}));
      if(settings.qrStatus('promptpay')!=='failed'||!formQr.querySelector('[data-control=save]').disabled||readers.length!==2)throw new Error('Invalid QR selection was not rejected');
    }
    qr.files=next.files;qr.dispatchEvent(new Event('change',{bubbles:true}));readers[2].onabort();
    if(settings.qrStatus('promptpay')!=='failed'||!formQr.querySelector('[data-control=save]').disabled)throw new Error('Aborted QR read permitted save');
    qr.dispatchEvent(new Event('change',{bubbles:true}));readers[3].finish('data:image/png;base64,NEW');
    if(formQr.querySelector('[data-control=save]').disabled)throw new Error('Completed QR did not enable save');
    formQr.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await new Promise(resolve=>setTimeout(resolve,0));
    if(commands.length!==before+1||commands.at(-1).command.configuration.qrPng!=='data:image/png;base64,NEW'||settings.drafts.get('cash').instruction!=='Unsent cash draft')throw new Error('QR binding or independent draft lost');
    // The conflict button must actually query the server rather than discard
    // against the old local projection. Do not refresh before causing conflict.
    methods=methods.map(value=>value.method==='cash'?{...value,revision:'c2',instruction:'SERVER CASH'}:value);
    const cashForm=cash.closest('form');cashForm.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));await new Promise(resolve=>setTimeout(resolve,0));
    if(settings.statuses.get('cash')!=='conflict'||settings.drafts.get('cash').instruction!=='Unsent cash draft')throw new Error('Expected retained conflict draft');
    const confirm=window.confirm;window.confirm=()=>true;
    try{cashForm.querySelector('[data-control=reload]').click();await new Promise(resolve=>setTimeout(resolve,0));}finally{window.confirm=confirm;}
    if(settings.drafts.get('cash').revision!=='c2'||settings.drafts.get('cash').instruction!=='SERVER CASH'||settings.dirty.has('cash')||settings.drafts.get('promptpay').qrPng!=='data:image/png;base64,NEW')throw new Error('Reload did not read current server revision independently');
  }finally{window.FileReader=NativeReader;unsubscribe();}
  return true;
};
`;

function protocol(socket){
  let sequence=0;const pending=new Map();
  socket.addEventListener('message',event=>{const message=JSON.parse(event.data),request=pending.get(message.id);if(!request)return;pending.delete(message.id);clearTimeout(request.timer);if(message.error||message.type==='error')request.reject(new Error(JSON.stringify(message)));else request.resolve(message.result);});
  return (method,params={},sessionId)=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(new Error('Browser protocol timeout: '+method));},15000);pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));});
}

for(const browser of ['chrome','firefox'])test(`R50 D09 ${browser}: native filters remain open and connected across manual/background reads`,{timeout:180000},async t=>{
  const directory=await mkdtemp(path.join(tmpdir(),'helpy-r50-browser-')),profile=path.join(directory,'profile');await mkdir(profile);
  const server=await createServer({root:path.join(root,'apps/admin'),configFile:path.join(root,'apps/admin/vite.config.ts'),server:{host:'127.0.0.1',port:0},plugins:[{name:'r50-local-browser-fixture',configureServer(server){server.middlewares.use((request,response,next)=>{
    if(request.url==='/__r50'){response.setHeader('content-type','text/html');response.end('<!doctype html><link rel="stylesheet" href="/src/style.css"><div id="app"></div><script type="module" src="/__r50.js"></script>');}
    else if(request.url==='/__r50.js'){response.setHeader('content-type','text/javascript');response.end(source);}else next();
  });}}]});
  let child,socket;
  t.after(async()=>{socket?.close();if(child){try{process.kill(-child.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}await Promise.race([child.exitCode===null?once(child,'exit'):Promise.resolve(),new Promise(resolve=>setTimeout(resolve,3000))]);try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}}await server.close();await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  await server.listen();const url=`http://127.0.0.1:${server.httpServer.address().port}/__r50`;
  child=spawn(browser==='chrome'?'/usr/bin/google-chrome':'/usr/bin/firefox',browser==='chrome'?['--headless=new','--disable-gpu','--no-first-run','--password-store=basic','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank']:['--headless','--no-remote','--profile',profile,'--remote-debugging-port','0','about:blank'],{env:{...process.env,MOZ_ENABLE_WAYLAND:'0'},detached:true,stdio:['ignore','ignore','pipe']});
  const address=await new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>reject(new Error('Browser startup timeout: '+output)),20000);child.stderr.on('data',bytes=>{output+=bytes;const match=/(?:DevTools listening on|WebDriver BiDi listening on) (ws:\/\/[^\s]+)/.exec(output);if(match){clearTimeout(timer);resolve(match[1]);}});child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);reject(new Error('Browser exited '+code+': '+output));});});
  socket=new WebSocket(browser==='firefox'?new URL('/session',address):address);await once(socket,'open');const call=protocol(socket);
  let evaluate,resize,click;
  if(browser==='chrome'){
    const target=await call('Target.createTarget',{url}),{sessionId}=await call('Target.attachToTarget',{targetId:target.targetId,flatten:true});
    evaluate=async expression=>{const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
    resize=(width,height)=>call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false},sessionId);
    click=async({x,y})=>{await call('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',clickCount:1},sessionId);await call('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',clickCount:1},sessionId);};
  }else{
    await call('session.new',{capabilities:{alwaysMatch:{}}});const {context}=await call('browsingContext.create',{type:'tab'});await call('browsingContext.navigate',{context,url,wait:'complete'});
    evaluate=async expression=>{const result=await call('script.evaluate',{expression,target:{context},awaitPromise:true,resultOwnership:'none'});if(result.type==='exception')throw new Error(JSON.stringify(result.exceptionDetails));return result.result.type==='string'?JSON.parse(result.result.value):result.result.value;};
    const raw=evaluate;evaluate=expression=>raw(`(async()=>JSON.stringify(await (async()=>(${expression}))()))()`);
    resize=(width,height)=>call('browsingContext.setViewport',{context,viewport:{width,height},devicePixelRatio:1});
    click=({x,y})=>call('input.performActions',{context,actions:[{type:'pointer',id:'mouse',parameters:{pointerType:'mouse'},actions:[{type:'pointerMove',x:Math.round(x),y:Math.round(y),duration:0,origin:'viewport'},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});
  }
  for(let i=0;i<200&&!await evaluate('typeof window.setup==="function"');i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(await evaluate('window.verifyBindings()'),true,`${browser}: current model, guard, independent forms and QR binding`);
  for(const [width,height] of [[1440,1000],[600,900]])for(const language of ['ru','en','th'])for(const page of ['inbox','audit','finance','settings']){
    await resize(width,height);const point=await evaluate(`window.setup(${JSON.stringify(language)},${JSON.stringify(page)})`);await click(point);
    assert.equal(await evaluate('window.control.matches(":open")'),true,`${browser}/${width}/${language}/${page}: native popup did not open`);
    // Audit is an explicitly refreshed historical projection; P01 does not
    // schedule background rereads for it. Its native controls still survive
    // the explicit refresh path.
    for(const background of page==='audit'?[false]:[false,true]){const result=await evaluate(`window.update(${background})`);assert.equal(result.same,true,JSON.stringify({browser,width,language,page,background,result}));assert.equal(result.connected,true);assert.equal(result.value,result.expected);assert.equal(result.open,true,`${browser}/${width}/${language}/${page}/${background}: refresh closed the popup`);assert.equal(result.contentUpdated,!(page==='settings'&&background),`${browser}/${width}/${language}/${page}/${background}: unexpected content read`);if(page==='inbox')assert.equal(result.eventId,result.revision%2?null:'event-'+result.revision);}
    await evaluate('window.control.blur()');console.log(`${browser} ${width} ${language} ${page}: native popup and selection retained through manual and background reads`);
  }
});
