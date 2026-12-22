import {uiText} from '@helpy/contracts';
import {AdministrationWorkspace} from '../src/application/administration-workspace.ts';
import {ApiClientFailure,CatalogWorkspace} from '../src/application/catalog-workspace.ts';
import {LanguageSettings} from '../src/application/language-settings.ts';
import {mountAdmin} from '../src/presentation/mount-admin.ts';
import {renderAdministration} from '../src/presentation/administration-page.ts';
import {renderSystemSettings} from '../src/presentation/system-settings-page.ts';
import {SystemSettings} from '../src/application/system-settings.ts';

const check=(condition,message)=>{if(!condition)throw new Error(message);};
const equal=(actual,expected,message)=>check(actual===expected,`${message}: ${String(actual)} !== ${String(expected)}`);
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const groupSelector=id=>id==='seats'?'[data-seat-editor]':`[data-employee-group="${id}"]`;
const viewFixture=()=>({level:'superadmin',canManage:true,admitted:true,scope:['catalog','support','finance','policy','audit','resolution'],expiresAt:null,stepUpUntil:0,seats:3,staff:[
  {userId:'employee-a',displayName:'Employee A',active:true,permissions:['catalog'],settingsConfigured:false,delegation:{permissions:['support'],expiresAt:null,expiredAt:null}},
  {userId:'employee-b',displayName:'Employee B',active:true,permissions:['finance'],settingsConfigured:true,delegation:null}],email:null});
