import {CatalogWorkspace,ApiClientFailure} from '../src/application/catalog-workspace.ts';
import {LanguageSettings} from '../src/application/language-settings.ts';
import {mountAdmin} from '../src/presentation/mount-admin.ts';
import {uiText} from '@helpy/contracts';
const check=(condition,label)=>{if(!condition)throw Error(label);};
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const wait=async(predicate,label)=>{for(let i=0;i<200;i++){if(predicate())return;await sleep(20);}throw Error(label);};
export async function accessNavigationScenario(host,language){
  const win=host.ownerDocument.defaultView,token='synthetic-current-login',key='synthetic-independent-proof',actions=[],queries=[];
  const employee=id=>({userId:id,active:true,permissions:['support'],settingsConfigured:false,delegation:null});
  let saved={level:'superadmin',canManage:true,admitted:true,scope:['support'],expiresAt:null,stepUpUntil:0,seats:3,staff:[employee('A'),employee('B')],email:null};
  let session='',delayed=null,dialogRead=null;
  const capabilities={catalog:true,policy:false,support:true,settingsAdmitted:false,repaymentSettings:false,audit:false,finance:false,administration:true,resolution:false};
  const chat={id:'chat',context:'support',mode:'support',counterpartId:'client',userRole:'client',basis:'contact',basisId:'request',canSend:true,canClose:true,canPhoto:true};
  const events=[{id:'opened-event',type:'contact_requested',at:106,resource:{kind:'contact',id:'request'},status:null,deliveries:[],actionRequired:false},{id:'withdrawn-event',type:'contact_requested',at:105,resource:{kind:'contact',id:'withdrawn'},status:null,deliveries:[],actionRequired:false},{id:'denied-contact-event',type:'contact_requested',at:104,resource:{kind:'contact',id:'denied-contact'},status:null,deliveries:[],actionRequired:false},{id:'support-event',type:'chat_message',at:103,resource:{kind:'support',id:'chat'},status:null,deliveries:[],actionRequired:false},{id:'denied-event',type:'chat_message',at:102,resource:{kind:'support',id:'denied'},status:null,deliveries:[],actionRequired:false},{id:'pending-event',type:'contact_requested',at:101,resource:{kind:'contact',id:'pending'},status:null,deliveries:[],actionRequired:true}];
  const resource=(kind,id)=>({type:'administrative_resource',resource:{kind,id,state:kind==='support'?'support':id==='request'?'opened':id==='withdrawn'?'withdrawn':'pending',subjectId:'client',userRole:'client',chatId:kind==='support'?id:id==='request'?'chat':null,amount:null,deadline:null,caseId:null,...(kind==='contact'?{supportRequest:{id,userId:'client',userRole:'client',createdAt:100,reason:'Synthetic contact',originalLanguage:language,status:id==='request'?'opened':id==='withdrawn'?'withdrawn':'pending',photoIds:[],chatId:id==='request'?'chat':null}}:{})}});
  const api={async uploadPhoto(){throw Error('Unexpected photo upload');},open(value){session=value;},isSessionCredential(value){return Boolean(session&&value===session);},async administration(envelope){const a=envelope.action;if(a.action!=='inspect')actions.push(structuredClone(a));if(a.action==='settings_secret')saved.staff.find(v=>v.userId===a.userId).settingsConfigured=true;if(a.action==='email')saved.email={address:a.address,enabled:a.enabled,verified:false};if(a.action==='email_verify')saved.email.verified=true;return structuredClone(saved);},async query(input){queries.push(structuredClone(input));switch(input.type){
    case 'session':return {type:'session',userId:'super',role:'admin',administrativeLevel:'superadmin',capabilities};
    case 'admin_catalog':return {type:'admin_catalog',current:null,drafts:[]};
    case 'platform_inbox':return {type:'platform_inbox',events:events.filter(e=>!input.eventType||e.type===input.eventType),messages:[],employees:['A','B'],nextCursor:null};
    case 'administrative_resource':if(['denied','denied-contact'].includes(input.id))throw new ApiClientFailure('api','Forbidden');if(delayed&&input.id==='chat')return new Promise(resolve=>{delayed.resolve=()=>resolve(resource(input.kind,input.id));});return resource(input.kind,input.id);
    case 'dialogs':if(dialogRead)await dialogRead;return {type:'dialogs',dialogs:[chat]};
    case 'support_requests':return {type:'support_requests',requests:[]};
    case 'chat_history':check(input.chatId==='chat','Wrong history ID');return {type:'chat_history',messages:[{id:'message',chatId:'chat',authorId:'client',original:'Fixture message',originalLanguage:language,photoIds:[],sender:'user',at:100}]};
    case 'notification_settings':return {type:'notification_settings',preference:{role:'admin',soundRequested:false,eventTypes:[],channels:[]},channels:[],eventTypes:[]};
    case 'notification_updates':return {type:'notification_updates',events:[],after:'fixture'};
    default:throw Error(input.type);
  }},async command(){throw Error('Unexpected mutation');}};
  const workspace=new CatalogWorkspace(api,true);const dispose=mountAdmin(host,new LanguageSettings({read:()=>language,write(){}}),workspace);
  const q=selector=>host.querySelector(selector);const click=selector=>{const el=q(selector);check(el&&!el.disabled,`Missing or disabled ${selector}`);el.click();};
  const fill=(selector,value,event='input')=>{const input=q(selector);check(input,`Missing ${selector}`);input.value=value;input.dispatchEvent(new win.Event(event,{bubbles:true}));};
  const field=key=>`[data-admin-field=${key}]`,adminAction=key=>`[data-admin-action=${key}]`,keyAction='[data-employee-group=key] '+adminAction('confirmAccess');
  const inboxEvent=id=>`[data-inbox-event="${id}"]`,type='[data-inbox-field=eventType]';
  const back=()=>{const button=[...host.querySelectorAll('.conversation-heading button')].find(el=>el.textContent===uiText(language,'back'));check(button&&!button.disabled,'Missing contextual Back');button.click();};
  try{
    await workspace.connect(token);click('[data-action=administration]');await wait(()=>q('[data-employee=A]'),'Employee list absent');click('[data-employee=A]');
    check(q(field('individualKey')).autocomplete==='new-password'&&q(field('individualKey')).value===''&&q(keyAction).disabled,'Employee key not isolated');
    fill(field('individualKey'),token);check(q(field('individualKey')).value===''&&q(keyAction).disabled,'Injected login value accepted');
    q(field('individualKey')).value=token;q('[data-employee-group=key] .password-toggle').click();check(q(field('individualKey')).value===''&&q(keyAction).disabled,'Silent injection exposed on reveal');
    fill(field('individualKey'),key);check(!q(keyAction).disabled,'Explicit independent key unavailable');click('[data-employee=B]');check(q(field('individualKey')).value===''&&q(keyAction).disabled,'Key retained for different employee');
    fill(field('individualKey'),key);click(keyAction);await wait(()=>actions.some(a=>a.action==='settings_secret')&&q(field('individualKey'))?.value==='','Key assignment not confirmed');check(actions.find(a=>a.action==='settings_secret').userId==='B','Wrong employee key target');
    click('[data-action=platformInbox]');await wait(()=>q(inboxEvent('support-event'))&&q(field('managementProof')),'Inbox absent');
    check(q(field('managementProof')).autocomplete==='new-password'&&q(field('managementProof')).value===''&&q(adminAction('verifyEmail')).disabled,'Empty email verification enabled');fill(field('managementProof'),token);check(q(field('managementProof')).value===''&&q(adminAction('verifyEmail')).disabled,'Login accepted as email proof');
    fill(field('emailAddress'),'fixture@example.invalid');click('.email-settings '+adminAction('saveChanges'));await wait(()=>saved.email?.address==='fixture@example.invalid'&&q('.email-settings '+adminAction('saveChanges'))?.disabled,'Email save did not settle');
    fill(field('managementProof'),key);check(!q(adminAction('verifyEmail')).disabled,'Independent email proof unavailable');click(adminAction('verifyEmail'));await wait(()=>saved.email.verified&&q(adminAction('verifyEmail'))?.disabled,'Email confirmation unavailable');
    check(!actions.some(a=>a.secret===token||a.proof===token),'Login credential submitted to administrative mutation');
    fill(type,'chat_message','change');await wait(()=>q(inboxEvent('support-event'))&&!q(inboxEvent('pending-event')),'Inbox type filter not applied');
    const record=inboxEvent('support-event');click(record+' summary');await wait(()=>q(record+' [data-inbox-resource=chat]'),'Independent resource details unavailable');check(q(record+' details').open,'Technical disclosure lost');
    const before=queries.filter(v=>v.type==='administrative_resource').length;click(record+' [data-activity-action=openRequest]');await wait(()=>q('[data-message=message]'),'One-step authorized chat missing');check(queries.filter(v=>v.type==='administrative_resource').length>before,'Resource not reauthorized before opening');
    check(host.querySelectorAll('[data-photo-picker]').length===1&&q('.support-composer form [data-photo-picker]'),'One photo picker required in composer');const dialogReads=queries.filter(v=>v.type==='dialogs').length;click('[data-action=refresh]');await wait(()=>queries.filter(v=>v.type==='dialogs').length>dialogReads,'Refresh did not read dialog');await sleep(80);check(host.querySelectorAll('[data-photo-picker]').length===1&&q('.support-composer form [data-photo-picker]'),'Repeated render creates native photo picker outside composer');const photoPicker=q('.support-composer form [data-photo-picker]');check(win.getComputedStyle(photoPicker).opacity==='0'&&win.getComputedStyle(photoPicker).position==='absolute'&&photoPicker.parentElement.getBoundingClientRect().height>0,'Native photo picker is visible or existing photo button is missing');fill('[data-conversation-text]','Preserved draft');back();await wait(()=>q(record)&&q(type)?.value==='chat_message','Back did not restore Inbox filter');check(q(record+' details').open,'Back did not restore disclosure');
    click(record+' [data-activity-action=openRequest]');await wait(()=>q('[data-conversation-text]')?.value==='Preserved draft','Draft lost on contextual return');back();await wait(()=>q(record),'Inbox return failed');
    click(inboxEvent('denied-event')+' [data-activity-action=openRequest]');await wait(()=>q('[data-read-operation=administrative_resource]'),'Denied resource result absent');check(q(type)?.value==='chat_message'&&!q('[data-conversation-history]'),'Denied resource opened');
    fill(type,'','change');await wait(()=>q(inboxEvent('pending-event')),'Pending event absent');click(inboxEvent('pending-event')+' [data-activity-action=reviewRequest]');await wait(()=>q(inboxEvent('pending-event')+' [data-inbox-resource=pending]'),'Pending contact no longer inspectable');check(!q('[data-conversation-history]'),'Pending contact created/opened chat without explicit action');
    const opened=inboxEvent('opened-event');click(opened+' summary');await wait(()=>q(opened+' [data-inbox-resource=request]'),'Opened contact details unavailable');check(!q('[data-conversation-history]'),'Inspecting opened contact navigated');
    const openedReads=queries.filter(v=>v.type==='administrative_resource'&&v.id==='request').length;
    click(opened+' [data-activity-action=openRequest]');await wait(()=>q('[data-message=message]'),'Opened contact requires intermediate action');check(queries.filter(v=>v.type==='administrative_resource'&&v.id==='request').length>openedReads,'Opened contact not reauthorized');back();await wait(()=>q(opened),'Opened contact return failed');
    click(inboxEvent('withdrawn-event')+' [data-activity-action=openRequest]');await wait(()=>q(inboxEvent('withdrawn-event')+' [data-inbox-resource=withdrawn]'),'Withdrawn contact not inspectable');check(!q('[data-conversation-history]')&&!q(inboxEvent('withdrawn-event')+' [data-open-support-request]'),'Withdrawn contact exposed chat action');
    click(inboxEvent('denied-contact-event')+' [data-activity-action=openRequest]');await wait(()=>q('[data-read-operation=administrative_resource]'),'Denied contact missing access result');check(!q('[data-conversation-history]'),'Denied contact opened chat');
    delayed={};click(record+' [data-activity-action=openRequest]');await wait(()=>delayed.resolve,'Delayed resource read missing');click('[data-action=administration]');delayed.resolve();await sleep(80);check(q('[data-action=administration]').getAttribute('aria-current')==='page'&&!q('[data-conversation-history]'),'Stale request hijacked navigation');delayed=null;
    let releaseList;dialogRead=new Promise(resolve=>{releaseList=resolve;});
    const dialogRow='[data-dialog=chat]',readsBefore=queries.filter(value=>value.type==='dialogs').length;
    click('[data-action=dialogs]');
    try{
      await wait(()=>queries.filter(value=>value.type==='dialogs').length>readsBefore&&q(dialogRow),'Delayed list read did not start');
      check(!q(dialogRow).disabled,'Existing dialog must remain navigable during a read');
      // Hold the original list response only; the selected chat must reauthorize independently.
      dialogRead=null;click(dialogRow);
      await wait(()=>q('[data-message=message]')&&!q('.conversation-heading button').disabled,'Dialog did not open before delayed list response');
    }finally{dialogRead=null;releaseList();}
    await sleep(30);check(q('[data-message=message]'),'Delayed list response displaced the selected chat');back();
    await wait(()=>q(dialogRow)?.disabled===false,'Ordinary Back did not return to actionable dialogs');check(!q(type),'Ordinary Back returned to Inbox');return true;
  }finally{dispose();}
}
