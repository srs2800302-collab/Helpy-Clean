import type { AccountState, VerifiedClaim, User } from '../domain/accounts.js';
import type { CatalogRepositoryState, PhotoMetadata } from '../domain/catalog.js';
import type { DomainEvent, NotificationPreference, NotificationType, Principal, Result, Role } from '../domain/core.js';
export type { NotificationPreference } from '../domain/core.js';
import type { FinanceState, PayoutDestination, ProviderOutcome, SettlementDestination, SettlementObligation, PaymentOperation, TransferAttempt, ProviderBinding } from '../domain/finance.js';
import type { MarketplaceState } from '../domain/marketplace.js';
import type { ChatState, ChatMessage, ChatContentPurge, InboxMessage } from '../domain/messaging.js';
export type { InboxMessage } from '../domain/messaging.js';
import type { PaymentRoute, Policy, RetentionFact } from '../domain/policy.js';
import type { ReputationState } from '../domain/reputation.js';
import type { WorkState } from '../domain/work.js';
import type { TextSafetyDecision, TextSafetyRequest } from '../domain/text-safety.js';
import type { SupportRequestState } from '../domain/support-requests.js';
import type { SavedTranslation } from './saved-translations.js';
import type { MediaDeletionScope } from './photo-ports.js';
import type { AuditReadState } from './audit-projection.js';

export interface Delivery { readonly id: string; readonly eventId: string; readonly recipientId: string; readonly recipientRole: Role; readonly channel: string; readonly attempt: number; status: 'requested' | 'pending' | 'delivered' | 'failed' | 'accepted' | 'unknown' }
export type DispatchOutcome = 'delivered' | 'requested' | 'failed' | 'accepted' | 'unknown';
export type PushOutcome = 'accepted' | 'failed' | 'invalid' | 'unknown' | 'retryable' | 'skipped';
export const pushChannel = 'fcm';
export interface DevicePushPort {
  readonly providerId: string;
  readonly notBefore: number;
  ready(): Promise<boolean>;
  send(payload: Readonly<NotificationPayload>, target: () => Promise<{token:string;bindingId:string;locale:string;soundRequested:boolean} | null>): Promise<PushOutcome>;
}
export interface PushIdentityPort {
  digest(value:string):Promise<string>;
  newBindingId():Promise<string>;
}
export interface PushBinding {
  readonly id: string;
  readonly device: string;
  readonly userId: string;
  readonly role: 'client' | 'master';
  readonly boundary: string | null;
  readonly token: string;
  readonly session: string;
}
export interface PushBindings {
  set(binding: PushBinding): Promise<string | null>;
  byDevice(device: string): Promise<PushBinding | null>;
  remove(id: string): Promise<void>;
  unbind(device: string, userId: string, role: PushBinding['role'], session: string): Promise<void>;
  list(userId: string, role: PushBinding['role']): Promise<readonly PushBinding[]>;
}
export interface Feedback { readonly id: string; readonly authorId: string; readonly original: string; readonly at: number }
export interface CoreState extends AccountState, CatalogRepositoryState, MarketplaceState, ChatState, FinanceState, WorkState, ReputationState, SupportRequestState {
  savedTranslations?: Record<string, SavedTranslation>;
  chatPurges?: Record<string, ChatContentPurge>;
  policies: Policy[];
  events: DomainEvent[];
  preferences: Record<string, NotificationPreference>;
  deliveries: Record<string, Delivery>;
  inbox: Record<string, InboxMessage>;
  feedback: Record<string, Feedback>;
  retention: Record<string, RetentionFact>;
  /** Immutable registration of the initially applied basis, atomically recorded
   * with its source. A missing completion anchor may be bound once at completed.
   * Evaluations never replace this registration or choose a new policy. */
  retentionOrigins: Record<string, RetentionFact>;
  corrections: Record<string, string>;
  thresholdHistory: { readonly masterId: string; readonly amount: bigint | null; readonly version: string; readonly effectiveAt: number }[];
}
/** Read-only reference data, detached from operational aggregates. The events
 * contain the provenance of the selected reference scope and, when needed,
 * the authenticated account. Never use this projection for transactions. */
