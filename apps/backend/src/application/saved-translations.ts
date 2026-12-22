import { checked, failure, own, requireThat, success, unwrap } from '../domain/core.js';
import type { Clock, Result } from '../domain/core.js';
import type { AtomicRepository, CoreState } from './ports.js';
import * as Validate from './validation.js';

export interface TranslationWorkConfiguration {
  readonly providerVersion: string;
  readonly fingerprintVersion?:'sha256-utf8-v1';
  readonly pendingSeconds: number;
  readonly requestSeconds: number;
  newId(): string;
  fingerprint(value: string): Promise<string>;
}
export interface SavedTranslation {
  readonly id: string; readonly kind: 'message' | 'support_request'; readonly resourceId: string;
  readonly target: string; readonly providerVersion: string; readonly sourceFingerprint: string;
  readonly claimId: string; readonly status: 'pending' | 'ready' | 'failed'; readonly at: number;
  readonly pendingUntil: number | null; readonly translated: string | null;
  readonly errorCode: 'TranslationUnavailable' | 'TextRejected' | 'TextSafetyUnavailable' | null;
}
export function validateSavedTranslation(value: SavedTranslation): void {
  requireThat(value && typeof value === 'object' && Object.keys(value).length === 12 && typeof value.id === 'string' && /^[a-f0-9]{64}$/.test(value.id) &&
    ['message','support_request'].includes(value.kind) && typeof value.resourceId === 'string' && value.resourceId.trim() &&
    typeof value.target === 'string' && value.target.trim() && typeof value.providerVersion === 'string' && value.providerVersion.trim() && value.providerVersion.length <= 256 &&
    typeof value.sourceFingerprint === 'string' && /^[a-f0-9]{64}$/.test(value.sourceFingerprint) && typeof value.claimId === 'string' && value.claimId.trim() && value.claimId.length <= 128 &&
    Number.isSafeInteger(value.at) && value.at >= 0 && ['pending','ready','failed'].includes(value.status) &&
    (value.status === 'pending' ? Number.isSafeInteger(value.pendingUntil) && value.pendingUntil! > value.at && value.translated === null && value.errorCode === null : value.pendingUntil === null) &&
    (value.status === 'ready' ? typeof value.translated === 'string' && value.translated.trim() && value.errorCode === null : value.translated === null) &&
    (value.status === 'failed' ? ['TranslationUnavailable','TextRejected','TextSafetyUnavailable'].includes(value.errorCode!) : value.errorCode === null), 'InvalidReference');
}