function fixture(){
  const server=viewFixture(),calls=[];let failure=null,readFailure=null,paused=null;
  const api={open(){},async query(input){if(input.type==='session')return {type:'session',role:'admin',userId:'fixture-owner',administrativeLevel:'superadmin',capabilities:{catalog:false,support:false,finance:false,policy:false,audit:false,resolution:false,settingsAdmitted:false,administration:true}};throw new Error(input.type);},async administration(envelope){
    const action=envelope.action;calls.push(structuredClone(envelope));
    if(action.action==='inspect'){if(readFailure)throw readFailure;if(paused){const wait=paused;paused=null;return wait;}return structuredClone(server);}
    if(failure){const error=failure;failure=null;throw error;}
    const employee=server.staff.find(item=>item.userId===action.userId);
    switch(action.action){
      case 'seats':server.seats=action.seats;break;
      case 'assign':if(employee){employee.permissions=[...action.permissions];employee.active=true;}else server.staff.push({userId:action.userId,active:true,permissions:[...action.permissions],delegation:null,settingsConfigured:false});break;
      case 'revoke':employee.active=false;break;
      case 'delegate':employee.delegation=action.permissions.length?{permissions:[...action.permissions],expiresAt:action.expiresAt,expiredAt:null}:null;break;
      case 'settings_secret':employee.settingsConfigured=true;break;
      case 'settings_revoke':employee.settingsConfigured=false;break;
      default:throw new Error(action.action);
    }
    return structuredClone(server);
  }};
  return {api,server,calls,fail:error=>{failure=error;},failRead:error=>{readFailure=error;},pauseRead:promise=>{paused=promise;}};
}
function geometry(root){
  const selectors=['.employee-toolbar strong','[data-admin-action=addEmployee]','.employee-list','.employee-form > h3','[data-seat-editor] > summary','[data-employee-group] > legend','[data-employee-group] input','[data-employee-group] label','[data-employee-group] [data-admin-action]:not([data-admin-action=retry])'];
  return selectors.flatMap(selector=>[...root.querySelectorAll(selector)].map((element,index)=>{const rect=element.getBoundingClientRect();return {selector:`${selector}:${index}`,x:rect.x,y:rect.y};}));
}
function sameGeometry(before,after,context){equal(after.length,before.length,`${context}: controls`);for(let i=0;i<before.length;i++){equal(after[i].selector,before[i].selector,`${context}: selector`);check(Math.abs(after[i].x-before[i].x)<0.6&&Math.abs(after[i].y-before[i].y)<0.6,`${context}: ${before[i].selector} moved ${JSON.stringify(before[i])} -> ${JSON.stringify(after[i])}`);}}
function input(root,selector,value){const control=root.querySelector(selector);check(control,selector);control.value=value;control.dispatchEvent(new root.ownerDocument.defaultView.Event('input',{bubbles:true}));}
function status(root,id){return root.querySelector(`${groupSelector(id)} .admin-action-status`);}
export const scenarios=['ru','en','th'].map(language=>({name:`UI-24 independent actions and geometry (${language})`,async run(root,measure=false){
  const {api,server,calls,fail,failRead,pauseRead}=fixture(),state=new AdministrationWorkspace(api),document=root.ownerDocument;document.documentElement.lang=language;
  let seatOpen=false;
  function draw(){const old=root.querySelector('[data-seat-editor]');if(old)seatOpen=old.open;root.replaceChildren();renderAdministration(root,state,language);const next=root.querySelector('[data-seat-editor]');if(next)next.open=seatOpen;}
  const unsubscribe=state.subscribe(draw);
  const text=(id,key,color)=>{const value=status(root,id);check(value,`${id} status absent`);equal(value.textContent,key?uiText(language,key):'',`${id} text`);equal(value.dataset.state,color,`${id} color`);check(value.closest('.employee-feedback').previousElementSibling.className==='employee-actions',`${id} status after controls`);if(measure){const css=document.defaultView.getComputedStyle(value);equal(css.borderLeftWidth,'0px',`${id} border`);equal(css.backgroundColor,'rgba(0, 0, 0, 0)',`${id} background`);equal(css.color,color==='success'?'rgb(23, 97, 62)':color==='error'?'rgb(138, 54, 34)':'rgb(32, 62, 55)',`${id} actual color`);}};
  const click=selector=>{const control=root.querySelector(selector);check(control&&!control.disabled,`Unavailable ${selector}`);control.click();};
  try{
    await state.load();state.select('employee-a');draw();if(measure)await document.fonts.ready;
    for(const id of ['permissions','delegation','key','seats'])text(id,null,'neutral');
    const before=geometry(root);root.querySelector('[data-seat-editor]').open=true;
    if(measure){sameGeometry(before,geometry(root),'open seats');const seat=root.querySelector('[data-seat-editor]').getBoundingClientRect(),work=root.querySelector('.employee-work').getBoundingClientRect();check(seat.left>=work.right||seat.top>=work.bottom,'seat editor overlaps employee work');}
    root.querySelector('[data-seat-editor]').open=false;if(measure)sameGeometry(before,geometry(root),'close seats');root.querySelector('[data-seat-editor]').open=true;
    input(root,'[data-admin-field=staffSeats]','4');text('seats','unsaved','neutral');
    input(root,'[data-admin-field=individualKey]','synthetic-key-draft');text('key','unsaved','neutral');
    click('[data-admin-permission=support]');text('permissions','unsaved','neutral');
    click('[data-admin-delegation=finance]');text('delegation','unsaved','neutral');
    if(measure)sameGeometry(before,geometry(root),'all drafts');
    await state.perform({action:'delegate',userId:'employee-a',permissions:[...state.delegatedPermissions],expiresAt:null});text('delegation','saved','success');
    equal(state.secret,'synthetic-key-draft','key draft survived delegation');equal(state.seats,'4','seat draft survived delegation');check(state.permissions.has('support'),'permission draft survived');
    if(measure)sameGeometry(before,geometry(root),'delegation success');
    fail(new ApiClientFailure('api','Forbidden'));await state.perform({action:'assign',userId:'employee-a',permissions:[...state.permissions]});text('permissions','accessDenied','error');text('delegation','saved','success');check(state.dirtyGroups.has('permissions'),'rejected draft');
    if(measure)sameGeometry(before,geometry(root),'definite rejection');
    failRead(new ApiClientFailure('network'));await state.load(true);equal(state.readStatus,'loadFailed','read error');text('permissions','accessDenied','error');if(measure)sameGeometry(before,geometry(root),'read error');
    failRead(null);await state.load(true);equal(state.readStatus,null,'read recovery');text('permissions','accessDenied','error');
    fail(new ApiClientFailure('network',undefined,true));await state.perform({action:'seats',seats:4});text('seats','mutationUncertain','error');const pending=state.pending.operationId;
    await state.load(true);text('seats','mutationUncertain','error');click('[data-seat-editor] [data-admin-action=retry]');await tick();text('seats','saved','success');equal(calls.filter(call=>call.action.action==='seats').at(-1).operationId,pending,'same operation retry');equal(server.seats,4,'seat server result');text('permissions','accessDenied','error');
    await state.perform({action:'assign',userId:'employee-a',permissions:[...state.permissions]});text('permissions','saved','success');equal(state.secret,'synthetic-key-draft','key survives rights save');if(measure)sameGeometry(before,geometry(root),'permission success');
    await state.perform({action:'settings_secret',userId:'employee-a',secret:state.secret});text('key','saved','success');equal(state.secret,'','key cleared after its own save');if(measure)sameGeometry(before,geometry(root),'key success');
    await state.load();for(const id of ['permissions','delegation','key','seats'])text(id,null,'neutral');
    input(root,'[data-admin-field=staffSeats]','5');state.select('employee-b');equal(state.seats,'5','seat draft survived employee selection');check(state.dirtyGroups.has('seats'),'seat dirty survived selection');
    state.newEmployee();input(root,'[data-admin-field=identifier]','new-employee');equal(root.querySelectorAll('[data-employee-group]').length,1,'creation one group');equal(root.querySelector('.employee-form').dataset.singleGroup,'true','creation uses width');
    equal(state.seats,'5','seat draft survived creation');
    if(measure){const form=root.querySelector('.employee-form').getBoundingClientRect(),rights=root.querySelector('[data-employee-group=permissions]').getBoundingClientRect();check(Math.abs(form.width-rights.width)<1,'creation does not use all available width');}
    state.select('employee-a');let release;const delayed=new Promise(resolve=>{release=resolve;});const old=structuredClone(server);pauseRead(delayed);const reading=state.load(true);await state.perform({action:'seats',seats:5});release(old);await reading;equal(state.view.seats,5,'stale read cannot undo write');
    // Lost result of the key operation is attributed to the key, not another group.
    fail(new ApiClientFailure('network',undefined,true));await state.perform({action:'settings_revoke',userId:'employee-a'});text('key','mutationUncertain','error');if(measure)sameGeometry(before,geometry(root),'key unknown');await state.retry();text('key','saved','success');
    // Status follows the confirmed projection, not the local checkbox draft.
    const delegationLabel=()=>root.querySelector('[data-employee-group=delegation] .employee-state-label p').textContent;
    const labels={ru:'Нет действующего делегирования',en:'No active delegation',th:'ไม่มีการมอบหมายสิทธิ์ที่มีผลอยู่'};
    const grant=()=>root.querySelector('[data-employee-group=delegation] [data-admin-action=grantDelegation]');
    const revoke=()=>root.querySelector('[data-employee-group=delegation] [data-admin-action=revokeDelegation]');
    const employee=server.staff.find(item=>item.userId==='employee-a');
    const rightState=JSON.stringify(employee.permissions),keyState=employee.settingsConfigured;
    state.select('employee-b');draw();equal(delegationLabel(),labels[language],'never assigned is not expired');check(revoke().disabled,'no delegation to revoke');
    state.select('employee-a');draw();
    const currentTime=Math.floor(Date.now()/1000);
    employee.delegation={permissions:['support'],expiresAt:null,expiredAt:null};await state.load();
    equal(delegationLabel(),uiText(language,'delegationActive'),'indefinite grant active');check(!revoke().disabled,'active grant can be revoked');
    const labelGeometry=geometry(root);
    employee.delegation={permissions:['support'],expiresAt:currentTime+3600,expiredAt:null};await state.load();
    equal(delegationLabel(),uiText(language,'delegationActive'),'timed grant active');
    employee.delegation={permissions:['support'],expiresAt:currentTime-60,expiredAt:null};await state.load();
    equal(delegationLabel(),uiText(language,'delegationExpired'),'elapsed deadline before server sweep');check(!state.delegatedPermissions.size,'elapsed grant has no selected permissions');
    employee.delegation.expiredAt=currentTime-60;await state.load();
    equal(delegationLabel(),uiText(language,'delegationExpired'),'server-confirmed expiry');
    await state.perform({action:'delegate',userId:'employee-a',permissions:[],expiresAt:null});
    equal(delegationLabel(),labels[language],'revoked is not expired');check(revoke().disabled,'revoked grant cannot be revoked again');
    click('[data-admin-delegation=support]');equal(delegationLabel(),labels[language],'unsaved draft does not grant delegation');check(!grant().disabled,'new grant available');
    await state.perform({action:'delegate',userId:'employee-a',permissions:['support'],expiresAt:null});
    equal(delegationLabel(),uiText(language,'delegationActive'),'regrant active');
    if(measure)sameGeometry(labelGeometry,geometry(root),'delegation status transitions');
    equal(JSON.stringify(employee.permissions),rightState,'ordinary permissions unchanged');equal(employee.settingsConfigured,keyState,'key configuration unchanged');
    state.clear();state.view={...viewFixture(),level:'administrator',admitted:false,stepUpUntil:0};draw();equal(root.querySelector('[data-employee-group]'),null,'no unadmitted controls');check(root.querySelector('[data-admin-action=confirmAccess]'),'delegated admission action');
    state.view={...state.view,admitted:true,stepUpUntil:Date.now()/1000+3600,scope:['support']};state.select('employee-a');draw();equal(root.querySelectorAll('[data-admin-permission]').length,1,'delegated scope');equal(root.querySelector('[data-seat-editor]'),null,'no delegated seats');equal(root.querySelector('[data-employee-group=key]'),null,'no delegated key');
    state.view={...viewFixture(),staff:[]};state.select('');draw();check(root.querySelector('.employee-empty'),'empty state');check(root.querySelector('.employee-toolbar').nextElementSibling.className==='employee-empty','empty state below counter');
    root.replaceChildren();const settings=new SystemSettings({});settings.status='accessDenied';renderSystemSettings(root,settings,language);const admission=root.querySelector('form');check(admission.querySelector('button[type=submit]').compareDocumentPosition(admission.querySelector('[role=status]'))&4,'settings admission status follows action');equal(admission.querySelector('[role=status]').dataset.state,'error','settings error color');
  }finally{unsubscribe();}
}}));

