import {CatalogWorkspace,ApiClientFailure} from '../src/application/catalog-workspace.ts';
import {LanguageSettings} from '../src/application/language-settings.ts';
import {SystemSettings} from '../src/application/system-settings.ts';
import {AdministrationWorkspace} from '../src/application/administration-workspace.ts';
import {AuditWorkspace} from '../src/application/audit-workspace.ts';
import {ConversationWorkspace} from '../src/application/conversation-workspace.ts';
import {renderConversations} from '../src/presentation/conversation-page.ts';
import {ActivityWorkspace} from '../src/application/activity-workspace.ts';
import {renderActivity} from '../src/presentation/activity-page.ts';
import {renderSystemSettings} from '../src/presentation/system-settings-page.ts';
import {renderAdministration} from '../src/presentation/administration-page.ts';
import {renderAudit} from '../src/presentation/audit-page.ts';
import {renderRepaymentSettings} from '../src/presentation/repayment-settings-page.ts';
import {RepaymentSettings} from '../src/application/repayment-settings.ts';
import {scenarios as financeScenarios} from './f5-ui12-ui13-scenarios.mjs';
import {mountAdmin} from '../src/presentation/mount-admin.ts';
import {uiText} from '@helpy/contracts';
const check=(condition,message)=>{if(!condition)throw Error(message);};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const wait=async(predicate,label)=>{for(let i=0;i<200;i++){if(predicate())return;await sleep(20);}throw Error(label);};
const q=(root,selector)=>root.querySelector(selector);
const stamp=1796947805;
export async function finalLayout(host,language,current,screen){
  const doc=host.ownerDocument;
  doc.documentElement.lang=language;
  const main=doc.createElement('main');host.replaceChildren(main);
  if(screen==='finance'){
    await financeScenarios.find(scenario=>scenario.name.startsWith('UI-12 dropdown geometry')).run(main);
    q(main,'[data-master-search] > summary').click();
    return true;
  }
  const state=new SystemSettings({async query(){return {type:'admin_policy',current,latestVersion:current.version,revisions:[{version:current.version,effectiveAt:current.effectiveAt}]};}});
  const methods=new RepaymentSettings({async query(){return {type:'repayment_methods',methods:[]};}});
  await state.load();await methods.load();
  renderSystemSettings(main,state,language);renderRepaymentSettings(main,methods,language);
  const sections=main.querySelectorAll('[data-policy-group]'),cards=[...main.querySelectorAll('[data-repayment-method]')];
  check(sections.length===6&&main.querySelectorAll('[data-policy-setting]').length===29&&Boolean(q(main,'[data-policy-field=effectiveAt]')),'UI-29 Policy inventory');
  check(cards.length===5&&cards.every(card=>q(card,'button[type=submit]')),'UI-29 payment inventory');
  check(cards.every(card=>card.scrollWidth<=card.clientWidth+1),'UI-29 payment card overflows');
  const paymentSection=q(main,'[data-repayment-settings]'),paymentBounds=paymentSection.getBoundingClientRect(),rows=cards.map(card=>card.getBoundingClientRect());
  check(cards.map(card=>card.dataset.repaymentMethod).join(',')==='bank_transfer,promptpay,cash,wallet,card','UI-29 payment row order');
  for(const [index,card] of cards.entries()){
    const row=rows[index],fields=q(card,'[data-control=fields]'),save=q(card,'button[type=submit]'),saveRect=save.getBoundingClientRect();
    check(row.width>0&&row.height>0&&row.left>=paymentBounds.left-1&&row.right<=paymentBounds.right+1,'UI-29 payment row exceeds section');
    check(index===0||(Math.abs(row.left-rows[0].left)<=1&&Math.abs(row.right-rows[0].right)<=1&&row.top>=rows[index-1].bottom-1),'UI-29 payment methods must be separate aligned rows');
    check(fields&&saveRect.width>0&&saveRect.height>0&&saveRect.right<=row.right+1&&saveRect.bottom<=row.bottom+1,'UI-29 payment save control missing or outside row');
    const instruction=q(card,'textarea');check(instruction&&instruction.scrollHeight<=instruction.clientHeight+2,'UI-29 payment instruction requires nested scrolling');
  }
  check(main.scrollWidth<=main.clientWidth+1,'UI-29 settings overflow');
  if(screen==='payments')q(main,'[data-repayment-settings]').scrollIntoView();
  return true;
}
export async function renderScenario(host,language,current){
  const doc=host.ownerDocument,win=doc.defaultView;
  const admission=new SystemSettings({});admission.status='accessDenied';
  host.replaceChildren();renderSystemSettings(host,admission,language);
  const admissionForm=q(host,'form'),admissionAction=q(admissionForm,'button[type=submit]'),admissionStatus=q(admissionForm,'[role=status]');
  check(admissionAction.compareDocumentPosition(admissionStatus)&win.Node.DOCUMENT_POSITION_FOLLOWING,'UI-24 local admission status must follow action');
  check(admissionStatus.dataset.state==='error'&&admissionStatus.textContent===uiText(language,'accessDenied'),'UI-24 local admission error state');
  check(admissionStatus.getBoundingClientRect().top>=admissionAction.getBoundingClientRect().bottom-1,'UI-24 admission error overlaps action');
  const employee={userId:'employee',active:true,permissions:['catalog'],settingsConfigured:false,delegation:null};
  const admin=new AdministrationWorkspace({});admin.view={level:'superadmin',canManage:true,admitted:true,scope:['catalog','support'],expiresAt:null,stepUpUntil:0,seats:3,staff:[employee],email:null};admin.select('employee');
  const redrawAdmin=()=>{host.replaceChildren();renderAdministration(host,admin,language);};const unsubscribe=admin.subscribe(redrawAdmin);redrawAdmin();
  const group=()=>q(host,'[data-employee-group=permissions]');q(group(),'[data-admin-permission=support]').click();check(group().textContent.includes(uiText(language,'unsaved')),'M02 changed rights not dirty');q(group(),'[data-admin-permission=support]').click();check(!q(group(),'.admin-action-status').textContent&&q(group(),'[data-admin-action=saveChanges]').disabled,'M02 reverted rights remain dirty');unsubscribe();
  let release,mode='delay',pendingIds=[],releaseRead;let delayRead=false;
  const view={type:'admin_policy',current:structuredClone(current),latestVersion:current.version,revisions:[{version:current.version,effectiveAt:current.effectiveAt}]};
  const state=new SystemSettings({async query(){const snapshot=structuredClone(view);if(delayRead)await new Promise(resolve=>{releaseRead=resolve;});return snapshot;},async command(envelope){pendingIds.push(envelope.operationId);if(mode==='delay')await new Promise(resolve=>{release=resolve;});if(mode==='reject')throw new ApiClientFailure('api','Conflict');const next=envelope.command.policy;if(!view.revisions.some(r=>r.version===next.version)){view.current=structuredClone(next);view.latestVersion=next.version;view.revisions.push({version:next.version,effectiveAt:next.effectiveAt});}if(mode==='lost')throw new ApiClientFailure('timeout',undefined,true);return {kind:'policy',id:null};}});
  const redrawPolicy=()=>{host.replaceChildren();renderSystemSettings(host,state,language);};const stop=state.subscribe(redrawPolicy);await state.load();check(q(host,'[data-publish-policy]').disabled,'M05 clean policy is publishable');const initial=q(host,'[data-policy-field=historyLimit]'),original=initial.value;initial.value=String(Number(original)+1);initial.dispatchEvent(new win.Event('input',{bubbles:true}));check(!q(host,'[data-publish-policy]').disabled,'M05 edited policy cannot publish');initial.value=original;initial.dispatchEvent(new win.Event('input',{bubbles:true}));check(q(host,'[data-publish-policy]').disabled,'M05 restored policy remains publishable');state.edit('historyLimit',50);const work=state.publish();
  const status=()=>q(host,'.system-settings-form > .admin-status-area .operation-status');check(status().textContent===uiText(language,'loading')&&!q(host,'[data-control=retry]'),'M05 active request appears uncertain');release();await work;check(status().textContent===uiText(language,'saved'),'M05 no confirmation');
  mode='reject';state.edit('historyLimit',51);await state.publish();check(status().textContent===uiText(language,'conflict')&&!q(host,'[data-control=retry]'),'M05 definite rejection incorrectly retryable');
  mode='lost';await state.publish();check(status().textContent===uiText(language,'mutationUncertain')&&!q(host,'[data-control=retry]').disabled,'M05 missing actual uncertainty');mode='ok';await state.retry();check(pendingIds.at(-1)===pendingIds.at(-2)&&status().textContent===uiText(language,'saved'),'M05 replay changed ID');delayRead=true;const poll=state.load(true);redrawPolicy();check(q(host,'[data-publish-policy]').disabled&&status().textContent!==uiText(language,'loading'),'M05 clean policy state during poll');const field=q(host,'[data-policy-field=historyLimit]'),value=field.value;field.value=String(Number(value)+1);field.dispatchEvent(new win.Event('input',{bubbles:true}));check(!q(host,'[data-publish-policy]').disabled&&status().textContent===uiText(language,'unsaved'),'M05 background poll blocks edited policy');releaseRead();await poll;check(!q(host,'[data-publish-policy]').disabled&&status().textContent===uiText(language,'unsaved'),'M05 poll loses dirty state');const reverted=q(host,'[data-policy-field=historyLimit]');reverted.value=value;reverted.dispatchEvent(new win.Event('input',{bubbles:true}));check(q(host,'[data-publish-policy]').disabled&&!status().textContent,'M05 restored draft status');delayRead=false;
  const policyDate=q(host,'[data-policy-field=effectiveAt]'),publish=q(host,'[data-publish-policy]'),toolbar=q(host,'.settings-toolbar'),version=toolbar.querySelector('strong');
  check(policyDate.getAttribute('aria-label')===uiText(language,'effectiveFrom')&&!policyDate.parentElement.textContent.trim(),'Policy date visible redundant caption or inaccessible name');
  check(policyDate.step==='1'&&policyDate.required,'Policy date precision or requirement changed');
  const dateRect=policyDate.getBoundingClientRect(),publishRect=publish.getBoundingClientRect(),versionRect=version.getBoundingClientRect(),center=r=>(r.top+r.bottom)/2;
  if(toolbar.clientWidth>=dateRect.width+publishRect.width+versionRect.width+24)check(Math.abs(center(dateRect)-center(publishRect))<=1&&Math.abs(center(dateRect)-center(versionRect))<=1,'Policy toolbar controls not aligned');
  const dateReference=dateRect.width;stop();
  const audit=new AuditWorkspace({});audit.filter.from='2026-12-10T04:00:59';audit.filter.to='2026-12-11T04:30:59';audit.mode='diagnostics';
  audit.diagnostics={readiness:{diagnosticSink:'ready',paymentAdapter:'configured',notificationChannels:2},capacity:256,dropped:0,nextCursor:null,entries:Array.from({length:25},(_,i)=>({sequence:i+1,entry:{at:stamp+Math.floor(i/3),category:'database',operation:'read',outcome:i===24?'failed':'success',correlationId:'a'.repeat(31)+(i%10),durationMs:75}}))};
  host.replaceChildren();renderAudit(host,audit,language);const date=q(host,'[data-audit-field=from]');check(Math.abs(date.getBoundingClientRect().width-Math.min(dateReference,date.parentElement.parentElement.clientWidth))<=1,'M13 date differs from accepted policy field');check(date.step==='1'&&date.value==='2026-12-10T04:00:59','M06 date precision lost');
  const row=q(host,'[data-diagnostic-record]'),head=q(row,'summary');check(head.children.length===4&&head.querySelector('time').textContent.endsWith(':05'),'M07 diagnostic heading lacks fields/time');check(new Set([...host.querySelectorAll('[data-diagnostic-record] .record-timestamp small')].map(e=>e.textContent)).size===25,'M07 repeated events indistinguishable');check(win.getComputedStyle(head,'::before').content.includes('▸'),'M07 closed indicator missing');head.click();check(row.open&&win.getComputedStyle(head,'::before').content.includes('▾'),'M07 open indicator missing');check(q(host,'.readiness-panel').children.length===4,'M07 readiness missing');
  const clipboard=Object.getOwnPropertyDescriptor(win.navigator,'clipboard');let copied='',failed=false;Object.defineProperty(win.navigator,'clipboard',{configurable:true,value:{async writeText(value){if(failed)throw Error('denied');copied=value;}}});try{q(row,'[data-copy-identifier]').click();await wait(()=>q(row,'.copy-feedback').dataset.state==='success','M07 copy success color');check(copied===row.querySelector('[data-copy-identifier]').dataset.copyIdentifier,'M07 incorrect copy');failed=true;q(row,'[data-copy-identifier]').click();await wait(()=>q(row,'.copy-feedback').dataset.state==='error','M07 copy failure color');}finally{if(clipboard)Object.defineProperty(win.navigator,'clipboard',clipboard);else delete win.navigator.clipboard;}
  audit.mode='audit';audit.audit={operations:[],summary:{negotiationTotalSeconds:0,negotiationSamples:0,cancellationTotalSeconds:0,cancellationSamples:0},rows:[{sequence:1,id:'event',operationId:'op',subjectId:'subject',at:stamp,type:'repayment',status:'recorded',role:'master',actorId:'m',changes:[],details:[]}],nextCursor:null};host.replaceChildren();renderAudit(host,audit,language);const summary=q(host,'[data-audit-record] > summary');check(summary.children.length===3&&win.getComputedStyle(summary,'::before').content.includes('▸'),'M07 audit heading missing indicator');summary.focus();check(doc.activeElement===summary,'M07 summary not keyboard accessible');
  const activity=new ActivityWorkspace({});activity.inboxFilter.audience='staff';activity.inboxFilter.from=stamp;activity.inboxFilter.to=stamp+60;
  const options={supervisor:true,finance:true,support:true,resolution:true,goFinance(){}};
  for(const page of ['inbox','finance']){
    const renderStatus=key=>{activity.status=key;host.replaceChildren();const nav=doc.createElement('nav');nav.className='workspace-header';for(let i=0;i<8;i++){const b=doc.createElement('button');b.textContent=uiText(language,'systemSettings');nav.append(b);}host.append(nav);renderActivity(host,activity,language,page,true,undefined,options);const status=q(host,'.admin-action-status'),area=status.parentElement,following=area.nextElementSibling;check(following,'M12 missing working region');const rect=status.getBoundingClientRect(),navRect=nav.getBoundingClientRect(),style=win.getComputedStyle(status);check(rect.top>=navRect.bottom-1&&style.backgroundColor==='rgba(0, 0, 0, 0)'&&parseFloat(style.borderLeftWidth)===0,'M12 status overlaps or has decoration');return {top:following.getBoundingClientRect().top,status,style,afterNav:area.previousElementSibling===nav};};
    const neutral=renderStatus(null),saved=renderStatus('saved'),failed=renderStatus('accessDenied');check(Math.abs(neutral.top-saved.top)<1&&Math.abs(saved.top-failed.top)<1,'M12 status changes content position');check(saved.status.dataset.state==='success'&&failed.status.dataset.state==='error','M12 status colors incorrect');
    if(page==='inbox'){const period=q(host,'.inbox-period'),dates=[...period.querySelectorAll('input[type=datetime-local]')];check(dates.length===2,'M13 paired dates missing');if(period.clientWidth>=2*dateReference+10)check(Math.abs(dates[0].getBoundingClientRect().top-dates[1].getBoundingClientRect().top)<=1,'M13 date pair split despite available width');check(neutral.status.textContent===uiText(language,'loading')&&neutral.afterNav,'M12 loading not in shared status slot');check(![...host.querySelectorAll('.inbox-columns p')].some(p=>p.textContent===uiText(language,'loading')),'M12 duplicate local loading');}if(page==='inbox')for(const input of host.querySelectorAll('.inbox-filters input[type=datetime-local]')){check(Math.abs(input.getBoundingClientRect().width-Math.min(dateReference,input.closest('form').clientWidth))<=1,'M13 Inbox date differs from accepted policy field');check(input.step==='1'&&input.value.length>=19,'M13 Inbox date loses seconds');}
  }
  // Use the real activity loader rather than assigning a synthetic status.
  let releaseActivity,activityReads=0;const actual=new ActivityWorkspace({async query(input){if(input.type==='session')return {type:'session',role:'admin',capabilities:{finance:true}};if(input.type==='platform_inbox'){activityReads++;if(activityReads===2)await new Promise(resolve=>{releaseActivity=resolve;});return {type:'platform_inbox',events:[],messages:[],employees:[],nextCursor:null};}throw Error(input.type);}});
  actual.inboxFilter.audience='staff';await actual.load('inbox');
  const draw=()=>{host.replaceChildren();const nav=doc.createElement('nav');nav.className='workspace-header';nav.append(doc.createElement('button'));host.append(nav);renderActivity(host,actual,language,'inbox',true,undefined,options);};
  const unsubscribeActivity=actual.subscribe(draw);try{draw();const poll=actual.load('inbox',false,true);await Promise.resolve();check(!q(host,'.admin-action-status').textContent,'M12 background poll shows loading');const explicit=actual.load('inbox');const loading=q(host,'.admin-action-status');check(loading.textContent===uiText(language,'loading')&&loading.parentElement.previousElementSibling===q(host,'.workspace-header'),'M12 explicit refresh during poll misses common status');check(![...host.querySelectorAll('.inbox-columns p')].some(p=>p.textContent===uiText(language,'loading')),'M12 duplicate loading');releaseActivity();await Promise.all([poll,explicit]);check(!q(host,'.admin-action-status').textContent&&activityReads===2,'M12 refresh leaves loading or duplicates compatible read');}finally{unsubscribeActivity();}
  host.replaceChildren();
  // Navigation must not inherit the mutation lock during a delayed read.
  const dialog={id:'support',context:'support',mode:'support',jobId:null,basis:'contact',basisId:'request',userRole:'client',counterpartId:'client',counterpartName:'Client',canSend:true,canPhoto:false,canTerminate:false,canClose:true,deadline:null,reminderAt:null,languageNotice:null,lastMessageAt:null};
  let holdDialogs=false,releaseDialogs,holdHistory=false,releaseHistory;
  const chat=new ConversationWorkspace({async query(input){
    if(input.type==='dialogs'){
      if(holdDialogs){holdDialogs=false;await new Promise(resolve=>{releaseDialogs=resolve;});return {type:'dialogs',dialogs:[]};}
      return {type:'dialogs',dialogs:[dialog]};
    }
    if(input.type==='support_requests')return {type:'support_requests',requests:[]};
    if(input.type==='chat_history'){
      if(holdHistory){holdHistory=false;await new Promise(resolve=>{releaseHistory=resolve;});}
      return {type:'chat_history',messages:[]};
    }
    throw Error(input.type);
  }});
  const drawChat=()=>{host.replaceChildren();renderConversations(host,chat,language);};
  const stopChat=chat.subscribe(drawChat);
  try{
    await chat.load();holdDialogs=true;const listRead=chat.load();
    try{
      await wait(()=>releaseDialogs,'M16 delayed dialog list not started');
      check(!q(host,'[data-dialog=support]').disabled,'M16 read blocks an existing chat');
      q(host,'[data-dialog=support]').click();await wait(()=>chat.selected?.id==='support'&&!chat.loading,'M16 chat did not open during list read');
    }finally{releaseDialogs?.();await listRead;}
    check(chat.selected?.id==='support'&&q(host,'[data-conversation-text]'),'M16 stale list replaced selected chat');
    holdHistory=true;const historyRead=chat.load();
    try{
      await wait(()=>releaseHistory,'M16 delayed history not started');
      check(q(host,'[data-close-support]').disabled,'M16 history read removed mutation guard');
    }finally{releaseHistory?.();await historyRead;}
    check(chat.selected?.id==='support'&&!q(host,'[data-close-support]').disabled,'M16 mutation guard did not clear after history response');
  }finally{stopChat();}
  host.replaceChildren();
  const queries=[];
  const personalApi={open(){},async query(input){queries.push(input.type);switch(input.type){
    case 'session':return {type:'session',userId:'support-fixture',role:'admin',administrativeLevel:'administrator',capabilities:{catalog:false,policy:false,support:true,finance:false,audit:false,administration:false,settingsAdmitted:false,repaymentSettings:false,resolution:false},work:{support:0,finance:0,inbox:0}};
    case 'dialogs':return {type:'dialogs',dialogs:[]};
    case 'support_requests':return {type:'support_requests',requests:[]};
    case 'notification_settings':return {type:'notification_settings',preference:{role:'admin',soundRequested:true,eventTypes:[],channels:[]},channels:[],eventTypes:[]};
    case 'notification_updates':return {type:'notification_updates',events:[],after:'fixture'};
    default:throw Error(input.type);
  }}};
  const personalWorkspace=new CatalogWorkspace(personalApi,true),disposePersonal=mountAdmin(host,new LanguageSettings({read:()=>language,write(){}}),personalWorkspace);
  try{
    await personalWorkspace.connect('fixture');
    check(!q(host,'[data-action=createDraft]')&&!q(host,'[data-action=catalogTitle]'),'CHAT/API support-only cannot use catalog');
    q(host,'[data-action=systemSettings]').click();
    await wait(()=>q(host,'[data-notification-field="soundRequested:sound"]'),'D03 personal notification settings unavailable');
    check(!q(host,'[data-publish-policy]')&&!q(host,'[data-individual-key]')&&!q(host,'[data-policy-field]')&&!q(host,'[data-repayment-settings]'),'CHAT/API support-only exposed protected policy');
    check(!queries.includes('admin_policy')&&!queries.includes('repayment_methods'),'CHAT/API support-only requested protected policy');
    q(host,'[data-action=dialogs]').click();
    check(q(host,'[data-action=dialogs]').getAttribute('aria-current')==='page','CHAT/API return to support failed');
  }finally{disposePersonal();}
  host.replaceChildren();return true;
}
export async function navigationScenario(host,language,current,role){
  const win=host.ownerDocument.defaultView,doc=host.ownerDocument,callbacks=[];const nativeInterval=win.setInterval;
  win.setInterval=(callback,interval,...args)=>interval===5000?(callbacks.push(()=>callback(...args)),-callbacks.length):nativeInterval(callback,interval,...args);
  let unread=11,reads=0,sessionReads=0,methods=[{method:'cash',revision:'cash-1',instruction:'Initial fixture'}];
  let releasePolicy,delayPolicy=true,policyReads=0;
  const drafts=Array.from({length:40},(_,i)=>({id:'catalog',version:i+1,sequence:1,status:'draft',texts:[],categories:[],entities:[],scenarios:[],blocks:[],bindings:[]}));
  const view={type:'admin_policy',current:structuredClone(current),latestVersion:current.version,revisions:[{version:current.version,effectiveAt:current.effectiveAt}]};
  const api={open(){},async acknowledgeRead(){throw Error('unexpected write');},async query(input){switch(input.type){
    case 'session':sessionReads++;return {type:'session',userId:'fixture',role:'admin',administrativeLevel:role,capabilities:{catalog:true,policy:true,support:true,finance:true,audit:true,administration:role==='superadmin',settingsAdmitted:true,repaymentSettings:true,resolution:false},work:{support:2,finance:0,inbox:0}};
    case 'admin_catalog':return {type:'admin_catalog',current:null,drafts:structuredClone(drafts)};
    case 'admin_policy':policyReads++;if(delayPolicy)await new Promise(resolve=>{releasePolicy=resolve;});return structuredClone(view);
    case 'repayment_methods':reads++;return {type:'repayment_methods',methods:structuredClone(methods)};
    case 'read_state':return {type:'read_state',unreadCount:unread,dialogs:unread?[{chatId:'other',unreadCount:unread,firstUnreadMessageId:'m1'}]:[],chatMessages:[],events:[],inboxMessages:[]};
    case 'notification_settings':return {type:'notification_settings',preference:{role:'admin',soundRequested:false,eventTypes:[],channels:[]},channels:[],eventTypes:[]};
    case 'notification_updates':return {type:'notification_updates',events:[],after:'fixture'};
    case 'dialogs':return {type:'dialogs',dialogs:[]};case 'support_requests':return {type:'support_requests',requests:[]};
    case 'admin_audit':return {type:'admin_audit',operations:[],rows:Array.from({length:35},(_,i)=>({sequence:i+1,id:'event'+i,operationId:'op'+i,subjectId:'subject',at:stamp+i,type:'repayment',status:'recorded',role:'master',actorId:'m',changes:[],details:[]})),summary:{negotiationTotalSeconds:0,negotiationSamples:0,cancellationTotalSeconds:0,cancellationSamples:0},nextCursor:null};
    default:throw Error(input.type);
  }},async administration(){return {level:role,canManage:true,admitted:true,scope:[],expiresAt:null,stepUpUntil:0,seats:3,staff:[],email:null};}};
  const workspace=new CatalogWorkspace(api,true);let dispose;
  try{dispose=mountAdmin(host,new LanguageSettings({read:()=>language,write(){}}),workspace);}finally{win.setInterval=nativeInterval;}
  try{
    await workspace.connect('fixture');await wait(()=>q(host,'[data-unread-dialogs]')?.textContent==='11','M03 badge missing');
    const geometry=()=>[...host.querySelectorAll('.workspace-header [data-action]')].map(b=>{const r=b.getBoundingClientRect(),h=b.closest('.workspace-header').getBoundingClientRect();return [b.dataset.action,Math.round((r.left-h.left)*10),Math.round((r.top-h.top)*10),Math.round(r.width*10),Math.round(r.height*10)];});
    const click=key=>q(host,`[data-action=${key}]`).click();
    // Catalog versions must never enlarge the global navigation; use the existing bounded list.
    const versions=q(host,'[data-catalog-drafts]');check(versions&&!versions.open,'M15 no collapsed catalog version list');
    check(!q(host,'.workspace-header [data-draft-select]')&&versions.querySelectorAll('[data-draft-select]').length===40,'M15 version controls escaped catalog');
    const catalogGeometry=JSON.stringify(geometry());versions.open=true;const versionList=q(versions,'.object-list.long-list');
    check(versionList.clientHeight<=240&&versionList.scrollHeight>versionList.clientHeight,'M15 version list is not bounded');check(JSON.stringify(geometry())===catalogGeometry,'M15 draft list shifts navigation');
    const lastVersion=versionList.querySelectorAll('[data-draft-select]')[39];lastVersion.click();check(q(host,'[data-editor-heading]')?.textContent.includes('40'),'M15 existing draft cannot be opened');check(q(host,'[data-draft-select][aria-pressed=true]')?.textContent.includes('40'),'M15 selected version not indicated');
    click('cancel');check(!q(host,'[data-editor-heading]'),'M15 cannot return to draft list');q(host,'[data-catalog-drafts]').open=false;
    // First visit from an already scrolled page, with payment methods returned before the policy.
    click('auditDiagnostics');await wait(()=>host.querySelectorAll('[data-audit-record]').length===35,'M14 cold navigation fixture missing audit');win.scrollTo(0,300);check(win.scrollY>0,'M14 cold fixture cannot scroll');
    click('systemSettings');check(win.scrollY===0,'M14 first render inherited scroll');check(q(host,'[data-action=refresh]').disabled,'M16 initial read can be repeated');const firstRead=policyReads;click('systemSettings');check(policyReads===firstRead,'M16 repeated navigation duplicated read');await wait(()=>reads>0&&typeof releasePolicy==='function','M14 delayed policy fixture not started');
    for(let i=0;i<5;i++){await new Promise(resolve=>win.requestAnimationFrame(resolve));check(win.scrollY===0&&!q(host,'[data-repayment-settings]')&&!q(host,'[data-policy-group]'),'M14 payment section leaked before primary policy');}
    delayPolicy=false;releasePolicy();await wait(()=>q(host,'[data-policy-group=policyPublication]')&&q(host,'[data-repayment-settings] [data-repayment-method=cash]'),'M04 settings incomplete');await sleep(50);check(win.scrollY===0,'M14 policy arrival shifted initial page');
    check(q(host,'.system-settings-form').firstElementChild.classList.contains('admin-status-area'),'M12 policy status not before publication controls');
    const policyNotice=q(host,'.system-settings-form > .admin-status-area .admin-action-status'),policyToolbar=q(host,'.settings-toolbar'),exitControl=q(host,'[data-action=logout]')??q(host,'.workspace-header button');check(policyNotice.getBoundingClientRect().bottom<=policyToolbar.getBoundingClientRect().top+1&&Math.abs(policyNotice.getBoundingClientRect().left-exitControl.getBoundingClientRect().left)<=1,'M12 policy status not directly below left navigation before toolbar');
    // Real explicit refresh is single-flight, with visible disabled state until completion.
    delayPolicy=true;const beforeRefresh=policyReads;click('refresh');await wait(()=>policyReads===beforeRefresh+1&&q(host,'[data-action=refresh]').disabled,'M16 refresh not visibly in flight');click('refresh');await sleep(30);check(policyReads===beforeRefresh+1,'M16 repeated refresh duplicated request');check(q(host,'[data-action=refresh]').getAttribute('aria-busy')==='true','M16 refresh missing busy semantics');
    delayPolicy=false;releasePolicy();await wait(()=>!q(host,'[data-action=refresh]').disabled,'M16 refresh remained disabled');
    // Local policy redraw must not move the primary form below other settings.
    const form=q(host,'.system-settings-form');q(form,'[data-add-policy-period]').click();check(q(host,'.system-settings-form').compareDocumentPosition(q(host,'[data-repayment-settings]'))&win.Node.DOCUMENT_POSITION_FOLLOWING,'M14 local redraw moved primary policy');
    const lastPeriod=[...q(host,'[data-policy-setting=repeatDurations]').querySelectorAll('button')].filter(b=>b.textContent==='×').at(-1);lastPeriod.click();
    const base=JSON.stringify(geometry());for(const key of ['dialogs','auditDiagnostics','finance','platformInbox',...(role==='superadmin'?['administration']:[]),'catalogTitle','systemSettings']){click(key);await sleep(60);check(JSON.stringify(geometry())===base,`M03 active page changed geometry ${key}`);const feedback=q(host,'.admin-action-status'),nav=q(host,'.workspace-header');check(feedback&&feedback.getBoundingClientRect().top>=nav.getBoundingClientRect().bottom-1&&Math.abs(feedback.getBoundingClientRect().left-nav.getBoundingClientRect().left)<=1,`M12 ${key} status outside common left zone`);check(!q(nav,'[role=status]'),`M12 ${key} status inside navigation`);}
    await wait(()=>q(host,'[data-policy-group=policyPublication]')&&q(host,'[data-repayment-settings] [data-repayment-method=cash]'),'M04 settings incomplete after navigation');await sleep(50);
    const anchor=()=>q(host,'[data-policy-group=policyPublication]'),header=()=>q(host,'.workspace-header');const input=()=>q(host,'[data-policy-field=initialDuration]');const tick=async()=>{const before=[reads,policyReads,sessionReads];for(const run of callbacks)await run();await sleep(80);check(sessionReads>before[2],'M04 access maintenance absent');check(reads===before[0]&&policyReads===before[1],'P01 unchanged settings reread in maintenance');};
    win.scrollTo(0,180);const top=win.scrollY,offset=anchor().getBoundingClientRect().top,originalHeader=header();check(top>0,'M04 scroll fixture too short');
    for(let i=0;i<3;i++){await tick();check(header()===originalHeader,'M04 unchanged read rebuilt header');check(Math.abs(win.scrollY-top)<=1&&Math.abs(anchor().getBoundingClientRect().top-offset)<=1,'M04 unchanged read drift');}
    input().value='48';input().dispatchEvent(new win.Event('input',{bubbles:true}));input().focus({preventScroll:true});const editedOffset=anchor().getBoundingClientRect().top;
    for(let i=0;i<3;i++){methods=[{...methods[0],revision:`cash-${i+2}`,instruction:`Changed ${i}`}];await tick();const before=[reads,policyReads];click('refresh');await wait(()=>reads>before[0]&&policyReads>before[1]&&!q(host,'[data-action=refresh]').disabled,'P01 explicit settings read absent');check(q(host,'[data-repayment-method=cash] textarea').value===methods[0].instruction,'P01 explicit refresh did not show current method');check(Math.abs(anchor().getBoundingClientRect().top-editedOffset)<=1,'M04 changed data drift');check(input().value==='48'&&doc.activeElement===input(),'M04 draft/focus lost');}
    for(const count of [0,11,1000]){unread=count;const before=anchor().getBoundingClientRect().top;await tick();check(Math.abs(anchor().getBoundingClientRect().top-before)<=1,'M04 count geometry drift');check((q(host,'[data-unread-dialogs]')?.textContent??'0')===String(count),'M04 unread count stale');}
    win.scrollTo(0,0);unread=11;await tick();check(win.scrollY===0,'M04 top drift');click('auditDiagnostics');await wait(()=>host.querySelectorAll('[data-audit-record]').length===35,'Navigation fixture missing audit rows');win.scrollTo(0,300);check(win.scrollY>0,'Navigation fixture cannot scroll');click('systemSettings');check(win.scrollY===0,'New page initially retains previous scroll');await sleep(80);check(win.scrollY===0,'New page jumps after refresh');return true;
  }finally{dispose?.();}
}
