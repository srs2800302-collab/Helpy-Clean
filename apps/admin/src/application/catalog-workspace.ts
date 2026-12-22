import { isModel, type ApiCommand, type ApiQuery, type ApiQueryValue, type CatalogRevision, type CommandEnvelope, type CommandView, type Models, type UiKey } from '@helpy/contracts';
import type { AdminMediaState } from './command-journal.ts';

const retryableCodes = new Set(['RepositoryUnavailable', 'RepositoryOutcomeUnknown', 'InfrastructureUnavailable']);

export class ApiClientFailure extends Error {
  readonly kind: 'network' | 'timeout' | 'invalid' | 'api' | 'storage';
  readonly code: string | undefined;
  readonly outcomeUnknown: boolean;
  readonly diagnosticId:string|undefined;
  constructor(kind: ApiClientFailure['kind'], code?: string, outcomeUnknown = false,diagnosticId?:string) {
    super(kind); this.kind = kind; this.code = code; this.outcomeUnknown = outcomeUnknown;this.diagnosticId=diagnosticId&&/^[a-f0-9]{32}$/.test(diagnosticId)?diagnosticId:undefined;
  }
}
export interface AdminApi {
  setInterfaceLanguage?(language:'th'|'ru'|'en',explicit?:boolean):void;
  open(session: string): void;
  isSessionCredential?(value:string):boolean;
  query(query: ApiQuery): Promise<ApiQueryValue>;
  command(envelope: CommandEnvelope): Promise<CommandView>;
  acknowledgeRead?(envelope: CommandEnvelope): Promise<CommandView>;
  translate(original: string, source: string, target: string): Promise<string>;
  settingsAccess?(secret: string, operationId: string): Promise<number>;
  pendingAdministrative?():Promise<readonly Models['AdministrativeEnvelope'][]>;
  administration?(envelope:Models['AdministrativeEnvelope']):Promise<Models['AdministrationView']>;
  messageTranslation?(messageId: string, target: string): Promise<Models['MessageTranslationView']>;
  supportRequestTranslation?(requestId: string, target: string): Promise<Models['MessageTranslationView']>;
  photo?(id: string): Promise<Uint8Array>;
  uploadPhoto?(id: string, operationId: string, reference: Models['PhotoReferenceView'], mime: string, source: Uint8Array): Promise<Models['StoredPhotoView']>;
  pendingCommands?(): Promise<readonly CommandEnvelope[]>;
  pendingMedia?(): Promise<AdminMediaState>;
  retryPhoto?(id: string): Promise<Models['StoredPhotoView']>;
  discardPhoto?(id: string): Promise<void>;
  checkpointChat?(chatId: string, text: string): Promise<void>;
}
export function validDraft(value: unknown): value is CatalogRevision {
  if (!isModel(value, 'CatalogRevision')) return false;
  const validNumbers = (node: unknown): boolean => !node || typeof node !== 'object' ||
    Object.entries(node).every(([key, entry]) => (key !== 'equals' || typeof entry !== 'number' || Number.isSafeInteger(entry) && entry > 0) && validNumbers(entry));
  return validNumbers(value);
}

