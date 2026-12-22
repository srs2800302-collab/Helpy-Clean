import {codeText,uiText,type Language,type Models,type UiKey} from '@helpy/contracts';
import type {ConversationWorkspace} from '../application/conversation-workspace.ts';
import {compactTime,originalTextLabel} from './view-format.ts';
import {renderPrivatePhoto} from './private-photo.ts';

export function createRequestCard(document:Document,heading?:string):HTMLElement{
  const card=document.createElement(heading===undefined?'article':'fieldset');
  card.className='support-request-card';
  if(heading!==undefined){const legend=document.createElement('legend');legend.textContent=heading;card.append(legend);}
  return card;
}

export function createRequestActionRow(card:HTMLElement):{content:HTMLElement;actions:HTMLElement}{
  const document=card.ownerDocument,row=document.createElement('div'),content=document.createElement('div'),actions=document.createElement('div');
  row.className='support-request-action-row';content.className='support-request-content';actions.className='support-request-actions';
  row.append(content,actions);card.append(row);
  return {content,actions};
}

function requestPresentation(request:Models['SupportRequestView'],state:ConversationWorkspace,language:Language):{source:string|null;display:string}{
  const source=state.requestLanguages.get(request.id)??request.originalLanguage??null;
  const translated=state.translations.get(`request:${request.id}`);
  return {source,display:source===language?request.reason:translated??request.reason};
}

export function renderConversationReason(root:HTMLElement,request:Models['SupportRequestView'],state:ConversationWorkspace,language:Language):HTMLDetailsElement{
  const document=root.ownerDocument,details=document.createElement('details'),summary=document.createElement('summary');
  details.className='conversation-reason';details.dataset.conversationReason=request.id;
  const heading=document.createElement('span'),time=document.createElement('time'),title=document.createElement('strong'),preview=document.createElement('span'),count=document.createElement('span');
  heading.className='conversation-reason-heading';time.textContent=compactTime(request.createdAt);title.textContent=uiText(language,'supportReason');
  preview.className='conversation-reason-preview';preview.textContent=requestPresentation(request,state,language).display;
  count.className='conversation-reason-count';count.textContent=`${uiText(language,'photoAttachments')}: ${request.status==='withdrawn'?0:request.photoIds.length}`;
  heading.append(time,title,count);summary.append(heading,preview);details.append(summary);
  const content=document.createElement('div');content.className='conversation-reason-content';content.dataset.conversationReasonContent=request.id;
  renderRequestCard(root,content,request,state,language);details.append(content);return details;
}

export function renderRequestCard(root:HTMLElement,parent:HTMLElement,request:Models['SupportRequestView'],state:ConversationWorkspace,language:Language,open?:()=>void,heading?:string):void{
  const document=parent.ownerDocument,t=(key:UiKey)=>uiText(language,key),node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='')=>{const value=document.createElement(tag);value.textContent=text;return value;};
  const card=createRequestCard(document,heading);card.dataset.supportRequest=request.id;const header=node('header');header.className='record-heading';header.append(node('strong',`${codeText(language,request.userRole)} · ${request.displayName??''} · ID: ${request.userId}`),node('time',compactTime(request.createdAt)));card.append(header);
  const key=`request:${request.id}`,{source,display}=requestPresentation(request,state,language);
  const layout=open?createRequestActionRow(card):undefined,content=layout?.content??card;
  content.append(node('p',display));
  if(source!==language && display!==request.reason){const original=node('details'),label=node('summary',originalTextLabel(language,source));original.append(label,node('p',request.reason));content.append(original);}
  for(const id of request.photoIds)if(request.status!=='withdrawn')renderPrivatePhoto(root,content,id,state,language);
  const footer=layout?.actions??node('div');if(!layout)footer.className='record-pagination';
  if(state.translationFailures.has(key)){const retry=node('button',t('translationFailed')+' · '+t('retry'));retry.type='button';retry.onclick=()=>state.retryTranslation(key);footer.append(retry);}
  if(open){const button=node('button',t('openSupportChat'));button.type='button';button.dataset.openSupportRequest=request.id;button.disabled=state.busy||Boolean(state.pending);button.onclick=open;footer.append(button);}if(!layout&&footer.hasChildNodes())card.append(footer);parent.append(card);
}