export type ReferenceReadScope = 'catalog' | 'policy' | 'preferences' | 'repayment_methods';
export type ReferenceReadState = Pick<CoreState, 'drafts' | 'published' | 'current' | 'policies' | 'users' | 'consumedClaims' | 'events' | 'preferences'>;
export interface AdminWorkCounts { readonly support: number; readonly finance: number; readonly inbox: number }
/** Header projection: no messages, financial payloads or unrelated accounts. */
export interface AdminSessionReadState extends Pick<ReferenceReadState, 'policies' | 'events'> {
  readonly displayName: string;
  readonly work: AdminWorkCounts;
}
/** The account proof is separate from the bounded change window. The latter
 * is an invalidation signal, not authorization to read the resource itself. */
export interface AddressedUpdateReadState {
  readonly account: Pick<ReferenceReadState, 'users' | 'consumedClaims' | 'events'>;
  readonly events: readonly DomainEvent[];
  readonly after: number;
  /** Tail and generation observed in the same batch as the event window. */
  readonly tail: number;
  readonly generation: string;
  readonly anchors?: Readonly<{before:string|null;after:string|null;tail:string|null}>;
}
export type PreferenceAccessState = Pick<CoreState, 'users' | 'consumedClaims' | 'events'>;
export type PreferenceWriteState = PreferenceAccessState & Pick<CoreState, 'policies' | 'preferences' | 'retention' | 'retentionOrigins'>;
export interface PreferenceTransaction {
  read(): Promise<PreferenceAccessState>;
  replay<T>(id: string, signature: string, access: (state: PreferenceAccessState) => Result<void>): Promise<Result<T> | null>;
  transact<T>(id: string, signature: string, update: (state: PreferenceWriteState) => Result<T>, access: (state: PreferenceAccessState) => Result<void>): Promise<Result<T>>;
}
export type OperationScope = {
  readonly kind:'message'|'chat_read'|'inbox_read'|'job'|'financial'|'delivery'|'retention'|'translation'|'repayment'|'receipt_numbering'|'administration'|'support_write';
  readonly actorId?:string;
  readonly role?:Role;
  readonly chatId?:string;
  readonly jobId?:string;
  readonly caseId?:string;
  readonly cancellationId?:string;
  readonly decisionId?:string;
  readonly reviewId?:string;
  readonly hideHistory?:boolean;
  readonly refusalMasterId?:string;
  readonly accountId?:string;
  readonly feedbackId?:string;
  readonly requestId?:string;
  readonly attachmentSetId?:string;
  readonly checkOpenSupport?:boolean;
  readonly repaymentSettings?:boolean;
  readonly thresholdUpdate?:boolean;
  readonly correction?:{readonly catalogKey:string;readonly textId:string};
  readonly accountPhoto?:boolean;
  readonly financialFact?:{readonly kind:'ledger'|'payment'|'payout'|'obligation'|'transfer';readonly id:string};
  readonly mediaId?:string;
  readonly linkedJobId?:string;
  readonly offerId?:string;
  readonly obligationId?:string;
  readonly operationId?:string;
  readonly messageId?:string;
  readonly eventId?:string;
  readonly deliveryId?:string;
  readonly channel?:string;
  readonly factId?:string;
  readonly messageIds?:readonly string[];
  readonly eventIds?:readonly string[];
  readonly inboxIds?:readonly string[];
  readonly photoIds?:readonly string[];
  readonly translationScope?:string;
  readonly bindingBoundaries?:readonly string[];
  readonly repaymentId?:string;
  readonly repaymentMode?:'request'|'agree'|'receive'|'close';
  readonly receiptId?:string;
  readonly lookupOwnerFinance?:boolean;
  readonly publicationAudience?:boolean;
  readonly catalog?:boolean;
  readonly timeoutCase?:boolean;
};
export type OperationTransaction = Pick<AtomicRepository,'read'|'replay'|'transact'|'transactWithPushRetirement'>;
/** Detached information scopes. These are never transaction snapshots. */
export type InformationReadScope =
  | {readonly kind:'public_jobs'}
  | {readonly kind:'feed';readonly actorId:string}
  | {readonly kind:'administrative';readonly resourceKind:'contact'|'feedback'|'resolution';readonly id:string;readonly actor:Principal}
  | {readonly kind:'debt';readonly masterId:string;readonly actor:Principal}
  | {readonly kind:'cash_availability';readonly masterId:string;readonly actor:Principal}
  | {readonly kind:'repayment';readonly requestId:string;readonly actor:Principal};

