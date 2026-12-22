import type { CommandEnvelope, Language, Models, UiKey } from '@helpy/contracts';
import { ApiClientFailure, type AdminApi } from './catalog-workspace.ts';
import type { AdminMediaState } from './command-journal.ts';

export class ConversationWorkspace {
  readonly api: AdminApi;
  dialogs: readonly Models['DialogProjection'][] = [];
  requests: readonly Models['SupportRequestView'][] = [];
  selected: Models['DialogProjection'] | null = null;
  messages: readonly Models['MessageProjection'][] = [];
  draft = '';
  busy = false;
  loading = false;
  private reading: {generation:number;completion:Promise<void>} | null = null;
  pending: CommandEnvelope | null = null;
  status: UiKey | null = null;
  readonly readErrors = new Map<string, { status: UiKey; code: string }>();
  openingId: string | null = null;
  loaded=false;
  sentRevision=0;
  readonly requestLanguages=new Map<string,string|null>();
  repaymentRequests:readonly Models['RepaymentSupportView'][]=[];
  presentRequest(request:Models['SupportRequestView']){this.replaceRequests([...this.requests.filter(value=>value.id!==request.id),request]);void this.translateRequests();}
  closedView=false;
  attachments: AdminMediaState['photos'] = [];
  readonly translations = new Map<string, string>();
  readonly translationFailures = new Set<string>();
  readonly photos = new Map<string, Uint8Array>();
  readonly photoFailures = new Set<string>();
  readonly loadingPhotos = new Set<string>();
  private inspectionPhotos = new Set<string>();
  presentInspection(value:Models['ResolutionInspectionView']|undefined):void{
    const previous=this.inspectionPhotos;this.inspectionPhotos=new Set(value?[...value.snapshot.photoIds,...value.materials.flatMap(material=>material.photoIds),...value.messages.flatMap(message=>message.photoIds),...value.evidence.flatMap(material=>material.photoIds)]:[]);
    for(const id of previous)if(!this.permittedPhoto(id)){this.photos.delete(id);this.photoFailures.delete(id);this.loadingPhotos.delete(id);}
  }
  private permittedPhoto(id:string):boolean{return this.inspectionPhotos.has(id)||this.requests.some(request=>request.status!=='withdrawn'&&request.photoIds.includes(id))||Boolean(this.selected&&(this.messages.some(message=>message.photoIds.includes(id))||this.attachments.some(value=>value.chatId===this.selected?.id&&value.id===id&&value.registered)));}
  private scope = 0;
  private generation = 0;
  private language: Language = 'en';
  private translating = false;
  private translatingRequests = false;
  private requestTranslationEpoch = 0;
  private messageTranslationEpoch = 0;
  private translateDialogPage = true;
  private visibleRequestId: string | null = null;
  private readonly drafts = new Map<string, string>();
  private readonly pendingByDialog = new Map<string, CommandEnvelope>();
  private readonly listeners = new Set<() => void>();
  private identityEpoch = 0;
  private readonly checkpoints = new Map<string,{text:string;epoch:number}>();
  private savingDraft: Promise<void> | null = null;
  constructor(api: AdminApi) { this.api = api; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private changed(): void { for (const listener of this.listeners) listener(); }
  /** A mounted page admits only its own translation work. Direct workspace
   * consumers retain the existing default (dialog page). */
  setTranslationScope(dialogPage: boolean, requestId: string | null): void {
    if (dialogPage) requestId = null;
    if (this.translateDialogPage === dialogPage && this.visibleRequestId === requestId) return;
    if (this.translateDialogPage !== dialogPage) this.messageTranslationEpoch++;
    this.translateDialogPage = dialogPage;
    this.visibleRequestId = requestId;
    this.requestTranslationEpoch++;
    queueMicrotask(() => { void this.translate(); void this.translateRequests(); });
  }
  private clearMessageTranslations(): void {
    const requestKeys = new Set(this.requests.map(request => `request:${request.id}`));
    for (const key of this.translations.keys()) if (!requestKeys.has(key)) this.translations.delete(key);
    for (const key of this.translationFailures) if (!requestKeys.has(key)) this.translationFailures.delete(key);
  }
  private replaceRequests(next: readonly Models['SupportRequestView'][]): boolean {
    const previous = new Map(this.requests.map(request => [request.id, request]));
    const incoming = new Map(next.map(request => [request.id, request]));
    let changed = previous.size !== incoming.size;
    for (const [id, request] of previous) {
      const current = incoming.get(id);
      if (current && current.reason === request.reason && current.originalLanguage === request.originalLanguage &&
          current.userId === request.userId && current.userRole === request.userRole &&
          (current.status === 'withdrawn') === (request.status === 'withdrawn')) continue;
      this.translations.delete(`request:${id}`);
      this.translationFailures.delete(`request:${id}`);
      this.requestLanguages.delete(id);
      changed = true;
    }
    if (changed) this.requestTranslationEpoch++;
    this.requests = next;
    return changed;
  }
  clear(): void { this.inspectionPhotos.clear(); this.generation++; this.scope++; this.identityEpoch++;this.requestTranslationEpoch++;this.loaded=false;this.closedView=false; this.checkpoints.clear();this.attachments=[];this.dialogs = []; this.requests = []; this.repaymentRequests=[];this.requestLanguages.clear();this.selected = null; this.openingId=null;this.readErrors.clear();this.messages = []; this.draft = ''; this.pending = null; this.status = null; this.busy = false; this.loading = false; this.reading = null; this.drafts.clear(); this.pendingByDialog.clear(); this.translations.clear(); this.translationFailures.clear(); this.photos.clear(); this.photoFailures.clear(); this.loadingPhotos.clear(); }
  selectClosed(value:boolean){if(this.busy||this.pending)return;this.closedView=value;this.changed();}
  edit(text: string): void { if (!this.busy && !this.pending && this.selected) { this.draft = text; this.drafts.set(this.selected.id, text);this.checkpoints.set(this.selected.id,{text,epoch:this.identityEpoch});this.savingDraft??=this.saveDrafts().finally(()=>{this.savingDraft=null;}); } }
  private async saveDrafts():Promise<void>{while(this.checkpoints.size){const [id,value]=this.checkpoints.entries().next().value!;this.checkpoints.delete(id);if(value.epoch!==this.identityEpoch)continue;try{await this.api.checkpointChat?.(id,value.text);}catch(error){if(value.epoch!==this.identityEpoch)continue;if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.status='accessDenied';}else this.status='loadFailed';this.changed();}}}
  leave(): void { if (this.busy || this.pending?.command.type === 'support') return; if (this.selected) { this.drafts.set(this.selected.id, this.draft); if (this.pending) this.pendingByDialog.set(this.selected.id, this.pending); } this.generation++; this.scope++; this.loading = false; this.reading = null; this.selected = null; this.openingId=null;this.readErrors.delete('chat_history');this.pending = null; this.messages = []; this.draft = ''; this.clearMessageTranslations(); this.photos.clear(); this.photoFailures.clear(); this.loadingPhotos.clear(); this.changed(); void this.translateRequests(); }
  setLanguage(language: Language): void { if (this.language === language) return; this.language = language; this.requestTranslationEpoch++; this.messageTranslationEpoch++; this.translations.clear(); this.translationFailures.clear(); this.requestLanguages.clear(); this.changed(); void this.translate(); void this.translateRequests(); }
  async refreshAddressed(changes: readonly Models['AddressedUpdate'][] = [], reconcile = true): Promise<boolean> {
    if (this.busy || this.loading || this.reading) return false;
    const generation = this.generation, selected = this.selected;
    // Only exact support-message invalidations for other chats can reuse an
    // already observed history. Recheck the selected projection and admission
    // through the normal dialog read before accepting that optimization.
    const unchangedHistory = !reconcile && this.loaded && !this.pending && !this.readErrors.size &&
      this.status !== 'loadFailed' && this.status !== 'accessDenied' &&
      selected && selected.context === 'support' && ['contact', 'repayment'].includes(selected.basis ?? '') &&
      selected.lastMessageAt === (this.messages.at(-1)?.at ?? null) &&
      changes.length > 0 && changes.every(event =>
        (event.type === 'chat_message' || event.type === 'operation:message') &&
        event.resource?.kind === 'support' && event.resource.id !== selected.id)
      ? selected : undefined;
    await this.loadProjection(true, unchangedHistory);
    return generation === this.generation && !this.readErrors.size;
  }
  load(background = false): Promise<void> { return this.loadProjection(background); }
  private async loadProjection(background: boolean, unchangedHistory?: Models['DialogProjection']): Promise<void> {
    if(this.busy)return;
    if(this.reading?.generation===this.generation){
      if(background)return;
      const completion=this.reading.completion;
      if(!this.loading){this.loading=true;this.changed();}
      await completion;return;
    }
    if(this.loading)return;
    const generation = this.generation, historyId=this.openingId??this.selected?.id??null;
    let finish!:()=>void;const completion=new Promise<void>(resolve=>{finish=resolve;});
    const reading={generation,completion};this.reading = reading; if (!background) {this.loading = true; this.changed();}
    const read=async(operation:string,action:()=>Promise<void>)=>{
      try{await action();if(generation===this.generation)this.readErrors.delete(operation);}
      catch(error){
        if(generation!==this.generation)return;
        const code=error instanceof ApiClientFailure?error.code??error.kind:'invalid';
        if(code==='Unauthorized'){this.clear();this.status='accessDenied';this.changed();return;}
        if(code==='Forbidden'){
          if(operation==='chat_history'&&historyId){this.drafts.delete(historyId);this.pendingByDialog.delete(historyId);this.draft='';this.pending=null;this.leave();this.status='accessDenied';return;}
          if(operation==='dialogs'){this.clear();this.status='accessDenied';this.changed();return;}
          if(operation==='support_requests'){this.replaceRequests([]);this.photos.clear();}
          if(operation==='pendingMedia')this.attachments=[];
        }
        this.readErrors.set(operation,{status:code==='Forbidden'?'accessDenied':'loadFailed',code});
      }
    };
    const readHistory = () => read('chat_history', async () => {
      if (!historyId) return;
      const history = await this.api.query({type:'chat_history',chatId:historyId});
      if (generation !== this.generation) return;
      if (history.type !== 'chat_history' || history.messages.some(message => message.chatId !== historyId)) throw new ApiClientFailure('invalid');
      this.messages = history.messages;
    });
    const checkBeforeHistory = unchangedHistory !== undefined && unchangedHistory.id === historyId;
    try {
      await Promise.all([
        read('dialogs',async()=>{
          const value=await this.api.query({type:'dialogs'});if(generation!==this.generation)return;
          if(value.type!=='dialogs'||value.dialogs.some(dialog=>dialog.context!=='support'))throw new ApiClientFailure('invalid');
          this.dialogs=value.dialogs;this.repaymentRequests=value.repaymentRequests??[];this.loaded=true;
          const available=new Set(value.dialogs.map(dialog=>dialog.id));
          for(const id of this.drafts.keys())if(!available.has(id))this.drafts.delete(id);
          for(const id of this.pendingByDialog.keys())if(!available.has(id))this.pendingByDialog.delete(id);
          if(historyId){
            const selected=value.dialogs.find(dialog=>dialog.id===historyId);
            if(!selected){this.pending=null;this.draft='';this.leave();this.status='accessDenied';return;}
            this.selected=selected;this.pending=this.pendingByDialog.get(historyId)??this.pending;this.draft=this.drafts.get(historyId)??this.draft;
          }
        }),
        read('support_requests',async()=>{
          const value=await this.api.query({type:'support_requests'});if(generation!==this.generation)return;
          if(value.type!=='support_requests')throw new ApiClientFailure('invalid');this.replaceRequests(value.requests);
        }),
        read('pendingMedia',async()=>{
          if(!this.api.pendingMedia)return;const media=await this.api.pendingMedia();if(generation!==this.generation)return;
          this.attachments=media.photos;for(const value of media.drafts)if(!this.drafts.has(value.chatId))this.drafts.set(value.chatId,value.text);
          if(historyId)this.draft=this.drafts.get(historyId)??this.draft;
        }),
        ...(checkBeforeHistory ? [] : [readHistory()]),
      ]);
      if(generation!==this.generation)return;
      if (checkBeforeHistory && (this.readErrors.size || JSON.stringify(this.selected) !== JSON.stringify(unchangedHistory))) {
        await readHistory();
        if (generation !== this.generation) return;
      }
      if (this.selected) {
        const ids = new Set([...this.messages.map(message => message.id),...this.requests.map(request=>`request:${request.id}`)]);
        for (const id of this.translations.keys()) if (!ids.has(id)) this.translations.delete(id);
        for (const id of this.translationFailures) if (!ids.has(id)) this.translationFailures.delete(id);
        const photos = new Set([...this.messages.flatMap(message => message.photoIds),...this.attachments.filter(value=>value.chatId===this.selected!.id&&value.registered).map(value=>value.id),...this.requests.filter(request=>request.status!=='withdrawn').flatMap(request=>request.photoIds)]);
        for (const id of this.photos.keys()) if (!photos.has(id)) this.photos.delete(id);
      } else {
        const ids = new Set(this.requests.map(request => `request:${request.id}`)), photos = new Set(this.requests.filter(request => request.status !== 'withdrawn').flatMap(request => request.photoIds));
        for (const id of this.translations.keys()) if (!ids.has(id)) this.translations.delete(id);
        for (const id of this.photos.keys()) if (!photos.has(id)) this.photos.delete(id);
      }
    } finally { if(this.reading===reading)this.reading=null;finish();if (generation === this.generation) { this.loading = false; this.changed(); void this.translate(); void this.translateRequests(); } }
  }
  async open(id: string): Promise<void> {
    if (this.busy || this.pending?.command.type === 'support') return;
    this.scope++;this.generation++;this.reading=null;
    if(this.selected){this.drafts.set(this.selected.id,this.draft);if(this.pending)this.pendingByDialog.set(this.selected.id,this.pending);}
    this.openingId=id;this.readErrors.delete('chat_history');this.selected=this.dialogs.find(dialog=>dialog.id===id)??null;this.messages=[];this.draft=this.drafts.get(id)??'';this.pending=this.pendingByDialog.get(id)??null;this.loading=false;this.status=null;
    this.photos.clear(); this.photoFailures.clear(); this.loadingPhotos.clear();
    this.clearMessageTranslations();this.changed();await this.load();
  }
  async send(): Promise<void> {
    const attachments=this.attachments.filter(value=>value.chatId===this.selected?.id);
    if (this.busy || this.pending || !this.selected?.canSend || attachments.some(value=>!value.registered) || !this.draft.trim()&&!attachments.length) return;
    this.pending = { operationId: crypto.randomUUID(), command: { type: 'message', id: crypto.randomUUID(), chatId: this.selected.id, original: this.draft, photoIds: attachments.map(value=>value.id), sender: 'helpy' } };
    this.pendingByDialog.set(this.selected.id, this.pending);
    await this.retry();
  }
  async closeSupport(): Promise<void> {
    if (this.busy || this.pending || !this.selected?.canClose || this.attachments.some(value=>value.chatId===this.selected?.id&&!value.registered)) return;
    this.pending = { operationId: crypto.randomUUID(), command: { type: 'close_support', chatId: this.selected.id } }; this.pendingByDialog.set(this.selected.id, this.pending); await this.retry();
  }
  async openSupport(requestId: string): Promise<void> {
    if (this.busy || this.pending || this.selected) return;
    const request = this.requests.find(request => request.id === requestId && request.status === 'pending'); if (!request) return;
    this.pending = { operationId: crypto.randomUUID(), command: { type: 'support', id: crypto.randomUUID(), userId: request.userId, userRole: request.userRole, basis: 'contact', basisId: request.id } };
    await this.retry();
  }
  async openRepayment(requestId:string):Promise<void>{
    if(this.busy||this.pending||this.selected)return;
    const request=this.repaymentRequests.find(value=>value.id===requestId&&['requested','agreed'].includes(value.status)&&!value.supportChatId);if(!request)return;
    this.pending={operationId:crypto.randomUUID(),command:{type:'support',id:crypto.randomUUID(),userId:request.masterId,userRole:'master',basis:'repayment',basisId:request.id}};await this.retry();
  }
  async restorePending(envelope: CommandEnvelope): Promise<boolean> {
    if(this.busy||this.pending&&this.pending.operationId!==envelope.operationId||this.draft&&!this.pending)return false;
    if(this.pending?.operationId===envelope.operationId)return true;
    const command=envelope.command;
    if(command.type==='message'||command.type==='close_support'){
      if(!this.dialogs.some(dialog=>dialog.id===command.chatId)){const generation=this.generation;await this.load();if(generation!==this.generation)return false;}
      const generation=this.generation+1;await this.open(command.chatId);
      if(generation!==this.generation||this.selected?.id!==command.chatId)return false;
      this.pending=structuredClone(envelope);this.pendingByDialog.set(command.chatId,this.pending);
      if(command.type==='message'){this.draft=command.original;this.drafts.set(command.chatId,this.draft);}
    }else if(command.type==='support'){this.leave();this.pending=structuredClone(envelope);}else return false;
    this.changed();return true;
  }
  async retry(): Promise<void> {
    if (this.busy || !this.pending || !this.selected && this.pending.command.type !== 'support') return;
    const pending = this.pending, generation = ++this.generation, chatId = pending.command.type === 'support' ? pending.command.id : this.selected!.id;
    let requestsChanged = false;
    this.busy = true; this.loading = false; this.status = null; this.changed();
    try {
      await this.savingDraft;if(generation!==this.generation)return;
      await this.api.command(pending); if (generation !== this.generation) return;
      const list = await this.api.query({ type: 'dialogs' }); if (generation !== this.generation) return;
      const history = await this.api.query({ type: 'chat_history', chatId }); if (generation !== this.generation) return;
      const requests = await this.api.query({ type: 'support_requests' }); if (generation !== this.generation) return;
      if (list.type !== 'dialogs' || history.type !== 'chat_history' || list.dialogs.some(dialog => dialog.context !== 'support') ||
          requests.type !== 'support_requests' || history.messages.some(message => message.chatId !== chatId) || !list.dialogs.some(dialog => dialog.id === chatId)) throw new ApiClientFailure('invalid');
      if (pending.command.type === 'support' && pending.command.basis==='contact' && !requests.requests.some(request => pending.command.type === 'support' && request.id === pending.command.basisId && request.chatId === chatId && request.status === 'opened')) throw new ApiClientFailure('invalid');
      if(pending.command.type==='support'&&pending.command.basis==='repayment'&&!list.dialogs.some(dialog=>pending.command.type==='support'&&dialog.id===chatId&&dialog.basis==='repayment'&&dialog.basisId===pending.command.basisId&&dialog.counterpartId===pending.command.userId))throw new ApiClientFailure('invalid');
      if (pending.command.type === 'message' && !history.messages.some(message => pending.command.type === 'message' && message.id === pending.command.id)) throw new ApiClientFailure('invalid');
      if (pending.command.type === 'support') { this.scope++; this.photos.clear(); this.photoFailures.clear(); this.loadingPhotos.clear(); this.clearMessageTranslations(); }
      requestsChanged = this.replaceRequests(requests.requests); this.dialogs = list.dialogs; this.selected = list.dialogs.find(dialog => dialog.id === chatId)!; this.messages = history.messages;
      this.pending = null; this.pendingByDialog.delete(chatId); this.draft = ''; this.drafts.delete(chatId);
      this.status='saved';this.loaded=true;if(pending.command.type==='message')this.sentRevision++;
      if(this.api.pendingMedia){const media=await this.api.pendingMedia();if(generation!==this.generation)return;this.attachments=media.photos;}
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof ApiClientFailure && error.code === 'Unauthorized') { this.clear(); this.status = 'accessDenied'; this.changed(); return; }
      if (error instanceof ApiClientFailure && error.kind === 'api' && !['RepositoryUnavailable', 'RepositoryOutcomeUnknown', 'InfrastructureUnavailable'].includes(error.code ?? '')) { this.pending = null; this.pendingByDialog.delete(chatId); }
      this.status = error instanceof ApiClientFailure && error.code === 'TextRejected' ? 'messageRejected' : 'loadFailed';
    } finally { if (generation === this.generation) { this.busy = false; this.changed(); void this.translate(); if(requestsChanged)void this.translateRequests(); } }
  }
  async addPhoto(file:File):Promise<void>{
    if(this.busy||this.loading||this.pending||!this.selected?.canPhoto||!this.api.uploadPhoto)return;
    if(!['image/png','image/jpeg','image/webp'].includes(file.type)||file.size<=0||file.size>10485760){this.status='invalidInput';this.changed();return;}
    const generation=++this.generation,chatId=this.selected.id;this.loading=false;this.busy=true;this.status=null;this.changed();
    try{await this.savingDraft;if(generation!==this.generation)return;const bytes=new Uint8Array(await file.arrayBuffer());if(generation!==this.generation)return;
      await this.api.uploadPhoto(crypto.randomUUID(),crypto.randomUUID(),{kind:'chat',id:chatId},file.type,bytes);if(generation!==this.generation)return;
    }catch(error){if(generation!==this.generation)return;if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.status='accessDenied';this.changed();return;}this.status='loadFailed';}
    finally{if(generation===this.generation){await this.refreshMedia(generation);if(generation===this.generation){this.busy=false;this.changed();}}}
  }
  async retryPhoto(id:string):Promise<void>{if(this.busy||this.pending||!this.api.retryPhoto||!this.attachments.some(value=>value.id===id&&value.chatId===this.selected?.id))return;const generation=++this.generation;this.loading=false;this.busy=true;this.status=null;this.changed();try{await this.savingDraft;if(generation!==this.generation)return;await this.api.retryPhoto(id);}catch(error){if(generation!==this.generation)return;if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.status='accessDenied';this.changed();return;}this.status='loadFailed';}finally{if(generation===this.generation){await this.refreshMedia(generation);if(generation===this.generation){this.busy=false;this.changed();}}}}
  async discardPhoto(id:string):Promise<void>{if(this.busy||this.pending||!this.api.discardPhoto||!this.attachments.some(value=>value.id===id&&value.chatId===this.selected?.id))return;const generation=++this.generation;this.loading=false;this.busy=true;this.changed();try{await this.api.discardPhoto(id);if(generation!==this.generation)return;this.photos.delete(id);}catch(error){if(generation!==this.generation)return;this.status=error instanceof ApiClientFailure&&error.code==='Unauthorized'?'accessDenied':'loadFailed';}finally{if(generation===this.generation){await this.refreshMedia(generation);if(generation===this.generation){this.busy=false;this.changed();}}}}
  private async refreshMedia(generation:number):Promise<void>{if(!this.api.pendingMedia)return;try{const media=await this.api.pendingMedia();if(generation!==this.generation)return;this.attachments=media.photos;}catch(error){if(generation!==this.generation)return;if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.status='accessDenied';}else this.status='loadFailed';}}
  retryTranslation(id: string): void { this.translationFailures.delete(id); void this.translate(); void this.translateRequests(); }
  async loadPhoto(id: string): Promise<boolean> {
    const permitted = () => this.permittedPhoto(id);
    if (!this.api.photo || this.loadingPhotos.has(id) || !permitted()) return false;
    const scope = this.scope; this.photos.delete(id); this.loadingPhotos.add(id); this.photoFailures.delete(id); this.changed();
    try {
      const bytes = await this.api.photo(id);
      if (scope !== this.scope || !permitted()) return false;
      if (bytes.byteLength > 8 * 1024 * 1024) throw new ApiClientFailure('invalid');
      while (this.photos.size && [...this.photos.values()].reduce((size, bytes) => size + bytes.byteLength, 0) + bytes.byteLength > 8 * 1024 * 1024) this.photos.delete(this.photos.keys().next().value!);
      this.photos.set(id, bytes);
      return true;
    } catch (error) {
      if (scope !== this.scope) return false;
      this.photos.delete(id);
      if (error instanceof ApiClientFailure && error.code === 'Unauthorized') { this.clear(); this.status = 'accessDenied'; this.changed(); }
      else {this.photoFailures.add(id);if(error instanceof ApiClientFailure&&error.code==='Forbidden'){this.status='accessDenied';void this.load(true);}}
      return false;
    } finally { if (scope === this.scope) { this.loadingPhotos.delete(id); this.changed(); } }
  }
  private async translateRequests(): Promise<void> {
    if (this.translatingRequests || !this.api.supportRequestTranslation || (!this.translateDialogPage && this.visibleRequestId === null)) return;
    this.translatingRequests = true;
    const epoch = this.requestTranslationEpoch, language = this.language;
    const current = () => epoch === this.requestTranslationEpoch && language === this.language;
    let reloadingForbidden = false;
    try {
      for (const request of this.requests) {
        const key = `request:${request.id}`;
        if (!current()) break;
        if (!this.translateDialogPage && request.id !== this.visibleRequestId) continue;
        if (this.translations.has(key) || this.translationFailures.has(key)) continue;
        if(request.originalLanguage===language){this.translations.set(key,request.reason);this.requestLanguages.set(request.id,language);this.changed();continue;}
        try {
          const result = await this.api.supportRequestTranslation(request.id, language);
          if (!current() || !this.requests.some(value => value.id === request.id && value.reason === result.original)) break;
          this.translations.set(key, result.translated);
          this.requestLanguages.set(request.id,result.originalLanguage??request.originalLanguage??null);
        } catch (error) {
          if (!current()) break;
          if (error instanceof ApiClientFailure && error.code === 'Unauthorized') { this.clear(); this.status = 'accessDenied'; this.changed(); break; }
          if (error instanceof ApiClientFailure && error.code === 'TranslationPending') continue;
          this.translationFailures.add(key);
          if(error instanceof ApiClientFailure&&error.code==='Forbidden'){
            reloadingForbidden = true;
            this.replaceRequests(this.requests.filter(value=>value.id!==request.id));
            for(const id of request.photoIds)this.photos.delete(id);
            this.changed();await this.load(true);break;
          }
        }
        this.changed();
      }
    } finally {
      this.translatingRequests = false;
      // A refused translation must not recursively trigger an unbounded reload
      // if the list still contains the request. The next normal refresh retries.
      if (!reloadingForbidden && !current()) void this.translateRequests();
    }
  }
  private async translate(): Promise<void> {
    if (this.translating || !this.translateDialogPage || !this.selected || !this.api.messageTranslation) return;
    this.translating = true;
    const generation = this.generation, language = this.language, selected = this.selected.id, epoch = this.messageTranslationEpoch;
    const current = () => generation === this.generation && language === this.language && epoch === this.messageTranslationEpoch && this.translateDialogPage;
    try {
      for (const message of this.messages) {
        if (!current()) break;
        if (message.sender === 'helpy' || !message.original || message.originalLanguage === language || this.translations.has(message.id) || this.translationFailures.has(message.id)) continue;
        try {
          const result = await this.api.messageTranslation(message.id, language);
          if (!current() || this.selected?.id !== selected || !this.messages.some(value => value.id === message.id && value.original === result.original)) break;
          this.translations.set(message.id, result.translated);
        } catch (error) {
          if (!current()) break;
          if (error instanceof ApiClientFailure && error.code === 'Unauthorized') { this.clear(); this.status = 'accessDenied'; this.changed(); break; }
          if (error instanceof ApiClientFailure && error.code === 'TranslationPending') continue;
          this.translationFailures.add(message.id);
          if(error instanceof ApiClientFailure&&error.code==='Forbidden'){
            this.messages=this.messages.filter(value=>value.id!==message.id);this.translations.delete(message.id);
            for(const id of message.photoIds)this.photos.delete(id);
            this.changed();await this.load(true);break;
          }
        }
        this.changed();
      }
    } finally { this.translating = false; if (!current()) void this.translate(); }
  }
}
