import { codeText, uiText, type Language, type UiKey } from '@helpy/contracts';
import type { NotificationSettings } from '../application/notification-settings.ts';
import { appendActionStatus } from './action-status.ts';

export function renderNotificationSettings(host: HTMLElement, state: NotificationSettings, language: Language) {
  const document=host.ownerDocument,t=(key:UiKey)=>uiText(language,key);
  const section=document.createElement('section');section.dataset.notificationSettings='';host.append(section);
  const heading=document.createElement('h2');heading.textContent=t('notificationPreferences');section.append(heading);
  const {draft,value}=state;
  const button=(key:UiKey,action:()=>void,disabled=false)=>{
    const control=document.createElement('button');control.type='button';control.textContent=t(key);control.disabled=disabled;
    control.dataset.notificationAction=key;control.onclick=action;section.append(control);
  };
  appendActionStatus(section,language,state.status);
  if(!draft||!value){if(!state.busy)button('retry',()=>void state.load());return;}
  const toggle=(parent:HTMLElement,label:string,field:'soundRequested'|'channels'|'eventTypes',key:string,checked:boolean)=>{
    const row=document.createElement('label'),control=document.createElement('input');
    control.type='checkbox';control.checked=checked;control.disabled=state.busy||!!state.pending;
    control.dataset.notificationField=`${field}:${key}`;control.onchange=()=>state.edit(field,key,control.checked);row.append(control,label);parent.append(row);
  };
  toggle(section,t('notificationSound'),'soundRequested','sound',draft.soundRequested);
  if(value.channels.length===0){const help=document.createElement('p');help.textContent=t('noChannel');section.append(help);}
  for(const channel of value.channels)toggle(section,codeText(language,channel),'channels',channel,draft.channels.includes(channel));
  const disclosure=document.createElement('details'),summary=document.createElement('summary');
  summary.textContent=t('systemEvent');summary.setAttribute('aria-controls','system-notification-events');
  disclosure.dataset.notificationDisclosure='';disclosure.append(summary);section.append(disclosure);
  button(state.pending?'retry':'saveChanges',()=>void state.save(),state.busy||!state.pending&&state.status!=='unsaved');
  const choices=document.createElement('div');choices.id='system-notification-events';section.append(choices);
  for(const event of value.eventTypes)toggle(choices,uiText(language,`event_${event}` as UiKey),'eventTypes',event,draft.eventTypes.includes(event));
}