function normalizePhotoFormats(value: CatalogRevision): CatalogRevision {
  return { ...value, scenarios: value.scenarios.map(scenario => ({
    ...scenario, form: { ...scenario.form, photos: scenario.form.photos.map(photo => ({
      ...photo, formats: [...new Set([...photo.formats, ...(photo.formats.some(format => format === 'image/jpeg' || format === 'image/png') ? ['image/webp'] : [])])],
    })) },
  })) };
}
export class CatalogWorkspace {
  readonly api: AdminApi;
  current: CatalogRevision | null = null;
  drafts: readonly CatalogRevision[] = [];
  connected = false;
  busy = false;
  loading = false;
  status: UiKey | null = null;
  success: UiKey | null = null;
  pending: CommandEnvelope | null = null;
  recovered: readonly CommandEnvelope[] = [];
  capabilities: Models['SessionCapabilities'] | null = null;
  administrativeLevel:'superadmin'|'administrator'|null=null;
  work:Models['AdministrativeWork']|null=null;
  readonly sessionAware: boolean;
  private session = 0;
  private revision = 0;
  private reading=false;
  private accessGeneration: string | undefined;
  private sessionUserId: string | undefined;
  private readonly newCandidates = new Set<CatalogRevision>();
  private readonly listeners = new Set<() => void>();
  constructor(api: AdminApi, sessionAware = false) { this.api = api; this.sessionAware = sessionAware; }
  /** Invalidate dependent read cursors when the admitted session scope changes. */
  get synchronizationScope(): string {
    return JSON.stringify([this.session, this.sessionUserId, this.accessGeneration, this.administrativeLevel, this.capabilities]);
  }
  get refreshInProgress(): boolean { return this.reading || this.loading || this.busy; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private changed(): void { for (const listener of this.listeners) listener(); }
  async connect(session: string): Promise<void> { this.disconnect(); this.api.open(session); await this.refresh(); }
  candidate(): CatalogRevision {
    const source = this.current;
    const candidate: CatalogRevision = source ? normalizePhotoFormats({ ...structuredClone(source), version: Math.max(source.version, ...this.drafts.filter(draft => draft.id === source.id).map(draft => draft.version)) + 1, sequence: 1, status: 'draft',
      texts: source.texts.map(text => ({ ...text, editions: Object.fromEntries(Object.entries(text.editions).map(([locale, edition]) => [locale, { ...edition, approvedBy: null }])) })) }) :
      { id: 'catalog', version: Math.max(0, ...this.drafts.filter(draft => draft.id === 'catalog').map(draft => draft.version)) + 1, sequence: 1, status: 'draft', texts: [], categories: [], entities: [], scenarios: [], blocks: [], bindings: [] };
    this.newCandidates.add(candidate);
    return candidate;
  }
  discardCandidate(draft: CatalogRevision): void { this.newCandidates.delete(draft); }
  private sameIdentity(a: CatalogRevision, b: CatalogRevision): boolean { return a.id === b.id && a.version === b.version; }
  private retired(draft: CatalogRevision): boolean { return this.current?.id === draft.id && this.current.version >= draft.version; }
  previewable(draft: CatalogRevision): boolean {
    if (!this.connected || draft.status !== 'draft') return false;
    const saved = this.drafts.find(item => item.id === draft.id && item.version === draft.version);
    const local = [...this.newCandidates].find(item => this.sameIdentity(item, draft));
    if (this.retired(draft)) return false;
    if (local) return !saved && local.sequence === draft.sequence;
    return saved?.sequence === draft.sequence;
  }
  async save(value: unknown, selected: CatalogRevision): Promise<void> {
    if (!validDraft(value)) { this.status = 'invalidInput'; this.changed(); return; }
    const saved = this.drafts.find(draft => draft.id === selected.id && draft.version === selected.version);
    const creating = this.newCandidates.has(selected);
    if (this.retired(selected) || (creating ? saved !== undefined : !saved || saved.sequence !== selected.sequence)) {
      const session = this.session;
      await this.refresh();
      if (session === this.session) { this.status = 'conflict'; this.changed(); }
      return;
    }
    if (value.id !== selected.id || value.version !== selected.version || value.sequence !== selected.sequence || value.status !== 'draft') { this.status = 'invalidInput'; this.changed(); return; }
    const draft = { ...normalizePhotoFormats(structuredClone(value)), id: selected.id, version: selected.version, status: 'draft' as const, sequence: saved ? saved.sequence + 1 : 1,
      texts: value.texts.map(text => {
        const previous = saved?.texts.find(old => old.id === text.id);
        const changed = previous && (text.meaning !== previous.meaning || Object.keys({ ...previous.editions, ...text.editions }).some(locale => text.editions[locale]?.text !== previous.editions[locale]?.text));
        const revision = changed ? previous.revision + 1 : previous?.revision ?? text.revision;
        return { ...text, revision, editions: Object.fromEntries(Object.entries(text.editions).map(([locale, edition]) => [locale,
          { ...edition, revision, approvedBy: changed || !previous ? null : previous.editions[locale]?.approvedBy ?? null }])) };
      }) };
    await this.execute({ type: 'save_catalog', draft, expectedSequence: saved?.sequence ?? null });
  }
  disconnect(): void { this.session++; this.revision++;this.reading=false;this.accessGeneration=undefined;this.sessionUserId=undefined; this.api.open(''); this.current = null; this.drafts = []; this.capabilities = null;this.administrativeLevel=null;this.work=null; this.newCandidates.clear(); this.connected = false; this.busy = false; this.loading = false; this.pending = null; this.recovered = []; this.status = null; this.changed(); }
  async refresh(background = false, accessOnly = false): Promise<boolean> {
    if (background && (this.reading || this.loading || this.busy || !this.connected)) return false;
    const revision = ++this.revision;
    this.reading=true;
    const before = JSON.stringify([this.current, this.drafts, this.connected, this.status, this.capabilities, this.recovered,this.administrativeLevel,this.work,this.synchronizationScope]);
    if (!background) { this.loading = true; this.changed(); }
    try {
      if (this.sessionAware) {
        const identity = await this.api.query({ type: 'session' });
        if (revision !== this.revision) return false;
        if (identity.type !== 'session' || identity.role !== 'admin') throw new ApiClientFailure('api', 'Unauthorized');
        const sameAccess = this.connected && this.sessionUserId === identity.userId && this.accessGeneration === identity.accessGeneration &&
          this.administrativeLevel === (identity.administrativeLevel ?? null) &&
          JSON.stringify(this.capabilities) === JSON.stringify(identity.capabilities);
        this.sessionUserId = identity.userId;
        this.accessGeneration = identity.accessGeneration;
        this.capabilities = identity.capabilities;
        this.work=identity.work??null;
        this.administrativeLevel=identity.administrativeLevel??null;
        // Revalidate access and the header without rereading the catalogue or
        // command journal. Permission/generation changes take the full path.
        if (accessOnly && sameAccess) return true;
        if (this.api.pendingCommands) {
          const commands = await this.api.pendingCommands(); if (revision !== this.revision) return false;
          this.recovered = commands.filter(entry=>entry.command.type!=='preferences');
        }
        if (!identity.capabilities.catalog) { this.current = null; this.drafts = []; this.newCandidates.clear(); this.connected = true; this.status = null; return true; }
      }
      const value = await this.api.query({ type: 'admin_catalog' });
      if (revision !== this.revision) return false;
      if (value.type !== 'admin_catalog') throw new ApiClientFailure('invalid');
      if (this.current && (!value.current || this.current.id === value.current.id &&
        (value.current.version < this.current.version || value.current.version === this.current.version && value.current.sequence < this.current.sequence))) { this.status = 'conflict'; return false; }
      if (this.drafts.some(draft => {
        const next = value.drafts.find(next => next.id === draft.id && next.version === draft.version);
        return next ? next.sequence < draft.sequence : !(value.current?.id === draft.id && value.current.version >= draft.version);
      })) { this.status = 'conflict'; return false; }
      this.current = value.current; this.drafts = value.drafts; this.connected = true;
      const conflict = [...this.newCandidates].some(candidate => this.retired(candidate) || this.drafts.some(draft => this.sameIdentity(draft, candidate)));
      this.status = conflict ? 'conflict' : background && this.status === 'saved' ? 'saved' : null;
      return true;
    } catch (error) { if (revision === this.revision) this.failed(error); return false; }
    finally { if (revision === this.revision) { this.reading=false;this.loading = false; if (!background || before !== JSON.stringify([this.current, this.drafts, this.connected, this.status, this.capabilities, this.recovered,this.administrativeLevel,this.work,this.synchronizationScope])) this.changed(); } }
  }
  private failed(error: unknown): void {
    const code = error instanceof ApiClientFailure ? error.code : undefined;
    this.status = code === 'Unauthorized'||code==='Forbidden' ? 'accessDenied' : ['Conflict', 'StaleRevision'].includes(code ?? '') ? 'conflict' : retryableCodes.has(code ?? '') ? 'loadFailed' : error instanceof ApiClientFailure && error.kind === 'api' ? 'invalidInput' : 'loadFailed';
    if (code === 'Unauthorized') { this.api.open(''); this.pending = null; this.recovered = []; this.connected = false; this.current = null; this.drafts = []; this.capabilities = null;this.administrativeLevel=null; this.newCandidates.clear(); }
  }
  async execute(command: ApiCommand): Promise<void> {
    if (this.busy || this.pending) return;
    this.pending = { operationId: crypto.randomUUID(), command: structuredClone(command) };
    await this.retry();
  }
  async retryRecovered(operationId: string): Promise<void> {
    if (this.busy || this.pending) return;
    const command = this.recovered.find(value=>value.operationId===operationId); if (!command) return;
    this.pending = structuredClone(command); await this.retry();
  }
  async retry(): Promise<void> {
    if (this.busy || !this.pending) return;
    const pending = this.pending, session = this.session;
    this.busy = true; this.status = null; this.success = null; this.changed();
    try {
      await this.api.command(pending);
      if (session !== this.session) return;
      this.pending = null;
      if (pending.command.type === 'save_catalog' && isModel(pending.command.draft, 'CatalogRevision')) {
        const saved = pending.command.draft;
        for (const candidate of this.newCandidates) if (this.sameIdentity(candidate, saved)) this.newCandidates.delete(candidate);
      }
      await this.refresh();
      if (session === this.session && this.status === null) {
        this.status = 'saved';
        switch (pending.command.type) {
          case 'save_catalog': this.success = 'draftSaved'; break;
          case 'approve_text': this.success = 'translationApproved'; break;
          case 'approve_content_set': this.success = 'catalogueTextsApproved'; break;
          case 'publish_catalog': this.success = 'cataloguePublished'; break;
        }
      }
    } catch (error) {
      if (session !== this.session) return;
      if (pending.command.type==='publish_policy'&&error instanceof ApiClientFailure&&error.code==='Unauthorized') {
        this.pending=null;await this.refresh();
        if(session===this.session&&this.connected){this.status='accessDenied';this.changed();}
        return;
      }
      if (error instanceof ApiClientFailure && error.kind === 'api' && !retryableCodes.has(error.code ?? '')) {
        this.pending = null;
        await this.refresh();
      }
      if (session === this.session) this.failed(error);
    } finally { if (session === this.session) { this.busy = false; this.changed(); } }
  }
}