// Derived content lives only in this projection, never in operation receipts.
// The original/access guard runs inside the same repository CAS as each write.
export async function savedTranslation(repository: Pick<AtomicRepository,'read'|'transact'>, clock: Clock, configuration: TranslationWorkConfiguration,
  actorId: string, resource: { readonly kind: SavedTranslation['kind']; readonly id: string }, original: string, target: string,
  access: () => Promise<Result<void>>, guard: (state: CoreState) => Result<void>, translate: (access: () => Promise<Result<void>>) => Promise<Result<string>>): Promise<Result<string>> {
  const valid = checked(() => requireThat(configuration && typeof configuration.providerVersion === 'string' && configuration.providerVersion.trim() && configuration.providerVersion.length <= 256 &&
    Number.isSafeInteger(configuration.pendingSeconds) && configuration.pendingSeconds > 0 && configuration.pendingSeconds <= 3600 && Number.isSafeInteger(configuration.requestSeconds) && configuration.requestSeconds > 0 && configuration.requestSeconds < configuration.pendingSeconds && typeof configuration.newId === 'function' && typeof configuration.fingerprint === 'function', 'InvalidConfiguration'));
  if (!valid.ok) return valid;
  const fingerprint = await Validate.callPort(async () => success(await configuration.fingerprint(original)), value => requireThat(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'TranslationUnavailable'), 'TranslationUnavailable');
  if (!fingerprint.ok) return fingerprint;
  const identity = await Validate.callPort(async () => success(await configuration.fingerprint(JSON.stringify([resource.kind,resource.id,target,configuration.providerVersion,fingerprint.value]))), value => requireThat(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'TranslationUnavailable'), 'TranslationUnavailable');
  if (!identity.ok) return identity;
  const id = identity.value;
  const cached = async (): Promise<Result<SavedTranslation | null>> => {
    const loaded = await Validate.readRepository(repository); if (!loaded.ok) return loaded;
    return checked(() => {
      unwrap(guard(loaded.value)); const value = own(loaded.value.savedTranslations ?? {}, id);
      if (!value) return null;
      validateSavedTranslation(value);
      requireThat(value.kind === resource.kind && value.resourceId === resource.id && value.target === target && value.providerVersion === configuration.providerVersion && value.sourceFingerprint === fingerprint.value, 'InvalidReference');
      return value;
    });
  };
  const permitted = await access(); if (!permitted.ok) return permitted;
  const existing = await cached(); if (!existing.ok) return existing;
  if (existing.value?.status === 'ready') { const permitted = await access(); return permitted.ok ? success(existing.value.translated!) : permitted; }
  if (existing.value?.status === 'pending' && existing.value.pendingUntil! > clock.now()) { const permitted = await access(); return permitted.ok ? failure('TranslationPending') : permitted; }
  const claim = checked(() => { const id = configuration.newId(); requireThat(typeof id === 'string' && id.trim() && id.length <= 128, 'InvalidConfiguration'); return id; });
  if (!claim.ok) return claim;
  const beforeClaim = await access(); if (!beforeClaim.ok) return beforeClaim;
  const claimed = await Validate.callPort(() => repository.transact(`translation:claim:${claim.value}`, actorId, id, 'return', Validate.domainCallback(state => checked(() => {
    unwrap(guard(state)); const now = clock.now(), old = own(state.savedTranslations ?? {}, id);
    if (old) { validateSavedTranslation(old); if (old.status === 'ready') return 'cached'; if (old.status === 'pending' && old.pendingUntil! > now) return 'pending'; }
    const value: SavedTranslation = { id, kind: resource.kind, resourceId: resource.id, target, providerVersion: configuration.providerVersion, sourceFingerprint: fingerprint.value,
      claimId: claim.value, status: 'pending', at: now, pendingUntil: now + configuration.pendingSeconds, translated: null, errorCode: null };
    validateSavedTranslation(value); (state.savedTranslations ??= {})[id] = value; return 'claimed';
  })), Validate.domainCallback(guard)), value => requireThat(['claimed','cached','pending'].includes(String(value)), 'RepositoryOutcomeUnknown'), 'RepositoryOutcomeUnknown');
  if (!claimed.ok) return claimed;
  if (claimed.value === 'pending') return failure('TranslationPending');
  if (claimed.value === 'cached') { const value = await cached(); if (!value.ok) return value; const permitted = await access(); return permitted.ok ? value.value?.status === 'ready' ? success(value.value.translated!) : failure('TranslationPending') : permitted; }
  const ownedAccess = async (): Promise<Result<void>> => {
    const loaded = await Validate.readRepository(repository); if (!loaded.ok) return loaded;
    const permitted = await access(); if (!permitted.ok) return permitted;
    return checked(() => {
      unwrap(guard(loaded.value)); const value = own(loaded.value.savedTranslations ?? {}, id);
      requireThat(value && value.status === 'pending' && value.claimId === claim.value, 'Conflict'); validateSavedTranslation(value);
      requireThat(value.pendingUntil! > clock.now() + configuration.requestSeconds, 'TranslationUnavailable');
    });
  };
  const translated = await translate(ownedAccess);
  const beforeSave = await access(); if (!beforeSave.ok) return beforeSave;
  const saved = await Validate.callPort(() => repository.transact(`translation:result:${claim.value}`, actorId, id, 'return', Validate.domainCallback(state => checked(() => {
    unwrap(guard(state)); const old = own(state.savedTranslations ?? {}, id);
    requireThat(old && old.status === 'pending' && old.claimId === claim.value, 'Conflict'); validateSavedTranslation(old);
    const code = translated.ok ? null : translated.error.code === 'TextRejected' || translated.error.code === 'TextSafetyUnavailable' ? translated.error.code : 'TranslationUnavailable';
    const value: SavedTranslation = { ...old, status: translated.ok ? 'ready' : 'failed', at: clock.now(), pendingUntil: null, translated: translated.ok ? translated.value : null, errorCode: code };
    validateSavedTranslation(value); state.savedTranslations![id] = value; return true;
  })), Validate.domainCallback(guard)), Validate.boolean('RepositoryOutcomeUnknown'), 'RepositoryOutcomeUnknown');
  if (!saved.ok) return saved;
  const finalAccess = await access();
  return finalAccess.ok ? translated : finalAccess;
}
