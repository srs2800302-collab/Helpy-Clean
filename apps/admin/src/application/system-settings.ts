import { isModel, modelFields, type CommandEnvelope, type Models, type UiKey } from '@helpy/contracts';
import { ApiClientFailure, type AdminApi } from './catalog-workspace.ts';

export class SystemSettings {
  readonly api: AdminApi;
  view: Extract<Awaited<ReturnType<AdminApi['query']>>, { type: 'admin_policy' }> | null = null;
  draft: Record<string, unknown> | null = null;
  baseVersion: string | null = null;
  dirty = false;
  busy = false;
  loading = false;
  status: UiKey | null = null;
  pending: CommandEnvelope | null = null;
  admissionUntil: number | null = null;
  readonly units=new Map<string,'hours'|'minutes'|'days'|'years'>();
  private generation = 0;
  private revision = 0;
  private backgroundReading = false;
  private nextEffectiveRetry = 0;
  private baselineDraft: Record<string, unknown> | null = null;
  private readonly listeners = new Set<() => void>();
  constructor(api: AdminApi) { this.api = api; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private changed(): void { for (const listener of this.listeners) listener(); }
  clear(): void { this.generation++; this.revision++; this.view = null; this.draft = null; this.baselineDraft = null; this.baseVersion = null; this.pending = null; this.dirty = false; this.busy = false; this.loading = false; this.backgroundReading = false; this.nextEffectiveRetry = 0; this.status = null; this.admissionUntil = null; this.units.clear(); }
  get canPublish(): boolean { return this.dirty && !this.busy && !this.loading && !this.pending && Boolean(this.view && this.draft && this.baseVersion); }
  edit(field: keyof Models['PolicyConfiguration'], value: unknown): void {
    if (!this.draft || this.busy || this.pending) return;
    const baseline = this.baselineDraft, draft = this.draft;
    if (baseline) {
      const original = baseline[field], proposed = value, kind = modelFields.PolicyConfiguration[field].replace('optional:', '');
      if (kind === 'list:string' && Array.isArray(original) && Array.isArray(proposed) && original.length === proposed.length && new Set(proposed).size === proposed.length && original.every(item => proposed.includes(item))) value = structuredClone(original);
      if (kind === '@ExactRate' && isModel(original, 'ExactRate') && isModel(value, 'ExactRate')) {
        const a = BigInt(original.denominator), b = BigInt(value.denominator);
        if (a > 0n && b > 0n && BigInt(original.numerator) * b === BigInt(value.numerator) * a) value = structuredClone(original);
      }
    }
    if (value === undefined) delete draft[field]; else draft[field] = value;
    this.dirty = !baseline || [...new Set([...Object.keys(baseline), ...Object.keys(draft)])].some(key => JSON.stringify(draft[key]) !== JSON.stringify(baseline[key]));
    this.status = null;
  }
  restorePending(envelope: CommandEnvelope): boolean {
    if(envelope.command.type!=='publish_policy'||this.pending&&this.pending.operationId!==envelope.operationId||this.dirty&&!this.pending)return false;
    this.pending=structuredClone(envelope);this.draft=structuredClone(envelope.command.policy);this.baseVersion=envelope.command.expectedVersion;this.dirty=true;this.changed();return true;
  }
  async load(background = false): Promise<boolean> {
    if (background && (this.loading || this.backgroundReading || this.busy)) return false;
    const generation = this.generation, revision = ++this.revision, before = JSON.stringify([this.view, this.status]); this.backgroundReading = background;
    if (!background) { this.loading = true; this.changed(); }
    try {
      const value = await this.api.query({ type: 'admin_policy' });
      if (generation !== this.generation || revision !== this.revision) return false;
      if (value.type !== 'admin_policy') throw new ApiClientFailure('invalid');
      const currentVersion=this.view?.current.version;
      const commands=!this.dirty&&!this.pending&&this.api.pendingCommands?await this.api.pendingCommands():[];
      if(generation!==this.generation||revision!==this.revision)return false;
      this.view = value;
      this.nextEffectiveRetry = 0;
      const saved=commands.find(value=>value.command.type==='publish_policy');if(saved)this.restorePending(saved);
      if (this.dirty && this.baseVersion !== value.latestVersion) this.status = 'conflict';
      else if (!this.dirty && (!this.draft || this.baseVersion!==value.latestVersion || currentVersion!==value.current.version)) {
        this.baseVersion = value.latestVersion;
        this.draft = { ...structuredClone(value.current),repaymentRoutes:value.current.repaymentRoutes??['cash','bank_transfer'], effectiveAt: Math.floor(Date.now() / 1000) };
        this.baselineDraft = structuredClone(this.draft);
        this.status = null;
      } else if(!this.pending&&['saved','loadFailed'].includes(this.status??'')) this.status=null;
      return true;
    } catch (error) {
      if (generation !== this.generation || revision !== this.revision) return false;
      if (error instanceof ApiClientFailure && ['Unauthorized','Forbidden'].includes(error.code??'')) { this.clear(); this.status = 'accessDenied'; this.changed(); }
      else this.status = 'loadFailed';
      return false;
    } finally { if (generation === this.generation && revision === this.revision) { this.loading = false; this.backgroundReading = false; if (!background || before !== JSON.stringify([this.view, this.status])) this.changed(); } }
  }
  async refreshEffective(now = Math.floor(Date.now() / 1000)): Promise<boolean> {
    if (!this.view || this.loading || this.busy || this.backgroundReading || now < this.nextEffectiveRetry) return false;
    if (!this.view.revisions.some(revision => revision.effectiveAt > this.view!.current.effectiveAt && revision.effectiveAt <= now)) return true;
    const generation = this.generation;
    const applied = await this.load(true);
    if (generation === this.generation && (!applied || this.view?.revisions.some(revision => revision.effectiveAt > this.view!.current.effectiveAt && revision.effectiveAt <= now))) this.nextEffectiveRetry = now + 60;
    return applied;
  }
  async unlock(secret: string): Promise<void> {
    if (this.busy || !this.api.settingsAccess) return;
    const generation = this.generation; this.busy = true; this.status = null; this.changed();
    try {
      const expiresAt = await this.api.settingsAccess(secret, crypto.randomUUID());
      if (generation !== this.generation) return;
      this.admissionUntil = expiresAt; await this.load();
    } catch { if (generation === this.generation) this.status = 'accessDenied'; }
    finally { if (generation === this.generation) { this.busy = false; this.changed(); } }
  }
  async publish(): Promise<void> {
    if (!this.dirty || this.loading) return;
    if (this.busy || this.pending || !this.view || !this.baseVersion || !isModel(this.draft, 'PolicyConfiguration')) {
      if (!this.busy && !this.pending) { this.status = 'invalidInput'; this.changed(); }
      return;
    }
    this.pending = { operationId: crypto.randomUUID(), command: { type: 'publish_policy', expectedVersion: this.baseVersion,
      policy: { ...structuredClone(this.draft), version: crypto.randomUUID() } } };
    await this.retry();
  }
  async retry(): Promise<void> {
    if (this.busy || !this.pending) return;
    const pending = this.pending, generation = this.generation;
    // Fence any read started before this mutation, including a delayed poll.
    this.revision++; this.backgroundReading = false; this.loading = false; this.busy = true; this.status = null; this.changed();
    try {
      await this.api.command(pending); if (generation !== this.generation) return;
      this.pending = null; this.dirty = false; await this.load();
      if (generation === this.generation && pending.command.type === 'publish_policy') {
        const publishedVersion = pending.command.policy.version;
        if (this.status === null && this.view?.revisions.some(value => value.version === publishedVersion)) { this.pending=null; this.status = 'saved'; }
        else {
          // A successful command is not yet a verified projection. Retain the
          // original envelope until the published revision is observable.
          this.pending = pending; this.draft = structuredClone(pending.command.policy);
          this.baseVersion = pending.command.expectedVersion; this.dirty = true; this.status = 'mutationUncertain';
        }
      }
    } catch (error) {
      if (generation !== this.generation) return;
      if (error instanceof ApiClientFailure && ['Unauthorized','Forbidden'].includes(error.code??'')) { this.clear(); this.status = 'accessDenied'; this.changed(); return; }
      if (error instanceof ApiClientFailure && error.kind === 'api' && !error.outcomeUnknown && !['RepositoryUnavailable', 'RepositoryOutcomeUnknown', 'InfrastructureUnavailable'].includes(error.code ?? '')) {
        this.pending = null; this.status = ['Conflict', 'StaleRevision'].includes(error.code ?? '') ? 'conflict' : 'invalidInput';
      } else this.status = 'mutationUncertain';
    } finally { if (generation === this.generation) { this.busy = false; this.changed(); } }
  }
}
