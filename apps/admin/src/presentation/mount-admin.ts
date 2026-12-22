import { isLanguage, isModel, languageName, languages, text, uiText, type CatalogRevision, type Language, type UiKey } from '@helpy/contracts';
import type { LanguageSettings } from '../application/language-settings.ts';
import { validDraft, type CatalogWorkspace } from '../application/catalog-workspace.ts';
import { mountCatalogEditor, type EditorSelection } from './catalog-editor.ts';
import { FlutterPreview } from './flutter-preview.ts';
import { SystemSettings } from '../application/system-settings.ts';
import { policyFieldDefinitions, renderSystemSettings } from './system-settings-page.ts';
import { ConversationReadState } from '../application/conversation-read-state.ts';
import { ConversationReadViewport, unreadLabel, syncHistoryJump } from './conversation-read-viewport.ts';
import { ConversationWorkspace } from '../application/conversation-workspace.ts';
import { renderConversations, releaseConversationMedia } from './conversation-page.ts';
import {synchronizePrivatePhotos} from './private-photo.ts';
import { commandArea } from '../application/command-journal.ts';
import { ActivityWorkspace } from '../application/activity-workspace.ts';
import { renderActivity } from './activity-page.ts';
import {AuditWorkspace} from '../application/audit-workspace.ts';
import {renderAudit} from './audit-page.ts';
import {AdministrationWorkspace} from '../application/administration-workspace.ts';
import {renderAdministration} from './administration-page.ts';
import {passwordToggle} from './password-toggle.ts';
import {renderWithStableControls} from './stable-controls.ts';
import {RepaymentSettings} from '../application/repayment-settings.ts';
import {renderRepaymentSettings} from './repayment-settings-page.ts';
import {NotificationSettings} from '../application/notification-settings.ts';
import {renderNotificationSettings} from './notification-settings-page.ts';
import {NotificationSound} from './notification-sound.ts';
import {AddressedUpdates} from './addressed-updates.ts';
import {appendActionStatus} from './action-status.ts';

