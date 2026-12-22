import { codeText,isLanguage,uiText, type Language, type UiKey } from '@helpy/contracts';
import { unreadLabel, latestLabel } from './conversation-read-viewport.ts';
import type { ConversationReadSnapshot } from '../application/conversation-read-state.ts';
import type { ConversationWorkspace } from '../application/conversation-workspace.ts';
import {renderPrivatePhoto,synchronizePrivatePhotos} from './private-photo.ts';
import {createRequestActionRow,createRequestCard,renderConversationReason,renderRequestCard} from './request-card.ts';
import {compactTime,originalTextLabel} from './view-format.ts';
import {appendActionStatus} from './action-status.ts';
export {releaseConversationMedia} from './private-photo.ts';

export type RepaymentNavigation={readonly open:()=>void;readonly disabled:boolean;readonly status:UiKey|null};

export function renderConversations(host: HTMLElement, state: ConversationWorkspace, language: Language, repaymentNavigation?:RepaymentNavigation,readGroups?:ConversationReadSnapshot['dialogs'],onBack:()=>void=()=>state.leave()): void {
  synchronizePrivatePhotos(host,state.photos);
  const document = host.ownerDocument, t = (key: UiKey) => uiText(language, key);
  const dateTime=compactTime;
  const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '') => { const element = document.createElement(tag); element.textContent = text; return element; };
  const button = (key: UiKey, action: () => void) => { const element = node('button', t(key)); element.type = 'button'; element.disabled = state.busy || state.loading; element.onclick = action; return element; };
  const photo=(parent:HTMLElement,id:string,remove?:()=>Promise<void>)=>renderPrivatePhoto(host,parent,id,state,language,remove);
  const status=appendActionStatus(host,language,state.busy||state.loading?'loading':state.pending?'mutationUncertain':state.status??(!state.loaded?'loading':null),['loading','saved','mutationUncertain','loadFailed','accessDenied','invalidInput','conflict']);status.classList.add('operation-status');
  if (state.pending) host.append(button('retry', () => { void state.retry(); }));
  for(const [operation,error] of state.readErrors){const status=appendActionStatus(host,language,error.status);status.dataset.readOperation=operation;status.dataset.errorCode=error.code;status.append(document.createTextNode(` · ${operation}: ${codeText(language,error.code)}`));}
  if(state.openingId&&!state.selected){const back=button('back',onBack);back.disabled=false;host.append(back);}
  if (!state.selected) {
    const pending=state.requests.filter(request=>request.status==='pending');
    const requests = node('div'); host.append(requests);
    if(!pending.length&&!state.repaymentRequests.length&&state.loaded)requests.append(node('p',t('noNewRequests')));
    for (const [index, request] of pending.entries()) {
      renderRequestCard(host,requests,request,state,language,()=>{void state.openSupport(request.id);},`${codeText(language,'contact')}: ${index+1}`);
    }
    for(const [index, request] of state.repaymentRequests.entries()){const item=createRequestCard(document,`${codeText(language,'repayment')}: ${pending.length+index+1}`);item.dataset.repaymentRequest=request.id;const header=node('header');header.className='record-heading';header.append(node('strong',`${t('professional')} · ${request.masterName??''} · ID: ${request.masterId}`),node('time',dateTime(request.requestedAt)));item.append(header);const {content,actions}=createRequestActionRow(item);content.append(node('p',`${t('repayment')} · ${t('requestedAmount')}: ${request.amount} THB`));actions.append(button('openSupportChat',()=>{void state.openRepayment(request.id);}));requests.append(item);}
    const active=state.dialogs.filter(dialog=>dialog.mode!=='closed'),closed=state.dialogs.filter(dialog=>dialog.mode==='closed').sort((a,b)=>(b.closedAt??0)-(a.closedAt??0)||a.id.localeCompare(b.id));
    const filter = node('section'); filter.className = 'support-dialog-filter';
    const filterLabel = node('h3', t('supportRequestFilter')); filterLabel.id = 'support-dialog-filter-label';
    const controls = node('div'); controls.className = 'support-dialog-filter-controls';
    controls.setAttribute('role', 'group'); controls.setAttribute('aria-labelledby', filterLabel.id);
    const current = button('activeRequests', () => state.selectClosed(false));
    const history = button('completedRequests', () => state.selectClosed(true));
    current.textContent = t('activeRequests') + (state.loaded ? ` (${active.length})` : '');
    history.textContent = t('completedRequests') + (state.loaded ? ` (${closed.length})` : '');
    current.dataset.dialogFilter = 'active'; history.dataset.dialogFilter = 'closed';
    current.setAttribute('aria-pressed', String(!state.closedView)); history.setAttribute('aria-pressed', String(state.closedView));
    controls.append(current, history); filter.append(filterLabel, controls); host.append(filter);
    const dialogs = state.closedView ? closed : active;
    const list = node('div'); list.className = 'support-dialog-list'; list.dataset.dialogList = ''; host.append(list);
    if (!dialogs.length && state.loaded) list.append(node('p', t('noDialogs')));
    for (const dialog of dialogs) {
      const item = node('article'), open = button('supportChat', () => { void state.open(dialog.id); });
      // Selecting a known dialog supersedes an in-flight list read. Keep mutation guards.
      open.disabled=state.busy||state.pending?.command.type==='support';
      open.textContent = ''; open.dataset.dialog = dialog.id; open.className = 'support-dialog-row';
      const at = dialog.mode === 'closed' ? dialog.closedAt : dialog.lastMessageAt;
      const details = node('span'); details.className = 'support-dialog-details';
      details.append(node('strong', [dialog.userRole ? t(dialog.userRole === 'client' ? 'customer' : 'professional') : null, dialog.counterpartName, dialog.counterpartId ? `ID: ${dialog.counterpartId}` : null].filter(Boolean).join(' · ')));
      details.append(node('span', [codeText(language, dialog.basis ?? 'contact'), at ? dateTime(at) : null].filter(Boolean).join(' · ')));
      const arrow = node('span', '›'); arrow.className = 'support-dialog-arrow'; arrow.setAttribute('aria-hidden', 'true');
      open.append(details);
      const unread=readGroups?.find(value=>value.chatId===dialog.id)?.unreadCount??0;
      if(unread>0){const badge=node('span',String(unread));badge.className='unread-chat-badge';badge.dataset.unreadChat='';badge.setAttribute('aria-label',`${unreadLabel(language)}: ${unread}`);open.append(badge);}
      open.append(arrow); item.append(open); list.append(item);
    }
    return;
  }
  const heading=node('section');heading.className='conversation-heading';
  heading.append(button('back',onBack), node('h2', t('supportTeam')));
  if(repaymentNavigation&&state.selected.context==='support'&&state.selected.basis==='repayment'&&state.selected.basisId&&state.selected.counterpartId&&state.selected.userRole==='master'){
    const action=button('goRepayment',repaymentNavigation.open);action.dataset.goRepayment='';action.disabled ||= repaymentNavigation.disabled||Boolean(state.pending);heading.append(action);
    if(repaymentNavigation.status){const feedback=node('span',t(repaymentNavigation.status));feedback.dataset.repaymentNavigationStatus='';feedback.setAttribute('role','status');feedback.dataset.state=repaymentNavigation.status==='loading'?'neutral':'error';heading.append(feedback);}
  }
  heading.append(node('p',[t(state.selected.userRole==='client'?'customer':'professional'),state.selected.counterpartName,state.selected.counterpartId?`ID: ${state.selected.counterpartId}`:null,codeText(language,state.selected.basis??'contact'),t(state.selected.mode==='closed'?'closedChat':'supportChat')].filter(Boolean).join(' · ')));host.append(heading);
  const basis=state.selected.basis==='contact'?state.requests.find(request=>request.id===state.selected?.basisId):null;
  const reason=basis?renderConversationReason(host,basis,state,language):null;
  if(reason)host.append(reason);
  if (state.selected.canClose) {
    const close = button('closeSupport', () => { if (document.defaultView!.confirm(t('confirmCloseSupport'))) void state.closeSupport(); }); close.dataset.closeSupport = ''; close.disabled ||= Boolean(state.pending)||state.attachments.some(value=>value.chatId===state.selected?.id&&!value.registered); heading.append(close);
  }
  const history = node('ol'); history.className = 'conversation-history'; history.dataset.conversationHistory = ''; host.append(history);
  const unread=readGroups?.find(value=>value.chatId===state.selected?.id)?.unreadCount??0;
  if(readGroups){const latest=node('button',`↓ ${latestLabel(language)}${unread>0?` · ${unreadLabel(language)}: ${unread}`:''}`);latest.type='button';latest.className='conversation-unread-jump';latest.dataset.jumpLatest='';latest.disabled=true;latest.setAttribute('aria-hidden','true');host.append(latest);}

  if(reason)reason.ontoggle=()=>{if(history.dataset.followEnd==='true')history.scrollTop=history.scrollHeight;};
  if(!state.messages.length&&!state.loading&&!state.status)history.append(node('li',t('noMessages')));
  let previousIncomingLanguage: Language | null = null;
  let originalShown = false;
  for (const message of state.messages) {
    const item = node('li'); item.dataset.message = message.id;
    item.dataset.sender=message.sender;item.append(node('time',dateTime(message.at)));
    item.append(node('strong', t(message.sender === 'helpy'?'supportTeam':state.selected.userRole==='client'?'customer':'professional')));
    const incoming = message.sender !== 'helpy';
    const source = isLanguage(message.originalLanguage) ? message.originalLanguage : null;
    const translated = incoming && source !== language ? state.translations.get(message.id) : undefined;
    if (message.original) item.append(node('p', translated ?? message.original));
    if (incoming && message.original) {
      if (source === null || source !== previousIncomingLanguage) originalShown = false;
      previousIncomingLanguage = source;
      if (source !== language && translated && translated !== message.original && (source === null || !originalShown)) {
        const original = node('details'); original.append(node('summary', originalTextLabel(language,source)), node('p', message.original)); item.append(original);
        originalShown = source !== null;
      }
    }
    for (const id of message.photoIds) photo(item, id);
    if (incoming && state.translationFailures.has(message.id)) item.append(node('p', t('translationFailed')), button('retry', () => state.retryTranslation(message.id)));
    history.append(item);
  }
  const attachments=state.attachments.filter(value=>value.chatId===state.selected!.id);
  for(const value of attachments){const row=node('div');row.dataset.attachment=value.id;if(value.registered)photo(row,value.id,()=>state.discardPhoto(value.id));else{row.append(node('p',t('mutationUncertain')));const retry=button('retry',()=>{void state.retryPhoto(value.id);});retry.dataset.retryUpload=value.id;retry.disabled ||=Boolean(state.pending);row.append(retry);}const remove=button('remove',()=>{void state.discardPhoto(value.id);});remove.textContent='×';remove.setAttribute('aria-label',t('remove'));remove.dataset.discardUpload=value.id;remove.disabled ||=Boolean(state.pending);row.append(remove);host.append(row);}
  if (!state.selected.canSend && !state.pending) { host.append(node('p', t('closedChat'))); return; }
  let photoPickerLabel:HTMLLabelElement|undefined;
  if(state.selected.canPhoto&&state.api.uploadPhoto){const label=node('label',t('addPhoto')),picker=node('input');picker.type='file';picker.accept='image/jpeg,image/png,image/webp';picker.multiple=true;picker.dataset.photoPicker='';picker.disabled=state.busy||state.loading||Boolean(state.pending);picker.onchange=()=>{const files=Array.from(picker.files??[]);picker.value='';void(async()=>{for(const file of files)await state.addPhoto(file);})();};label.append(picker);photoPickerLabel=label;}
  const composer=node('section');composer.className='support-composer';
  const previews=node('div');previews.className='support-attachment-strip';for(const row of host.querySelectorAll<HTMLElement>(':scope > [data-attachment]'))previews.append(row);if(previews.hasChildNodes())composer.append(previews);
  const form = node('form'), label = node('label'), draft = node('textarea'); draft.dataset.conversationText = ''; draft.rows = 1; draft.value = state.draft;draft.placeholder=t('writeMessage');draft.setAttribute('aria-label',t('writeMessage'));
  draft.disabled = state.busy || Boolean(state.pending); draft.oninput = () => {state.edit(draft.value);draft.style.height='auto';draft.style.height=`${Math.min(draft.scrollHeight,96)}px`;send.disabled=state.busy||Boolean(state.pending)||attachments.some(value=>!value.registered)||!state.draft.trim()&&!attachments.length;}; label.append(draft);
  const send = node('button', t('sendMessage')); send.type = 'submit'; send.dataset.sendMessage = ''; send.disabled = state.busy || Boolean(state.pending)||attachments.some(value=>!value.registered)||!state.draft.trim()&&!attachments.length;
  if(photoPickerLabel)form.append(photoPickerLabel);form.append(label, send); form.onsubmit = event => { event.preventDefault(); void state.send(); };composer.append(form); host.append(composer);
}