export const mountScenario={name:'UI-24 real mount retains focus, open seat editor and group draft across refresh',async run(root){
  const {api,server}=fixture(),workspace=new CatalogWorkspace(api,true),dispose=mountAdmin(root,new LanguageSettings({read:()=> 'ru',write(){}}),workspace);
  try{
    await workspace.connect('fixture');for(let i=0;i<10&&!root.querySelector('[data-employee=employee-a]');i++)await tick();
    const employee=root.querySelector('[data-employee=employee-a]');check(employee,'employee navigation');employee.click();root.querySelector('[data-seat-editor]').open=true;
    input(root,'[data-admin-field=staffSeats]','4');let key=root.querySelector('[data-admin-field=individualKey]');key.focus();input(root,'[data-admin-field=individualKey]','synthetic-draft');
    key=root.querySelector('[data-admin-field=individualKey]');key.focus();key.setSelectionRange(2,5);server.staff[1].displayName='Updated name';root.querySelector('[data-action=refresh]').click();await tick();await tick();
    key=root.querySelector('[data-admin-field=individualKey]');equal(key.value,'synthetic-draft','key draft');equal(root.ownerDocument.activeElement,key,'focus');equal(key.selectionStart,2,'caret start');equal(key.selectionEnd,5,'caret end');equal(root.querySelector('[data-seat-editor]').open,true,'seat disclosure');equal(root.querySelector('[data-admin-field=staffSeats]').value,'4','seat draft');
  }finally{dispose();}
}};