export function mountAdmin(root: HTMLElement, settings: LanguageSettings, workspace?: CatalogWorkspace): () => void {
  workspace?.api.setInterfaceLanguage?.(settings.language,false);
  const document = root.ownerDocument;
  const main = document.createElement('main');
  const brand = document.createElement('p');
  brand.className = 'brand';
  brand.textContent = 'Helpy';
  const title = document.createElement('h1');
  const accessLevel=document.createElement('span');accessLevel.className='access-level';accessLevel.dataset.accessLevel='';
  const description = document.createElement('p');
  description.className = 'description';
  const select = document.createElement('select');
  select.id = 'interface-language';
  for (const language of languages) {
    const option = document.createElement('option');
    option.value = language;
    option.lang = language;
    option.textContent = languageName(language);
    select.append(option);
  }
  const warning = document.createElement('p');
  warning.setAttribute('role', 'status');
  const picker = document.createElement('details'); picker.className = 'language-picker';
  const globe = document.createElement('summary');
  globe.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4" ry="10"/><path d="M2 12h20M4 6h16M4 18h16"/></svg>';
  select.size = 3;
  picker.append(globe, select);
  select.setAttribute('aria-label', text(settings.language, 'language'));
  globe.id = 'interface-language-label';
  const content = document.createElement('section');
  if (workspace) {
    const shellHeader = document.createElement('header'); shellHeader.className = 'admin-shell-header';
    const shellControls = document.createElement('div'); shellControls.className = 'admin-shell-controls';
    accessLevel.hidden = true;
    shellControls.append(accessLevel, picker);
    shellHeader.append(brand, title, shellControls);
    main.append(shellHeader);
  } else {
    main.append(brand, picker, accessLevel, title);
  }
  main.append(description, warning, content);
  const previewHost = document.createElement('section'); previewHost.className = 'flutter-preview'; previewHost.hidden = true; main.append(previewHost);
  const previewControls = document.createElement('span');
  previewControls.className = 'preview-controls'; previewControls.hidden = true;
  const preview: FlutterPreview | null = workspace ? new FlutterPreview(previewHost, workspace, previewControls, () => {
    const control = content.querySelector<HTMLButtonElement>('[data-action="preview"]');
    if (control) control.textContent = uiText(settings.language, preview?.visible ? 'closePreview' : 'preview');
  }, workspace.sessionAware) : null;
  const editorSelection: EditorSelection = {};
  let textSelection = '';
  type Page='catalog'|'settings'|'messages'|'finance'|'inbox'|'audit'|'administration';
  let page:Page='catalog';
  let pageVisit=0;
  const explicitRefreshes=new Map<Page,object>();
  let inboxReturn:{eventId:string|null;top:number;left:number;offset:number|null;disclosures:string[]}|null=null;
  const firstPage=():Page=>workspace?.capabilities?.catalog?'catalog':workspace?.capabilities?.policy?'settings':workspace?.capabilities?.support?'messages':workspace?.capabilities?.finance?'finance':workspace?.capabilities?.audit?'audit':workspace?.capabilities?.administration?'administration':'inbox';
  const systemSettings = workspace?.sessionAware ? new SystemSettings(workspace.api) : null;
  const repaymentSettings=workspace?.sessionAware?new RepaymentSettings(workspace.api):null;
  const conversations = workspace?.sessionAware ? new ConversationWorkspace(workspace.api) : null;
  conversations?.setLanguage(settings.language);
  const readState=workspace?.sessionAware?new ConversationReadState(workspace.api,()=>{syncReadBadges();positionReadViewport();}):null;
  const readViewport=new ConversationReadViewport();
  const selectedReadChat=()=>page==='messages'?conversations?.selected?.id??null:null;
  const notifications=workspace?.sessionAware?new NotificationSettings(workspace.api,()=>renderWorkspace()):null;
  const notificationSound=workspace?.sessionAware?new NotificationSound(document,workspace.api,selectedReadChat):null;
  const addressedUpdates=workspace?.sessionAware?new AddressedUpdates(document,workspace.api):null;
  function syncReadScope():void{
    const admitted=Boolean(workspace?.connected&&workspace.capabilities?.support&&!addressedUpdates?.reconcilingGeneration);
    const chat=admitted?selectedReadChat():null;
    readViewport.reset(chat);
    if(readState?.select(admitted,chat,workspace?.synchronizationScope)){
      readViewport.clearObservation();
      void readState.refresh();
    }
  }
  // Read counts update in place. Do not rebuild other screens, open filters, or drafts.
  function syncReadBadges(preserveScroll=true):void{
    const header=content.querySelector<HTMLElement>('.workspace-header'),scroll=document.scrollingElement;
    const before=header?.getBoundingClientRect().height??0,top=scroll?.scrollTop??0;
    const label=unreadLabel(settings.language);
    function update(control:HTMLElement|null,count:number,attribute:string):void{
      if(!control)return;
      let badge=control.querySelector<HTMLElement>(`[${attribute}]`);
      if(count<=0){badge?.remove();return;}
      if(!badge){badge=document.createElement('span');badge.className='unread-chat-badge';badge.setAttribute(attribute,'');const arrow=control.querySelector('.support-dialog-arrow');control.insertBefore(badge,arrow);}
      if(badge.textContent!==String(count))badge.textContent=String(count);
      const aria=`${label}: ${count}`;if(badge.getAttribute('aria-label')!==aria)badge.setAttribute('aria-label',aria);
    }
    update(content.querySelector<HTMLElement>('[data-action="dialogs"]'),readState?.count??0,'data-unread-dialogs');
    const counts=new Map(readState?.groups.map(item=>[item.chatId,item.unreadCount])??[]);
    for(const row of content.querySelectorAll<HTMLElement>('[data-dialog]'))update(row,counts.get(row.dataset.dialog??'')??0,'data-unread-chat');
    if(preserveScroll&&header&&scroll&&top>0){const delta=header.getBoundingClientRect().height-before;if(delta)scroll.scrollTop=top+delta;}
    syncConversationJump();
  }
  function syncConversationJump():void{
    const jump=content.querySelector<HTMLButtonElement>('[data-jump-latest]'),count=readState?.groups.find(value=>value.chatId===selectedReadChat())?.unreadCount??0;
    const history=content.querySelector<HTMLElement>('[data-conversation-history]');
    if(jump&&history)syncHistoryJump(history,jump,readState?.snapshot??null,settings.language,count);
  }
  function positionReadViewport():void{
    const history=content.querySelector<HTMLElement>('[data-conversation-history]'),chat=selectedReadChat();
    if(history&&chat){readViewport.position(history,chat,readState?.snapshot??null,Boolean(conversations&&!conversations.loading&&!conversations.status&&!conversations.readErrors.has('chat_history')));syncConversationJump();}
  }
  const activity=workspace?.sessionAware?new ActivityWorkspace(workspace.api):null;
  const inboxRow=(id:string|null)=>id?[...content.querySelectorAll<HTMLElement>('[data-inbox-event]')].find(row=>row.dataset.inboxEvent===id):undefined;
  function openLinkedSupport(id:string,origin:Page,visit:number):void{
    if(page!==origin||visit!==pageVisit||!workspace?.connected||!workspace.capabilities?.support||!conversations||conversations.busy||conversations.pending?.command.type==='support')return;
    if(origin==='inbox'){
      const eventId=activity?.resourceEventId??null,scroll=document.scrollingElement,row=inboxRow(eventId);
      inboxReturn={eventId,top:scroll?.scrollTop??0,left:scroll?.scrollLeft??0,offset:row?.getBoundingClientRect().top??null,disclosures:[...content.querySelectorAll<HTMLDetailsElement>('[data-inbox-technical][open]')].map(value=>value.dataset.inboxTechnical!)};
    }else inboxReturn=null;
    page='messages';render();void conversations.open(id);renderWorkspace();
  }
  function backFromConversation():void{
    if(!conversations||conversations.busy||conversations.pending?.command.type==='support')return;
    const target=inboxReturn;inboxReturn=null;
    if(!target||!workspace?.connected||page!=='messages'){conversations.leave();return;}
    page='inbox';conversations.leave();render();renderWorkspace();
    for(const details of content.querySelectorAll<HTMLDetailsElement>('[data-inbox-technical]'))details.open=target.disclosures.includes(details.dataset.inboxTechnical!);
    const scroll=document.scrollingElement,row=inboxRow(target.eventId);
    if(scroll){scroll.scrollLeft=target.left;scroll.scrollTop=target.top;if(row&&target.offset!==null&&target.top>0)scroll.scrollTop+=row.getBoundingClientRect().top-target.offset;}
  }
  let repaymentNavigation:{chatId:string;requestId:string;masterId:string;pending:boolean;status:UiKey|null;controller:AbortController}|null=null;
  const canNavigateRepayment=()=>Boolean(workspace?.connected&&workspace.capabilities?.support&&workspace.capabilities?.finance);
  async function goLinkedRepayment():Promise<void>{
    const dialog=conversations?.selected;
    if(!canNavigateRepayment()||page!=='messages'||!activity||!conversations||conversations.busy||conversations.loading||conversations.pending||activity.busy||activity.pending||repaymentNavigation?.pending||dialog?.context!=='support'||dialog.basis!=='repayment'||dialog.userRole!=='master'||!dialog.basisId||!dialog.counterpartId)return;
    const attempt={chatId:dialog.id,requestId:dialog.basisId,masterId:dialog.counterpartId,pending:true,status:null as UiKey|null,controller:new AbortController()};
    repaymentNavigation=attempt;renderWorkspace();
    const opened=await activity.chooseRequest(attempt.requestId,{chatId:attempt.chatId,masterId:attempt.masterId,signal:attempt.controller.signal});
    if(repaymentNavigation!==attempt)return;
    if(!canNavigateRepayment()||page!=='messages'||conversations.selected?.id!==attempt.chatId||conversations.selected.basisId!==attempt.requestId||conversations.selected.counterpartId!==attempt.masterId){repaymentNavigation=null;renderWorkspace();return;}
    if(!opened){attempt.pending=false;attempt.status=activity.status??'repaymentUnavailable';renderWorkspace();return;}
    repaymentNavigation=null;page='finance';preview?.close();render();renderWorkspace();
  }
  const audit=workspace?.sessionAware?new AuditWorkspace(workspace.api):null;
  const administration=workspace?.sessionAware?new AdministrationWorkspace(workspace.api):null;
  root.replaceChildren(main);

  function render(): void {
    const language = settings.language;
    document.documentElement.lang = language;
    document.title = text(language, 'adminTitle');
    title.textContent = workspace ? uiText(language, page === 'settings' ? 'systemSettings' : page === 'messages' ? 'dialogs' : page==='finance'?'finance':page==='inbox'?'platformInbox':page==='audit'?'auditDiagnostics':page==='administration'?'administration':'catalogTitle') : text(language, 'foundation');
    description.textContent = workspace ? text(language, 'adminTitle') : text(language, 'description');
    brand.textContent = workspace ? text(language, 'adminTitle') : 'Helpy';
    description.hidden = Boolean(workspace);
    select.setAttribute('aria-label', text(language, 'language'));
    select.value = language;
    globe.setAttribute('aria-label', text(language, 'language'));
    warning.textContent = settings.storageUnavailable ? text(language, 'preferenceUnavailable') : ''; warning.hidden = !settings.storageUnavailable;
  }
  function change(): void {
    if (isLanguage(select.value)) {
      settings.select(select.value);
      workspace?.api.setInterfaceLanguage?.(settings.language);
      invalidateTranslation();
      render();
      preview?.setLanguage(settings.language);
      conversations?.setLanguage(settings.language);
      picker.open = false;
      renderWorkspace();
    }
  }
  select.addEventListener('change', change);
  select.addEventListener('click', () => { picker.open = false; });
  picker.addEventListener('keydown', event => { if (event.key === 'Escape') { picker.open = false; globe.focus(); } });
  const closeLanguageOutside = (event: MouseEvent) => { if (event.target instanceof document.defaultView!.Node && !picker.contains(event.target)) picker.open = false; };
  document.addEventListener('click', closeLanguageOutside);
  let selected: CatalogRevision | null = null;
  let structuredDraft: CatalogRevision | null = null;
  let editor = '';
  let dirty = false;
  let generation = 0;
  let translationOriginal = '', sourceLocale: Language = languages[0], targetLocale: Language = languages[1], translationSuggestion = '', translationFailed = false;
  let translating = false, translationFlight = 0;
  let refreshTranslationUi: (() => void) | null = null;
  let refreshEditorLabels: (() => void) | null = null;
  let suggestionTarget: { textId: string; locale: Language; fingerprint: string } | null = null;
  function invalidateTranslation(): void { generation++; translationSuggestion = ''; translationFailed = false; suggestionTarget = null; }
  function clearEditorContext(): void {
    translationOriginal = '';
    delete editorSelection.category; delete editorSelection.entity; delete editorSelection.scenario; delete editorSelection.collection;
    delete editorSelection.id; delete editorSelection.textIds; delete editorSelection.opened; delete editorSelection.focusTextId; delete editorSelection.textLabels;
    textSelection = '';
  }
  function resetSelection(next: CatalogRevision | null): void {
    if (selected) workspace?.discardCandidate(selected);
    invalidateTranslation();
    selected = next; structuredDraft = null; clearEditorContext();
    editor = next ? JSON.stringify(next, null, 2) : ''; dirty = false;
    preview?.close();
    renderWorkspace();
  }
  async function retryRecovery(operationId:string):Promise<void>{
    if(!workspace||workspace.busy)return;const value=workspace.recovered.find(value=>value.operationId===operationId);if(!value)return;
    if(workspace.pending?.operationId===operationId){await workspace.retry();return;}
    const area=commandArea(value.command),scope=generation;
    if(area==='repayment_settings'&&repaymentSettings){page='settings';render();renderWorkspace();await repaymentSettings.load();if(scope!==generation)return;if(repaymentSettings.restorePending(value))await repaymentSettings.retry();}
    else if(area==='settings'&&systemSettings){
      if(systemSettings.busy||systemSettings.dirty&&systemSettings.pending?.operationId!==operationId)return;
      page='settings';render();renderWorkspace();await systemSettings.load();if(scope!==generation||!systemSettings.view)return;
      if(systemSettings.restorePending(value))await systemSettings.retry();
    }else if(area==='support'&&conversations){
      if(conversations.busy||conversations.draft&&conversations.pending?.operationId!==operationId)return;
      page='messages';render();renderWorkspace();if(await conversations.restorePending(value)){if(scope!==generation)return;await conversations.retry();}
    }else if(area==='finance'&&activity){
      page='finance';render();renderWorkspace();await activity.retry(value);
    }else if(area==='notifications'||area==='resolution'){
      page='inbox';render();renderWorkspace();await workspace.retryRecovered(operationId);
    }else{
      if(dirty)return;
      if(value.command.type==='save_catalog'){clearEditorContext();selected=structuredClone(value.command.draft);structuredDraft=selected;editor=JSON.stringify(selected,null,2);dirty=true;}
      page='catalog';render();await workspace.retryRecovered(operationId);
    }
    if(scope===generation)await workspace.refresh(true);
  }
  function normalizeApprovals(value: CatalogRevision): void {
    const baseline = selected;
    for (const item of value.texts) {
      const previous = baseline?.texts.find(text => text.id === item.id);
      const changed = !previous || item.meaning !== previous.meaning ||
        Object.keys({ ...previous.editions, ...item.editions }).some(locale => item.editions[locale]?.text !== previous.editions[locale]?.text);
      for (const [locale, edition] of Object.entries(item.editions)) {
        (item.editions as Record<string, typeof edition>)[locale] = {
          ...edition, approvedBy: changed ? null : previous?.editions[locale]?.approvedBy ?? null,
        };
      }
    }
  }
  function updateDraftActions(value: CatalogRevision, scope: HTMLElement = content): void {
    const valid = validDraft(value);
    for (const control of scope.querySelectorAll<HTMLButtonElement>('[data-action="saveDraft"], [data-action="preview"]')) {
      control.disabled = control.dataset.action === 'preview' && preview?.visible ? false : !valid || workspace!.busy || workspace!.pending !== null || !selected || !workspace!.previewable(selected);
    }
    const error = scope.querySelector<HTMLElement>('[data-draft-validation]');
    if (error) error.hidden = valid;
  }
  function edited(): void {
    dirty = true;
    if (structuredDraft) updateDraftActions(structuredDraft);
    const status = content.querySelector('[role="status"]'); if (status) status.textContent = '';
    try { const value: unknown = JSON.parse(editor); if (validDraft(value)) preview?.update(value, true); else preview?.close(); } catch { preview?.close(); }
    for (const control of content.querySelectorAll<HTMLButtonElement>('[data-action="approveText"], [data-action="approveSet"], [data-action="publish"], [data-action="createDraft"], [data-draft-select]')) control.disabled = true;
    const heading = content.querySelector('[data-editor-heading]');
    if (heading && selected) heading.textContent = `${uiText(settings.language, 'draft')} · ${uiText(settings.language, 'version')} ${selected.version} · ${uiText(settings.language, 'sequence')} ${selected.sequence} · ${uiText(settings.language, 'unsaved')}`;
    if (heading && !content.querySelector('[data-action="reloadServer"]') && workspace?.drafts.some(draft => draft.id === selected?.id && draft.version === selected?.version)) {
      const cancel = document.createElement('button'); cancel.type = 'button';
      const latest = workspace?.drafts.find(draft => draft.id === selected?.id && draft.version === selected?.version);
      cancel.dataset.action = latest ? 'reloadServer' : 'cancel';
      cancel.textContent = uiText(settings.language, latest ? 'reloadServer' : 'cancel');
      cancel.onclick = () => { if (document.defaultView!.confirm(uiText(settings.language, 'confirmReload'))) resetSelection(latest ?? null); };
      heading.before(cancel);
    }
    if (structuredDraft) for (const marker of content.querySelectorAll<HTMLElement>('[data-approval-locale]')) {
      const item = structuredDraft.texts.find(text => text.id === textSelection);
      marker.textContent = uiText(settings.language, item?.editions[marker.dataset.approvalLocale!]?.approvedBy ? 'approved' : 'notApproved');
    }
  }
  let lastRender = '';
  let retainedControls=false;
  let renderedLanguage=settings.language;
  const accessScope=()=>JSON.stringify([workspace?.connected,workspace?.capabilities,workspace?.administrativeLevel]);
  let renderedAccess=accessScope();
  let renderedPolicyDraft=systemSettings?.draft;
  let renderedPage:string=page;
  let lastSentRevision=0;
  let mediaContext='';
  const renderSnapshot = () => JSON.stringify([page,settings.language,[...explicitRefreshes.keys()],workspace,systemSettings,repaymentSettings,conversations,activity,audit,administration,notifications,
    selected,structuredDraft,editor,dirty,editorSelection,textSelection,translationOriginal,sourceLocale,targetLocale,translationSuggestion,translationFailed,translating,repaymentNavigation,administration?.acceptsCredential(administration.secret),administration?.acceptsCredential(administration.proof),administration?.canVerifyEmail],
    (key,value:unknown) => {
      if(['api','listeners','reading','readingContext','generation','epoch','revision','resourceRevision','explicitResourceRead','readGeneration','session','fetching','loadingPromise','translationFlight','savingDraft','checkpoints','proof','secret'].includes(key))return undefined;
      if(value instanceof Map)return [...value];if(value instanceof Set)return [...value];
      if(value instanceof Uint8Array)return {bytes:value.length};
      return value;
    });
  content.addEventListener('input',()=>{lastRender=renderSnapshot();});
  content.addEventListener('change',()=>{lastRender=renderSnapshot();});
  function renderWorkspace(): void {
    conversations?.setTranslationScope(Boolean(workspace?.connected && workspace.capabilities?.support && page==='messages'),
      workspace?.connected && page==='inbox' ? activity?.resource?.supportRequest?.id??null : null);
    syncReadScope();
    if(lastRender===renderSnapshot()){syncReadBadges();positionReadViewport();return;}
    if(renderedPage!==page){pageVisit++;if(page!=='messages')inboxReturn=null;if(administration){administration.secret='';administration.proof='';}}
    // Stable ancestry includes record IDs. It covers nested panels, disclosures
    // and controls on every page, including chat and newly added sections.
    const selectorFor=(element:Element):string=>{
      const attributes=[...element.attributes].filter(attribute=>
        attribute.name.startsWith('data-')&&!['data-state','data-deadline','data-follow-end'].includes(attribute.name)||['id','name','lang'].includes(attribute.name));
      const own=element.tagName.toLowerCase()+attributes.map(attribute=>`[${attribute.name}=${JSON.stringify(attribute.value)}]`).join('');
      const parent=element.parentElement;
      const index=parent?[...parent.children].filter(child=>child.tagName===element.tagName).indexOf(element)+1:1;
      return (parent&&parent!==content?selectorFor(parent)+' > ':'')+own+(attributes.length?'':`:nth-of-type(${index})`);
    };
    const details=[...content.querySelectorAll('details')].map(element=>({selector:selectorFor(element),open:element.open}));
    const visibleSecrets=[...content.querySelectorAll<HTMLInputElement>('input[data-secret-field][type="text"]')].map(input=>({selector:selectorFor(input),value:input.value}));
    const panels=[...content.querySelectorAll<HTMLElement>('*')].filter(element=>element.scrollTop||element.scrollLeft)
      .map(element=>({selector:selectorFor(element),top:element.scrollTop,left:element.scrollLeft}));
    const focused=document.activeElement,focus=focused&&content.contains(focused)?selectorFor(focused):null;
    const text=focused instanceof document.defaultView!.HTMLTextAreaElement||focused instanceof document.defaultView!.HTMLInputElement?focused:null;
    const range=text&&text.selectionStart!==null?[text.selectionStart,text.selectionEnd,text.selectionDirection] as const:null;
    const scroll=document.scrollingElement,top=scroll?.scrollTop??0,left=scroll?.scrollLeft??0;
    const headerHeight=content.querySelector<HTMLElement>('.workspace-header')?.getBoundingClientRect().height??0;
    const history=content.querySelector<HTMLElement>('[data-conversation-history]');
    const sent=conversations!==null&&conversations.sentRevision!==lastSentRevision;
    const followEnd=sent||!history||(history.scrollHeight>history.clientHeight?history.scrollHeight-history.clientHeight-history.scrollTop<32:history.scrollTop===0);
    const historyAnchor=history&&!followEnd?Array.from(history.querySelectorAll<HTMLElement>(':scope > [data-message]')).find(row=>row.getBoundingClientRect().bottom>history.getBoundingClientRect().top):undefined;
    const anchorId=historyAnchor?.dataset.message,anchorOffset=historyAnchor&&history?historyAnchor.getBoundingClientRect().top-history.getBoundingClientRect().top:null;
    if(conversations)lastSentRevision=conversations.sentRevision;
    const connected=workspace?.connected,capabilities=JSON.stringify(workspace?.capabilities),oldPage=renderedPage;
    if(oldPage!==page){
      if(focused instanceof document.defaultView!.HTMLElement&&content.contains(focused))focused.blur();
      if(scroll){scroll.scrollTop=0;scroll.scrollLeft=0;}
    }
    try{
      retainedControls=renderedAccess===accessScope()&&oldPage===page&&renderedLanguage===settings.language;
      if(retainedControls)renderWithStableControls(content,['.inbox-filters','[data-audit-filter]','.finance-selection','.repayment-form','[data-threshold]','[data-repayment-settings]',...(renderedPolicyDraft===systemSettings?.draft?[...new Set(Object.values(policyFieldDefinitions).map(field=>field.group))].map(group=>`[data-policy-group="${group}"]`):[])],drawWorkspace);
      else drawWorkspace();
      // Restore scroll only after all navigation badges are in their final layout.
      syncReadBadges(false);
    }finally{
      retainedControls=false;renderedLanguage=settings.language;renderedPolicyDraft=systemSettings?.draft;
      if(renderedAccess===accessScope()&&connected===workspace?.connected&&capabilities===JSON.stringify(workspace?.capabilities)&&oldPage===page){
        for(const value of details){const next=content.querySelector<HTMLDetailsElement>(value.selector);if(next)next.open=value.open;}
        for(const value of visibleSecrets){const next=content.querySelector<HTMLInputElement>(value.selector);if(next?.type==='password'&&next.value===value.value)next.parentElement?.querySelector<HTMLButtonElement>('.password-toggle')?.click();}
        if(focus&&!sent){const next=content.querySelector<HTMLElement>(focus);if(next&&!next.hasAttribute('disabled')){
          next.focus({preventScroll:true});
          if(range&&(next instanceof document.defaultView!.HTMLInputElement||next instanceof document.defaultView!.HTMLTextAreaElement)&&next.value===text?.value)next.setSelectionRange(range[0],range[1],range[2]??undefined);
        }}
        for(const value of panels){const next=content.querySelector<HTMLElement>(value.selector);if(next){next.scrollTop=value.top;next.scrollLeft=value.left;}}
        if(scroll){const height=content.querySelector<HTMLElement>('.workspace-header')?.getBoundingClientRect().height??headerHeight;scroll.scrollTop=top>0?top+height-headerHeight:0;scroll.scrollLeft=left;}
        const nextHistory=content.querySelector<HTMLElement>('[data-conversation-history]');if(nextHistory){nextHistory.dataset.followEnd=String(followEnd);if(followEnd)nextHistory.scrollTop=nextHistory.scrollHeight;else if(anchorId&&anchorOffset!==null){const anchor=Array.from(nextHistory.querySelectorAll<HTMLElement>(':scope > [data-message]')).find(row=>row.dataset.message===anchorId);if(anchor)nextHistory.scrollTop+=anchor.getBoundingClientRect().top-nextHistory.getBoundingClientRect().top-anchorOffset;}nextHistory.onscroll=()=>{nextHistory.dataset.followEnd=String(nextHistory.scrollHeight-nextHistory.clientHeight-nextHistory.scrollTop<32);readViewport.clearObservation();syncConversationJump();};}
      }
      if(oldPage!==page&&scroll){scroll.scrollTop=0;scroll.scrollLeft=0;}
      lastRender=renderSnapshot();
      renderedAccess=accessScope();
      renderedPage=page;
      positionReadViewport();
    }
  }
  function foregroundBusy():boolean{
    switch(page){
      case 'catalog':return Boolean(workspace?.loading||workspace?.busy);
      case 'settings':return Boolean(systemSettings?.loading||systemSettings?.busy||notifications?.busy);
      case 'messages':return Boolean(conversations?.loading||conversations?.busy);
      case 'finance':case 'inbox':return Boolean(activity?.busy);
      case 'audit':return Boolean(audit?.busy);
      case 'administration':return Boolean(administration?.busy||administration?.readStatus==='loading');
    }
  }
  async function refreshPage():Promise<void>{
    if(!workspace?.connected||workspace.busy||explicitRefreshes.has(page)||foregroundBusy())return;
    const origin=page,request={};explicitRefreshes.set(origin,request);renderWorkspace();
    try{
      switch(origin){
        case 'administration':await administration?.load();break;
        case 'audit':await audit?.load();break;
        case 'finance':case 'inbox':await activity?.load(origin);break;
        case 'settings':await Promise.allSettled([
          ...(workspace.capabilities?.policy&&systemSettings?[systemSettings.load()]:[]),
          ...(workspace.capabilities?.repaymentSettings&&repaymentSettings?[repaymentSettings.load()]:[]),
          ...(notifications&&notifications.status!=='unsaved'?[notifications.load()]:[])
        ]);break;
        case 'messages':await Promise.allSettled([workspace.refresh(),conversations?.load()]);break;
        case 'catalog':await workspace.refresh();break;
      }
    }finally{if(explicitRefreshes.get(origin)===request){explicitRefreshes.delete(origin);renderWorkspace();}}
  }
  function drawWorkspace(): void {
    if (!workspace) return;
    if(repaymentNavigation&&(!canNavigateRepayment()||page!=='messages'||conversations?.selected?.id!==repaymentNavigation.chatId||conversations.selected.basisId!==repaymentNavigation.requestId||conversations.selected.counterpartId!==repaymentNavigation.masterId)){repaymentNavigation.controller.abort();repaymentNavigation=null;}
    accessLevel.hidden=!workspace.connected||!workspace.administrativeLevel;accessLevel.textContent=workspace.administrativeLevel?uiText(settings.language,workspace.administrativeLevel==='superadmin'?'superadmin':'administrator'):'';
    const nextMediaContext=JSON.stringify([workspace.connected,page,page==='messages'?conversations?.selected?.id:page==='inbox'?activity?.resource?.id:null,workspace.capabilities?.support]);
    if (mediaContext!==nextMediaContext || !workspace.connected || !workspace.capabilities?.support) releaseConversationMedia(content);
    else if(conversations){
      const request=activity?.resource?.supportRequest;
      const allowed=page==='inbox'?new Set(request?.status!=='withdrawn'?request?.photoIds??[]:[]):null;
      synchronizePrivatePhotos(content,allowed?new Map([...conversations.photos].filter(([id])=>allowed.has(id))):conversations.photos);
    }
    mediaContext=nextMediaContext;
    const language = settings.language, t = (key: UiKey) => uiText(language, key);
    const translationWasOpen = content.querySelector<HTMLDetailsElement>('.translation-disclosure')?.open ?? false;
    refreshTranslationUi = null; refreshEditorLabels = null;
    if(!retainedControls)content.replaceChildren();
    const element = <K extends keyof HTMLElementTagNameMap>(name: K, label?: string): HTMLElementTagNameMap[K] => {
      const value = document.createElement(name); if (label) value.textContent = label; return value;
    };
    const button = (key: UiKey, action: () => void, parent: HTMLElement = content) => {
      const control = element('button', t(key)); control.type = 'button';
      control.disabled = key !== 'disconnect' && (workspace.busy || workspace.pending !== null && key !== 'retry') || dirty && ['approveText', 'approveSet', 'publish', 'createDraft'].includes(key);
      control.dataset.action = key;
      control.addEventListener('click',()=>{if(control.getAttribute('aria-current')==='page'&&(foregroundBusy()||explicitRefreshes.has(page)))return;action();}); parent.append(control); return control;
    };
    const status = element('p', workspace.loading ? t('loading') : workspace.status ? t(workspace.status === 'saved' ? workspace.success ?? 'saved' : workspace.status) : '');
    status.setAttribute('role', 'status'); status.className = 'operation-status';
    status.dataset.state = workspace.status === 'saved' ? 'success' : workspace.status ? 'error' : 'neutral';
    const header = element('section'); header.className = 'workspace-header'; content.append(header);
    if (!workspace.connected) {
      const form = element('form'), token = element('input'), tokenLabel = element('label', t('sessionToken'));
      token.type = 'password'; token.autocomplete = 'off'; token.id = 'session-token'; tokenLabel.htmlFor = token.id;
      const connect = element('button', t('connect')); connect.type = 'submit';
      const controls = element('div'); controls.className = 'session-access-controls';
      controls.append(token); passwordToggle(controls, token, language); controls.append(connect);
      form.append(tokenLabel, controls); form.addEventListener('submit', event => { event.preventDefault(); generation++; selected = null; editor = ''; void workspace.connect(token.value); token.value = ''; });
      content.append(status, form); return;
    }
    button('disconnect', () => { const pending=workspace.pending||workspace.recovered.length||conversations?.pending||systemSettings?.pending; if ((dirty || systemSettings?.dirty || conversations?.draft || pending) && !document.defaultView!.confirm((pending?t('mutationUncertain')+'\n':'')+t('confirmSignOut'))) return; generation++; selected = null; editor = ''; workspace.disconnect(); }, header);
    const refresh=button('refresh',()=>{void refreshPage();},header);
    if(explicitRefreshes.has(page)||foregroundBusy()){refresh.disabled=true;refresh.setAttribute('aria-busy','true');}
    if (workspace.recovered.length) {
      const recovery = element('section'); recovery.className = 'command-recovery'; recovery.dataset.commandRecovery = ''; recovery.append(element('p',t('mutationUncertain')));
      for (const value of workspace.recovered) {
        const row = element('div'), area = commandArea(value.command);
        row.dataset.recoveredOperation = value.operationId;
        row.append(element('strong',t(area==='settings'?'systemSettings':area==='support'?'supportChat':area==='finance'?'finance':'catalogTitle')));
        if(value.command.type==='receive_repayment'||value.command.type==='agree_repayment')row.append(element('p',`${value.command.requestId}: ${value.command.amount} THB`));
        if (value.command.type==='message') row.append(element('p',value.command.original.length>2000?value.command.original.slice(0,2000)+'...':value.command.original));
        const retry = button('retry',()=>{void retryRecovery(value.operationId);},row); retry.disabled ||= workspace.loading || workspace.busy || workspace.pending!==null&&workspace.pending.operationId!==value.operationId || area==='catalog'&&dirty&&workspace.pending?.operationId!==value.operationId || area==='settings'&&Boolean(systemSettings?.busy||systemSettings?.dirty&&systemSettings.pending?.operationId!==value.operationId) || area==='support'&&Boolean(conversations?.busy||conversations?.draft&&conversations.pending?.operationId!==value.operationId);
        recovery.append(row);
      }
      content.append(recovery);
    }
    if (systemSettings) {
      if (workspace.capabilities?.catalog) button('catalogTitle', () => { page = 'catalog'; render(); renderWorkspace(); }, header);
      button('systemSettings', () => {
        page='settings';preview?.close();render();
        if(workspace.capabilities?.policy)void systemSettings.load();
        renderWorkspace();
        if(workspace.capabilities?.repaymentSettings)void repaymentSettings?.load();
        void notifications?.load(true);
      },header);
      if (workspace.capabilities?.support) button('dialogs', () => { page = 'messages'; preview?.close(); render(); renderWorkspace(); void conversations?.load(); }, header);
      if(workspace.capabilities?.finance)button('finance',()=>{page='finance';preview?.close();render();renderWorkspace();void activity?.load('finance');},header);
      if(workspace.capabilities?.audit)button('auditDiagnostics',()=>{page='audit';preview?.close();render();renderWorkspace();void audit?.load();},header);
      button('platformInbox',()=>{page='inbox';preview?.close();render();renderWorkspace();void activity?.load('inbox');void administration?.load();},header);
      if(workspace.capabilities?.administration)button('administration',()=>{page='administration';preview?.close();render();renderWorkspace();void administration?.load();},header);
      if(page==='catalog'&&!workspace.capabilities?.catalog)page=firstPage();
      const navKey={catalog:'catalogTitle',settings:'systemSettings',messages:'dialogs',finance:'finance',inbox:'platformInbox',audit:'auditDiagnostics',administration:'administration'}[page];
      for(const control of header.querySelectorAll<HTMLButtonElement>('[data-action]'))if(control.dataset.action===navKey)control.setAttribute('aria-current','page');
      for(const [key,count] of [['dialogs',workspace.work?.support],['finance',workspace.work?.finance],['platformInbox',workspace.work?.inbox]] as const){
        const control=header.querySelector<HTMLButtonElement>(`[data-action="${key}"]`);if(control&&count!==undefined&&count!==null&&count>0){const badge=element('span',String(count));badge.className='work-badge';badge.setAttribute('aria-label',`${t('needsAction')}: ${count}`);control.append(badge);}
      }
      if(page==='audit'){preview?.close();render();if(!audit||!workspace.capabilities?.audit)content.append(element('p',t('accessDenied')));else renderAudit(content,audit,language);return;}
      if(page==='administration'){preview?.close();render();if(!administration||!workspace.capabilities?.administration)content.append(element('p',t('accessDenied')));else renderAdministration(content,administration,language);return;}
      if(page==='finance'||page==='inbox'){
        preview?.close();render();if(!activity||page==='finance'&&!workspace.capabilities?.finance)content.append(element('p',t('accessDenied')));
        else {const origin=page,visit=pageVisit;renderActivity(content,activity,language,page,workspace.capabilities?.policy===true,workspace.capabilities?.support?id=>openLinkedSupport(id,origin,visit):undefined,{...(administration?{administration}:{}),...(conversations?{conversations}:{}),supervisor:workspace.administrativeLevel==='superadmin',finance:workspace.capabilities?.finance===true,support:workspace.capabilities?.support===true,resolution:workspace.capabilities?.resolution===true,goFinance:id=>{page='finance';render();renderWorkspace();void activity.chooseRequest(id);}});}return;
      }
      if(page==='settings'){
        preview?.close();render();
        if(workspace.capabilities?.policy){
          renderSystemSettings(content,systemSettings,language);
          // Do not display lower sections as the initial view while the primary policy is unresolved.
          if(!systemSettings.view&&(systemSettings.loading||!systemSettings.status&&!systemSettings.busy))return;
        }
        if(workspace.capabilities?.repaymentSettings&&repaymentSettings)renderRepaymentSettings(content,repaymentSettings,language);
        if(notifications)renderNotificationSettings(content,notifications,language);
        return;
      }
      if (page === 'messages') { preview?.close(); render(); if (!workspace.capabilities?.support || !conversations) content.append(element('p', t('accessDenied'))); else renderConversations(content, conversations, language, canNavigateRepayment()&&activity?{open:()=>{void goLinkedRepayment();},disabled:activity.busy||Boolean(activity.pending)||Boolean(repaymentNavigation?.pending),status:repaymentNavigation?.pending?'loading':repaymentNavigation?.status??null}:undefined,workspace.api.acknowledgeRead?readState?.groups:undefined,backFromConversation); return; }
      if (!workspace.capabilities?.catalog) { content.append(element('p', t('accessDenied'))); return; }
    }
    if (workspace.pending) button('retry', () => { void workspace.retry(); }, header);
    const catalogStatus=appendActionStatus(content,language,workspace.loading||workspace.busy?'loading':workspace.status==='saved'?workspace.success??'saved':workspace.status,['loading','saved','unsaved','conflict','mutationUncertain','loadFailed','accessDenied','invalidInput']);
    catalogStatus.classList.add('operation-status');
    if(workspace.status==='saved'&&!workspace.busy&&!workspace.loading)catalogStatus.dataset.state='success';
    const published = element('p', `${t('published')} · ${workspace.current ? `${t('version')} ${workspace.current.version}` : t('noConfiguration')}`); content.append(published);

    if (workspace.current && !selected) {
      const overview = element('details'); overview.className = 'published-overview';
      overview.append(element('summary', `${t('categories')} (${workspace.current.categories.length})`));
      const list = element('ul');
      for (const category of workspace.current.categories) list.append(element('li', workspace.current.texts.find(text => text.id === category.title)?.editions[language]?.text ?? t('invalidInput')));
      overview.append(list); content.append(overview);
    }
    if (selected) content.append(element('p', t('finishDraft')));
    else button('createDraft', () => { if (dirty) return; invalidateTranslation(); selected = workspace.candidate(); clearEditorContext(); editor = JSON.stringify(selected, null, 2); dirty = true; renderWorkspace(); });
    if(workspace.drafts.length){
      const drafts=element('details');drafts.className='published-overview';drafts.dataset.catalogDrafts='';
      drafts.append(element('summary',`${t('draft')} (${workspace.drafts.length})`));
      const list=element('div');list.className='object-list long-list';drafts.append(list);content.append(drafts);
      for(const draft of workspace.drafts){
        const open=element('button',`${t('version')} ${draft.version} / ${draft.sequence}`);open.type='button';
        open.dataset.draftSelect='';open.disabled=workspace.busy||workspace.pending!==null||dirty;
        open.setAttribute('aria-pressed',String(selected?.id===draft.id&&selected.version===draft.version));
        open.addEventListener('click',()=>{if(dirty)return;invalidateTranslation();selected=draft;clearEditorContext();editor=JSON.stringify(draft,null,2);dirty=false;renderWorkspace();});list.append(open);
      }
    }
    if (!selected) return;
    const latest = workspace.drafts.find(draft => draft.id === selected!.id && draft.version === selected!.version);
    if (!dirty && !latest && !workspace.previewable(selected)) { selected = null; editor = ''; preview?.close(); return; }
    if (!dirty && (latest && latest.sequence !== selected.sequence || workspace.status === 'conflict')) {
      invalidateTranslation();
      selected = latest ?? null; editor = selected ? JSON.stringify(selected, null, 2) : ''; dirty = false; if (!selected) { preview?.close(); return; }
    }
    const eligible = workspace.previewable(selected);
    if (dirty && (!eligible || workspace.status === 'conflict')) {
      content.append(element('p', t('conflict')));
    }
    const toolbar = element('section'); toolbar.className = 'draft-toolbar'; content.append(toolbar);
    if (dirty && latest) button('reloadServer', () => { if (document.defaultView!.confirm(t('confirmReload'))) resetSelection(latest); }, toolbar);
    button('cancel', () => { if (!dirty || document.defaultView!.confirm(t('confirmDiscard'))) resetSelection(null); }, toolbar);
    const heading = element('h2', `${t('draft')} · ${t('version')} ${selected.version} · ${t('sequence')} ${selected.sequence} · ${t(dirty ? 'unsaved' : 'saved')}`); heading.dataset.editorHeading = ''; toolbar.prepend(heading);
    const save = button('saveDraft', () => { try { const value: unknown = JSON.parse(editor); if (validDraft(value)) void workspace.save(value, selected!); } catch { workspace.status = 'invalidInput'; renderWorkspace(); } }, toolbar); save.disabled ||= !eligible;
    let editable = selected;
    let validEditor = false;
    if (structuredDraft && JSON.stringify(structuredDraft, null, 2) === editor) { editable = structuredDraft; validEditor = true; }
    else try { const parsed: unknown = JSON.parse(editor); if (isModel(parsed, 'CatalogRevision')) { editable = parsed; validEditor = true; } } catch { /* Invalid typed state is rejected before preview or save. */ }
    if (!validEditor || editable.id !== selected.id || editable.version !== selected.version || editable.sequence !== selected.sequence || editable.status !== 'draft') { content.append(element('p', t('invalidInput'))); preview?.close(); return; }
    const previewButton = button('preview', () => { if (preview?.visible) preview.close(true); else if (validDraft(editable)) void preview?.open(editable, dirty, language); }, toolbar);
    previewButton.textContent = t(preview?.visible ? 'closePreview' : 'preview');
    previewButton.disabled ||= !eligible;
    toolbar.append(previewControls);
    const draftError = element('p', t('invalidInput')); draftError.dataset.draftValidation = ''; draftError.setAttribute('role', 'alert'); toolbar.append(draftError);
    updateDraftActions(editable, toolbar);
    if (validDraft(editable)) preview?.update(editable, dirty); else preview?.close();
    const editorLayout = element('div'); editorLayout.className = 'editor-layout'; content.append(editorLayout);
    const structured = element('section'); structured.className = 'catalog-editor'; editorLayout.append(structured);
    const textPanel = element('section'); textPanel.className = 'context-texts'; editorLayout.append(textPanel);
    editable = mountCatalogEditor(structured, editable, language, editorSelection, workspace.busy || workspace.pending !== null, (value, redraw) => {
      normalizeApprovals(value);
      const serialized = JSON.stringify(value, null, 2);
      if (serialized !== editor) { invalidateTranslation(); refreshTranslationUi?.(); structuredDraft = editable = value; editor = serialized; edited(); }
      if (redraw) renderWorkspace();
    }, refresh => { refreshEditorLabels = refresh; });
    structuredDraft = editable;
    const textPicker = element('select'), textPickerLabel = element('label', t('text')); textPicker.disabled = workspace.busy || workspace.pending !== null;
    const contextualTexts = editable.texts.filter(item => editorSelection.textIds?.includes(item.id));
    for (const item of contextualTexts) { const option = element('option', [editorSelection.textLabels?.[item.id], item.editions[language]?.text].filter(Boolean).join(' — ') || t('text')); option.value = item.id; textPicker.append(option); }
    if (editorSelection.focusTextId && contextualTexts.some(item => item.id === editorSelection.focusTextId)) {
      if (textSelection !== editorSelection.focusTextId) { textSelection = editorSelection.focusTextId; invalidateTranslation(); translationOriginal = ''; }
      delete editorSelection.focusTextId;
    }
    if (!contextualTexts.some(item => item.id === textSelection)) { textSelection = contextualTexts[0]?.id ?? ''; invalidateTranslation(); translationOriginal = ''; }
    textPicker.value = textSelection; textPicker.addEventListener('change', () => { textSelection = textPicker.value; invalidateTranslation(); translationOriginal = ''; renderWorkspace(); }); textPickerLabel.append(textPicker); if (contextualTexts.length) textPanel.append(textPickerLabel);
    for (const item of editable.texts.filter(item => item.id === textSelection)) {
      const section = element('fieldset'); section.append(element('legend', editorSelection.textLabels?.[item.id] || t('text')));
      for (const locale of languages) {
        const edition = item.editions[locale], input = element('textarea'), label = element('label', languageName(locale));
        input.value = edition?.text ?? ''; input.lang = locale; input.rows = 2; const marker = element('span', edition?.approvedBy ? t('approved') : t('notApproved')); marker.dataset.approvalLocale = locale; label.append(input, marker); section.append(label);
        input.disabled = workspace.busy || workspace.pending !== null;
        input.addEventListener('input', () => {
          try { const text = editable.texts.find(text => text.id === item.id);
            if (text) { invalidateTranslation(); updateTranslationControls(); (text.editions as Record<string, unknown>)[locale] = { text: input.value, revision: text.revision, approvedBy: null }; normalizeApprovals(editable); structuredDraft = editable; editor = JSON.stringify(editable, null, 2); edited(); refreshEditorLabels?.(); for (const option of textPicker.options) { const entry = editable.texts.find(text => text.id === option.value); if (entry) option.textContent = [editorSelection.textLabels?.[entry.id], entry.editions[language]?.text].filter(Boolean).join(' — ') || t('text'); } }
          } catch { workspace.status = 'invalidInput'; }
        });
        if (latest) {
          const approve = button('approveText', () => { void workspace.execute({ type: 'approve_text', key: `${latest.id}:${latest.version}`, textId: item.id, locale, sequence: latest.sequence, revision: item.revision }); }, section);
          approve.disabled ||= !eligible || Boolean(edition?.approvedBy) || !edition?.text.trim() || edition?.revision !== item.revision;
        }
      }
      textPanel.append(section);
    }
    if (latest) {
      const confirmation = element('input'); confirmation.id = 'approval-confirmation'; confirmation.type = 'checkbox'; confirmation.disabled = workspace.busy || workspace.pending !== null;
      const label = element('label', t('confirmApproval')); label.prepend(confirmation); content.append(label);
      const ready = latest.texts.every(item => languages.every(locale => {
        const edition = item.editions[locale]; return Boolean(edition?.text.trim()) && edition?.revision === item.revision;
      }));
      const approved = ready && latest.texts.every(item => languages.every(locale => Boolean(item.editions[locale]?.approvedBy)));
      const blocked = !eligible || dirty || workspace.busy || workspace.pending !== null;
      confirmation.disabled ||= blocked || !ready || approved;
      const approveAll = button('approveSet', () => {
        if (!approveAll.disabled && confirmation.checked) void workspace.execute({ type: 'approve_content_set', key: `${latest.id}:${latest.version}`, sequence: latest.sequence,
          revisions: latest.texts.map(text => ({ textId: text.id, revision: text.revision })), confirmed: true });
      });
      const updateApproval = () => { approveAll.disabled = blocked || !ready || approved || !confirmation.checked; };
      confirmation.onchange = updateApproval; updateApproval();
      const publish = button('publish', () => {
        if (publish.disabled) return;
        const dialog = element('dialog'), message = element('p', t('confirmPublish').replace('{version}', String(latest.version)));
        dialog.append(message);
        const cancel = button('cancel', () => dialog.remove(), dialog); cancel.disabled = false;
        const accept = button('publish', () => {
          dialog.remove();
          if (!dirty && workspace.previewable(latest) && !workspace.busy && !workspace.pending) void workspace.execute({ type: 'publish_catalog', key: `${latest.id}:${latest.version}`, sequence: latest.sequence });
        }, dialog); accept.disabled = false;
        dialog.addEventListener('cancel', () => dialog.remove());
        content.append(dialog);
        if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.open = true;
        cancel.focus();
      });
      publish.disabled ||= blocked || !approved;
    }
    const translation = element('fieldset'); translation.className = 'translation-assistant';
    const original = element('textarea'), originalLabel = element('label', t('original')); originalLabel.append(original); translation.append(originalLabel);
    original.value = translationOriginal;
    const source = element('select'), target = element('select');
    for (const locale of languages) for (const control of [source, target]) { const option = element('option', languageName(locale)); option.value = locale; control.append(option); }
    source.value = sourceLocale; target.value = targetLocale;
    const preventSameLocale = () => {
      if (sourceLocale === targetLocale) { targetLocale = languages.find(locale => locale !== sourceLocale)!; target.value = targetLocale; }
      for (const option of target.options) option.disabled = option.value === sourceLocale;
    };
    preventSameLocale();
    const detectLocale = (value: string): Language | null => {
      const detected = [/[\u0e00-\u0e7f]/u.test(value) ? 'th' : null, /\p{Script=Cyrillic}/u.test(value) ? 'ru' : null, /\p{Script=Latin}/u.test(value) ? 'en' : null].filter(isLanguage);
      return detected.length === 1 ? detected[0]! : null;
    };
    original.oninput = () => {
      translationOriginal = original.value;
      const detected = detectLocale(original.value);
      if (detected) { sourceLocale = detected; source.value = detected; preventSameLocale(); }
      invalidateTranslation(); updateTranslationControls();
    };
    source.onchange = () => { if (isLanguage(source.value)) { sourceLocale = source.value; preventSameLocale(); invalidateTranslation(); updateTranslationControls(); } };
    target.onchange = () => { if (isLanguage(target.value)) { targetLocale = target.value; preventSameLocale(); invalidateTranslation(); updateTranslationControls(); } };
    const sourceLabel = element('label', t('sourceLanguage')), targetLabel = element('label', t('targetLanguage')); sourceLabel.append(source); targetLabel.append(target); translation.append(sourceLabel, targetLabel);
    const useSource = element('button', t('useSelectedText')); useSource.type = 'button'; useSource.disabled = workspace.busy || workspace.pending !== null;
    useSource.onclick = () => { translationOriginal = editable.texts.find(item => item.id === textSelection)?.editions[sourceLocale]?.text ?? ''; original.value = translationOriginal; invalidateTranslation(); updateTranslationControls(); };
    translation.append(useSource);
    const suggestion = element('p');
    const fingerprint = () => JSON.stringify(editable.texts.find(item => item.id === textSelection));
    const suggestionCurrent = () => Boolean(suggestionTarget && suggestionTarget.textId === textSelection && suggestionTarget.locale === targetLocale && suggestionTarget.fingerprint === fingerprint());
    const translate = button('translate', () => {
      if (translate.disabled) return;
      invalidateTranslation(); translating = true;
      const current = generation, flight = ++translationFlight, chosen = settings.language;
      const context = { textId: textSelection, locale: targetLocale, fingerprint: fingerprint() };
      updateTranslationControls();
      void workspace.api.translate(original.value.trim(), source.value, target.value).then(value => {
        if (generation === current && chosen === settings.language && workspace.connected && context.fingerprint === fingerprint()) {
          translationSuggestion = value; translationFailed = false; suggestionTarget = context;
        }
      }).catch(() => {
        if (generation === current && chosen === settings.language && workspace.connected) translationFailed = true;
      }).finally(() => {
        if (flight === translationFlight) { translating = false; refreshTranslationUi?.(); }
      });
    }, translation);
    const apply = button('applyTranslation', () => {
      if (apply.disabled || !suggestionCurrent()) return;
      const item = editable.texts.find(text => text.id === textSelection);
      if (!item || !translationSuggestion.trim()) return;
      const existing = item.editions[targetLocale]?.text ?? '';
      if (existing === translationSuggestion) return;
      if (existing.trim() && !document.defaultView!.confirm(t('confirmReplaceTranslation'))) return;
      (item.editions as Record<string, unknown>)[targetLocale] = { text: translationSuggestion, revision: item.revision, approvedBy: null };
      normalizeApprovals(editable); structuredDraft = editable; editor = JSON.stringify(editable, null, 2); invalidateTranslation(); edited(); renderWorkspace();
    }, translation);
    function updateTranslationControls(): void {
      translate.disabled = workspace!.busy || workspace!.pending !== null || translating || !original.value.trim() || sourceLocale === targetLocale;
      suggestion.textContent = translationFailed ? t('loadFailed') : translationSuggestion;
      apply.hidden = !translationSuggestion.trim() || !suggestionCurrent();
      apply.disabled = apply.hidden || translating || workspace!.busy || workspace!.pending !== null;
    }
    translation.append(element('p', t('candidate')), suggestion); refreshTranslationUi = updateTranslationControls; updateTranslationControls();
    if (contextualTexts.length) { const disclosure = element('details'); disclosure.className = 'translation-disclosure'; disclosure.append(element('summary', t('translationDraft')), translation); disclosure.open = translationWasOpen || Boolean(translationSuggestion || translationFailed); textPanel.append(disclosure); }
  }
  let wasBusy = workspace?.busy ?? false;
  let wasConnected = workspace?.connected ?? false;
  let inboxPermissions=JSON.stringify([workspace?.administrativeLevel,workspace?.capabilities?.support,workspace?.capabilities?.finance,workspace?.capabilities?.resolution]);
  const unsubscribe = workspace?.subscribe(() => {
    const previousPage=page;
    notificationSound?.setActive(workspace.connected,workspace.synchronizationScope);
    addressedUpdates?.setActive(workspace.connected,workspace.synchronizationScope);
    if (!workspace.connected && !workspace.busy) { explicitRefreshes.clear();inboxReturn=null;generation++; page = 'catalog'; selected = null; structuredDraft = null; editor = ''; dirty = false; translationOriginal = ''; invalidateTranslation(); translating = false; translationFlight++; systemSettings?.clear(); conversations?.clear();activity?.clear();audit?.clear();administration?.clear();notifications?.clear(); }
    if(!workspace.capabilities?.administration&&administration?.view?.canManage){administration.clear();if(page==='administration')page='catalog';void administration.load(true);}
    if(!workspace.capabilities?.audit){audit?.clear();if(page==='audit')page='catalog';}
    if(!workspace.capabilities?.finance&&page==='finance'){activity?.clear();page='catalog';}
    const nextInboxPermissions=JSON.stringify([workspace.administrativeLevel,workspace.capabilities?.support,workspace.capabilities?.finance,workspace.capabilities?.resolution]);
    if(inboxPermissions!==nextInboxPermissions){
      inboxPermissions=nextInboxPermissions;
      activity?.invalidateInbox(workspace.connected&&page==='inbox');
    }
    if (!workspace.capabilities?.support){inboxReturn=null;conversations?.clear();}
    if (!workspace.capabilities?.settingsAdmitted) systemSettings?.clear();
    if (!workspace.capabilities?.policy) systemSettings?.clear();
    if(!workspace.capabilities?.repaymentSettings)repaymentSettings?.clear();
    if(workspace.connected){const allowed={catalog:workspace.capabilities?.catalog,settings:true,messages:workspace.capabilities?.support,finance:workspace.capabilities?.finance,audit:workspace.capabilities?.audit,administration:workspace.capabilities?.administration,inbox:true};if(!allowed[page])page=firstPage();if(wasConnected&&!allowed[previousPage])workspace.status='accessDenied';}
    if (workspace.status === 'conflict' || workspace.status === 'accessDenied' || workspace.status === 'loadFailed') invalidateTranslation();
    if (wasBusy && !workspace.busy && workspace.status === 'saved' && selected) {
      const saved = workspace.drafts.find(draft => draft.id === selected!.id && draft.version === selected!.version);
      if (saved) { selected = saved; editor = JSON.stringify(saved, null, 2); dirty = false; invalidateTranslation(); }
    }
    wasBusy = workspace.busy;
    renderWorkspace();
    if(!wasConnected&&workspace.connected){if(page==='settings')void systemSettings?.load();else if(page==='messages')void conversations?.load();else if(page==='finance')void activity?.load('finance');else if(page==='audit')void audit?.load();else if(page==='administration')void administration?.load();else if(page==='inbox'){void activity?.load('inbox');void administration?.load();}}
    if(!wasConnected&&workspace.connected&&page==='settings'){if(workspace.capabilities?.repaymentSettings)void repaymentSettings?.load();void notifications?.load();}
    wasConnected = workspace.connected;
  });
  const unsubscribeSettings=(()=>{const policy=systemSettings?.subscribe(renderWorkspace),repayment=repaymentSettings?.subscribe(renderWorkspace);return()=>{policy?.();repayment?.();repaymentSettings?.clear();};})();
  const unsubscribeConversations = conversations?.subscribe(renderWorkspace);
  const unsubscribeActivity=activity?.subscribe(()=>{const id=activity.openedSupport;if(id){activity.openedSupport=null;if(page==='inbox'||page==='finance')openLinkedSupport(id,page,pageVisit);}renderWorkspace();});
  const unsubscribeAudit=audit?.subscribe(renderWorkspace);
  const unsubscribeAdministration=administration?.subscribe(renderWorkspace);
  const resetReadObservation=()=>readViewport.clearObservation();
  document.addEventListener('visibilitychange',resetReadObservation);
  document.defaultView?.addEventListener('blur',resetReadObservation);
  const readSampling=readState&&workspace?.api.acknowledgeRead?setInterval(()=>{
    if(document.hidden||!document.hasFocus()){readViewport.clearObservation();return;}
    const chat=selectedReadChat(),history=content.querySelector<HTMLElement>('[data-conversation-history]');
    if(!chat||!history||!workspace.connected||!workspace.capabilities?.support){readViewport.clearObservation();return;}
    positionReadViewport();
    const ids=readViewport.sample(history,readState.snapshot,Date.now());
    if(ids.length)void readState.acknowledge(chat,ids);
  },250):null;
  // One maintenance cycle preserves access, unread state and sound while
  // avoiding a complete catalogue read in the steady state.
  let maintenanceRunning=false,maintenanceDisposed=false;
  const refreshAccess = systemSettings ? setInterval(async () => {
    if (maintenanceRunning||maintenanceDisposed||document.hidden||!workspace?.connected) return;
    maintenanceRunning=true;
    const previousPage=page;
    const previousPolicy=Boolean(workspace.capabilities?.policy&&workspace.capabilities.settingsAdmitted);
    const previousRepayment=Boolean(workspace.capabilities?.repaymentSettings);
    try {
      const previewCheck = preview?.sharedAccessCheck();
      await (previewCheck ?? workspace.refresh(true, true));
      if (maintenanceDisposed||document.hidden||!workspace.connected) return;
      syncReadScope();
      const unchangedCursor=addressedUpdates?await addressedUpdates.poll(async (changes,reconcile,replaced)=>{
        if(maintenanceDisposed||document.hidden||!workspace.connected)return false;
        if(replaced){
          notificationSound?.invalidateCursor();
          // Do not sample receipts against history belonging to the former DB.
          syncReadScope();
          syncReadBadges();
        }
        const origin=page,visit=pageVisit;
        let applied=true;
        const has=(...types:string[])=>changes.some(event=>types.includes(event.type));
        const caps=workspace.capabilities;
        if(caps?.catalog&&(reconcile||has('operation:save_catalog','operation:approve_text','operation:approve_content_set','operation:publish_catalog','operation:translation_correction'))) {
          applied=await workspace.refresh(true);
        }
        if(maintenanceDisposed||document.hidden||!workspace.connected||page!==origin||pageVisit!==visit)return false;
        if(origin==='settings') {
          const currentCaps=workspace.capabilities;
          const reads:Promise<boolean>[]=[];
          if(currentCaps?.policy&&currentCaps.settingsAdmitted&&(reconcile||has('operation:publish_policy')))reads.push(systemSettings.load(true));
          if(currentCaps?.repaymentSettings&&repaymentSettings&&(reconcile||has('operation:configure_repayment_method')))reads.push(repaymentSettings.load(true));
          if(notifications&&(reconcile||has('operation:preferences')))reads.push(notifications.load(true));
          applied=(await Promise.all(reads)).every(Boolean)&&applied;
        }
        // Read receipts affect server-confirmed read projections, not message
        // bodies, financial data, or dialog lifecycle. The independent read
        // cycle remains authoritative until all invalidations are qualified.
        const resourceChanges=changes.filter(event=>event.type!=='operation:mark_chat_read'&&event.type!=='operation:mark_inbox_read');
        if(origin==='messages'&&conversations&&(reconcile||resourceChanges.some(event=>['support','chat','contact','repayment'].includes(event.resource?.kind??''))))applied=await conversations.refreshAddressed(resourceChanges,reconcile)&&applied;
        else if((origin==='inbox'||origin==='finance')&&activity&&(reconcile||resourceChanges.some(event=>event.resource?.kind!=='chat')||origin==='inbox'&&changes.some(event=>event.type==='operation:mark_inbox_read')))applied=await activity.refreshAddressed(origin)&&applied;
        return applied&&!maintenanceDisposed&&!document.hidden&&workspace.connected&&page===origin&&pageVisit===visit;
      }):null;
      if (maintenanceDisposed||document.hidden||!workspace.connected) return;
      syncReadScope();
      const updates:Promise<unknown>[]=[];
      if(readState)updates.push(readState.refresh());
      if(notificationSound)updates.push(notificationSound.poll(unchangedCursor));
      if (page === 'settings') {
        // Reference data is refreshed on admission/navigation, addressed changes,
        // or a known effective-time boundary, not on an empty maintenance cycle.
        if(workspace.capabilities?.policy&&!systemSettings.loading&&!systemSettings.busy&&
          (previousPage!=='settings'||!previousPolicy&&workspace.capabilities.settingsAdmitted))updates.push(systemSettings.load());
        if(workspace.capabilities?.repaymentSettings&&repaymentSettings&&
          (previousPage!=='settings'||!previousRepayment))updates.push(repaymentSettings.load());
        if(previousPage!=='settings'&&notifications&&notifications.status!=='unsaved')updates.push(notifications.load());
        if(workspace.capabilities?.policy&&workspace.capabilities.settingsAdmitted)updates.push(systemSettings.refreshEffective());
      } else if (page === 'messages'&&conversations&&addressedUpdates===null) updates.push(conversations.load(true));
      else if((page==='inbox'||page==='finance')&&activity&&addressedUpdates===null)updates.push(activity.load(page,false,true));
      await Promise.all(updates);
    } finally { maintenanceRunning=false; }
  }, 5000) : null;
  const countdown=workspace?setInterval(()=>{for(const element of content.querySelectorAll<HTMLElement>('[data-deadline]')){const remaining=Math.max(0,Number(element.dataset.deadline)-Math.floor(Date.now()/1000));element.textContent=remaining?`${uiText(settings.language,'deadlineRemaining')}: ${Math.floor(remaining/3600)}:${String(Math.floor(remaining%3600/60)).padStart(2,'0')}:${String(remaining%60).padStart(2,'0')}`:uiText(settings.language,'deadlineExpired');}},1000):null;
  render();
  renderWorkspace();
  if (workspace?.connected && workspace.capabilities?.policy && !workspace.capabilities.catalog) void systemSettings?.load();
  if (workspace?.connected && workspace.capabilities?.support && !workspace.capabilities.catalog && !workspace.capabilities.policy) void conversations?.load();
  if(workspace?.connected){notificationSound?.setActive(true,workspace.synchronizationScope);addressedUpdates?.setActive(true,workspace.synchronizationScope);if((page as Page)==='settings')void notifications?.load();}
  return () => {maintenanceDisposed=true;notificationSound?.dispose();addressedUpdates?.setActive(false);notifications?.clear();document.removeEventListener('visibilitychange',resetReadObservation);document.defaultView?.removeEventListener('blur',resetReadObservation);if(readSampling!==null)clearInterval(readSampling);readState?.select(false,null);readViewport.reset(null);generation++; repaymentNavigation?.controller.abort();repaymentNavigation=null; selected = null; structuredDraft = null; editor = ''; translationOriginal = ''; translationSuggestion = ''; unsubscribe?.(); unsubscribeSettings?.(); unsubscribeConversations?.();unsubscribeActivity?.();unsubscribeAudit?.();unsubscribeAdministration?.();administration?.clear();audit?.clear();activity?.clear(); systemSettings?.clear(); conversations?.clear(); releaseConversationMedia(content);if(countdown)clearInterval(countdown); if (refreshAccess) clearInterval(refreshAccess); preview?.dispose(); select.removeEventListener('change', change); document.removeEventListener('click', closeLanguageOutside); root.replaceChildren(); };
}
