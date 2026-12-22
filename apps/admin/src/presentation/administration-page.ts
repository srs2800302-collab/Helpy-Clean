import {codeText,uiText,type Language,type UiKey} from '@helpy/contracts';
import type {AdministrationWorkspace,EmployeeGroup} from '../application/administration-workspace.ts';
import {independentSecret,passwordToggle} from './password-toggle.ts';
import {compactTimeElement} from './view-format.ts';
import {appendActionStatus} from './action-status.ts';

export function renderAdministration(host:HTMLElement,state:AdministrationWorkspace,language:Language,emailOnly=false):void{
  const document=host.ownerDocument,t=(key:UiKey)=>uiText(language,key),node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='')=>{const value=document.createElement(tag);value.textContent=text;return value;};
  const section=node('section');section.className=emailOnly?'email-settings':'administration';host.append(section);
  const blocked=()=>state.busy||Boolean(state.pending);
  const button=(key:UiKey,action:()=>void,parent=section,allowed=true)=>{const value=node('button',t(key));value.type='button';value.dataset.adminAction=key;value.disabled=blocked()||!allowed;value.onclick=action;parent.append(value);return value;};
  const field=(parent:HTMLElement,key:UiKey,value:string,edit:(value:string)=>void,type='text')=>{const label=node('label',t(key)),input=node('input');input.type=type;input.value=value;input.dataset.adminField=key;input.disabled=blocked();label.append(input);if(type==='password'){const reject=independentSecret(input,`${emailOnly?'email':key==='individualKey'?'employee':'management'}-${key}`,value=>state.api.isSessionCredential?.(value)===true,()=>{edit('');state.refreshView();});passwordToggle(label,input,language,reject);}input.oninput=()=>{edit(input.value);state.refreshView();};parent.append(label);return input;};
  const actions=(parent:HTMLElement)=>{const area=node('div');area.className='employee-actions';parent.append(area);return area;};
  const retry=(parent:HTMLElement)=>{button('retry',()=>{void state.retry();},parent).disabled=state.busy;};
  const finishGroup=(parent:HTMLElement,id:EmployeeGroup)=>{
    const feedback=node('div');feedback.className='employee-feedback';parent.append(feedback);
    appendActionStatus(feedback,language,state.groupStatus[id]??(state.dirtyGroups.has(id)?'unsaved':null),['loading','authFailed','accessDenied','mutationUncertain']);
    if(state.pendingGroup===id)retry(feedback);else{const sizing=node('span',t('retry'));sizing.className='employee-retry-sizer';sizing.setAttribute('aria-hidden','true');feedback.append(sizing);}
  };
  const view=state.view;
  // Read feedback is independent of every mutation and follows the navigation.
  if(!emailOnly)appendActionStatus(section,language,state.readStatus??(!view?'loading':null),['loading','loadFailed','accessDenied']);
  const recovery=()=>{
    if(state.pending)retry(section);
  };
  if(!view){recovery();if(emailOnly)appendActionStatus(section,language,state.readStatus??state.status??'loading');return;}
  if(emailOnly){
    section.append(node('h2',t('personalEmail')));recovery();
    const emailDirty=()=>state.emailAddress.trim()!==(view.email?.address??'')||state.emailEnabled!==(view.email?.enabled??false);
    field(section,'emailAddress',state.emailAddress,value=>{state.emailAddress=value;state.emailDirty=emailDirty();state.status=null;},'email');
    const label=node('label',t('emailEnabled')),enabled=node('input');enabled.type='checkbox';enabled.dataset.adminField='emailEnabled';enabled.checked=state.emailEnabled;enabled.disabled=blocked();enabled.onchange=()=>{state.emailEnabled=enabled.checked;state.emailDirty=emailDirty();state.status=null;state.refreshView();};label.prepend(enabled);section.append(label,node('p',t(view.email?.verified&&view.email.address===state.emailAddress.trim()?'emailVerified':'emailUnverified')));
    button('saveChanges',()=>{void state.saveEmail();},section,state.emailDirty&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(state.emailAddress.trim()));
    const proofInput=field(section,'managementProof',state.proof,value=>{state.proof=value;state.status=null;},'password');button('verifyEmail',()=>{if(!state.canVerifyEmail||proofInput.value!==state.proof)return;const proof=state.proof;state.proof='';void state.perform({action:'email_verify',proof});},section,state.canVerifyEmail);
    appendActionStatus(section,language,state.status??(state.emailDirty?'unsaved':null));
    if(state.readStatus)appendActionStatus(section,language,state.readStatus);
    return;
  }
  if(!view.canManage){appendActionStatus(section,language,'accessDenied');return;}
  const root=view.level==='superadmin';
  if(!root){
    const scope=node('p',`${t('delegationScope')}: ${view.scope.map(permission=>codeText(language,permission)).join(', ')} · `);scope.append(view.expiresAt?compactTimeElement(document,view.expiresAt):t('untilRevoked'));section.append(scope);
    if(!state.admitted){const proofInput=field(section,'managementProof',state.proof,value=>{state.proof=value;state.status=null;},'password');button('confirmAccess',()=>{if(!state.acceptsCredential(state.proof)||proofInput.value!==state.proof)return;const proof=state.proof;state.proof='';void state.perform({action:'management_step_up',proof});},section,state.acceptsCredential(state.proof));recovery();appendActionStatus(section,language,state.status??(state.busy?'loading':null));return;}
    const stepUp=node('p',`${t('stepUpUntil')}: `);stepUp.append(compactTimeElement(document,view.stepUpUntil));section.append(stepUp);
  }
  const active=view.staff.filter(employee=>employee.active).length;
  const employee=view.staff.find(employee=>employee.userId===state.target);
  const selected=Boolean(state.target||state.creating);
  const pendingGroupVisible=state.pendingGroup==='seats'?root:
    state.pendingGroup==='permissions'?selected:
    (state.pendingGroup==='delegation'||state.pendingGroup==='key')&&root&&!state.creating&&Boolean(employee);
  if(state.pending&&!pendingGroupVisible){
    recovery();appendActionStatus(section,language,state.pendingGroup?state.groupStatus[state.pendingGroup]??'mutationUncertain':state.status);
  }
  const layout=node('div');layout.className=root?'employee-layout employee-layout-root':'employee-layout';section.append(layout);
  const work=node('div');work.className='employee-work';layout.append(work);
  if(root){
    const toolbar=node('div');toolbar.className='employee-toolbar';toolbar.append(node('strong',t('occupiedSeats').replace('{count}',String(active)).replace('{total}',String(view.seats))));
    button('addEmployee',()=>state.newEmployee(),toolbar,active<view.seats);work.append(toolbar);
    const seats=node('details');seats.dataset.seatEditor='';seats.className='employee-seats';seats.append(node('summary',t('changeSeats')));field(seats,'staffSeats',state.seats,value=>{state.seats=value;state.editGroup('seats');},'number');
    const seatsValue=Number(state.seats),valid=/^(?:0|[1-9][0-9]*)$/.test(state.seats)&&Number.isSafeInteger(seatsValue)&&seatsValue>=active&&seatsValue!==view.seats;
    const controls=actions(seats);button('saveChanges',()=>{if(valid)void state.perform({action:'seats',seats:seatsValue});},controls,valid);finishGroup(seats,'seats');layout.append(seats);
  }
  if(!view.staff.length){const empty=node('p',t('noEmployees'));empty.className='employee-empty';work.append(empty);}
  else{const list=node('div');list.className='employee-list';list.style.setProperty('--employee-count',String(view.staff.length));
    for(const entry of view.staff){const row=node('button',`${entry.displayName??''} · ID: ${entry.userId} · ${t(entry.active?'accessActive':'accessRevoked')} · ${entry.permissions.map(permission=>codeText(language,permission)).join(', ')}`);row.type='button';row.dataset.employee=entry.userId;row.disabled=blocked();row.onclick=()=>state.select(entry.userId);if(state.target===entry.userId)row.setAttribute('aria-expanded','true');list.append(row);}work.append(list);}
  if(!selected)return;
  const form=node('section');form.className='employee-form';form.dataset.employeeTarget=state.creating?'new':state.target;form.dataset.singleGroup=String(!root||state.creating||!employee);work.append(form);
  if(state.creating)field(form,'identifier',state.target,value=>state.newTarget(value));else form.append(node('h3',`${employee?.displayName??''} · ID: ${state.target}`));
  const validTarget=state.target.trim()===state.target&&state.target.length>0&&state.target.length<=256&&(state.creating?!employee&&active<view.seats:Boolean(employee));
  const group=(key:UiKey,id:Exclude<EmployeeGroup,'seats'>)=>{const box=node('fieldset');box.dataset.employeeGroup=id;box.append(node('legend',t(key)));form.append(box);return box;};
  const stableLabel=(parent:HTMLElement,key:UiKey,options:readonly UiKey[])=>{const area=node('div');area.className='employee-state-label';for(const option of options){const sizing=node('span',t(option));sizing.className='admin-status-sizer';sizing.setAttribute('aria-hidden','true');area.append(sizing);}area.append(node('p',t(key)));parent.append(area);};
  const rights=group('employeeRights','permissions');
  const choices=(parent:HTMLElement,kind:'permissions'|'delegation')=>{const set=kind==='permissions'?state.permissions:state.delegatedPermissions;const grid=node('div');grid.className='employee-choices';parent.append(grid);for(const permission of view.scope){const label=node('label',codeText(language,permission)),control=node('input');control.type='checkbox';control.checked=set.has(permission);control.disabled=blocked();if(kind==='permissions')control.dataset.adminPermission=permission;else control.dataset.adminDelegation=permission;control.onchange=()=>{if(control.checked)set.add(permission);else set.delete(permission);state.editGroup(kind);};label.prepend(control);grid.append(label);}};
  choices(rights,'permissions');
  const same=employee?.active&&employee.permissions.length===state.permissions.size&&employee.permissions.every(permission=>state.permissions.has(permission));
  const rightsActions=actions(rights);button('saveChanges',()=>{if(validTarget&&!same&&(!state.creating||document.defaultView!.confirm(`${t('addEmployee')} · ID: ${state.target}?`)))void state.perform({action:'assign',userId:state.target,permissions:[...state.permissions]});},rightsActions,validTarget&&!same);
  button('revokeAccess',()=>{if(document.defaultView!.confirm(`${t('revokeAccess')} · ID: ${state.target}?`))void state.perform({action:'revoke',userId:state.target});},rightsActions,Boolean(employee?.active));finishGroup(rights,'permissions');
  if(!root||state.creating||!employee)return;
  const delegation=group('managementDelegation','delegation');choices(delegation,'delegation');
  const current=employee.delegation,until=state.expiry?Date.parse(state.expiry)/1000:null;
  const live=Boolean(current&&current.expiredAt===null&&(current.expiresAt===null||current.expiresAt>Date.now()/1000));
  stableLabel(delegation,!current?'delegationInactive':live?'delegationActive':'delegationExpired',['delegationInactive','delegationActive','delegationExpired']);
  field(delegation,'delegationUntil',state.expiry,value=>{state.expiry=value;state.editGroup('delegation');},'datetime-local');
  const changed=!live||current?.expiresAt!==until||current?.permissions.length!==state.delegatedPermissions.size||!current?.permissions.every(permission=>state.delegatedPermissions.has(permission));
  const delegationActions=actions(delegation);button('grantDelegation',()=>{void state.perform({action:'delegate',userId:state.target,permissions:[...state.delegatedPermissions],expiresAt:until});},delegationActions,employee.active&&state.delegatedPermissions.size>0&&changed&&(until===null||Number.isSafeInteger(until)&&until>Date.now()/1000));
  button('revokeDelegation',()=>{if(document.defaultView!.confirm(`${t('revokeDelegation')} · ID: ${state.target}?`))void state.perform({action:'delegate',userId:state.target,permissions:[],expiresAt:null});},delegationActions,Boolean(current));finishGroup(delegation,'delegation');
  const settings=group('settingsAccess','key');stableLabel(settings,employee.settingsConfigured?'keyConfigured':'keyNotConfigured',['keyConfigured','keyNotConfigured']);
  const secretInput=field(settings,'individualKey',state.secret,value=>{state.secret=value;state.editGroup('key');},'password');const keyActions=actions(settings);button('confirmAccess',()=>{if(!state.acceptsCredential(state.secret)||secretInput.value!==state.secret)return;const secret=state.secret;state.secret='';void state.perform({action:'settings_secret',userId:state.target,secret});},keyActions,employee.active&&state.acceptsCredential(state.secret));
  button('revokeKey',()=>{if(document.defaultView!.confirm(`${t('revokeKey')} · ID: ${state.target}?`))void state.perform({action:'settings_revoke',userId:state.target});},keyActions,employee.active&&employee.settingsConfigured===true);finishGroup(settings,'key');
}