export interface AtomicRepository {
  readInformationScope?(scope:InformationReadScope):Promise<CoreState>;
  preferenceTransaction?(userId: string, role: Role): PreferenceTransaction;
  /** Explicit dependency set; null only for an older schema without the lookup projection. */
  operationTransaction?(scope:OperationScope):Promise<OperationTransaction|null>;
  readAdminSession?(userId: string): Promise<AdminSessionReadState>;
  /** Detached audit evidence; never a transaction snapshot. */
  readAudit?(): Promise<AuditReadState>;
  /** Detached financial query evidence, never a transaction snapshot. */
  readFinancialOverview?(actor?:Principal,masterId?:string|null,requestId?:string): Promise<CoreState>;
  readAdministrativeChat?(chatId:string,actor:Principal):Promise<CoreState>;
  /** Detached dialog evidence, never a transaction snapshot. */
  readDialogs?(role: Role): Promise<CoreState>;
  /** Detached Inbox evidence, never a transaction snapshot. */
  readPlatformInbox?(actor: Principal, input: import('./platform-inbox.js').InboxFilter): Promise<CoreState>;
  /** Detached read-receipt evidence, never a transaction snapshot. */
  readNotificationState?(actor: Principal): Promise<CoreState>;
  /** Detached order evidence, never a transaction snapshot. */
  readJob?(jobId: string, actorId?: string): Promise<CoreState>;
  /** Detached history evidence for an admitted participant. */
  readHistory?(actorId: string, role: 'client' | 'master'): Promise<CoreState>;
  readReference?(scope: ReferenceReadScope, userId?: string): Promise<ReferenceReadState>;
  /** Detached active account, addressed legacy push proofs and canonical last event. */
  readPushRegistration?(userId:string,previous?:Pick<PushBinding,'userId'|'role'>):Promise<Pick<CoreState,'users'|'events'|'deliveries'>>;
  /** Current append-only event cursor, read under repository admission. Used
   * only to avoid loading a notification window that contains no events. */
  readEventCursor?(): Promise<number>;
  /** Support inventory plus the immutable evidence of accessible requests. */
  readSupportRequests?(userId: string, role: Role): Promise<CoreState>;
  /** Complete evidence for a requested chat; repositories may retain the canonical full path for unqualified scopes. */
  readChatHistory?(chatId: string, userId: string, role: Role): Promise<CoreState>;
  readAddressedUpdates?(userId: string, role: Role, start: number | null, limit: number, anchored?:boolean): Promise<AddressedUpdateReadState>;
  /** Check durable repository admission without loading business aggregates. */
  admittedRevision?(): Promise<number>;
  /** Optional cheap hint only; never a substitute for replay's current access/signature checks. */
  receiptHint?(operationId: string): Promise<Result<boolean>>;
  /** Serializable, detached lookup only. Return null if the key is absent.
   * Check current access before returning a matching receipt; a different actor
   * or signature returns Conflict. Never execute or reserve a new operation.
   * Allows lawful replay without exporting the command payload to ports again. */
  replay<T>(operationId: string, actorId: string, signature: string, access: (state: CoreState) => Result<void>): Promise<Result<T> | null>;
  /**
   * Serializable, detached transaction across all touched aggregates, immutable
   * events and outbox. Failure rolls back EVERYTHING. Persist the operation key,
   * actor and signature with its result in the same commit. Replay returns that
    * result only AFTER the current access guard succeeds against current state;
    * reusing a key with a different actor/signature returns Conflict.
   * Results and reads must not expose live mutable repository references.
   * This guarantee must survive process restart. F3 implements its transaction.
   * replay=reject is for single-use recovery: a matching completed command must
   * return Conflict, never previously granted account access. Signatures contain
   * verified claim/operation identities, never bearer proofs or OTP values.
   * A private-message tombstone must atomically scrub its content copies from
   * receipts as well, retaining identity/signature digests and structural facts.
   */
  transact<T>(operationId: string, actorId: string, signature: string, replay: 'return' | 'reject', update: (state: CoreState) => Result<T>, access?: (state: CoreState) => Result<void>): Promise<Result<T>>;
  /** Atomically commit a push result and retire the exact provider/token digest.
   * Local credential tombstones must not enter the portable domain state or receipts. */
  transactWithPushRetirement?<T>(operationId: string, actorId: string, signature: string,
    update: (state: CoreState) => Result<T>, retirement: {readonly providerId: string; readonly tokenDigest: string}): Promise<Result<T>>;
  read(): Promise<CoreState>;
  /** Durable compare-and-set requested -> pending, returning true to one caller only. */
  claimDelivery(deliveryId: string): Promise<Result<boolean>>;
}
export interface AuthenticationPort {
  authenticate(session: string): Promise<Result<Principal>>;
  /** Confirm retirement of the exact Admin journal generation bound to this
   * credential. Expiry or rejection of one session alone returns null. Never
   * infer a journal owner from unverified client-supplied identity data. */
  revokedJournal?(session: string): Promise<Result<{ readonly userId: string; readonly accessGeneration: string } | null>>;
  verifyClaim(proof: string): Promise<Result<VerifiedClaim>>;
  notificationEmail?(userId:string):Promise<Result<{readonly address:string;readonly verified:boolean;readonly enabled:boolean;readonly revision:number}|null>>;
}
export interface PhotoMetadataPort { lookup(ids: readonly string[]): Promise<Result<readonly PhotoMetadata[]>> }
export interface TranslationPort {
  translate(original: string, source: string | null, target: string): Promise<Result<string>>;
  detect(original: string): Promise<Result<{ language: string; reliable: boolean }>>;
}
export interface TextSafetyPort {
  /** Server-side inspection, never an export of unchecked text to translation
   * or language-detection APIs. A decision binds the exact text and purpose.
   * Real TH/RU/EN recognition and outbound-adapter enforcement belong to F3. */
  inspect(request: TextSafetyRequest): Promise<Result<TextSafetyDecision>>;
}
export interface RepaymentFormatPort {
  validActionUrl(value:string):boolean;
  validQrContainer(value:unknown):boolean;
  validQr(value:unknown):Promise<boolean>;
}
export interface PaymentProviderPort {
  repaymentAction?(configuration:Readonly<import('../domain/finance.js').RepaymentMethod>):Promise<Result<{readonly method:'wallet'|'card';readonly revision:string;readonly actionUrl:string;readonly available:boolean}>>;
  verifyRepayment?(proof:string):Promise<Result<import('../domain/finance.js').VerifiedRepayment>>;
  incomingRoute(route: Exclude<PaymentRoute, 'cash'>): Promise<Result<IncomingRouteCapability>>;
  verifyOutcome(proof: string): Promise<Result<ProviderOutcome>>;
  payoutDestination(masterId: string): Promise<Result<PayoutDestination | null>>;
  settlementDestination(obligation: Readonly<SettlementObligation>): Promise<Result<SettlementDestination>>;
  capabilities?(route: Exclude<PaymentRoute,'cash'>): Promise<Result<PaymentCapabilities>>;
  dispatch?(operation: Readonly<PaymentOperation | TransferAttempt>): Promise<Result<ProviderObservation>>;
  reconcile?(operation: Readonly<PaymentOperation | TransferAttempt>, reference: string | null): Promise<Result<ProviderObservation>>;
}
export interface PaymentCapabilities {
  readonly providerId: string; readonly route: Exclude<PaymentRoute,'cash'>; readonly kinds: readonly ProviderBinding['kind'][];
  readonly idempotentCreate: boolean; readonly lookupByKey: boolean; readonly authenticatedOutcomes: boolean; readonly requestSeconds: number;
}
export interface ProviderObservation {
  readonly state: 'absent' | 'found' | 'blocked'; readonly reference: string | null; readonly proof: string | null;
  readonly anomaly: 'unexpected_receipt' | 'reversal' | 'chargeback' | null;
}
export interface IncomingRouteCapability {
  readonly route: Exclude<PaymentRoute, 'cash'>;
  readonly status: 'supported' | 'unsupported' | 'unknown';
}
export interface NotificationPort {
  readonly supportedChannels: readonly string[];
  readonly push?: { readonly provider: DevicePushPort; readonly bindings: PushBindings; readonly auth: AuthenticationPort; readonly identity: PushIdentityPort };
  capability?(channel:string):Promise<Result<NotificationCapability>>;
  reconcile?(delivery:Readonly<Delivery>):Promise<Result<'delivered'|'failed'|'unknown'|'absent'>>;
  deliver(delivery: Readonly<Delivery>, payload: Readonly<NotificationPayload>): Promise<Result<'delivered' | 'failed'>>;
}
export interface NotificationCapability {
  readonly providerId:string;readonly channel:string;readonly kind:'push'|'email'|'test';readonly available:boolean;
  readonly authenticatedOutcomes:boolean;readonly idempotentDelivery:boolean;readonly reconciliation:boolean;
  readonly safeRetry:boolean;readonly maxAttempts:number;readonly retrySeconds:number;
}
export interface NotificationPayload {
  readonly id: string;
  readonly type: NotificationType;
  readonly at: number;
  readonly recipientId: string;
  readonly recipientRole: Role;
  readonly locale: string;
  readonly sender: 'helpy';
  readonly soundRequested: boolean;
  readonly resource: { readonly kind: 'job' | 'chat' | 'support' | 'repayment' | 'account' | 'contact' | 'feedback'; readonly id: string } | null;
  readonly email?:{readonly address:string;readonly revision:number};
}
export interface AuthorizationDirectoryPort { admins(permission: string): Promise<readonly string[]> }
export interface RecipientLocaleEntry {
  readonly userId:string;readonly role:Role;readonly locale:string;
  readonly selection?:{readonly source:string;readonly revision:number};
  readonly selections?:readonly {readonly source:string;readonly revision:number;readonly locale:string}[];
}
/** Last confirmed interface locale; never an identity or authorization input. */
export interface RecipientLocalePort {
  read(userId:string,role:Role):Promise<Result<string|null>>;
  remember(actor:Principal,locale:string,selection?:{readonly source:string;readonly revision:number}):Promise<Result<void>>;
}
export interface SupportAttachmentPolicyPort { photosAllowed(actor: Principal): boolean }
export interface LegalRetentionPolicyPort {
  validate(policy: Policy): Result<void | { readonly minimumOverrideBasis: string }>;
  restrictions(factId: string): Result<{ readonly hold: boolean; readonly notBefore: number | null }>;
  applicableExtension?(factId:string):Result<{readonly policyVersion:string|null}>;
  /** Authority serializes hold/revocation against the entire irreversible scope;
   * an interrupted scope remains locked until the same scope is reconciled. */
  withDeletion?<T>(scope:MediaDeletionScope,operation:()=>Promise<Result<T>>):Promise<Result<T>>;
  withRestoreAdmission?<T>(snapshotId:string,targetId:string,operation:()=>Promise<Result<T>>):Promise<Result<T>>;
}
export interface CommunicationArchivePort {
  /** Durable sealed legal evidence only; never part of ordinary history/restore. */
  preserve(input: { readonly operationId: string; readonly jobId: string; readonly messages: readonly ChatMessage[];
    readonly translations: readonly SavedTranslation[]; readonly restrictions: { readonly hold: boolean; readonly notBefore: number | null } }): Promise<Result<{ readonly reference: string }>>;
}
export interface AccountReadPort { profile(userId: string): Promise<Result<User>> }
