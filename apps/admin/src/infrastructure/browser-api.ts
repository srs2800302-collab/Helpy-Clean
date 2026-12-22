import { exactFields, isApiCommand, isApiQueryValue, isApiResult, isModel, isRecord } from '@helpy/contracts';
import type { Models } from '@helpy/contracts';
import type { ApiQuery, ApiQueryValue, CommandEnvelope, CommandView } from '@helpy/contracts';
import { ApiClientFailure, type AdminApi } from '../application/catalog-workspace.ts';
import { commandArea, commandText, personalPreferencePrefix, CommandJournalConflict, type CommandArea, type CommandJournal, type AdminMediaState, type PhotoIntent } from '../application/command-journal.ts';

export class BrowserApi implements AdminApi {
  private interfaceLanguage:'th'|'ru'|'en'|undefined;
  private readonly localeSource=crypto.randomUUID();
  private localeRevision=0;
  private localeExplicit=false;
  setInterfaceLanguage(language:'th'|'ru'|'en',explicit=true):void{if(['th','ru','en'].includes(language)){this.interfaceLanguage=language;this.localeExplicit=explicit;this.localeRevision++;}}
  private session = '';
  isSessionCredential(value:string):boolean{return this.session!==''&&(value===this.session||value.trim()===this.session);}
  private readonly transport: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private generation = 0;
  private readonly pending = new Set<AbortController>();
  private readonly journal: CommandJournal | undefined;
  private readonly origin: string;
  private readonly mediaTimeoutMs: number;
  private identity: Extract<ApiQueryValue,{ type: 'session' }> | null = null;
  private capabilityRevision = 0;
  private sessionSequence = 0;
  private acceptedSessionSequence = 0;
  private readonly activeCommands=new Map<string,number>();
  private readonly settledCommands=new Set<string>();
  private settled(id:string){this.settledCommands.add(id);if(this.settledCommands.size>256)this.settledCommands.delete(this.settledCommands.values().next().value!);}
  private unresolved(id:string){return !this.activeCommands.has(id)&&!this.settledCommands.has(id);}
  private readonly revokedScopes = new Map<string,boolean>();
  constructor(transport: typeof fetch = (input, init) => fetch(input, init), timeoutMs = 10000, maxResponseBytes = 16 * 1024 * 1024, journal?: CommandJournal, origin = globalThis.location?.origin ?? 'isolated-admin', mediaTimeoutMs = 60000) {
    this.transport = transport; this.timeoutMs = timeoutMs; this.maxResponseBytes = maxResponseBytes;
    this.journal = journal; this.origin = origin;
    this.mediaTimeoutMs = mediaTimeoutMs;
  }
  private scope(): string | null { return this.identity?.role === 'admin' ? JSON.stringify([this.origin,this.identity.userId,this.identity.role,...(this.identity.accessGeneration?[this.identity.accessGeneration]:[])]) : null; }
  private async flushRevocations(): Promise<void> { if (this.journal) for (const [scope,revoked] of this.revokedScopes) {
    if(revoked&&this.journal.revoke){await this.journal.revoke(scope);const parts:unknown=JSON.parse(scope);if(Array.isArray(parts)&&parts.length===4)await this.journal.revoke(JSON.stringify(parts.slice(0,3)));}
    else await this.journal.clear(scope);this.revokedScopes.delete(scope);
  } }
  open(session: string): void {
    if (session !== this.session) this.localeExplicit = false;
    const scope = this.scope(); if (scope && this.journal) { if(!this.revokedScopes.has(scope))this.revokedScopes.set(scope,false); void this.flushRevocations().catch(() => {}); }
    this.replaceSession(session);
  }
  private replaceSession(session:string,current?:AbortController):void {
    if(session!==this.session)this.localeExplicit=false;
    this.generation++; this.session = session;
    this.identity = null;this.activeCommands.clear();this.settledCommands.clear();
    for (const controller of this.pending) if(controller!==current)controller.abort();
  }
  private async request(path: string, body: object, photo = false,
    upload?: { source: Uint8Array<ArrayBuffer>; mime: string; operationId: string; reference: Models['PhotoReferenceView'] }): Promise<unknown> {
    const controller = new AbortController();
    const generation = this.generation, session = this.session;
    const journalScope=this.scope(),repaymentSettings=path==='/api/v1/commands'&&'command'in body&&isApiCommand(body.command)&&body.command.type==='configure_repayment_method'||path==='/api/v1/queries'&&'query'in body&&isRecord(body.query)&&body.query.type==='repayment_methods';
    const locale=this.interfaceLanguage,localeRevision=this.localeRevision,localeExplicit=this.localeExplicit;
    const mutation = path === '/api/v1/commands' || path==='/api/v1/admin/access'&&isModel(body,'AdministrativeEnvelope')&&body.action.action!=='inspect' || upload !== undefined, timeoutMs = upload ? this.mediaTimeoutMs : this.timeoutMs;
    let sent = false;
    let diagnosticId:string|undefined;
    this.pending.add(controller);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new ApiClientFailure('timeout')); }, timeoutMs); });
    const cancelled = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => {
      if (generation !== this.generation) reject(new ApiClientFailure('api', 'Unauthorized'));
    }, { once: true }));
    try {
      if (!Number.isSafeInteger(this.maxResponseBytes) || this.maxResponseBytes <= 0 || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) throw new ApiClientFailure('invalid');
      return await Promise.race([timeout, cancelled, (async () => {
        sent = true;
        const response = await this.transport(path, { method: upload ? 'PUT' : photo ? 'GET' : 'POST', signal: controller.signal, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
          headers: { ...(!photo ? upload ? { 'content-type': upload.mime, 'idempotency-key': upload.operationId, 'x-business-ref-kind': upload.reference.kind, 'x-business-ref-id': upload.reference.id } : { 'content-type': 'application/json' } : {}), ...(session ? { authorization: `Bearer ${session}` } : {}),...(locale?{'x-helpy-interface-locale':locale,'x-helpy-interface-source':this.localeSource,'x-helpy-interface-revision':String(localeRevision),...(localeExplicit?{'x-helpy-locale-sync':'true'}:{})}:{}) },
          ...(!photo ? { body: upload ? upload.source : JSON.stringify(body) } : {}) });
        if (generation !== this.generation) throw new ApiClientFailure('api', 'Unauthorized');
        if (response.redirected || response.type === 'opaqueredirect' || response.status >= 300 && response.status < 400) throw new ApiClientFailure('invalid');
        const reported=response.headers.get('x-helpy-diagnostic-id');if(reported&&/^[a-f0-9]{32}$/.test(reported))diagnosticId=reported;
        const length = response.headers.get('content-length');
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > this.maxResponseBytes)) {
          controller.abort(); void response.body?.cancel().catch(() => {}); throw new ApiClientFailure('invalid');
        }
        const reader = response.body?.getReader(), chunks: Uint8Array[] = [];
        let size = 0;
        if (reader) {
          const abort = () => { void reader.cancel().catch(() => {}); };
          controller.signal.addEventListener('abort', abort, { once: true });
          try {
            while (true) {
              const chunk = await reader.read(); if (chunk.done) break;
              if (chunk.value.byteLength > this.maxResponseBytes - size) {
                controller.abort(); void reader.cancel().catch(() => {}); throw new ApiClientFailure('invalid');
              }
              size += chunk.value.byteLength; chunks.push(chunk.value);
            }
          } finally { controller.signal.removeEventListener('abort', abort); reader.releaseLock(); }
        }
        if (generation !== this.generation) throw new ApiClientFailure('api', 'Unauthorized');
        const bytes = new Uint8Array(size); let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        if (photo && response.status === 200) {
          const cache = (response.headers.get('cache-control') ?? '').split(',').map(value => value.trim());
          if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'image/webp' || !cache.includes('private') || !cache.includes('no-store') ||
              bytes.length < 12 || new TextDecoder().decode(bytes.subarray(0, 4)) !== 'RIFF' || new TextDecoder().decode(bytes.subarray(8, 12)) !== 'WEBP') throw new ApiClientFailure('invalid');
          return bytes;
        }
        let value: unknown;
        try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new ApiClientFailure('invalid'); }
        if (!isApiResult(value)) throw new ApiClientFailure('invalid');
        if (!value.ok) {
          if(repaymentSettings&&journalScope&&this.journal&&['Unauthorized','Forbidden'].includes(value.error.code)){
            try{
              const retained:CommandArea[]=['catalog','settings','repayment_settings','support','finance','notifications','resolution','administration'];
              const commands=await this.journal.load(journalScope,['repayment_settings'],retained);
              for(const command of commands)await this.journal.remove(journalScope,command.operationId);
            }catch{throw new ApiClientFailure('storage',value.error.code);}
          }
          if (value.error.code === 'Unauthorized') {
            // Only the authority can identify a retired generation, including
            // on a cold client that has never read its encrypted contents.
            const retired=response.status===401?response.headers.get('x-helpy-revoked-journal'):null;
            if(retired)try{
              const binding:unknown=JSON.parse(decodeURIComponent(retired));
              if(Array.isArray(binding)&&binding.length===2&&binding.every(part=>typeof part==='string'&&part.trim()&&part.length<=256))
                this.revokedScopes.set(JSON.stringify([this.origin,binding[0],'admin',binding[1]]),true);
            }catch{ /* An unverified binding never authorizes deletion. */ }
            // Expiry invalidates this credential, not another session's shared
            // journal. Explicit logout retains its observed-record cleanup.
            this.replaceSession('',controller);
            try{await this.flushRevocations();}catch{throw new ApiClientFailure('storage');}
          }
          throw new ApiClientFailure('api', value.error.code);
        }
        if (response.status !== 200) throw new ApiClientFailure('invalid');
        return value.value;
      })()]);
    } catch (error) {
      if (error instanceof ApiClientFailure) throw new ApiClientFailure(error.kind, error.code,
        mutation && sent && (error.kind !== 'api' || error.code === 'RepositoryOutcomeUnknown' || generation !== this.generation),diagnosticId);
      throw new ApiClientFailure('network', undefined, mutation && sent,diagnosticId);
    }
    finally { clearTimeout(timer); this.pending.delete(controller); controller.abort(); }
  }
  async query(query: ApiQuery): Promise<ApiQueryValue> {
    const capabilityRevision = this.capabilityRevision,generation=this.generation;
    const sequence=query.type==='session'?++this.sessionSequence:0;
    const value = await this.request('/api/v1/queries', { query });
    if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');
    if (!isApiQueryValue(value) || value.type !== query.type) throw new ApiClientFailure('invalid');
    if (value.type==='session'&&capabilityRevision!==this.capabilityRevision) return this.query(query);
    if (value.type === 'session') {
      if(sequence<this.acceptedSessionSequence){
        if(!this.identity)throw new ApiClientFailure('api','Unauthorized');
        try{await this.flushRevocations();}catch{throw new ApiClientFailure('storage');}
        if(generation!==this.generation||!this.identity)throw new ApiClientFailure('api','Unauthorized');
        return this.identity;
      }
      const old = this.scope();
      const previous=this.identity;
      this.acceptedSessionSequence=sequence;
      this.identity = value;
      if (old&&previous?.userId===value.userId&&previous.role===value.role&&previous.accessGeneration&&value.accessGeneration&&previous.accessGeneration!==value.accessGeneration)
        this.revokedScopes.set(old,true);
      try{await this.flushRevocations();}catch{throw new ApiClientFailure('storage');}
      if(generation!==this.generation||!this.identity)throw new ApiClientFailure('api','Unauthorized');
      return this.identity;
    }
    return value;
  }
  async pendingAdministrative():Promise<readonly Models['AdministrativeEnvelope'][]> {
    if(!this.journal)return [];const generation=this.generation;await this.query({type:'session'});const scope=this.scope();if(!scope||generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');
    try{const values=await this.journal.loadAdministrative!(scope),allowed:Models['AdministrativeEnvelope'][]=[];
      for(const value of values){if(value.action.action==='email'||this.identity?.capabilities.administration)allowed.push(value);else await this.journal.removeAdministrative!(scope,value.operationId);}
      if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');return allowed;
    }catch(error){if(error instanceof ApiClientFailure)throw error;throw new ApiClientFailure('storage');}
  }
  async administration(envelope:Models['AdministrativeEnvelope']):Promise<Models['AdministrationView']>{
    if(!isModel(envelope,'AdministrativeEnvelope'))throw new ApiClientFailure('invalid');
    const action=envelope.action;
    if((action.action==='settings_secret'&&this.isSessionCredential(action.secret??''))||(['management_step_up','email_verify'].includes(action.action)&&this.isSessionCredential(action.proof??'')))throw new ApiClientFailure('api','InvalidConfiguration');
    const frozen=structuredClone(envelope),generation=this.generation,durable=this.journal&&['assign','revoke','delegate','seats','email'].includes(frozen.action.action);
    let scope:string|null=null;
    if(durable){await this.query({type:'session'});scope=this.scope();if(!scope||generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');try{await this.flushRevocations();await this.journal!.saveAdministrative!(scope,frozen);}catch{throw new ApiClientFailure('storage');}if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');}
    try{
      const value=await this.request('/api/v1/admin/access',frozen);
      if(!isModel(value,'AdministrationView'))throw new ApiClientFailure('invalid',undefined,durable===true);
      if(durable&&scope)try{await this.journal!.removeAdministrative!(scope,frozen.operationId);}catch{throw new ApiClientFailure('storage',undefined,true);}
      if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized',true);return value;
    }catch(error){if(durable&&scope&&error instanceof ApiClientFailure&&error.kind==='api'&&!error.outcomeUnknown&&!['RepositoryUnavailable','RepositoryOutcomeUnknown','InfrastructureUnavailable'].includes(error.code??''))await this.journal!.removeAdministrative!(scope,frozen.operationId);throw error;}
  }
  // Read receipts are monotonic, server-idempotent facts, not recoverable business drafts.
  // Reconcile an uncertain response with read_state instead of putting it into the mutation journal.
  async acknowledgeRead(envelope: CommandEnvelope): Promise<CommandView> {
    if (!isApiCommand(envelope.command) || !['mark_chat_read','mark_inbox_read'].includes(envelope.command.type) || !envelope.operationId.trim()) throw new ApiClientFailure('invalid');
    const generation=this.generation;
    const value=await this.request('/api/v1/commands',structuredClone(envelope));
    if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized',true);
    if(!exactFields(value,['kind','id'])||typeof value.kind!=='string'||value.id!==null&&typeof value.id!=='string')throw new ApiClientFailure('invalid');
    return {kind:value.kind,id:value.id as string|null};
  }
  async command(envelope: CommandEnvelope): Promise<CommandView> {
    const invocationGeneration = this.generation, operationId = envelope.operationId;
    // The durable Admin journal owns an in-flight intent. Stateless consumers
    // must reach the server's idempotency boundary, even concurrently.
    if (this.journal) {
      if (this.activeCommands.has(operationId)) throw new ApiClientFailure('api', 'Conflict');
      this.activeCommands.set(operationId, invocationGeneration);
    }
    try{
    let frozen: CommandEnvelope;
    try { frozen = this.journal ? JSON.parse(commandText(envelope)) as CommandEnvelope : structuredClone(envelope); } catch { throw new ApiClientFailure('invalid'); }
    const generation = this.generation;
    let scope: string | null = null, saved = false;
    if (this.journal) {
      await this.query({ type: 'session' });
      if (generation !== this.generation || !(scope = this.scope())) throw new ApiClientFailure('api','Unauthorized');
      const area = commandArea(frozen.command), capabilities = this.identity!.capabilities;
       if (!(area === 'catalog' && capabilities.catalog || area==='repayment_settings'&&capabilities.repaymentSettings || area === 'settings' && capabilities.policy && capabilities.settingsAdmitted || area === 'support' && capabilities.support || area==='finance'&&capabilities.finance&&(frozen.command.type!=='threshold'||capabilities.policy)||area==='notifications'||area==='resolution'&&capabilities.resolution)) throw new ApiClientFailure('api','Unauthorized');
      try { await this.flushRevocations(); if (generation !== this.generation) throw new ApiClientFailure('api','Unauthorized'); await this.journal.save(scope,frozen); saved = true; }
      catch (error) { if (error instanceof ApiClientFailure) throw error; throw error instanceof CommandJournalConflict ? new ApiClientFailure('api','Conflict') : new ApiClientFailure('storage'); }
      if (generation !== this.generation) throw new ApiClientFailure('api','Unauthorized');
    }
    let acknowledged = false;
    try {
      const value = await this.request('/api/v1/commands', frozen);
      if (!exactFields(value, ['kind', 'id']) || typeof value.kind !== 'string' || value.id !== null && typeof value.id !== 'string') throw new ApiClientFailure('invalid');
      acknowledged = true;
      if(saved&&scope&&frozen.command.type==='message'){
        try{const media=await this.journal!.loadMedia(scope);for(const photo of media.photos)if(photo.chatId===frozen.command.chatId&&frozen.command.photoIds.includes(photo.id))await this.journal!.removePhoto(scope,photo.id);await this.journal!.saveDraft(scope,frozen.command.chatId,'');}
        catch{throw new ApiClientFailure('storage',undefined,true);}
      }
      if (saved && scope) { try { await this.journal!.remove(scope,frozen.operationId); } catch { throw new ApiClientFailure('storage',undefined,true); } }
      if (generation !== this.generation) throw new ApiClientFailure('api','Unauthorized',true);
      this.settled(frozen.operationId);return { kind: value.kind, id: value.id as string | null };
    } catch (error) {
      if (frozen.command.type === 'publish_policy' && error instanceof ApiClientFailure && error.code === 'Unauthorized') {
        const identity = await this.query({type:'session'});
        if (generation !== this.generation) throw new ApiClientFailure('api','Unauthorized');
        if (identity.type==='session'&&identity.role==='admin'&&identity.capabilities.policy) throw error;
      }
      if (!acknowledged && saved && scope && error instanceof ApiClientFailure && error.kind === 'api' && !['RepositoryUnavailable','RepositoryOutcomeUnknown','InfrastructureUnavailable'].includes(error.code ?? '')) {
        try { await this.journal!.remove(scope,frozen.operationId); } catch { throw new ApiClientFailure('storage',undefined,error.outcomeUnknown); }
      }
      throw error;
    }
    } finally { if (this.activeCommands.get(operationId) === invocationGeneration) this.activeCommands.delete(operationId); }
  }
  async pendingCommands(): Promise<readonly CommandEnvelope[]> {
    if (!this.journal) return [];
    const generation = this.generation;
    await this.query({ type: 'session' });
    const scope = this.scope(), capabilities = this.identity?.type === 'session' ? this.identity.capabilities : null;
    if (generation !== this.generation || !scope || !capabilities) throw new ApiClientFailure('api','Unauthorized');
      const retain: CommandArea[] = ['notifications','administration',...(capabilities.repaymentSettings?['repayment_settings' as const]:[]),...(capabilities.resolution?['resolution' as const]:[]),...(capabilities.catalog ? ['catalog' as const] : []),...(capabilities.policy ? ['settings' as const] : []),...(capabilities.support ? ['support' as const] : []),...(capabilities.finance?['finance' as const]:[])];
    const visible = retain.filter(area=>area !== 'settings' || capabilities.settingsAdmitted);
    try {
      await this.flushRevocations();
      if (generation !== this.generation) throw new ApiClientFailure('api','Unauthorized');
      const restored = await this.journal.load(scope,visible,retain),values:CommandEnvelope[]=[];
      if (generation !== this.generation) throw new ApiClientFailure('api','Unauthorized');
      for(const value of restored){
        if(!this.unresolved(value.operationId))continue;
         const command=value.command;
         // D03 retires old automatic email continuations, not explicit settings writes.
         if(command.type==='preferences'&&!value.operationId.startsWith(personalPreferencePrefix)){await this.journal.remove(scope,value.operationId);continue;}
        if(command.type==='threshold'&&!capabilities.policy){await this.journal.remove(scope,value.operationId);continue;}
        if(command.type==='agree_repayment'||command.type==='receive_repayment'||command.type==='close_repayment'||command.type==='threshold'){
          try{await this.query(command.type==='threshold'?{type:'debt',masterId:command.masterId}:{type:'repayment',requestId:command.requestId});}
          catch(error){if(error instanceof ApiClientFailure&&error.code==='NotFound'){await this.journal.remove(scope,value.operationId);continue;}throw error;}
        }
        if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');values.push(value);
      }
      const support = values.filter(value=>commandArea(value.command)==='support');
      if (!support.length) return values.filter(value=>this.unresolved(value.operationId));
      const dialogs = await this.query({ type: 'dialogs' });
      if (generation !== this.generation) throw new ApiClientFailure('api','Unauthorized');
      if (dialogs.type !== 'dialogs') throw new ApiClientFailure('invalid');
      const contacts = support.some(value=>value.command.type==='support'&&value.command.basis==='contact') ? await this.query({type:'support_requests'}) : null;
      if (generation !== this.generation) throw new ApiClientFailure('api','Unauthorized');
      if (contacts && contacts.type !== 'support_requests') throw new ApiClientFailure('invalid');
      const result: CommandEnvelope[] = [];
      for (const value of values) {
        const command = value.command;
        const available = command.type === 'message' || command.type === 'close_support' ? dialogs.dialogs.some(dialog=>dialog.context==='support'&&dialog.id===command.chatId) :
          command.type === 'support' && command.basis === 'contact' ? contacts?.type === 'support_requests' && contacts.requests.some(request=>request.id===command.basisId&&request.userId===command.userId&&request.userRole===command.userRole&&
            (request.status==='pending'||request.status==='opened'&&request.chatId===command.id)) : true;
        if (available) result.push(value); else await this.journal.remove(scope,value.operationId);
        if (generation !== this.generation) throw new ApiClientFailure('api','Unauthorized');
      }
      return result.filter(value=>this.unresolved(value.operationId));
    } catch (error) { if (error instanceof ApiClientFailure) throw error; throw new ApiClientFailure('storage'); }
  }
  async translate(original: string, source: string, target: string): Promise<string> {
    const value = await this.request('/api/v1/translations/draft', { original, source, target });
    if (!exactFields(value, ['candidate', 'approved']) || typeof value.candidate !== 'string' || value.approved !== false) throw new ApiClientFailure('invalid');
    return value.candidate;
  }
  async settingsAccess(secret: string, operationId: string): Promise<number> {
    if(this.isSessionCredential(secret))throw new ApiClientFailure('api','InvalidConfiguration');
    const value = await this.request('/api/v1/account/access', { method: 'settings', proof: secret, operationId });
    if (!exactFields(value, ['expiresAt']) || !Number.isSafeInteger(value.expiresAt)) throw new ApiClientFailure('invalid');
    this.capabilityRevision++;
    return value.expiresAt as number;
  }
  async messageTranslation(messageId: string, target: string): Promise<Models['MessageTranslationView']> {
    const value = await this.request('/api/v1/translations/message', { messageId, target });
    if (!isModel(value, 'MessageTranslationView') || value.locale !== target) throw new ApiClientFailure('invalid');
    return value;
  }
  async photo(id: string): Promise<Uint8Array> {
    const value = await this.request(`/api/v1/photos/${encodeURIComponent(id)}`, {}, true);
    if (!(value instanceof Uint8Array)) throw new ApiClientFailure('invalid');
    return value;
  }
  async uploadPhoto(id: string, operationId: string, reference: Models['PhotoReferenceView'], mime: string, source: Uint8Array): Promise<Models['StoredPhotoView']> {
    if (!isModel(reference,'PhotoReferenceView') || !['image/jpeg','image/png','image/webp'].includes(mime) || !(source instanceof Uint8Array) || !source.length || source.length > 10485760 || typeof id!=='string' || !id.trim() || typeof operationId!=='string' || !operationId.trim() || /[\r\n]/.test(operationId+reference.id)) throw new ApiClientFailure('invalid');
    const frozen = structuredClone(reference), detached=new Uint8Array(source), generation=this.generation;
    let scope:string|null=null;
    if(this.journal){const context=await this.mediaContext();scope=context.scope;if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');if(frozen.kind!=='chat'||!context.dialogs.some(dialog=>dialog.id===frozen.id&&dialog.canPhoto))throw new ApiClientFailure('api','ChatClosed');
      let raw='';for(let index=0;index<detached.length;index+=32768)raw+=String.fromCharCode(...detached.subarray(index,index+32768));
      try{await this.journal.savePhoto(scope,{id,operationId,chatId:frozen.id,mime,source:btoa(raw),photo:null});}catch(error){throw error instanceof CommandJournalConflict?new ApiClientFailure('api','Conflict'):new ApiClientFailure('storage');}
      if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');
    }
    const value = await this.request(`/api/v1/photos/${encodeURIComponent(id)}`,{},false,{ source: detached, mime, operationId, reference: frozen });
    if (!isModel(value,'StoredPhotoView') || !value.present || value.format !== 'image/webp' || value.id !== id || value.businessRef.kind !== frozen.kind || value.businessRef.id !== frozen.id) throw new ApiClientFailure('invalid',undefined,true);
    if(this.journal&&scope){if(value.ownerId!==this.identity?.userId)throw new ApiClientFailure('invalid',undefined,true);try{await this.journal.confirmPhoto(scope,id,value);}catch{throw new ApiClientFailure('storage',undefined,true);}if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized',true);}
    return value;
  }
  private async mediaContext():Promise<{scope:string;generation:number;dialogs:readonly Models['DialogProjection'][]}>{
    const generation=this.generation;await this.pendingCommands();const scope=this.scope();if(generation!==this.generation||!scope||!this.identity?.capabilities.support)throw new ApiClientFailure('api','Unauthorized');
    const value=await this.query({type:'dialogs'});if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');if(value.type!=='dialogs'||value.dialogs.some(dialog=>dialog.context!=='support'))throw new ApiClientFailure('invalid');return {scope,generation,dialogs:value.dialogs};
  }
  async pendingMedia():Promise<AdminMediaState>{
    if(!this.journal)return {photos:[],drafts:[]};const context=await this.mediaContext();
    try{
      const state=await this.journal.loadMedia(context.scope);if(context.generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');const available=new Map(context.dialogs.map(dialog=>[dialog.id,dialog])),photos:AdminMediaState['photos'][number][]=[],drafts:AdminMediaState['drafts'][number][]=[];
      for(const value of state.photos){const dialog=available.get(value.chatId);if(!dialog||value.photo&&!dialog.canSend)await this.journal.removePhoto(context.scope,value.id);else photos.push({id:value.id,operationId:value.operationId,chatId:value.chatId,registered:value.photo!==null});if(context.generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');}
      for(const value of state.drafts){if(available.get(value.chatId)?.canSend)drafts.push(value);else await this.journal.saveDraft(context.scope,value.chatId,'');if(context.generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');}
      return {photos,drafts};
    }catch(error){if(error instanceof ApiClientFailure)throw error;throw new ApiClientFailure('storage');}
  }
  async retryPhoto(id:string):Promise<Models['StoredPhotoView']>{
    if(!this.journal)throw new ApiClientFailure('storage');const context=await this.mediaContext();let value:PhotoIntent|undefined;
    try{value=(await this.journal.loadMedia(context.scope)).photos.find(value=>value.id===id);}catch{throw new ApiClientFailure('storage');}
    if(context.generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');if(!value||!context.dialogs.some(dialog=>dialog.id===value!.chatId))throw new ApiClientFailure('api','Unauthorized');
    if(value.photo){await this.photo(value.id);if(context.generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');return value.photo;}
    let bytes:Uint8Array<ArrayBuffer>;try{const raw=atob(value.source!);bytes=Uint8Array.from(raw,char=>char.charCodeAt(0));if(btoa(raw)!==value.source||!bytes.length||bytes.length>10485760)throw new Error();}catch{throw new ApiClientFailure('storage');}
    const stored=await this.request(`/api/v1/photos/${encodeURIComponent(value.id)}`,{},false,{source:bytes,mime:value.mime,operationId:value.operationId,reference:{kind:'chat',id:value.chatId}});
    if(!isModel(stored,'StoredPhotoView')||!stored.present||stored.id!==value.id||stored.ownerId!==this.identity?.userId||stored.businessRef.kind!=='chat'||stored.businessRef.id!==value.chatId)throw new ApiClientFailure('invalid',undefined,true);
    if(context.generation!==this.generation)throw new ApiClientFailure('api','Unauthorized',true);try{await this.journal.confirmPhoto(context.scope,id,stored);}catch{throw new ApiClientFailure('storage',undefined,true);}if(context.generation!==this.generation)throw new ApiClientFailure('api','Unauthorized',true);return stored;
  }
  async discardPhoto(id:string):Promise<void>{if(!this.journal)throw new ApiClientFailure('storage');const context=await this.mediaContext();try{const value=(await this.journal.loadMedia(context.scope)).photos.find(value=>value.id===id);if(!value||!context.dialogs.some(dialog=>dialog.id===value.chatId))throw new ApiClientFailure('api','Unauthorized');if(context.generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');await this.journal.removePhoto(context.scope,id);}catch(error){if(error instanceof ApiClientFailure)throw error;throw new ApiClientFailure('storage');}}
  async checkpointChat(chatId:string,text:string):Promise<void>{if(!this.journal)return;const generation=this.generation,scope=this.scope();if(!scope||!this.identity?.capabilities.support)throw new ApiClientFailure('api','Unauthorized');try{await this.flushRevocations();if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');await this.journal.saveDraft(scope,chatId,text);if(generation!==this.generation)throw new ApiClientFailure('api','Unauthorized');}catch(error){if(error instanceof ApiClientFailure)throw error;throw new ApiClientFailure('storage');}}
  async supportRequestTranslation(requestId: string, target: string): Promise<Models['MessageTranslationView']> {
    const value = await this.request('/api/v1/translations/support-request', { requestId, target });
    if (!isModel(value, 'MessageTranslationView') || value.locale !== target) throw new ApiClientFailure('invalid');
    return value;
  }
}