export const recoveryScenario={name:'UI-24 recovered group identifies original target and never repopulates key',async run(root){
  const {api,calls}=fixture();const saved={operationId:'fixture-operation',action:{action:'assign',userId:'employee-b',permissions:['finance','support']}};
  api.pendingAdministrative=async()=>[structuredClone(saved)];const state=new AdministrationWorkspace(api);await state.load();
  equal(state.target,'employee-b','recovered target');equal(state.groupStatus.permissions,'mutationUncertain','recovered group');check(state.permissions.has('support'),'recovered intended rights');
  renderAdministration(root,state,'en');equal(status(root,'permissions').textContent,uiText('en','mutationUncertain'),'recovered status');equal(root.querySelector('[data-admin-permission=support]').checked,true,'recovered checkbox');check(root.querySelector('[data-employee-group=permissions] [data-admin-action=retry]'),'recovered retry');await state.retry();equal(calls.at(-1).operationId,saved.operationId,'original operation');
  state.clear();saved.action={action:'settings_secret',userId:'employee-a',secret:'synthetic-secret'};await state.load();equal(state.target,'employee-a','key target');equal(state.secret,'','key not restored');root.replaceChildren();renderAdministration(root,state,'en');equal(root.querySelector('[data-admin-field=individualKey]').value,'','key field empty');check(!root.textContent.includes('synthetic-secret'),'key not rendered');
  state.clear();saved.action={action:'seats',seats:8};await state.load();equal(state.seats,'8','recovered seat intent');root.replaceChildren();renderAdministration(root,state,'en');equal(status(root,'seats').textContent,uiText('en','mutationUncertain'),'seat status');
}};
