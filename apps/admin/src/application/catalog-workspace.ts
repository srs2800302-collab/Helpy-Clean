import { isModel, encodeWire, type Json, type ApiCommand, type ApiQuery, type ApiQueryValue, type CatalogRevision, type CommandEnvelope, type CommandView, type UiKey } from '@helpy/contracts';

const retryableCodes = new Set(['RepositoryUnavailable', 'RepositoryOutcomeUnknown', 'InfrastructureUnavailable']);

export class ApiClientFailure extends Error {
  readonly kind: 'network' | 'timeout' | 'invalid' | 'api';
  readonly code: string | undefined;
  constructor(kind: ApiClientFailure['kind'], code?: string) { super(kind); this.kind = kind; this.code = code; }
}
export interface AdminApi {
  open(session: string): void;
  query(query: ApiQuery): Promise<ApiQueryValue>;
  command(envelope: CommandEnvelope): Promise<CommandView>;
  translate(original: string, source: string, target: string): Promise<string>;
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
  private session = 0;
  private revision = 0;
  private readonly newCandidates = new Set<CatalogRevision>();
  private readonly listeners = new Set<() => void>();
  constructor(api: AdminApi) { this.api = api; }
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
    const draft = { ...normalizePhotoFormats(structuredClone(value)), id: selected.id, version: selected.version, status: 'draft', sequence: saved ? saved.sequence + 1 : 1,
      texts: value.texts.map(text => {
        const previous = saved?.texts.find(old => old.id === text.id);
        const changed = previous && (text.meaning !== previous.meaning || Object.keys({ ...previous.editions, ...text.editions }).some(locale => text.editions[locale]?.text !== previous.editions[locale]?.text));
        const revision = changed ? previous.revision + 1 : previous?.revision ?? text.revision;
        return { ...text, revision, editions: Object.fromEntries(Object.entries(text.editions).map(([locale, edition]) => [locale,
          { ...edition, revision, approvedBy: changed || !previous ? null : previous.editions[locale]?.approvedBy ?? null }])) };
      }) };
    await this.execute({ type: 'save_catalog', draft: encodeWire(draft) as { readonly [key: string]: Json }, expectedSequence: saved?.sequence ?? null });
  }
  disconnect(): void { this.session++; this.revision++; this.api.open(''); this.current = null; this.drafts = []; this.newCandidates.clear(); this.connected = false; this.busy = false; this.loading = false; this.pending = null; this.status = null; this.changed(); }
  async refresh(background = false): Promise<void> {
    if (background && (this.loading || this.busy || !this.connected)) return;
    const revision = ++this.revision;
    const before = JSON.stringify([this.current, this.drafts, this.connected, this.status]);
    if (!background) { this.loading = true; this.changed(); }
    try {
      const value = await this.api.query({ type: 'admin_catalog' });
      if (revision !== this.revision) return;
      if (value.type !== 'admin_catalog') throw new ApiClientFailure('invalid');
      if (this.current && (!value.current || this.current.id === value.current.id &&
        (value.current.version < this.current.version || value.current.version === this.current.version && value.current.sequence < this.current.sequence))) { this.status = 'conflict'; return; }
      if (this.drafts.some(draft => {
        const next = value.drafts.find(next => next.id === draft.id && next.version === draft.version);
        return next ? next.sequence < draft.sequence : !(value.current?.id === draft.id && value.current.version >= draft.version);
      })) { this.status = 'conflict'; return; }
      this.current = value.current; this.drafts = value.drafts; this.connected = true;
      const conflict = [...this.newCandidates].some(candidate => this.retired(candidate) || this.drafts.some(draft => this.sameIdentity(draft, candidate)));
      this.status = conflict ? 'conflict' : background && this.status === 'saved' ? 'saved' : null;
    } catch (error) { if (revision === this.revision) this.failed(error); }
    finally { if (revision === this.revision) { this.loading = false; if (!background || before !== JSON.stringify([this.current, this.drafts, this.connected, this.status])) this.changed(); } }
  }
  private failed(error: unknown): void {
    const code = error instanceof ApiClientFailure ? error.code : undefined;
    this.status = code === 'Unauthorized' ? 'accessDenied' : ['Conflict', 'StaleRevision'].includes(code ?? '') ? 'conflict' : retryableCodes.has(code ?? '') ? 'loadFailed' : error instanceof ApiClientFailure && error.kind === 'api' ? 'invalidInput' : 'loadFailed';
    if (code === 'Unauthorized') { this.api.open(''); this.pending = null; this.connected = false; this.current = null; this.drafts = []; this.newCandidates.clear(); }
  }
  async execute(command: ApiCommand): Promise<void> {
    if (this.busy || this.pending) return;
    this.pending = { operationId: crypto.randomUUID(), command: structuredClone(command) };
    await this.retry();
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
      if (error instanceof ApiClientFailure && error.kind === 'api' && !retryableCodes.has(error.code ?? '')) {
        this.pending = null;
        await this.refresh();
      }
      if (session === this.session) this.failed(error);
    } finally { if (session === this.session) { this.busy = false; this.changed(); } }
  }
}
