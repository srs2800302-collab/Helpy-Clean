import { authorize, checked, event, failure, identifier, notificationTypes, own, owner, put, requiredLocales, requireThat, success, timer, unwrap } from '../domain/core.js';
import type { Clock, DomainEvent, EventType, Principal, Result, TransactionContext } from '../domain/core.js';
import * as Accounts from '../domain/accounts.js';
import * as Catalog from '../domain/catalog.js';
import * as Finance from '../domain/finance.js';
import * as Market from '../domain/marketplace.js';
import * as Chat from '../domain/messaging.js';
import * as Work from '../domain/work.js';
import * as Reputation from '../domain/reputation.js';
import { effectivePolicy, evaluateRetention, publishPolicy, retentionFact } from '../domain/policy.js';
import type { PaymentRoute, Policy, RetentionFact } from '../domain/policy.js';
import type { AtomicRepository, AuthenticationPort, AuthorizationDirectoryPort, LegalRetentionPolicyPort, NotificationPort, NotificationPreference, PaymentProviderPort, PhotoMetadataPort, SupportAttachmentPolicyPort, TextSafetyPort, TranslationPort } from './ports.js';
import * as Integrity from './invariants.js';
import { authorizeCommand, authorizeFinancialExecution,authorizeRetentionEvaluation, authorizePreferenceCommand } from './authorization.js';
import * as Validate from './validation.js';
import { notificationResource,notificationApplicable,inactivityGeneration } from './notification-resource.js';
import { mediaFrozen,retentionAssessment,retentionScope } from './media-retention.js';
import { compoundId, sameFact, snapshotFact } from '../domain/provenance.js';
import type { EventContext, OperationProof } from '../domain/provenance.js';
import type { TextSafetyDecision } from '../domain/text-safety.js';
import { inspectText, ProtectedTranslation } from './text-safety.js';
import * as Support from '../domain/support-requests.js';
import { savedTranslation } from './saved-translations.js';
import type { TranslationWorkConfiguration } from './saved-translations.js';
import type { CoreState, PreferenceAccessState, PreferenceTransaction, PreferenceWriteState } from './ports.js';
import { competitorMessages, purgeCompetitorContent } from './chat-content.js';
import type { CommunicationArchivePort } from './ports.js';
import type { Diagnostics } from './diagnostics.js';
import type {NotificationCapability} from './ports.js';
import type {DispatchOutcome} from './ports.js';
import {pushChannel} from './ports.js';
import {dispatchPush} from './device-push.js';
import {operationalAudit} from './operational-audit.js';
import {administrativeNotificationPermissions,importantAdministrativeEvents} from './notification-resource.js';
import {currentRecipientLocale} from './background-translations.js';

import { admittedReadEvents, readEventIds } from './notification-read.js';
import type { ReadCommand } from './notification-read.js';
import {assignReceiptNumbers,repaymentMethods,repaymentRevisionUsed,validateRepaymentMethod,validateRepaymentFormat} from './repayment-instructions.js';

export type Command =
  | {type:'configure_repayment_method';configuration:Finance.RepaymentMethod;expectedRevision:string|null}
  | ReadCommand
  | { type: 'purge_chat_content'; jobId: string }
  | { type: 'publish_policy'; policy: Policy; expectedVersion?: string }
  | { type: 'threshold'; masterId: string; amount: bigint | null }
  | { type: 'save_catalog'; draft: Catalog.CatalogRevision; expectedSequence: number | null }
  | { type: 'approve_text'; key: string; textId: string; locale: string; sequence: number; revision: number }
  | { type: 'approve_content_set'; key: string; sequence: number; revisions: readonly { textId: string; revision: number }[]; confirmed: boolean }
  | { type: 'publish_catalog'; key: string; sequence: number }
  | { type: 'translation_correction'; oldCatalogKey: string; newCatalogKey: string; textId: string; sameMeaningConfirmed: boolean }
  | { type: 'profile'; displayName: string; photoId: string | null; specialization: Accounts.Specialization }
  | { type: 'activate'; role: 'client' | 'master' }
  | { type: 'switch_role'; role: 'client' | 'master' }
  | { type: 'locale'; locale: string }
  | { type: 'bind_contact'; proof: string }
  | { type: 'new_job'; id: string; draft: NonNullable<Market.Job['draft']> }
  | { type: 'edit_draft'; jobId: string; draft: NonNullable<Market.Job['draft']>; expectedDraftRevision?: string }
  | { type: 'publish_job'; jobId: string }
  | { type: 'link_jobs'; jobId: string; linkedJobId: string }
  | { type: 'initial_offer'; jobId: string; id: string; chatId: string }
  | { type: 'message'; chatId: string; id: string; original: string; photoIds: readonly string[]; sender: 'user' | 'helpy' }
  | { type: 'revise_price'; jobId: string; masterId: string; amount: bigint; reason: string; confirmed: boolean }
  | { type: 'approve_price'; jobId: string; masterId: string; approved: boolean; confirmed: boolean }
  | { type: 'final_application'; jobId: string; masterId: string; confirmed: boolean; amount: bigint; recipientId: string }
  | { type: 'select_master'; jobId: string; masterId: string; confirmed: boolean; amount: bigint }
  | { type: 'terminate_negotiation'; jobId: string; masterId: string; confirmed: boolean; reason: string }
  | { type: 'publication_deadline'; jobId: string; cycleIndex: number }
  | { type: 'cash'; jobId: string }
  | { type: 'initiate_payment'; jobId: string; id: string; route: Exclude<PaymentRoute, 'cash'> }
  | { type: 'payment_outcome'; jobId: string; proof: string }
  | { type: 'reservation_deadline'; jobId: string }
  | { type: 'decline_reservation'; jobId: string; confirmed: boolean }
  | { type: 'accept_work'; jobId: string; accepted: boolean; explanation: string }
  | { type: 'submit_result'; jobId: string; explanation: string; photoIds: readonly string[] }
  | { type: 'complete'; jobId: string }
  | { type: 'cancel'; jobId: string; id: string; reason: string; explanation: string; evidence: readonly string[]; confirmed: boolean; classification: 'ordinary' | 'unclassified' | 'false_call' | 'partial'; remainingWork: string }
  | { type: 'cancellation_response'; jobId: string; workStopped: boolean; financialConsent: boolean; explanation: string; remainingWork?: string; evidence?: readonly string[] }
  | { type: 'open_resolution'; jobId: string; id: string; evidence: readonly string[] }
  | { type: 'decide_resolution'; caseId: string; decision: Work.DecisionInput }
  | { type: 'inspect_resolution'; caseId: string }
  | { type: 'reminders'; jobId: string }
  | { type: 'start_payout'; jobId: string; attemptId: string }
  | { type: 'payout_outcome'; jobId: string; proof: string }
  | { type: 'start_settlement'; obligationId: string; attemptId: string }
  | { type: 'settlement_outcome'; obligationId: string; proof: string }
  | { type: 'request_repayment'; id: string; amount: bigint; confirmed: boolean }
  | { type: 'agree_repayment'; requestId: string; amount: bigint; method: string; agreementId: string }
  | { type: 'receive_repayment'; requestId: string; masterId: string; amount: bigint; receiptId: string; agreementId: string; actuallyReceived: boolean; evidence: string; incoming?:{channel:string;reference:string};proof?:string }
  | { type: 'close_repayment'; requestId: string; reason: string }
  | { type: 'support'; id: string; userId: string; userRole: 'client' | 'master'; basis: 'repayment' | 'resolution' | 'contact'; basisId: string }
  | { type: 'prepare_support_attachments'; id: string }
  | { type: 'cancel_support_attachments'; setId: string }
  | { type: 'request_support'; id: string; reason: string; photoIds: readonly string[]; attachmentSetId: string | null }
  | { type: 'withdraw_support_request'; requestId: string }
  | { type: 'close_support'; chatId: string }
  | { type: 'review'; jobId: string; id: string; stars: number; marks: readonly typeof Reputation.reviewMarks[number][]; comment: string }
  | { type: 'hide_review'; reviewId: string; reason: string }
  | { type: 'hide_history'; jobId: string }
  | { type: 'preferences'; preference: NotificationPreference }
  | { type: 'inbox'; id: string; recipientId: string; original: string }
  | { type: 'feedback'; id: string; original: string }
  | { type: 'evaluate_retention'; factId: string };

export type Outcome =
  | { kind: 'policy'; policy: Policy }
  | { kind: 'catalog'; catalog: Catalog.CatalogRevision }
  | { kind: 'user'; user: Accounts.User }
  | { kind: 'role'; principal: Principal }
  | { kind: 'job'; job: Market.Job }
  | { kind: 'offer'; offer: Market.Offer }
  | { kind: 'message'; message: Chat.ChatMessage }
  | { kind: 'chat'; chat: Chat.ChatThread }
  | { kind: 'support_request'; request: Support.SupportRequest }
  | { kind: 'support_attachments'; set: Support.SupportAttachmentSet }
  | { kind: 'repayment'; request: Finance.DebtRepaymentRequest }
  | { kind: 'payout'; payout: Finance.MasterPayout; execution: Finance.TransferView }
  | { kind: 'settlement'; obligation: Finance.SettlementObligation; execution: Finance.TransferView }
  | { kind: 'resolution'; resolution: Work.ResolutionCase }
  | { kind: 'resolution_evidence'; resolution: Work.ResolutionCase; snapshot: Market.JobScopeSnapshot; messages: readonly Chat.ChatMessage[]; evidence: Market.Job['evidence']; cancellation: Market.Job['cancellation']; financial: Market.Job['financial']; funds: Market.Job['funds']; reservation: Market.Job['reservation']; events: readonly DomainEvent[] }
  | { kind: 'review'; review: Reputation.Review }
  | { kind: 'payment'; view: ReturnType<typeof Finance.paymentView> }
  | { kind: 'threshold'; masterId: string; amount: bigint | null; effectiveMasterDebtThreshold: bigint; currency: 'THB' }
  | { kind: 'retention'; factId: string; fact: RetentionFact; assessment: ReturnType<typeof evaluateRetention> }
  | { kind: 'recorded'; id: string };
export interface Execution { readonly outcome: Outcome; readonly events: readonly DomainEvent[] }
function signature(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'bigint') return `bigint:${value}`;
  if (typeof value === 'number') return `number:${Object.is(value, -0) ? '-0' : String(value)}`;
  if (Array.isArray(value)) return `array:[${Array.from(value, signature).join(',')}]`;
  if (typeof value === 'object') return `object:{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, child]) => `${JSON.stringify(key)}:${signature(child)}`).join(',')}}`;
  return `${typeof value}:${JSON.stringify(value) ?? 'undefined'}`;
}
export interface CorePorts { readonly repository: AtomicRepository; readonly clock: Clock; readonly auth: AuthenticationPort; readonly photos: PhotoMetadataPort; readonly translation: TranslationPort; readonly translationWork?: TranslationWorkConfiguration; readonly communicationArchive?: CommunicationArchivePort; readonly textSafety: TextSafetyPort; readonly payments: PaymentProviderPort; readonly notifications: NotificationPort; readonly directory: AuthorizationDirectoryPort; readonly supportAttachments: SupportAttachmentPolicyPort; readonly legalRetention: LegalRetentionPolicyPort;readonly diagnostics?:Diagnostics;readonly recipientLocales?:import('./ports.js').RecipientLocalePort;readonly repaymentMethods?:readonly Finance.RepaymentMethod[];readonly repaymentFormats?:import('./ports.js').RepaymentFormatPort }
function commandScope(command:Command,actor:Principal,replayOnly=false):import('./ports.js').OperationScope|undefined {
  const identity={actorId:actor.userId,role:actor.role};
  switch(command.type){
    case 'message':return {...identity,kind:'message',chatId:command.chatId,messageId:command.id,photoIds:command.photoIds};
    case 'close_support':return {...identity,kind:'message',chatId:command.chatId};
    case 'mark_chat_read':return {...identity,kind:'chat_read',chatId:command.chatId,messageIds:command.messageIds};
    case 'mark_inbox_read':return {...identity,kind:'inbox_read',inboxIds:command.inboxIds,eventIds:command.eventIds};
    case 'new_job':case 'edit_draft':return {...identity,kind:'job',jobId:command.type==='new_job'?command.id:command.jobId,catalog:command.type==='new_job',photoIds:command.draft.items.flatMap(item=>Object.values(item.photos).flat())};
    case 'publish_job':return {...identity,kind:'job',jobId:command.jobId,catalog:true,publicationAudience:true};
    case 'initial_offer':return {...identity,kind:'job',jobId:command.jobId,chatId:command.chatId,offerId:command.id};
    case 'link_jobs':return {...identity,kind:'job',jobId:command.jobId,linkedJobId:command.linkedJobId,catalog:true};
    case 'reservation_deadline':case 'decline_reservation':case 'revise_price':case 'approve_price':case 'final_application':case 'select_master':
    case 'accept_work':case 'purge_chat_content':
      return {...identity,kind:'job',jobId:command.jobId};
    case 'publication_deadline':return {...identity,kind:'job',jobId:command.jobId,publicationAudience:true};
    case 'reminders':return {...identity,kind:'job',jobId:command.jobId,timeoutCase:true};
    case 'submit_result':return {...identity,kind:'job',jobId:command.jobId,photoIds:command.photoIds};
    case 'complete':case 'cash':return {...identity,kind:'job',jobId:command.jobId,lookupOwnerFinance:true};
    case 'terminate_negotiation':return {...identity,kind:'job',jobId:command.jobId,publicationAudience:true,
      ...(actor.role==='master'?{refusalMasterId:command.masterId}:{})};
    case 'cancel':return {...identity,kind:'job',jobId:command.jobId,...(replayOnly?{}:{cancellationId:command.id,caseId:`case:${command.id}`,photoIds:command.evidence})};
    case 'cancellation_response':return {...identity,kind:'job',jobId:command.jobId,timeoutCase:true};
    case 'open_resolution':return {...identity,kind:'job',jobId:command.jobId,caseId:command.id};
    case 'decide_resolution':return {...identity,kind:'job',caseId:command.caseId,decisionId:command.decision.id,
      ...(command.decision.type==='exceptional_completion'||command.decision.type==='master_refusal'?{lookupOwnerFinance:true}:{})};
    case 'inspect_resolution':return {...identity,kind:'job',caseId:command.caseId};
    case 'review':return {...identity,kind:'job',jobId:command.jobId,reviewId:command.id};
    case 'hide_review':return {...identity,kind:'job',reviewId:command.reviewId};
    case 'hide_history':return {...identity,kind:'job',jobId:command.jobId,hideHistory:true};
    case 'publish_policy':return {...identity,kind:'administration'};
    case 'save_catalog':case 'approve_text':case 'approve_content_set':case 'publish_catalog':
      return {...identity,kind:'administration',catalog:true};
    case 'translation_correction':return {...identity,kind:'administration',catalog:true,correction:{catalogKey:command.oldCatalogKey,textId:command.textId}};
    case 'configure_repayment_method':return {...identity,kind:'administration',repaymentSettings:true};
    case 'threshold':return {...identity,kind:'administration',accountId:command.masterId,thresholdUpdate:true};
    case 'profile':return {...identity,kind:'administration',catalog:true,photoIds:command.photoId===null?[]:[command.photoId]};
    case 'activate':return {...identity,kind:'administration',catalog:true,accountPhoto:command.role==='master'};
    case 'locale':case 'switch_role':return {...identity,kind:'administration'};
    case 'inbox':return {...identity,kind:'administration',accountId:command.recipientId,inboxIds:[command.id]};
    case 'feedback':return {...identity,kind:'administration',feedbackId:command.id};
    case 'prepare_support_attachments':case 'cancel_support_attachments':return {...identity,kind:'support_write',attachmentSetId:command.type==='prepare_support_attachments'?command.id:command.setId};
    case 'request_support':return {...identity,kind:'support_write',requestId:command.id,photoIds:command.photoIds,checkOpenSupport:true,
      ...(command.attachmentSetId===null?{}:{attachmentSetId:command.attachmentSetId})};
    case 'withdraw_support_request':return {...identity,kind:'support_write',requestId:command.requestId};
    case 'support':return {...identity,kind:'support_write',accountId:command.userId,chatId:command.id,
      ...(command.basis==='resolution'?{caseId:command.basisId}:command.basis==='repayment'?{repaymentId:command.basisId}:{requestId:command.basisId})};
    case 'initiate_payment':return {...identity,kind:'financial',jobId:command.jobId,operationId:command.id};
    case 'start_payout':return {...identity,kind:'financial',jobId:command.jobId,operationId:command.attemptId};
    case 'start_settlement':return {...identity,kind:'financial',obligationId:command.obligationId,operationId:command.attemptId};
    case 'payout_outcome':case 'payment_outcome':return {...identity,kind:'financial',jobId:command.jobId};
    case 'settlement_outcome':return {...identity,kind:'financial',obligationId:command.obligationId};
    case 'request_repayment':return {...identity,kind:'repayment',repaymentMode:'request',repaymentId:command.id,lookupOwnerFinance:true};
    case 'agree_repayment':case 'close_repayment':return {...identity,kind:'repayment',repaymentMode:command.type==='agree_repayment'?'agree':'close',repaymentId:command.requestId};
    case 'receive_repayment':return {...identity,kind:'repayment',repaymentMode:'receive',repaymentId:command.requestId,receiptId:command.receiptId,lookupOwnerFinance:true};
    case 'evaluate_retention':return retentionScope(command.factId);
  }
}
export class DomainCore {
  constructor(private readonly ports: CorePorts) {}
  private async transaction(scope:import('./ports.js').OperationScope|undefined):Promise<Result<import('./ports.js').OperationTransaction>> {
    try {return success(scope&&await this.ports.repository.operationTransaction?.(scope)||this.ports.repository);}
    catch {return failure('RepositoryUnavailable');}
  }
  async replayCommand(session: string, operationId: string, input: Command): Promise<Result<Execution> | null> {
    const shape = checked(() => { Validate.text('Unauthorized')(session); identifier(operationId); Validate.command(input); if(input.type==='configure_repayment_method')validateRepaymentFormat(input.configuration,this.ports.repaymentFormats); });
    if (!shape.ok) return shape;
    const command = snapshotFact(input);
    const authenticated = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized');
    if (!authenticated.ok) return authenticated;
    if (this.ports.repository.receiptHint) {
      const hint = await Validate.callPort(() => this.ports.repository.receiptHint!(operationId), Validate.boolean('RepositoryUnavailable'), 'RepositoryUnavailable');
      if (!hint.ok) return hint;
      if (!hint.value) return null;
    }
    const preference = command.type === 'preferences' ? this.ports.repository.preferenceTransaction?.(authenticated.value.userId, authenticated.value.role) : undefined;
    const scoped=await this.transaction(commandScope(command,authenticated.value,true));if(!scoped.ok)return scoped;
    // Read the receipt and its access proof together, after refreshing the
    // principal. A later rights-only read could validate a different restore.
    const current = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized');
    if (!current.ok) return current;
    if (current.value.userId !== authenticated.value.userId || current.value.role !== authenticated.value.role) return failure('Unauthorized');
    const replay = await Validate.callPort(async () => success(command.type === 'preferences' && preference ?
      await preference.replay<Execution>(operationId, signature(command), Validate.domainCallback(state => checked(() => authorizePreferenceCommand(state, current.value, command)))) :
      await scoped.value.replay<Execution>(operationId,
      `${current.value.userId}:${current.value.role}`, signature(command), Validate.domainCallback(state => checked(() => authorizeCommand(state, current.value, command))))),
    Validate.nullable(Validate.resultShape(Validate.execution(this.ports.repaymentFormats), 'RepositoryOutcomeUnknown')), 'RepositoryUnavailable');
    return replay.ok ? replay.value : replay;
  }
  private get translator(): ProtectedTranslation { return new ProtectedTranslation(this.ports.textSafety, this.ports.translation); }
  private get clock(): Clock { return Validate.guardedClock(this.ports.clock); }
  private writePreference(state: PreferenceWriteState, actor: Principal, operationId: string, command: Extract<Command, {type:'preferences'}>): Execution {
    identifier(operationId);
    const now = this.clock.now();
    const policy = effectivePolicy(state.policies, now, state.events);
    const channels = this.ports.notifications.supportedChannels;
    Validate.list(Validate.text('InvalidConfiguration'), 'InvalidConfiguration')(channels);
    const preference = command.preference;
    requireThat(Array.isArray(preference.channels) && Array.isArray(preference.eventTypes) && typeof preference.soundRequested === 'boolean', 'InvalidConfiguration');
    const key = `${actor.userId}:${actor.role}`, previous = own(state.preferences, key);
    requireThat(preference.channels.every(channel => (channel !== pushChannel || actor.role !== 'admin') && (channels.includes(channel) || previous?.channels.includes(channel))) &&
      new Set(preference.channels).size === preference.channels.length && new Set(preference.eventTypes).size === preference.eventTypes.length &&
      preference.eventTypes.every(type => notificationTypes.includes(type)), 'InvalidConfiguration');
    const next = { ...preference, role: actor.role };
    put(state.preferences, key, next);
    const audit = event({actor, now, operationId}, 'operation:preferences', operationId, [], actor.role !== 'admin' ? {pushAvailable: channels.includes(pushChannel)} : {});
    const factId = `audit:${audit.id}`, fact = retentionFact('audit', now, 'recorded', policy, this.clock);
    Integrity.registerRetention(state, factId, fact);
    const recorded: DomainEvent = {...audit, policyVersion: policy.version, proof: snapshotFact({kind:'preferences', preference:next}), retentions:[{id:factId,fact}]};
    state.events.push(recorded);
    return {outcome:{kind:'recorded',id:actor.userId},events:[recorded]};
  }
  private async executePreference(transaction: PreferenceTransaction, session: string, operationId: string, actor: Principal, command: Extract<Command, {type:'preferences'}>): Promise<Result<Execution>> {
    const preflightAuth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized');
    if (!preflightAuth.ok) return preflightAuth;
    const loaded = await Validate.callPort(async () => success(await transaction.read()), Validate.repositoryRecord, 'RepositoryUnavailable');
    if (!loaded.ok) return loaded;
    const authorize = (state: PreferenceAccessState, principal: Principal) => {
      requireThat(principal.userId === actor.userId && principal.role === actor.role, 'Unauthorized');
      authorizePreferenceCommand(state, principal, command);
    };
    const preflight = checked(() => {
      authorize(loaded.value, preflightAuth.value);
      Validate.list(Validate.text('InvalidConfiguration'), 'InvalidConfiguration')(this.ports.notifications.supportedChannels);
    });
    if (!preflight.ok) return preflight;
    const current = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized');
    if (!current.ok) return current;
    const access = Validate.domainCallback((state: PreferenceAccessState) => checked(() => authorize(state, current.value)));
    return Validate.callPort(() => transaction.transact(operationId, signature(command),
      Validate.domainCallback(state => checked(() => this.writePreference(state, current.value, operationId, command))), access),
    Validate.execution(this.ports.repaymentFormats), 'RepositoryOutcomeUnknown');
  }
  private supportPhotos(actor: Principal, thread: Chat.ChatThread, photoIds: readonly string[]): boolean {
    if (thread.context.type !== 'support' || photoIds.length === 0) return false;
    return unwrap(Validate.syncPort(() => success(this.ports.supportAttachments.photosAllowed(actor)), Validate.boolean('InvalidPhoto'), 'InvalidPhoto'));
  }

  private async messageAccess(session: string, actor: Principal, command: Extract<Command, { type: 'message' }>, conversation: Chat.ConversationContext, repository:Pick<AtomicRepository,'read'>): Promise<Result<void>> {
    const auth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!auth.ok) return auth;
    const loaded = await Validate.readRepository(repository); if (!loaded.ok) return loaded; const state = loaded.value;
    return checked(() => {
      requireThat(auth.value.userId === actor.userId && auth.value.role === actor.role, 'Unauthorized'); authorizeCommand(state, auth.value, command);
      const thread = Integrity.threadById(state, command.chatId); requireThat(sameFact(thread.context, conversation), 'InvalidReference');
      Chat.validateMessage(state, thread, auth.value, command, this.supportPhotos(auth.value, thread, command.photoIds));
      if (thread.context.type === 'job' && thread.mode === 'temporary') {
        const job = Integrity.jobById(state, thread.context.jobId), offer = own(job.offers, thread.context.masterId); requireThat(offer, 'InvalidReference');
        Market.offerAvailable(job, offer, thread, this.clock.now());
      }
    });
  }

  async authenticate(proof: string, userId: string, operationId: string, recovery = false): Promise<Result<Accounts.User>> {
    const input = checked(() => { Validate.text('ContactUnverified')(proof); identifier(userId); identifier(operationId); Validate.boolean('ContactUnverified')(recovery); });
    if (!input.ok) return input;
    const verified = await Validate.callPort(() => this.ports.auth.verifyClaim(proof), Validate.claim, 'ContactUnverified'); if (!verified.ok) return verified;
    const valid = checked(() => requireThat(verified.value.expiresAt > this.clock.now(), 'ContactUnverified')); if (!valid.ok) return valid;
    return Validate.callPort(() => this.ports.repository.transact(operationId, `claim:${verified.value.id}`, signature({ claimId: verified.value.id, userId, recovery }), recovery ? 'reject' : 'return', Validate.domainCallback(state => checked(() => {
      identifier(operationId);
      const now = this.clock.now(); const user = recovery ? Accounts.recover(state, verified.value, userId, now) : Accounts.login(state, verified.value, userId, now);
      const accountId = `account:${user.id}`, registrations: DomainEvent['retentions'][number][] = [];
      if (own(state.retention, accountId)) Integrity.retentionById(state, accountId, this.clock);
      else {
        const fact = retentionFact('account', user.createdAt, 'recorded', effectivePolicy(state.policies, user.createdAt, state.events), this.clock);
        Integrity.registerRetention(state, accountId, fact); registrations.push({ id: accountId, fact });
      }
      const policy = effectivePolicy(state.policies, now, state.events);
      const audit = event({ actor: { userId: user.id, role: null }, now, operationId }, recovery ? 'operation:recover' : 'operation:login', user.id);
      const auditId = `audit:${audit.id}`, auditFact = retentionFact('audit', now, 'recorded', policy, this.clock);
      Integrity.registerRetention(state, auditId, auditFact); registrations.push({ id: auditId, fact: auditFact });
      state.events.push({ ...audit, context: { kind: 'account', userId: user.id }, policyVersion: policy.version, retentions: snapshotFact(registrations),
        proof: snapshotFact({ kind: 'account', user, claimId: verified.value.id, claimPurpose: verified.value.purpose }) });
      return user;
    }))), Validate.account, 'RepositoryOutcomeUnknown');
  }

  async execute(session: string, operationId: string, command: Command): Promise<Result<Execution>> {
    const input = checked(() => { Validate.text('Unauthorized')(session); identifier(operationId); Validate.command(command); if(command.type==='configure_repayment_method')validateRepaymentFormat(command.configuration,this.ports.repaymentFormats); }); if (!input.ok) return input;
    command = snapshotFact(command);
    const auth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!auth.ok) return auth;
    let actor = auth.value;
    const shape = checked(() => { requireThat(['client', 'master', 'admin'].includes(actor.role), 'Unauthorized'); });
    if (!shape.ok) return shape;
    const fixedFormula = checked(() => Finance.assertFixedRecovery(Object.fromEntries(Object.entries(command).filter(([key]) => /recovery|withhold/i.test(key)))));
    if (!fixedFormula.ok) return fixedFormula;
    if (command.type === 'start_payout' || command.type === 'start_settlement') {
      const permitted = command.type === 'start_payout' ? ['type', 'jobId', 'attemptId'] : ['type', 'obligationId', 'attemptId'];
      const shape = checked(() => requireThat(Object.keys(command).every(key => permitted.includes(key)), 'InvalidConfiguration')); if (!shape.ok) return shape;
    }
    const permission = ['start_payout', 'start_settlement'].includes(command.type) ? 'finance' :
      ['payment_outcome', 'payout_outcome', 'settlement_outcome'].includes(command.type) ? 'provider' : null;
    if (permission) { const allowed = checked(() => authorizeFinancialExecution(actor, permission)); if (!allowed.ok) return allowed; }
    if (command.type === 'preferences') {
      const transaction = this.ports.repository.preferenceTransaction?.(actor.userId, actor.role);
      if (transaction) return this.executePreference(transaction, session, operationId, actor, command);
    }
    const preflightAuth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!preflightAuth.ok) return preflightAuth;
    const scope=commandScope(command,actor),scoped=await this.transaction(scope);if(!scoped.ok)return scoped;
    const loaded = await Validate.readRepository(scoped.value); if (!loaded.ok) return loaded; const before = loaded.value;
    const sameIdentity = checked(() => requireThat(preflightAuth.value.userId === actor.userId && preflightAuth.value.role === actor.role, 'Unauthorized'));
    if (!sameIdentity.ok) return sameIdentity; actor = preflightAuth.value;
    let preflightReplay=['message', 'profile', 'activate', 'publish_job', 'submit_result', 'cancel', 'initiate_payment', 'start_payout', 'start_settlement', 'request_support', 'agree_repayment', 'configure_repayment_method'].includes(command.type);
    if(preflightReplay&&scoped.value!==this.ports.repository&&this.ports.repository.receiptHint){
      const hint=await Validate.callPort(()=>this.ports.repository.receiptHint!(operationId),Validate.boolean('RepositoryUnavailable'),'RepositoryUnavailable');
      if(!hint.ok)return hint;
      preflightReplay=hint.value;
    }
    if (preflightReplay) {
      const replayAuth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!replayAuth.ok) return replayAuth;
      const sameActor = checked(() => requireThat(replayAuth.value.userId === actor.userId && replayAuth.value.role === actor.role, 'Unauthorized')); if (!sameActor.ok) return sameActor;
      const replay = await Validate.callPort(async () => success(await scoped.value.replay<Execution>(operationId, `${actor.userId}:${actor.role}`, signature(command),
        Validate.domainCallback(state => checked(() => authorizeCommand(state, replayAuth.value, command))))), Validate.nullable(Validate.resultShape(Validate.execution(this.ports.repaymentFormats), 'RepositoryOutcomeUnknown')), 'RepositoryUnavailable');
      if (!replay.ok) return replay; if (replay.value !== null) return replay.value;
    }
    const preflight = checked(() => {
      authorizeCommand(before, actor, command);
      if (actor.role !== 'admin') {
        if (['profile', 'activate', 'switch_role', 'locale', 'bind_contact'].includes(command.type)) requireThat(own(before.users, actor.userId), 'NotFound');
        else Accounts.requireActive(own(before.users, actor.userId), actor, actor.role);
      }
      if (['reminders', 'publication_deadline', 'reservation_deadline'].includes(command.type)) authorize(actor, 'scheduler');
      if (command.type === 'message') {
        const thread = Integrity.threadById(before, command.chatId);
        Chat.validateMessage(before, thread, actor, command, this.supportPhotos(actor, thread, command.photoIds));
        Integrity.requireNewIdentity(before, 'message', command.id);
        if (thread.context.type === 'job' && thread.mode === 'temporary') {
          const job = Integrity.jobById(before, thread.context.jobId); const offer = own(job.offers, thread.context.masterId); requireThat(offer, 'InvalidReference');
          Market.offerAvailable(job, offer, thread, this.clock.now());
        }
      }
      if (command.type === 'profile') requireThat(command.photoId === null || command.photoId.trim(), 'InvalidPhoto');
      if (command.type === 'activate' && command.role === 'master') {
        const user = own(before.users, actor.userId); requireThat(user && before.current && own(before.published, before.current), 'NotFound');
        Accounts.activate({ ...user }, actor, command.role, Integrity.currentCatalog(before));
      }
      if (command.type === 'initiate_payment') requireThat(effectivePolicy(before.policies, this.clock.now(), before.events).clientPaymentRoutes.includes(command.route) &&
        command.route !== ('cash' as PaymentRoute), 'RouteUnavailable');
      if (command.type === 'preferences') Validate.list(Validate.text('InvalidConfiguration'), 'InvalidConfiguration')(this.ports.notifications.supportedChannels);
      if (command.type === 'publish_job') { const job = Integrity.jobById(before, command.jobId); owner(actor, job.clientId, 'client'); }
      if (command.type === 'cancel' || command.type === 'submit_result') {
        const job = Integrity.jobById(before, command.jobId);
        if (command.type === 'submit_result') { requireThat(job.selectedMasterId, 'InvalidTransition'); owner(actor, job.selectedMasterId, 'master'); }
        else requireThat(actor.role === 'client' && actor.userId === job.clientId || actor.role === 'master' && actor.userId === job.selectedMasterId, 'Unauthorized');
        if (command.type === 'cancel') requireThat(command.classification !== 'false_call' || actor.role === 'master' && actor.userId === job.selectedMasterId, 'Unauthorized');
      }
      if (command.type === 'start_payout' || command.type === 'payout_outcome' || command.type === 'payment_outcome') Integrity.jobById(before, command.jobId);
      if (command.type === 'start_payout') requireThat(own(before.payouts, command.jobId) && own(before.jobs, command.jobId)?.state === 'completed', 'InvalidTransition');
      if (command.type === 'start_settlement' || command.type === 'settlement_outcome') Integrity.settlementById(before, command.obligationId);
      if (command.type === 'open_resolution' || command.type === 'decide_resolution' || command.type === 'inspect_resolution') {
        if (actor.role === 'admin') authorize(actor, 'resolution');
        else if (command.type !== 'open_resolution') requireThat(false, 'Unauthorized');
        else { const job = Integrity.jobById(before, command.jobId); requireThat(actor.role === 'client' && actor.userId === job.clientId || actor.role === 'master' && actor.userId === job.selectedMasterId, 'Unauthorized'); }
      }
      if (command.type === 'message' || command.type === 'submit_result') requireThat(Array.isArray(command.photoIds), 'InvalidPhoto');
      if (command.type === 'cancel') requireThat(Array.isArray(command.evidence), 'InvalidPhoto');
    });
    if (!preflight.ok) return preflight;
    if(command.type==='configure_repayment_method'&&command.configuration.qrPng&&(!this.ports.repaymentFormats||await this.ports.repaymentFormats.validQr(command.configuration.qrPng)!==true))return failure('InvalidConfiguration');
    if (command.type === 'request_support') {
      const quota = checked(() => {Support.validateRequestReason(command.reason);Support.validateRequestPhotoCount(command.photoIds, effectivePolicy(before.policies, this.clock.now(), before.events).supportRequestPhotoLimit!);});
      if (!quota.ok) return quota;
    }
    const messageCommand = command.type === 'message' ? command : null;
    const conversation = messageCommand ? own(before.threads, messageCommand.chatId)!.context : null;
    let admission: TextSafetyDecision | null = null;
    if (messageCommand && conversation?.type === 'job' && messageCommand.original.trim()) {
      const inspected = await inspectText(this.ports.textSafety, messageCommand.original, 'job_chat'); if (!inspected.ok) return inspected;
      admission = inspected.value;
    }
    if (messageCommand && conversation) {
      const permitted = await this.messageAccess(session, actor, messageCommand, conversation, scoped.value); if (!permitted.ok) return permitted;
    }
    const referencedEvidence = (state: CoreState) => {
      if(command.type!=='open_resolution'&&command.type!=='decide_resolution'&&command.type!=='cancellation_response')return null;
      const jobId=command.type==='decide_resolution'?own(state.cases,command.caseId)?.jobId:command.jobId;
      requireThat(jobId,'NotFound');const job=Integrity.jobById(state,jobId);
      const refs=command.type==='decide_resolution'?command.decision.evidence:command.type==='open_resolution'?command.evidence:
        command.evidence??(job.chatId?Integrity.threadById(state,job.chatId).messageIds.filter(id=>own(state.messages,id)?.authorId===actor.userId):[]);
      const ids=[...new Set(Work.resolutionEvidence(job,state,state.events,refs,job.resolutionId).flatMap(material=>material.photoIds))];
      return {job,ids};
    };
    // Resolve available evidence for metadata lookup without changing the domain
    // prerequisite/failure ordering. The command still validates every reference.
    const material=checked(()=>referencedEvidence(before));
    const photoIds = command.type === 'profile' ? command.photoId === null ? [] : [command.photoId] :
      command.type === 'activate' && command.role === 'master' ? [own(before.users, actor.userId)!.photoId!] :
      command.type === 'message' || command.type === 'submit_result' || command.type === 'request_support' ? command.photoIds : command.type === 'cancel' ? command.evidence :
      command.type === 'new_job' || command.type === 'edit_draft' ? command.draft.items.flatMap(item=>Object.values(item.photos).flat()) :
      command.type === 'publish_job' ? own(before.jobs, command.jobId)!.draft?.items.flatMap(item => Object.values(item.photos).flat()) ?? own(before.jobs, command.jobId)!.snapshot?.photoIds ?? [] : material.ok?material.value?.ids??[]:[];
    const lookupIds = ['publish_job','new_job','edit_draft'].includes(command.type) ? [...new Set(photoIds)] : photoIds;
    const photos = lookupIds.length ? await Validate.callPort(() => this.ports.photos.lookup(lookupIds), Validate.photoMetadata, 'InvalidPhoto') : success<readonly Catalog.PhotoMetadata[]>([]); if (!photos.ok) return photos;
    const claimCommand = command.type === 'bind_contact' ? command : null;
    const claim = claimCommand ? await Validate.callPort(() => this.ports.auth.verifyClaim(claimCommand.proof), Validate.claim, 'ContactUnverified') : null;
    if (claim && !claim.ok) return claim;
    const providerCommand = command.type === 'payment_outcome' || command.type === 'payout_outcome' || command.type === 'settlement_outcome' ? command : null;
    const provider = providerCommand ? await Validate.callPort(() => this.ports.payments.verifyOutcome(providerCommand.proof), Validate.providerOutcome, 'ProviderConflict') : null;
    if (provider && !provider.ok) return provider;
    let incoming:Finance.VerifiedRepayment|undefined;
    if(command.type==='receive_repayment'&&command.proof){
      if(!this.ports.payments.verifyRepayment)return failure('ProviderConflict');
      const verified=await Validate.callPort(()=>this.ports.payments.verifyRepayment!(command.proof!),Validate.object({requestId:Validate.text(),masterId:Validate.text(),agreementId:Validate.text(),amount:Validate.bigint(),currency:Validate.text(),method:Validate.text(),channel:Validate.text(),reference:Validate.text()}),'ProviderConflict');
      if(!verified.ok)return verified;incoming=verified.value as Finance.VerifiedRepayment;
    }
    if(provider?.ok&&this.ports.diagnostics){
      const previous=before.events.find(value=>{if(value.proof?.kind!=='provider')return false;const old=value.proof.outcome,current=provider.value;
        return old.operationId===current.operationId&&old.amount===current.amount&&old.currency===current.currency&&old.status===current.status&&sameFact(old.binding??null,current.binding??null)&&Finance.failureReason(old.status,old.reason)===Finance.failureReason(current.status,current.reason);
      });
      if(previous){const trace=this.ports.diagnostics.start('payment','verify');trace.link('operation',operationId);trace.link('event',previous.id);trace.link('attempt',provider.value.operationId);trace.finish('duplicate');}
    }
    const detection = messageCommand && conversation && messageCommand.original.trim() ? await this.translator.detect(messageCommand.original,
      conversation.type === 'job' ? 'job_chat' : 'external_translation',
      () => this.messageAccess(session, actor, messageCommand, conversation, scoped.value)) : null;
    if (detection?.fatal && !detection.result.ok) return detection.result;
    const detected = detection?.result ?? null;
    const supportDetection=command.type==='request_support'?await this.translator.detect(command.reason,'external_translation',async()=>{
      const state=await Validate.readRepository(scoped.value);if(!state.ok)return state;
      const current=await Validate.callPort(()=>this.ports.auth.authenticate(session),Validate.principal,'Unauthorized');
      return current.ok?checked(()=>{requireThat(current.value.userId===actor.userId&&current.value.role===actor.role,'Unauthorized');authorizeCommand(state.value,current.value,command);}):current;
    }):null;
    if(supportDetection?.fatal&&!supportDetection.result.ok)return supportDetection.result;
    const incomingCommand = command.type === 'initiate_payment' ? command : null;
    const incomingRoute = incomingCommand ?
      await Validate.callPort(() => this.ports.payments.incomingRoute(incomingCommand.route), Validate.capability, 'RouteUnavailable') : null;
    if (incomingRoute && !incomingRoute.ok) return incomingRoute;
    let repaymentRoute:import('./ports.js').IncomingRouteCapability|undefined;
    let actionConfiguration:Finance.RepaymentMethod|undefined;
    if(command.type==='agree_repayment'&&!['cash','bank_transfer','promptpay','wallet','card'].includes(command.method))return failure('InvalidRepayment');
    if(command.type==='agree_repayment'&&command.method!=='cash'){
      const route=await Validate.callPort(()=>this.ports.payments.incomingRoute(command.method as Exclude<PaymentRoute,'cash'>),Validate.capability,'RouteUnavailable');
      if(!route.ok)return route;repaymentRoute=route.value;
    }
    if(command.type==='agree_repayment'&&['wallet','card'].includes(command.method)){
      const configured=checked(()=>repaymentMethods(before,this.ports.repaymentMethods,this.ports.repaymentFormats).find(method=>method.method===command.method));if(!configured.ok)return configured;
      if(!configured.value||!this.ports.payments.repaymentAction)return failure('RouteUnavailable');
      actionConfiguration=snapshotFact(configured.value);
      const action=await Validate.callPort(()=>this.ports.payments.repaymentAction!(actionConfiguration!),Validate.object({method:Validate.text(),revision:Validate.text(),actionUrl:Validate.text(),available:Validate.boolean()}),'RouteUnavailable');
      if(!action.ok)return action;
      if(!action.value.available||action.value.method!==command.method||action.value.revision!==actionConfiguration.revision||action.value.actionUrl!==actionConfiguration.actionUrl)return failure('RouteUnavailable');
    }
    const payoutForDestination = command.type === 'start_payout' ? own(before.payouts, command.jobId) : null;
    const destination = command.type === 'start_payout' ? payoutForDestination?.amount === 0n ? success(null) :
      await Validate.callPort(() => this.ports.payments.payoutDestination(payoutForDestination?.masterId ?? ''), Validate.payoutDestination, 'DestinationUnverified') : null;
    if (destination && !destination.ok) return destination;
    let settlementDestination: Finance.SettlementDestination | null = null;
    if (command.type === 'start_settlement') {
      const obligation = own(before.obligations, command.obligationId);
      if (!obligation) return { ok: false, error: { code: 'NotFound', detail: command.obligationId } };
      const resolved = await Validate.callPort(() => this.ports.payments.settlementDestination(obligation), Validate.settlementDestination, 'DestinationUnverified'); if (!resolved.ok) return resolved; settlementDestination = resolved.value;
    }
    const resolutionNotification = ['cancel', 'cancellation_response', 'open_resolution', 'reminders'].includes(command.type);
    const supportNotification = command.type === 'request_repayment' || command.type === 'request_support' || command.type === 'feedback' ||
      (command.type === 'message' || command.type === 'close_support' && own(before.threads, command.chatId)?.mode === 'support') &&
      own(before.threads, command.chatId)?.context.type === 'support' && actor.role !== 'admin';
    const directory = resolutionNotification || supportNotification ? await Validate.callPort(async () => success([...new Set((await Promise.all((command.type==='request_repayment'?['finance','support']:[resolutionNotification?'resolution':'support']).map(permission=>this.ports.directory.admins(permission)))).flat())]),
      Validate.list(Validate.text('Unauthorized'), 'Unauthorized'), 'Unauthorized') : success<readonly string[]>([]);
    if (!directory.ok) return directory; const admins = directory.value;
    const commandIdentity = claim?.ok ? { ...command, proof: { claimId: claim.value.id } } : provider?.ok ?
      { ...command, proof: { operationId: provider.value.operationId, binding: provider.value.binding ? { kind: provider.value.binding.kind, jobId: provider.value.binding.jobId, obligationId: provider.value.binding.obligationId,
        beneficiaryId: provider.value.binding.beneficiaryId, destinationId: provider.value.binding.destinationId } : null, amount: provider.value.amount, currency: provider.value.currency, status: provider.value.status,
        reason: Finance.failureReason(provider.value.status, provider.value.reason) } } : command;
    const purgeJobId = command.type === 'purge_chat_content' ? command.jobId :
      (command.type === 'cash' || command.type === 'payment_outcome' && provider?.ok && provider.value.status === 'success') && own(before.jobs, command.jobId)?.state === 'reserved' ? command.jobId : null;
    const capture = checked(() => {
      if (!purgeJobId) return [];
      Integrity.jobById(before, purgeJobId);
      if (command.type === 'purge_chat_content') requireThat(before.events.some(event=>event.type==='master_assigned'&&event.context.kind==='job'&&event.context.jobId===purgeJobId),'InvalidTransition');
      return snapshotFact(competitorMessages(before, purgeJobId));
    }); if (!capture.ok) return capture;
    const captured = capture.value;
    const capturedIds = new Set(captured.map(message=>message.id));
    const purgeTranslations = (state: CoreState) => Object.values(state.savedTranslations??{}).filter(value=>value.kind==='message'&&capturedIds.has(value.resourceId)).sort((a,b)=>a.id.localeCompare(b.id));
    const capturedTranslations = captured.length ? snapshotFact(purgeTranslations(before)) : [];
    let purgeRestrictions: { hold: boolean; notBefore: number | null } | null = null, archiveReference: string | null = null;
    if (purgeJobId && captured.length) {
      const legal = Validate.syncPort(() => this.ports.legalRetention.restrictions(`communication:${purgeJobId}`), Validate.restrictions, 'RetentionBlocked'); if (!legal.ok) return legal;
      purgeRestrictions = legal.value;
      if (legal.value.hold || legal.value.notBefore !== null && legal.value.notBefore > this.clock.now()) {
        if (!this.ports.communicationArchive) return { ok: false, error: { code: 'RetentionBlocked', detail: 'Protected evidence archive unavailable' } };
        const fresh = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!fresh.ok) return fresh;
        const permitted = checked(() => { requireThat(fresh.value.userId === actor.userId && fresh.value.role === actor.role, 'Unauthorized'); authorizeCommand(before, fresh.value, command); }); if (!permitted.ok) return permitted;
        const archived = await Validate.callPort(() => this.ports.communicationArchive!.preserve({ operationId, jobId: purgeJobId, messages: captured,
          translations: capturedTranslations, restrictions: legal.value }),
          Validate.object({ reference: value => requireThat(typeof value === 'string' && value.trim(), 'RetentionBlocked') }, 'RetentionBlocked'), 'RetentionBlocked');
        if (!archived.ok) return archived; archiveReference = archived.value.reference;
      }
    }
    const currentAuth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!currentAuth.ok) return currentAuth;
    const current = checked(() => {
      requireThat(currentAuth.value.userId === actor.userId && currentAuth.value.role === actor.role, 'Unauthorized');
      authorizeCommand(before, currentAuth.value, command);
    }); if (!current.ok) return current; actor = currentAuth.value;
    const access = Validate.domainCallback((state: Parameters<typeof authorizeCommand>[0]) => checked(() => authorizeCommand(state, currentAuth.value, command)));
    const writer=scope&&(provider?.ok||command.type==='publish_job'||material.ok&&material.value?.ids.length)?
      await this.transaction({...scope,...(provider?.ok?{operationId:provider.value.operationId}:{photoIds:lookupIds})}):scoped;if(!writer.ok)return writer;
    const result = await Validate.callPort(() => writer.value.transact(operationId, `${actor.userId}:${actor.role}`, signature(commandIdentity), 'return', Validate.domainCallback(state => checked(() => {
      unwrap(access(state));
      for(const photo of photos.value)requireThat(!mediaFrozen(state,photo.id),'InvalidPhoto');
      const currentMaterial=checked(()=>referencedEvidence(state));
      if(currentMaterial.ok&&currentMaterial.value){
        const linked=currentMaterial.value;
        requireThat(photos.value.length===linked.ids.length&&photos.value.every(photo=>linked.ids.includes(photo.id)),'InvalidPhoto');
        const refs:Catalog.PhotoMetadata['businessRef'][]=[{kind:'job',id:linked.job.id},...Chat.resolutionThreads(state,linked.job,linked.job.resolutionId,state.events).map(thread=>({kind:'chat' as const,id:thread.id}))];
        for(const photo of photos.value)Catalog.requirePhotos([photo.id],[photo],photo.ownerId,refs);
      }
      identifier(operationId);
      if (command.type === 'preferences') return this.writePreference(state, actor, operationId, command);
      const now = this.clock.now(); const context: TransactionContext = { actor, now, operationId }; const events: DomainEvent[] = [];
      if (command.type === 'mark_chat_read' || command.type === 'mark_inbox_read') {
        const acknowledged = readEventIds(state, actor);
        const eventIds = admittedReadEvents(state, actor, command).filter(id => !acknowledged.has(id));
        if (eventIds.length) {
          const policy = effectivePolicy(state.policies, now, state.events);
          const receipt = event(context, `operation:${command.type}`, operationId);
          const factId = `audit:${receipt.id}`;
          const fact = retentionFact('audit', now, 'recorded', policy, this.clock);
          Integrity.registerRetention(state, factId, fact);
          const scope = command.type === 'mark_chat_read'
            ? state.events.find(record => record.id === eventIds[0])!.context
            : { kind: 'account' as const, userId: actor.userId };
          const recorded: DomainEvent = { ...receipt, context: scope, policyVersion: policy.version,
            proof: { kind: 'read_receipt', chatId: command.type === 'mark_chat_read' ? command.chatId : null, eventIds },
            retentions: [{ id: factId, fact }] };
          state.events.push(recorded); events.push(recorded);
        }
        return { outcome: { kind: 'recorded' as const, id: operationId }, events };
      }
      const threadContext = 'chatId' in command ? own(state.threads, command.chatId)?.context : null;
      const affectedJobIds = ('jobId' in command ? [command.jobId, ...(command.type === 'link_jobs' ? [command.linkedJobId] : [])] :
        command.type === 'new_job' ? [command.id] : 'caseId' in command ? [own(state.cases, command.caseId)?.jobId] :
          'obligationId' in command ? [own(state.obligations, command.obligationId)?.jobId] : threadContext?.type === 'job' ? [threadContext.jobId] : [])
        .filter((id): id is string => id !== undefined);
      const previousTimers = new Map(affectedJobIds.flatMap(id => { const job = own(state.jobs, id); return job ? Integrity.jobTimers(state, job) : []; }).map(fact => [fact.id, snapshotFact(fact)]));
      const financialChange = ['initiate_payment', 'complete', 'decide_resolution', 'start_payout', 'start_settlement', 'receive_repayment'].includes(command.type);
      const previousFinancialIds = new Set((financialChange ? Integrity.financialRecords(state) : []).map(record => record.id));
      const registrations=new Map<string,DomainEvent['retentions'][number]['fact']>();
      let updatesRetention=false;
      const retain=(id:string,fact:DomainEvent['retentions'][number]['fact'])=>{
        const previous=own(state.retention,id);
        Integrity.registerRetention(state,id,fact);
        if(!sameFact(previous,fact)){registrations.set(id,fact);if(previous)updatesRetention=true;}
      };
      const emit = (type: EventType, subject: string, recipients: readonly string[] = [], facts: DomainEvent['facts'] = {}) => events.push(event(context, type, subject, recipients, facts));
      const user = own(state.users, actor.userId);
      if (actor.role !== 'admin' && !['profile', 'activate', 'switch_role', 'locale', 'bind_contact'].includes(command.type)) Accounts.requireActive(user, actor, actor.role);
      else if (actor.role !== 'admin') requireThat(user, 'NotFound');
      const policy = command.type === 'publish_policy' ? command.policy : effectivePolicy(state.policies, now, state.events);
      const catalog = () => Integrity.currentCatalog(state);
      const jobById = (id: string) => Integrity.jobById(state, id);
      // Drafts can precede upload, but known identifiers cannot borrow another
      // resource's registered media. Publication still requires actual presence.
      const draftPhotos=(id:string)=>requireThat(new Set(photos.value.map(photo=>photo.id)).size===photos.value.length&&photos.value.every(photo=>lookupIds.includes(photo.id)&&photo.ownerId===actor.userId&&photo.businessRef.kind==='job'&&photo.businessRef.id===id),'InvalidPhoto');
      const offerByMaster = (job: Market.Job, masterId: string) => { const offer = own(job.offers, masterId); requireThat(offer, 'NotFound'); return offer; };
      const threadById = (id: string) => Integrity.threadById(state, id);
      const openCase = (job: Market.Job, id: string, evidence: readonly string[], source: 'request' | 'cancellation_timeout' = 'request') => {
        if (!own(state.cases, id)) Integrity.requireNewIdentity(state, 'resolution', id);
        Work.resolutionEvidence(job, state, state.events, evidence, job.resolutionId);
        const resolution = Work.openResolution(state, job, id, context, evidence, source);
        emit('resolution_opened', resolution.id, admins);
        events[events.length - 1] = { ...events.at(-1)!, proof: snapshotFact({ kind: 'resolution', resolution, refusal: null }) };
        return resolution;
      };
      const repayment = (id: string) => Integrity.repaymentById(state, id);
      let agreedInstruction:Finance.RepaymentInstruction|undefined;
      const matchedNotification = (job: Market.Job) => emit('job_published', job.id, Accounts.accountList(state).filter(user => user.masterActive === true).filter(master =>
        !job.excludedMasters.includes(master.id) && master.id !== job.clientId && Accounts.matches(master.specialization, job.snapshot!.items)).map(master => master.id));
      let outcome: Outcome;
      let legalMinimumBasis: string | null = null;
      if (command.type === 'save_catalog') {
        const key = Catalog.catalogKey(command.draft); if (own(state.drafts, key)) Integrity.catalogByKey(state, key, 'drafts');
        else if (!own(state.published, key)) Integrity.requireNewIdentity(state, 'catalog', key);
      } else if (['approve_text', 'approve_content_set', 'publish_catalog'].includes(command.type) && 'key' in command && own(state.drafts, command.key)) {
        Integrity.catalogByKey(state, command.key, 'drafts');
      }
      switch (command.type) {
        case 'purge_chat_content': jobById(command.jobId); requireThat(state.events.some(event => event.type === 'master_assigned' && event.context.kind === 'job' && event.context.jobId === command.jobId), 'InvalidTransition'); outcome = { kind: 'recorded', id: command.jobId }; break;
        case 'publish_policy': { const proposed = command.policy;
          if (command.expectedVersion !== undefined) {
            requireThat(state.policies.at(-1)?.version === command.expectedVersion, 'StaleRevision');
            requireThat(proposed.supportRequestPhotoLimit !== undefined, 'InvalidConfiguration');
          }
          const legalReview = unwrap(Validate.syncPort(() => this.ports.legalRetention.validate(proposed), value => {
            if (value !== undefined) requireThat(value && typeof value === 'object' && Object.keys(value).length === 1 &&
              'minimumOverrideBasis' in value && typeof value.minimumOverrideBasis === 'string' && value.minimumOverrideBasis.trim(), 'RetentionBlocked');
          }, 'RetentionBlocked'));
          if (command.expectedVersion !== undefined) {
            // Check both a normal and a leap-year anchor, never approximate a calendar year.
            for (const key of ['communicationRetention','evidenceRetention','financialRetention','auditRetention','accountRetention'] as const) {
              const minimum = key === 'communicationRetention' || key === 'evidenceRetention' ? { value: 90, unit: 'days' as const } : { value: 1, unit: 'years' as const };
              for (const anchor of [0, 1577836800]) if (this.clock.add(anchor, proposed[key]) < this.clock.add(anchor, minimum)) {
                requireThat(legalReview && legalReview.minimumOverrideBasis, 'RetentionBlocked'); legalMinimumBasis = legalReview.minimumOverrideBasis;
              }
            }
          }
          outcome = { kind: 'policy', policy: unwrap(publishPolicy(actor, state.policies, proposed)) }; break; }
        case 'threshold': requireThat(own(state.users, command.masterId)?.masterActive === true, 'RoleInactive'); Accounts.accountById(state, command.masterId); Integrity.requireThreshold(state, command.masterId); Finance.setThreshold(state, actor, command.masterId, command.amount);
          state.thresholdHistory.push({ masterId: command.masterId, amount: command.amount, version: operationId, effectiveAt: now });
          outcome = { kind: 'threshold', masterId: command.masterId, amount: command.amount,
            effectiveMasterDebtThreshold: command.amount ?? policy.globalDebtThreshold, currency: 'THB' }; break;
        case 'save_catalog': outcome = { kind: 'catalog', catalog: unwrap(Catalog.saveCatalogDraft(state, actor, command.draft, command.expectedSequence)) }; break;
        case 'approve_text': outcome = { kind: 'catalog', catalog: Catalog.approveText(state, actor, command.key, command.textId, command.locale, command.sequence, command.revision) }; break;
        case 'approve_content_set': outcome = { kind: 'catalog', catalog: Catalog.approveContentSet(state, actor, command.key, command.sequence, command.revisions, command.confirmed) }; break;
        case 'publish_catalog': outcome = { kind: 'catalog', catalog: Catalog.publishCatalog(state, actor, command.key, command.sequence) }; break;
        case 'translation_correction': {
          authorize(actor, 'content_approval'); requireThat(command.sameMeaningConfirmed === true, 'ConfirmationRequired');
          Integrity.correctionKey(state, command.oldCatalogKey, command.textId);
          const old = own(state.published, command.oldCatalogKey) && Integrity.catalogByKey(state, command.oldCatalogKey, 'published').texts.find(text => text.id === command.textId);
          const corrected = own(state.published, command.newCatalogKey) && Integrity.catalogByKey(state, command.newCatalogKey, 'published').texts.find(text => text.id === command.textId);
          requireThat(old && corrected && old.meaning === corrected.meaning && command.oldCatalogKey !== command.newCatalogKey, 'StaleRevision');
          put(state.corrections, compoundId(command.oldCatalogKey, command.textId), command.newCatalogKey); outcome = { kind: 'recorded', id: command.textId }; break;
        }
        case 'profile': requireThat(user, 'NotFound'); Catalog.requirePhotos(command.photoId === null ? [] : [command.photoId], photos.value, actor.userId, [{kind:'profile',id:actor.userId}]);
          outcome = { kind: 'user', user: Accounts.updateProfile(user, actor, command, catalog()) }; break;
        case 'activate': requireThat(user, 'NotFound');
          if (command.role === 'master') { requireThat(user.photoId, 'ProfileIncomplete'); Catalog.requirePhotos([user.photoId], photos.value, actor.userId, [{kind:'profile',id:actor.userId}]); }
          outcome = { kind: 'user', user: Accounts.activate(user, actor, command.role, catalog()) }; break;
        case 'switch_role': requireThat(user, 'NotFound'); outcome = { kind: 'role', principal: Accounts.switchRole(user, actor, command.role) }; break;
        case 'locale': requireThat(user && policy.locales.includes(command.locale), 'InvalidLocale'); user.locale = command.locale; outcome = { kind: 'user', user }; break;
        case 'bind_contact': requireThat(claim?.ok, 'ContactUnverified'); outcome = { kind: 'user', user: Accounts.bindContact(state, actor, claim.value, now) }; break;
         case 'new_job': Catalog.checkRouting(catalog(), command.draft.items);
           if (!own(state.jobs, command.id)) Integrity.requireNewIdentity(state, 'job', command.id);
           draftPhotos(command.id);
          outcome = { kind: 'job', job: Market.newJob(state, actor, command.id, command.draft) }; break;
        case 'edit_draft': { const job = jobById(command.jobId);
          if(command.expectedDraftRevision!==undefined)requireThat(state.events.findLast(event=>['operation:new_job','operation:edit_draft'].includes(event.type)&&event.context.kind==='job'&&event.context.jobId===job.id)?.operationId===command.expectedDraftRevision,'StaleRevision');
          Market.editDraft(job, actor, command.draft); draftPhotos(job.id); outcome = { kind: 'job', job }; break; }
        case 'publish_job': {
          const job = jobById(command.jobId); owner(actor, job.clientId, 'client'); requireThat(job.draft, 'PublishedSnapshotImmutable'); const current = catalog();
          unwrap(Catalog.validateScope(current, job.draft.items, photos.value, actor.userId));
          Catalog.requirePhotos([...new Set(job.draft.items.flatMap(item=>Object.values(item.photos).flat()))], photos.value, actor.userId, [{kind:'job',id:job.id}]);
          const rules = Catalog.ruleReferences(current, job.draft.items);
          Market.publishJob(job, actor, { catalogKey: Catalog.catalogKey(current), items: job.draft.items, cep: job.draft.cep,
             publicAddress: job.draft.publicAddress, address: job.draft.address, rules,
             ...(job.draft.point === undefined ? {} : { point: job.draft.point }),
             ...(job.draft.details === undefined ? {} : { details: job.draft.details }),
            photoIds: job.draft.items.flatMap(item => Object.values(item.photos).flat()) }, policy, now);
          matchedNotification(job); outcome = { kind: 'job', job }; break;
        }
        case 'link_jobs': { const job = jobById(command.jobId); const historical = job.snapshot && Integrity.catalogByKey(state, job.snapshot.catalogKey, 'published'); requireThat(historical, 'InvalidReference');
          Market.linkJobs(job, jobById(command.linkedJobId), historical, actor); outcome = { kind: 'job', job }; break; }
        case 'initial_offer': { const job = jobById(command.jobId); requireThat(user, 'NotFound');
          Integrity.requireNewIdentity(state, 'offer', command.id); Integrity.requireNewIdentity(state, 'chat', command.chatId);
          requireThat(!Object.values(state.jobs).some(existing => Object.values(existing.offers).some(offer => offer.id === command.id)), 'Conflict');
          const offer = Market.initialOffer(job, state, actor, user.specialization, command.id, command.chatId, now); emit('initial_offer_sent', offer.id, [job.clientId]); outcome = { kind: 'offer', offer }; break; }
        case 'message': {
          const thread = threadById(command.chatId); Chat.participant(thread, actor, true);
          Catalog.requirePhotos(command.photoIds, photos.value, actor.userId, [{kind:'chat',id:thread.id},...(thread.context.type==='job'?[{kind:'job' as const,id:thread.context.jobId}]:[])]);
          let job: Market.Job | null = null;
          if (thread.context.type === 'job') { job = jobById(thread.context.jobId); if (thread.mode === 'temporary') Market.offerAvailable(job, offerByMaster(job, thread.context.masterId), thread, now); }
          requireThat(!conversation || sameFact(thread.context, conversation), 'InvalidReference');
          Integrity.requireNewIdentity(state, 'message', command.id);
          const message = Chat.sendMessage(state, thread, actor, command, detected?.ok && detected.value.reliable ? detected.value.language : null, policy, now, this.supportPhotos(actor, thread, command.photoIds), admission);
          if (job && thread.mode === 'temporary' && thread.protected) Market.cycle(job).hadBilateral = true;
          if (job && thread.mode === 'working') Market.activity(job, policy, now);
          const recipients = thread.context.type === 'support' ? actor.role === 'admin' ? [thread.context.userId] : admins :
            [actor.userId === thread.context.clientId ? thread.context.masterId : thread.context.clientId];
          emit('chat_message', message.id, recipients, { chatId: thread.id }); outcome = { kind: 'message', message }; break;
        }
        case 'revise_price': case 'approve_price': case 'final_application': case 'select_master': case 'terminate_negotiation': {
          const job = jobById(command.jobId); const offer = offerByMaster(job, command.masterId); const thread = threadById(offer.chatId);
          if (command.type === 'revise_price') { Market.revisePrice(job, offer, thread, actor, command.amount, command.reason, command.confirmed, now); emit('price_adjustment_requested', offer.id, [job.clientId]); }
          if (command.type === 'approve_price') { Market.approvePrice(job, offer, thread, actor, command.approved, command.confirmed, now); emit(command.approved ? 'price_adjustment_approved' : 'price_adjustment_rejected', offer.id, [offer.masterId]); }
          if (command.type === 'final_application') { Market.finalApplication(job, offer, thread, actor, command, now); emit('final_application_sent', offer.id, [job.clientId], { amount: offer.final!.amount, sentAt: offer.final!.sentAt }); }
          if (command.type === 'select_master') {
            const competitors = Object.values(job.offers).filter(other => other.masterId !== offer.masterId && other.state === 'open');
            Market.selectMaster(job, state, offer, actor, command, policy, now);
            for (const other of competitors) emit('chat_closed', other.chatId, [job.clientId, other.masterId]);
             emit('master_selected', job.id, [offer.masterId], { policyVersion: policy.version, fap: job.financial!.fap, currency: 'THB', masterId: offer.masterId });
          }
          if (command.type === 'terminate_negotiation') { events.push(...Market.terminateNegotiation(state, state, job, offer, context, command.confirmed, command.reason, state.events));
            const transition = Market.evaluatePublication(job, state, policy, now); if (transition === 'republished') matchedNotification(job); if (transition === 'expired') emit('publication_closed', job.id, [job.clientId]); }
          outcome = { kind: 'offer', offer }; break;
        }
        case 'publication_deadline': {
          authorize(actor, 'scheduler'); const job = jobById(command.jobId);
          requireThat(command.cycleIndex === Market.cycle(job).index, 'StaleRevision');
          const transition = Market.evaluatePublication(job, state, policy, now);
          if (transition === 'republished') matchedNotification(job); if (transition === 'expired') emit('publication_closed', job.id, [job.clientId]); outcome = { kind: 'job', job }; break;
        }
        case 'cash': case 'initiate_payment': case 'payment_outcome': case 'reservation_deadline': case 'decline_reservation': {
          const job = jobById(command.jobId); requireThat(job.reservation && job.financial, 'InvalidTransition'); const reservation = job.reservation;
          if (command.type === 'payment_outcome') { authorizeFinancialExecution(actor, 'provider'); requireThat(provider?.ok, 'ProviderConflict'); Integrity.requireOperationIdentity(state, provider.value.operationId, true); const result = Finance.paymentOutcome(reservation, provider.value, policy, now, job.financial, job.id);
            if (result === 'assigned') { Market.assignment(job, state, policy, now); emit('master_assigned', job.id, [job.selectedMasterId!]); }
            if (result !== 'unchanged') emit('payment_status', job.id, [job.clientId], { status: result }); }
          else if (command.type === 'reservation_deadline' || command.type === 'decline_reservation') {
            if (command.type === 'reservation_deadline') { authorize(actor, 'scheduler'); requireThat(now >= reservation.countdown.deadline, 'InvalidTransition'); }
            else { owner(actor, job.clientId, 'client'); requireThat(command.confirmed === true, 'ConfirmationRequired'); }
            requireThat(job.state === 'reserved', 'InvalidTransition'); requireThat(!Finance.unresolved(reservation), 'PaymentOutcomeUnknown');
            const thread = job.chatId ? threadById(job.chatId) : null;
            reservation.state = 'released'; job.state = 'expired'; if (thread) thread.mode = 'closed'; emit('reservation_released', job.id, [job.clientId, job.selectedMasterId!]);
          } else {
            owner(actor, job.clientId, 'client');
            if (command.type === 'cash') { Integrity.debtView(state, reservation.masterId, policy); Finance.chooseCash(reservation, state, policy, now); Market.assignment(job, state, policy, now); emit('master_assigned', job.id, [job.selectedMasterId!]); }
             else {
               Integrity.requireOperationIdentity(state, command.id);
               requireThat(incomingRoute?.ok && incomingRoute.value.route === command.route && incomingRoute.value.status === 'supported', 'RouteUnavailable');
              Finance.initiatePayment(reservation, job.financial, policy, now, command.id, command.route, job.id); emit('payment_requested', command.id);
            }
          }
          outcome = { kind: 'payment', view: Finance.paymentView(reservation, now) }; break;
        }
        case 'accept_work': { const job = jobById(command.jobId); events.push(Work.acceptWork(job, context, policy, command.accepted, command.explanation)); outcome = { kind: 'job', job }; break; }
        case 'submit_result': { const job = jobById(command.jobId);
          Catalog.requirePhotos(command.photoIds, photos.value, actor.userId, [{kind:'job',id:job.id},...Chat.resolutionThreads(state,job,job.resolutionId,state.events).map(thread=>({kind:'chat' as const,id:thread.id}))]);
          events.push(Work.submitResult(job, context, policy, command.explanation, command.photoIds)); outcome = { kind: 'job', job }; break; }
        case 'complete': { const job = jobById(command.jobId); events.push(...Work.completeJob(job, state, state, state, state, context, state.events)); outcome = { kind: 'job', job }; break; }
        case 'cancel': {
          const job = jobById(command.jobId); Catalog.requirePhotos(command.evidence, photos.value, actor.userId, [{kind:'job',id:job.id},...Chat.resolutionThreads(state,job,job.resolutionId,state.events).map(thread=>({kind:'chat' as const,id:thread.id}))]);
          requireThat(!Object.values(state.jobs).some(existing => existing.cancellation?.id === command.id), 'Conflict');
          Integrity.requireNewIdentity(state, 'cancellation', command.id);
          if (command.classification === 'partial') requireThat(command.remainingWork.trim() && command.evidence.length > 0, 'EvidenceRequired');
          if (command.classification === 'false_call') requireThat(command.evidence.length > 0, 'EvidenceRequired');
          const existingCase = job.resolutionId ? own(state.cases, job.resolutionId) : null;
          if (existingCase) requireThat(existingCase.status === 'admin_resolution_pending' && existingCase.requestId === null, 'InvalidTransition');
          Work.requestCancellation(job, context, policy, command);
          if (existingCase) existingCase.requestId = command.id;
          else if (actor.role === 'master' || command.classification === 'partial') openCase(job, `case:${command.id}`, command.evidence);
          emit('cancellation_requested', job.id, [job.clientId, job.selectedMasterId!]); outcome = { kind: 'job', job }; break;
        }
        case 'cancellation_response': {
          const job = jobById(command.jobId); requireThat(job.cancellation && ['assigned', 'working'].includes(job.state), 'InvalidTransition'); const request = job.cancellation;
          requireThat(now < request.responseTimer.deadline, 'InvalidTransition');
          if (job.resolutionId) requireThat(own(state.cases, job.resolutionId)?.status === 'admin_resolution_pending', 'InvalidTransition');
          requireThat(actor.userId !== request.initiator && (actor.userId === job.clientId && actor.role === 'client' || actor.userId === job.selectedMasterId && actor.role === 'master'), 'Unauthorized');
          requireThat(typeof command.workStopped === 'boolean' && typeof command.financialConsent === 'boolean', 'InvalidTransition');
          requireThat(request.workStopped === null && (command.financialConsent || command.explanation.trim()), 'EvidenceRequired');
          const material = command.evidence ?? (job.chatId ? threadById(job.chatId).messageIds.filter(id => own(state.messages, id)?.authorId === actor.userId) : []);
          Work.resolutionEvidence(job, state, state.events, material, job.resolutionId);
          request.workStopped = command.workStopped; request.financialConsent = command.financialConsent; request.responseExplanation = command.explanation;
          request.response = { id: operationId, actorId: actor.userId, at: now, explanation: command.explanation, remainingWork: command.remainingWork ?? '', evidence: material };
          if (!job.resolutionId) openCase(job, `case:${request.id}`, request.evidence);
          emit('cancellation_response', job.id, [request.initiator]); outcome = { kind: 'job', job }; break;
        }
        case 'open_resolution': { const job = jobById(command.jobId); outcome = { kind: 'resolution', resolution: openCase(job, command.id, command.evidence) }; break; }
        case 'decide_resolution': { const resolution = own(state.cases, command.caseId); requireThat(resolution, 'NotFound');
          if (resolution.decision === null) Integrity.requireNewIdentity(state, 'decision', command.decision.id);
          events.push(...Work.decideResolution(state, state, state, state, jobById(resolution.jobId), resolution, context, command.decision, state.events)); outcome = { kind: 'resolution', resolution }; break; }
        case 'inspect_resolution': {
          authorize(actor, 'resolution'); const resolution = own(state.cases, command.caseId); requireThat(resolution, 'NotFound'); const job = jobById(resolution.jobId);
          requireThat(job.resolutionId === resolution.id && job.snapshot, 'InvalidReference');
          const threads = Chat.resolutionThreads(state, job, resolution.id, state.events);
          const messages = threads.flatMap(value => { const thread = threadById(value.id); return thread.messageIds.map(id => Chat.messageById(state, thread, id, state.events)); });
          emit('resolution_inspected', resolution.id, [], { jobId: job.id, acceptanceOperationId: job.acceptanceOperationId, lastActivityAt: job.lastActivityAt,
            messageCount: messages.length, evidenceCount: job.evidence.length, cancellationRequestId: job.cancellation?.id ?? null, cancellationResponseId: job.cancellation?.response?.id ?? null });
          outcome = { kind: 'resolution_evidence', resolution, snapshot: job.snapshot, messages, evidence: job.evidence,
            cancellation: job.cancellation, financial: job.financial, funds: job.funds, reservation: job.reservation, events: state.events.filter(value => {
              const context = value.context;
              return context.kind === 'job' && context.jobId === job.id || context.kind === 'support' && context.basis === 'resolution' &&
                context.basisId === resolution.id && threads.some(thread => thread.id === context.chatId);
            }) }; break;
        }
        case 'reminders': {
          authorize(actor, 'scheduler'); const job = jobById(command.jobId);
          for (const offer of Object.values(job.offers).filter(offer=>job.state==='published'&&offer.state==='open')) { const thread = threadById(offer.chatId);
            if (thread.mode === 'temporary' && thread.waitingFor && thread.reminder && now >= thread.reminder.deadline && (Market.acceptingOffers(job, now) || thread.protected)) {
              emit('negotiation_reminder', thread.id, [thread.waitingFor]); thread.reminder = timer(now, policy.negotiationRepeatReminder, policy.version);
            }
          }
          if (job.cancellation && ['assigned', 'working'].includes(job.state) && job.cancellation.response === null &&
            job.cancellation.workStopped === null && job.cancellation.classification !== 'false_call' &&
            (!job.resolutionId || own(state.cases, job.resolutionId)?.status === 'admin_resolution_pending')) {
            const request = job.cancellation;
            if (now >= request.responseTimer.deadline) { if (!job.resolutionId) openCase(job, `case:${request.id}`, request.evidence, 'cancellation_timeout'); }
            else if (now >= request.reminder.deadline) { emit('cancellation_reminder', job.id, [request.initiator === job.clientId ? job.selectedMasterId! : job.clientId]); request.reminder = timer(now, policy.cancellationReminder, policy.version); }
          }
          if (['assigned', 'working', 'client_accepted'].includes(job.state) && job.inactivityReminder && now >= job.inactivityReminder.deadline) {
            emit('inactivity_reminder', job.id, job.state === 'client_accepted' ? [job.selectedMasterId!] : [job.clientId, job.selectedMasterId!]);
            job.inactivityReminder = timer(now, policy.inactivityRepeatReminder, policy.version);
          }
          if(['assigned','working','client_accepted'].includes(job.state)&&job.inactivityThreshold&&now>=job.inactivityThreshold.deadline&&!state.events.some(record=>record.type==='inactivity_threshold_reached'&&record.context.kind==='job'&&record.context.jobId===job.id&&record.facts.timerGeneration===inactivityGeneration(state,job.id)))emit('inactivity_threshold_reached',job.id,admins,{deadline:job.inactivityThreshold.deadline,timerGeneration:inactivityGeneration(state,job.id)});
          outcome = { kind: 'job', job }; break;
        }
        case 'start_payout': {
          authorizeFinancialExecution(actor, 'finance'); const job = jobById(command.jobId); const payout = own(state.payouts, job.id); requireThat(payout && job.state === 'completed', 'InvalidTransition');
          Integrity.requireOperationIdentity(state, command.attemptId);
          requireThat(destination?.ok, 'DestinationUnverified'); const attempt = Finance.initiatePayout(payout, policy, destination.value, now, command.attemptId);
          if (attempt) emit('payout_requested', attempt.id); outcome = { kind: 'payout', payout, execution: Finance.transferView(payout) }; break;
        }
        case 'payout_outcome': {
          authorizeFinancialExecution(actor, 'provider'); const job = jobById(command.jobId); const payout = own(state.payouts, job.id); requireThat(payout && provider?.ok, 'NotFound');
          Integrity.requireOperationIdentity(state, provider.value.operationId, true);
          const previous = payout.attempts.find(attempt=>attempt.id===provider.value.operationId)?.status;
          Finance.payoutOutcome(payout, provider.value);
          if(previous!==provider.value.status)emit('payment_status',provider.value.operationId,[payout.masterId],{kind:'payout',status:provider.value.status});
          outcome = { kind: 'payout', payout, execution: Finance.transferView(payout) }; break;
        }
        case 'start_settlement': {
          authorizeFinancialExecution(actor, 'finance'); const obligation = Integrity.settlementById(state, command.obligationId); requireThat(settlementDestination, 'NotFound');
          Integrity.requireOperationIdentity(state, command.attemptId);
          Finance.initiateSettlement(obligation, policy, settlementDestination, now, command.attemptId); emit('payout_requested', command.attemptId); outcome = { kind: 'settlement', obligation, execution: Finance.transferView(obligation) }; break;
        }
        case 'settlement_outcome': {
          authorizeFinancialExecution(actor, 'provider'); const obligation = Integrity.settlementById(state, command.obligationId); requireThat(provider?.ok, 'NotFound');
          Integrity.requireOperationIdentity(state, provider.value.operationId, true);
          const previous = obligation.attempts.find(attempt=>attempt.id===provider.value.operationId)?.status;
          Finance.settlementOutcome(obligation, provider.value);
          if(previous!==provider.value.status)emit('payment_status',provider.value.operationId,[obligation.beneficiaryId],{kind:obligation.kind,status:provider.value.status});
          outcome = { kind: 'settlement', obligation, execution: Finance.transferView(obligation) }; break;
        }
        case 'request_repayment': {
          if (!own(state.repayments, command.id)) Integrity.requireNewIdentity(state, 'repayment', command.id);
          const request = Finance.requestRepayment(state, actor, command.id, command.amount, command.confirmed, now); emit('debt_repayment_requested', request.id, admins); outcome = { kind: 'repayment', request }; break; }
        case 'configure_repayment_method':{
          validateRepaymentMethod(command.configuration,this.ports.repaymentFormats);const previous=repaymentMethods(state,this.ports.repaymentMethods,this.ports.repaymentFormats).find(method=>method.method===command.configuration.method);
          requireThat((previous?.revision??null)===command.expectedRevision&&!repaymentRevisionUsed(state,command.configuration,this.ports.repaymentMethods),'Conflict');
          outcome={kind:'recorded',id:command.configuration.method};break;
        }
        case 'agree_repayment': { const request = repayment(command.requestId);
          Finance.agreeRepayment(request, actor, command.amount, command.method, command.agreementId, policy);
          const configuration=repaymentMethods(state,this.ports.repaymentMethods,this.ports.repaymentFormats).find(value=>value.method===command.method);
          requireThat(configuration,'RouteUnavailable');requireThat(command.method==='cash'||repaymentRoute?.route===command.method&&repaymentRoute.status==='supported','RouteUnavailable');
          if(['wallet','card'].includes(command.method))requireThat(actionConfiguration&&sameFact(configuration,actionConfiguration),'Conflict');
          agreedInstruction={requestId:request.id,masterId:request.masterId,agreementId:command.agreementId,amount:command.amount,currency:'THB',configuration:snapshotFact(configuration)};
          emit('debt_repayment_agreed', request.id, [request.masterId], { amount: command.amount, method: command.method, agreementId: command.agreementId }); outcome = { kind: 'repayment', request }; break; }
        case 'receive_repayment': { const request = repayment(command.requestId); const debtBefore = Finance.debtBalance(state, request.masterId);
          Finance.receiveRepayment(state, request, actor, command, now,incoming); emit('debt_repayment_received', request.id, [request.masterId], { debtBefore }); outcome = { kind: 'repayment', request }; break; }
        case 'close_repayment': { authorize(actor, 'finance'); const request = repayment(command.requestId); requireThat(request.status !== 'received' && command.reason.trim(), 'InvalidTransition'); request.status = 'closed'; emit('debt_repayment_closed', request.id, [request.masterId], { reason: command.reason }); outcome = { kind: 'repayment', request }; break; }
        case 'prepare_support_attachments': {
          Integrity.requireNewIdentity(state, 'support_attachments', command.id);
          const set = Support.prepareAttachments(state, actor, command.id, now); outcome = { kind: 'support_attachments', set }; break;
        }
        case 'cancel_support_attachments': {
          const set = Integrity.supportAttachmentSetById(state, command.setId); Support.cancelAttachments(set, actor); outcome = { kind: 'support_attachments', set }; break;
        }
        case 'request_support': {
          Integrity.requireNewIdentity(state, 'support_request', command.id);
          if (command.attachmentSetId !== null) Integrity.supportAttachmentSetById(state, command.attachmentSetId);
          const request = Support.requestSupport(state, actor, command.id, command.reason, command.photoIds, command.attachmentSetId, photos.value, policy.version, policy.supportRequestPhotoLimit!, now, supportDetection?.result.ok&&supportDetection.result.value.reliable?supportDetection.result.value.language:null);
          emit('contact_requested', request.id, admins); outcome = { kind: 'support_request', request }; break;
        }
        case 'withdraw_support_request': {
          const request = Integrity.supportRequestById(state, command.requestId); Support.withdrawSupport(request, actor); outcome = { kind: 'support_request', request }; break;
        }
        case 'support': {
          requireThat(['client', 'master'].includes(command.userRole) && ['repayment', 'resolution', 'contact'].includes(command.basis), 'InvalidReference');
          authorize(actor, 'support'); const recipient = own(state.users, command.userId); requireThat(recipient && (command.userRole === 'client' ? recipient.clientActive === true : recipient.masterActive === true), 'RoleInactive'); Accounts.accountById(state, command.userId);
          if (command.basis === 'repayment') { const request = repayment(command.basisId); requireThat(request.masterId === command.userId && command.userRole === 'master' && !request.supportChatId, 'InvalidReference'); request.supportChatId = command.id; }
          else if (command.basis === 'contact') Support.openRequestedSupport(Integrity.supportRequestById(state, command.basisId), actor, command.userId, command.userRole, command.id);
          else { const resolution = own(state.cases, command.basisId); requireThat(resolution, 'InvalidReference'); const job = jobById(resolution.jobId);
            requireThat(command.userRole === 'client' && command.userId === job.clientId || command.userRole === 'master' && command.userId === job.selectedMasterId, 'Unauthorized'); }
          Integrity.requireNewIdentity(state, 'chat', command.id);
          const chat = Chat.createSupport(state, actor, command.id, { type: 'support', userId: command.userId, userRole: command.userRole, basis: command.basis, basisId: command.basisId }, now);
          emit('support_opened', chat.id, [command.userId], { userId: command.userId, userRole: command.userRole,
            basis: command.basis, basisId: command.basisId }); outcome = { kind: 'chat', chat }; break;
        }
        case 'close_support': {
          const chat = threadById(command.chatId);
          if (Chat.closeSupport(chat, actor) && actor.role !== 'admin') emit('support_closed', chat.id, admins.filter(id => id !== actor.userId));
          outcome = { kind: 'chat', chat }; break;
        }
        case 'review': {
          requireThat(!state.events.some(record => record.type === 'operation:review' && record.context.kind === 'job' && record.context.jobId === command.jobId), 'Conflict');
          if (!own(state.reviews, command.id)) Integrity.requireNewIdentity(state, 'review', command.id);
          const review = Reputation.createReview(state, jobById(command.jobId), actor,
            { id: command.id, stars: command.stars, marks: command.marks, comment: command.comment }, now);
          outcome = { kind: 'review', review }; break;
        }
        case 'hide_review': { const review = Integrity.reviewById(state, command.reviewId); Reputation.hideReview(review, actor, command.reason, now);
          emit('review_hidden', review.id, [], { jobId: review.jobId, reason: command.reason }); outcome = { kind: 'review', review }; break; }
        case 'hide_history': { const job = jobById(command.jobId); Reputation.hideHistory(state, job, actor); outcome = { kind: 'recorded', id: job.id }; break; }
        case 'inbox': { authorize(actor, 'support'); requireThat(own(state.users, command.recipientId) && !own(state.inbox, command.id) && command.original.trim(), 'InvalidReference');
          Integrity.requireNewIdentity(state, 'inbox', command.id); Accounts.accountById(state, command.recipientId); put(state.inbox, command.id, { id: command.id, recipientId: command.recipientId, original: command.original, at: now }); emit('inbox_message', command.id, [command.recipientId]); outcome = { kind: 'recorded', id: command.id }; break; }
        case 'feedback': { requireThat(!own(state.feedback, command.id) && command.original.trim(), 'Conflict');
          Integrity.requireNewIdentity(state, 'feedback', command.id); put(state.feedback, command.id, { id: command.id, authorId: actor.userId, original: command.original, at: now }); emit('feedback_received', command.id, admins); outcome = { kind: 'recorded', id: command.id }; break; }
        case 'evaluate_retention': {
          authorizeRetentionEvaluation(actor);
          outcome = { kind: 'retention', factId: command.factId,...retentionAssessment(state,command.factId,this.clock,this.ports.legalRetention) }; break;
        }
        default: requireThat(false, 'InvalidTransition', 'Unsupported operation');
      }
      let scope: EventContext = { kind: 'configuration' };
      let relatedJob: Market.Job | undefined;
      if ('jobId' in command) relatedJob = own(state.jobs, command.jobId);
      else if (command.type === 'new_job') relatedJob = own(state.jobs, command.id);
      else if (outcome.kind === 'resolution' || outcome.kind === 'resolution_evidence') relatedJob = own(state.jobs, outcome.resolution.jobId);
      else if (outcome.kind === 'settlement') relatedJob = own(state.jobs, outcome.obligation.jobId);
      if (outcome.kind === 'message' || outcome.kind === 'chat') {
        const chat = outcome.kind === 'chat' ? outcome.chat : own(state.threads, outcome.message.chatId)!;
        if (chat.context.type === 'job') relatedJob = own(state.jobs, chat.context.jobId);
        else scope = { kind: 'support', chatId: chat.id, userId: chat.context.userId, userRole: chat.context.userRole, basis: chat.context.basis, basisId: chat.context.basisId };
      } else if (outcome.kind === 'repayment') scope = { kind: 'repayment', requestId: outcome.request.id, masterId: outcome.request.masterId };
      else if (outcome.kind === 'support_request') scope = { kind: 'contact', requestId: outcome.request.id, userId: outcome.request.userId, userRole: outcome.request.userRole };
      else if (outcome.kind === 'user' || outcome.kind === 'role') scope = { kind: 'account', userId: actor.userId };
      if (command.type === 'hide_review' && outcome.kind === 'review') relatedJob = own(state.jobs, outcome.review.jobId);
      if (relatedJob) scope = { kind: 'job', jobId: relatedJob.id, clientId: relatedJob.clientId,
        masterId: outcome.kind === 'offer' ? outcome.offer.masterId : relatedJob.selectedMasterId };
      let proof: OperationProof | null = null;
      const refusal = Object.values(state.refusals).find(record => record.operationId === operationId);
      const recordedStreak = refusal ? own(state.refusalStreak, refusal.masterId) : undefined;
      requireThat(!refusal || recordedStreak !== undefined, 'InvalidReference');
      const refusalProof = refusal ? { record: refusal, streak: recordedStreak! } : null;
      if(command.type==='configure_repayment_method')proof={kind:'repayment_method',configuration:command.configuration,previousRevision:command.expectedRevision};
      else if (outcome.kind === 'support_request') proof = { kind: 'support_request', request: outcome.request };
      else if (outcome.kind === 'support_attachments') proof = { kind: 'support_attachments', set: outcome.set };
      else if (command.type === 'support' && command.basis === 'contact') proof = { kind: 'support_request', request: own(state.supportRequests ?? {}, command.basisId)! };
      else if (command.type === 'publish_policy') proof = { kind: 'policy', policy: command.policy,
        initial: state.events.some(record => record.type === 'operation:publish_policy') ? null : state.policies.filter(policy => policy.version !== command.policy.version) };
      else if (command.type === 'translation_correction') proof = { kind: 'translation_correction', oldCatalogKey: command.oldCatalogKey, newCatalogKey: command.newCatalogKey, textId: command.textId };
      else if (command.type === 'threshold') proof = { kind: 'threshold', masterId: command.masterId, amount: command.amount };
      else if (command.type === 'inbox') proof = { kind: 'inbox', message: own(state.inbox, command.id)! };
      else if (command.type === 'link_jobs') proof = { kind: 'link', jobId: command.jobId, linkedJobId: command.linkedJobId };
      else if (outcome.kind === 'user') proof = { kind: 'account', user: outcome.user, claimId: claim?.ok ? claim.value.id : null, claimPurpose: claim?.ok ? claim.value.purpose : null };
      else if (outcome.kind === 'catalog') {
        const value = outcome.catalog;
        proof = { kind: 'catalog', key: Catalog.catalogKey(value), sequence: value.sequence, status: value.status,
          initial: state.events.some(record => record.proof?.kind === 'catalog') ? null : Object.values(state.published),
          initialCurrent: state.events.some(record => record.proof?.kind === 'catalog') ? null : state.current,
          structure: command.type === 'save_catalog' ? { id: value.id, version: value.version, categories: value.categories, entities: value.entities,
            scenarios: value.scenarios, blocks: value.blocks, bindings: value.bindings } : null,
          texts: command.type === 'publish_catalog' ? [] : command.type === 'approve_text' ? value.texts.filter(text => text.id === command.textId) : value.texts };
      } else if (outcome.kind === 'offer') proof = { kind: 'offer', offer: outcome.offer, cycleIndex: Market.cycle(relatedJob!).index,
        financial: command.type === 'select_master' ? relatedJob!.financial : null, refusal: refusalProof };
      else if (outcome.kind === 'message') proof = { kind: 'message', message: outcome.message, mode: own(state.threads, outcome.message.chatId)!.mode };
      else if (outcome.kind === 'repayment') proof = { kind: 'repayment', request: outcome.request,...(agreedInstruction?{instruction:agreedInstruction,...(!state.events.some(record=>record.proof?.kind==='repayment'&&record.proof.initialMethods)?{initialMethods:snapshotFact(this.ports.repaymentMethods??[])}:{})}:{}),
        receipt: outcome.request.receiptId ? own(state.receipts, outcome.request.receiptId) ?? null : null };
      else if (outcome.kind === 'resolution') proof = { kind: 'resolution', resolution: outcome.resolution, refusal: refusalProof };
      else if (outcome.kind === 'review') proof = { kind: 'review', review: outcome.review };
      if (command.type === 'publish_job') proof = { kind: 'publication', snapshot: relatedJob!.snapshot! };
      if (command.type === 'submit_result') {
        const evidence = relatedJob!.evidence.find(material => material.id === operationId); requireThat(evidence, 'EvidenceRequired'); proof = { kind: 'work', evidence };
      }
      if (command.type === 'accept_work') proof = { kind: 'acceptance', accepted: command.accepted };
      if (command.type === 'cancel' || command.type === 'cancellation_response') proof = { kind: 'cancellation', request: relatedJob!.cancellation! };
      if (command.type === 'initiate_payment') proof = { kind: 'instruction', operation: relatedJob!.reservation!.operations.find(value => value.id === command.id)! };
      if (command.type === 'start_payout' && outcome.kind === 'payout' || command.type === 'start_settlement' && outcome.kind === 'settlement') {
        const attempts = outcome.kind === 'payout' ? outcome.payout.attempts : outcome.kind === 'settlement' ? outcome.obligation.attempts : [];
        const attempt = attempts.find(value => value.id === command.attemptId); if (attempt) proof = { kind: 'instruction', operation: attempt };
      }
      const safeReason = provider?.ok ? Finance.failureReason(provider.value.status, provider.value.reason) : null;
      if (provider?.ok) proof = { kind: 'provider', outcome: { operationId: provider.value.operationId, binding: provider.value.binding,
        amount: provider.value.amount, currency: provider.value.currency, status: provider.value.status, ...(safeReason ? { reason: safeReason } : {}) } };
      const auditFacts: DomainEvent['facts'] = provider?.ok ? { operationId: provider.value.operationId, kind: provider.value.binding.kind, jobId: provider.value.binding.jobId,
        obligationId: provider.value.binding.obligationId, beneficiaryId: provider.value.binding.beneficiaryId, destinationId: provider.value.binding.destinationId,
        amount: provider.value.amount, currency: provider.value.currency, status: provider.value.status, reason: safeReason } : 'jobId' in command ? { jobId: command.jobId } :
           outcome.kind==='retention'?{factId:outcome.factId,eligible:outcome.assessment.eligibleForRetentionAction,reason:outcome.assessment.reason}:
           legalMinimumBasis ? { minimumOverrideBasis: legalMinimumBasis } : {};
      emit(`operation:${command.type}`, operationId, [], auditFacts);
      const updatedTimers = affectedJobIds.flatMap(id => { const job = own(state.jobs, id); return job ? Integrity.jobTimers(state, job) : []; }).filter(fact => !sameFact(previousTimers.get(fact.id), fact));
      const audit = events.at(-1)!;
      events[events.length - 1] = { ...audit, proof: snapshotFact(proof), timers: snapshotFact(updatedTimers) };
      const addressed = events.map(value => {
        const roles = Object.fromEntries(value.recipients.map(id => [id,
          ['resolution_opened', 'debt_repayment_requested', 'feedback_received', 'contact_requested', 'inactivity_threshold_reached', 'support_closed'].includes(value.type) ? 'admin' :
          value.type === 'job_published' ? 'master' : scope.kind === 'support' ?
            value.type === 'chat_message' && actor.role !== 'admin' ? 'admin' : scope.userRole :
          scope.kind === 'job' ? id === scope.clientId ? 'client' : 'master' : scope.kind === 'repayment' ? 'master' :
          own(state.users, id)?.masterActive === true ? 'master' : 'client'])) as DomainEvent['recipientRoles'];
        return { ...value, context: scope, policyVersion: policy.version, recipientRoles: roles };
      });
      state.events.push(...addressed);
      const retentionPolicy = effectivePolicy(state.policies, now, state.events);
      for (const value of events) retain(`audit:${value.id}`, retentionFact('audit', value.at, 'recorded', retentionPolicy, this.clock));
      for (const fact of financialChange ? Integrity.financialRecords(state) : []) if (!previousFinancialIds.has(fact.id)) retain(`financial:${fact.id}`, retentionFact('financial', fact.at, 'recorded', effectivePolicy(state.policies, fact.at, state.events), this.clock));
      for (const job of relatedJob ? [relatedJob] : []) if (job.state !== 'draft') for (const kind of ['communication', 'evidence'] as const) {
        const key = `${kind}:${job.id}`; const existing = own(state.retention, key);
        if (!existing || existing.anchor === null && job.state === 'completed') {
          if (job.state === 'completed' && !checked(() => Integrity.requireCompletion(state, job)).ok) continue;
          const anchor = job.state === 'completed' ? job.completedAt : null;
          retain(key, retentionFact(kind, anchor, 'completed', anchor === null ? retentionPolicy : effectivePolicy(state.policies, anchor, state.events), this.clock));
        }
      }
      // Existing registrations historically preceded newly inserted ones.
      const registrationIds=updatesRetention?Object.keys(state.retention).filter(id=>registrations.has(id)):[...registrations.keys()];
      const stamped = { ...addressed.at(-1)!, retentions: snapshotFact(registrationIds.map(id=>({id,fact:registrations.get(id)!}))) };
      addressed[addressed.length - 1] = stamped; state.events[state.events.length - 1] = stamped;
      if (purgeJobId && purgeRestrictions && state.events.some(event => event.type === 'master_assigned' && event.context.kind === 'job' && event.context.jobId === purgeJobId)) {
        const current = unwrap(Validate.syncPort(() => this.ports.legalRetention.restrictions(`communication:${purgeJobId}`), Validate.restrictions, 'RetentionBlocked'));
        requireThat(sameFact(current, purgeRestrictions), 'RetentionBlocked');
        requireThat(archiveReference===null||sameFact(purgeTranslations(state),capturedTranslations),'RetentionBlocked');
        purgeCompetitorContent(state, purgeJobId, captured, current, archiveReference, now);
      }
      if(command.type==='receive_repayment')assignReceiptNumbers(state,this.clock,operationId,actor,[command.receiptId]);
      return { outcome, events: addressed };
    })), access), Validate.execution(this.ports.repaymentFormats), 'RepositoryOutcomeUnknown');
    if (!result.ok || command.type !== 'evaluate_retention') return result;
    // A receipt proves an evaluation happened, not continuing permission to act.
    // Re-evaluate on every replay without another mutation or audit event.
    const refreshed = await Validate.readRepository(scoped.value); if (!refreshed.ok) return refreshed; const currentState = refreshed.value;
    return checked(() => {
      authorizeCommand(currentState, currentAuth.value, command);
      return { outcome: { kind: 'retention' as const, factId: command.factId,...retentionAssessment(currentState,command.factId,this.clock,this.ports.legalRetention) }, events: result.value.events };
    });
  }

  async translateMessage(session: string, messageId: string, target: string): Promise<Result<{ original: string; translated: string; locale: string }>> {
    const input = checked(() => { Validate.text('Unauthorized')(session); identifier(messageId); Validate.text('InvalidLocale')(target); }); if (!input.ok) return input;
    const auth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!auth.ok) return auth;
    const scoped=await this.transaction({kind:'translation',messageId,actorId:auth.value.userId,role:auth.value.role});if(!scoped.ok)return scoped;
    const repository=scoped.value;
    const loaded = await Validate.readRepository(repository); if (!loaded.ok) return loaded; const state = loaded.value; const allowed = checked(() => {
      if (auth.value.role !== 'admin') { Accounts.requireActive(own(state.users, auth.value.userId), auth.value, auth.value.role); Accounts.accountById(state, auth.value.userId); }
      const message = own(state.messages, messageId); requireThat(message, 'NotFound'); const thread = Integrity.threadById(state, message.chatId); Chat.participant(thread, auth.value);
      requireThat(message.original !== null, 'NotFound');
      Chat.messageById(state, thread, messageId, state.events);
      requireThat(effectivePolicy(state.policies, this.clock.now(), state.events).locales.includes(target), 'InvalidLocale');
      return { message: { ...message, original: message.original }, purpose: thread.context.type === 'job' ? 'job_chat' as const : 'external_translation' as const };
    });
    if (!allowed.ok) return allowed;
    let currentActor = auth.value;
    const guard = (currentState: CoreState) => checked(() => {
      requireThat(currentActor.userId === auth.value.userId && currentActor.role === auth.value.role, 'Unauthorized');
      if (currentActor.role !== 'admin') { Accounts.requireActive(own(currentState.users, currentActor.userId), currentActor, currentActor.role); Accounts.accountById(currentState, currentActor.userId); }
      const thread = Integrity.threadById(currentState, allowed.value.message.chatId); Chat.participant(thread, currentActor);
      requireThat(sameFact(Chat.messageById(currentState, thread, messageId, currentState.events), allowed.value.message) &&
        (thread.context.type === 'job' ? 'job_chat' : 'external_translation') === allowed.value.purpose, 'InvalidReference');
      requireThat(effectivePolicy(currentState.policies, this.clock.now(), currentState.events).locales.includes(target), 'InvalidLocale');
    });
    const access = async () => {
      const loaded = await Validate.readRepository(repository); if (!loaded.ok) return loaded; const currentState = loaded.value;
      const current = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!current.ok) return current;
      currentActor = current.value; return guard(currentState);
    };
    if (allowed.value.message.originalLanguage === target) {
      const current = await access();
      return current.ok ? success({ original: allowed.value.message.original, translated: allowed.value.message.original, locale: target }) : current;
    }
    const translate = (currentAccess = access) => this.translator.translate(allowed.value.message.original, allowed.value.message.originalLanguage, target, allowed.value.purpose, currentAccess);
    const translated = this.ports.translationWork ? await savedTranslation(repository, this.clock, this.ports.translationWork,
      `${auth.value.userId}:${auth.value.role}`, { kind: 'message', id: messageId }, allowed.value.message.original, target, access, guard, translate) : await translate();
    if (!translated.ok) return translated;
    const verified = await access();
    return verified.ok ? success({ original: allowed.value.message.original, translated: translated.value, locale: target }) : verified;
  }

  async translateSupportRequest(session: string, requestId: string, target: string): Promise<Result<{ original: string; translated: string; locale: string; originalLanguage: string | null }>> {
    const input = checked(() => { Validate.text('Unauthorized')(session); identifier(requestId); Validate.text('InvalidLocale')(target); }); if (!input.ok) return input;
    const auth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!auth.ok) return auth;
    let currentActor = auth.value;
    const read = async () => {
      const loaded = await Validate.readRepository(this.ports.repository); if (!loaded.ok) return loaded;
      const current = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!current.ok) return current;
      return checked(() => {
        requireThat(current.value.userId === auth.value.userId && current.value.role === auth.value.role, 'Unauthorized'); authorize(current.value, 'support');
        requireThat(effectivePolicy(loaded.value.policies, this.clock.now(), loaded.value.events).locales.includes(target), 'InvalidLocale');
        currentActor = current.value;
        return snapshotFact(Integrity.supportRequestById(loaded.value, requestId));
      });
    };
    const original = await read(); if (!original.ok) return original;
    const guard = (state: CoreState) => checked(() => {
      authorize(currentActor, 'support');
      requireThat(effectivePolicy(state.policies, this.clock.now(), state.events).locales.includes(target), 'InvalidLocale');
      const request = Integrity.supportRequestById(state, requestId);
      requireThat(request.reason === original.value.reason && request.userId === original.value.userId && request.userRole === original.value.userRole, 'InvalidReference');
    });
    const access = async (): Promise<Result<void>> => {
      const current = await read(); if (!current.ok) return current;
      return checked(() => requireThat(current.value.reason === original.value.reason && current.value.userId === original.value.userId && current.value.userRole === original.value.userRole, 'InvalidReference'));
    };
    let source=original.value.originalLanguage??null;
    if(source===null){const detection=await this.translator.detect(original.value.reason,'external_translation',access);if(detection.fatal&&!detection.result.ok)return detection.result;if(detection.result.ok&&detection.result.value.reliable)source=detection.result.value.language;}
    if(source===target){const verified=await access();return verified.ok?success({original:original.value.reason,translated:original.value.reason,locale:target,originalLanguage:source}):verified;}
    const translate = (currentAccess = access) => this.translator.translate(original.value.reason, source, target, 'external_translation', currentAccess);
    const translated = this.ports.translationWork ? await savedTranslation(this.ports.repository, this.clock, this.ports.translationWork,
      `${auth.value.userId}:${auth.value.role}`, { kind: 'support_request', id: requestId }, original.value.reason, target, access, guard, translate) : await translate();
    if (!translated.ok) return translated;
    const verified = await access();
    return verified.ok ? success({ original: original.value.reason, translated: translated.value, locale: target, originalLanguage:source }) : verified;
  }

  async draftTranslation(session: string, original: string, source: string, target: string): Promise<Result<{ candidate: string; approved: false }>> {
    const input = checked(() => { Validate.text('Unauthorized')(session); Validate.text('InvalidLocale')(original); Validate.text('InvalidLocale')(source); Validate.text('InvalidLocale')(target); }); if (!input.ok) return input;
    const auth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!auth.ok) return auth;
    const loaded = await Validate.readRepository(this.ports.repository); if (!loaded.ok) return loaded; const state = loaded.value;
    const allowed = checked(() => { authorize(auth.value, 'catalog'); const locales = [...requiredLocales, ...effectivePolicy(state.policies, this.clock.now(), state.events).locales];
      requireThat(original.trim() && source !== target && locales.includes(source) && locales.includes(target), 'InvalidLocale'); }); if (!allowed.ok) return allowed;
    const access = async () => {
      const loaded = await Validate.readRepository(this.ports.repository); if (!loaded.ok) return loaded; const currentState = loaded.value;
      const current = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!current.ok) return current;
      return checked(() => {
        requireThat(current.value.userId === auth.value.userId && current.value.role === auth.value.role, 'Unauthorized'); authorize(current.value, 'catalog');
        const locales = [...requiredLocales, ...effectivePolicy(currentState.policies, this.clock.now(), currentState.events).locales];
        requireThat(locales.includes(source) && locales.includes(target), 'InvalidLocale');
      });
    };
    const translated = await this.translator.translate(original, source, target, 'external_translation', access);
    if (!translated.ok) return translated;
    const verified = await access();
    return verified.ok ? success({ candidate: translated.value, approved: false }) : verified;
  }

  async dispatchNotification(session: string, eventId: string, recipientId: string, channel: string, deliveryId: string): Promise<Result<DispatchOutcome>> {
    const input = checked(() => { Validate.text('Unauthorized')(session); [eventId, recipientId, channel, deliveryId].forEach(identifier);
      Validate.list(Validate.text('RouteUnavailable'), 'RouteUnavailable')(this.ports.notifications.supportedChannels); }); if (!input.ok) return input;
    const auth = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!auth.ok) return auth;
    if(channel===pushChannel){
      const allowed=checked(()=>authorize(auth.value,'scheduler'));if(!allowed.ok)return allowed;
      return dispatchPush(this.ports,session,auth.value,eventId,recipientId,deliveryId);
    }
    const scoped=await this.transaction({kind:'delivery',actorId:recipientId,eventId,channel,deliveryId});if(!scoped.ok)return scoped;
    const repository=scoped.value;
    let capability:NotificationCapability|null=null;
    const channelShape:Validate.Shape=value=>{
      const item=value as NotificationCapability;
      requireThat(item&&typeof item==='object'&&Object.keys(item).length===10&&typeof item.providerId==='string'&&item.providerId.trim()&&item.providerId.length<=256&&item.channel===channel&&['push','email','test'].includes(item.kind)&&item.available===true&&item.authenticatedOutcomes===true&&typeof item.idempotentDelivery==='boolean'&&typeof item.reconciliation==='boolean'&&typeof item.safeRetry==='boolean'&&(!item.safeRetry||item.idempotentDelivery)&&Number.isSafeInteger(item.maxAttempts)&&item.maxAttempts>=1&&item.maxAttempts<=5&&Number.isSafeInteger(item.retrySeconds)&&item.retrySeconds>=0&&item.retrySeconds<=86400&&(!item.reconciliation||this.ports.notifications.reconcile),'RouteUnavailable');
    };
    const access = (state: Parameters<typeof authorizeCommand>[0], actor = auth.value) => checked(() => {
      authorize(actor, 'scheduler');
      Validate.list(Validate.text('RouteUnavailable'), 'RouteUnavailable')(this.ports.notifications.supportedChannels);
      const notification = state.events.find(value => value.id === eventId);
      requireThat(notification && notification.recipients.includes(recipientId), 'Unauthorized');
      const recipientRole = own(notification.recipientRoles, recipientId); requireThat(recipientRole, 'Unauthorized');
      const preference = Integrity.notificationPreference(state, recipientId, recipientRole, this.ports.notifications.supportedChannels);
      requireThat(!preference || preference.userId === recipientId && preference.role === recipientRole, 'InvalidReference');
      if (recipientRole !== 'admin') {
        const recipient = Accounts.accountById(state, recipientId);
        Accounts.requireActive(recipient, { userId: recipientId, role: recipientRole, permissions: [] }, recipientRole);
        if(capability?.kind==='email')requireThat(recipient.email&&state.events.some(record=>record.proof?.kind==='account'&&record.proof.claimId&&record.proof.user.id===recipientId&&record.proof.user.email===recipient.email&&['operation:login','operation:recover','operation:bind_contact'].includes(record.type)),'ContactUnverified');
        if (notification.type === 'job_published' && notification.context.kind === 'job') {
          const job = Integrity.jobById(state, notification.context.jobId);
          requireThat(recipientRole === 'master' && Market.cycle(job).publishedAt === notification.at &&
            Market.feed(state, recipientId, recipient.specialization, this.clock.now()).some(value => value.id === job.id), 'RouteUnavailable');
        }
      }
      requireThat(this.ports.notifications.supportedChannels.includes(channel) && preference?.channels.includes(channel) &&
        preference.eventTypes.includes(notification.type as typeof notificationTypes[number]), 'RouteUnavailable');
    });
    const loaded = await Validate.readRepository(repository); if (!loaded.ok) return loaded;
    const permitted = access(loaded.value); if (!permitted.ok) return permitted;
    const applicable=(state:CoreState)=>{const notification=state.events.find(value=>value.id===eventId);return !!notification&&notificationApplicable(state,notification,recipientId,this.clock.now());};
    const previous=Object.values(loaded.value.deliveries).find(value=>value.eventId===eventId&&value.recipientId===recipientId&&value.channel===channel);
    if(!applicable(loaded.value)&&previous?.status!=='pending'&&previous?.status!=='delivered')return failure('RouteUnavailable');
    if(!this.ports.notifications.capability)return {ok:false,error:{code:'RouteUnavailable',detail:'RouteUnavailable'}};
    const configured=await Validate.callPort(()=>this.ports.notifications.capability!(channel),channelShape,'RouteUnavailable');if(!configured.ok)return configured;capability=configured.value;
    const routeAllowed=access(loaded.value);if(!routeAllowed.ok)return routeAllowed;
    const existingDelivery=Object.values(loaded.value.deliveries).find(value=>value.eventId===eventId&&value.recipientId===recipientId&&value.channel===channel);
    if(existingDelivery&&existingDelivery.id!==deliveryId)return {ok:false,error:{code:'Conflict',detail:'Conflict'}};
    const prepared = existingDelivery?success({delivery:{...existingDelivery,attempt:1,status:'requested' as const},notification:loaded.value.events.find(value=>value.id===eventId)!}):await Validate.callPort(() => repository.transact(`delivery:${deliveryId}`, auth.value.userId, signature({ eventId, recipientId, channel }), 'return', Validate.domainCallback(state => checked(() => {
      authorize(auth.value, 'scheduler'); identifier(deliveryId);
      const notification = state.events.find(value => value.id === eventId);
      requireThat(notification && notification.recipients.includes(recipientId), 'Unauthorized');
      requireThat(applicable(state),'RouteUnavailable');
      const recipientRole = own(notification.recipientRoles, recipientId); requireThat(recipientRole, 'Unauthorized');
      const preferences = Integrity.notificationPreference(state,recipientId,recipientRole,this.ports.notifications.supportedChannels);
      requireThat(this.ports.notifications.supportedChannels.includes(channel) && preferences?.channels.includes(channel) &&
        preferences.eventTypes.includes(notification.type as typeof notificationTypes[number]), 'RouteUnavailable');
      const existing = Object.values(state.deliveries).find(value => value.eventId === eventId && value.recipientId === recipientId && value.channel === channel);
      requireThat(!existing&&!own(state.deliveries,deliveryId), 'Conflict');
      const delivery = { id: deliveryId, eventId, recipientId, recipientRole, channel, attempt: 1, status: 'requested' as const };
      put(state.deliveries, deliveryId, delivery); return { delivery, notification };
    })), Validate.domainCallback(access)), Validate.object({ delivery: Validate.delivery, notification: Validate.eventRecord }), 'RepositoryOutcomeUnknown');
    if (!prepared.ok) return prepared;
    const deliveryAccess = (state: Parameters<typeof authorizeCommand>[0]) => {
      const delivery = Integrity.notificationDelivery(state,deliveryId), notification = state.events.find(event => event.id === eventId);
      requireThat(delivery && prepared.value.notification.id === eventId && prepared.value.delivery.id === deliveryId &&
        prepared.value.delivery.eventId === eventId && prepared.value.delivery.recipientId === recipientId && prepared.value.delivery.channel === channel &&
         sameFact({ ...delivery, attempt:1,status: 'requested' }, prepared.value.delivery) && sameFact(notification, prepared.value.notification), 'InvalidReference');
      Validate.delivery(delivery); return delivery;
    };
    const reauthorize = async (pending = false, sending = false) => {
      const route=await Validate.callPort(()=>this.ports.notifications.capability!(channel),channelShape,'RouteUnavailable');if(!route.ok)return route;
      if(!sameFact(route.value,capability))return {ok:false as const,error:{code:'RouteUnavailable' as const,detail:'RouteUnavailable'}};
      const current = await Validate.callPort(() => this.ports.auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!current.ok) return current;
      const loaded = await Validate.readRepository(repository); if (!loaded.ok) return loaded; let state = loaded.value;
      const sameActor = checked(() => { requireThat(current.value.userId === auth.value.userId && current.value.role === auth.value.role, 'Unauthorized');
        const delivery = deliveryAccess(state); requireThat(!pending || delivery.status === 'pending', 'InvalidTransition'); });
      if (!sameActor.ok) return sameActor;
      const allowed = access(state, current.value); if (!allowed.ok) return allowed;
      if(sending&&!applicable(state))return failure('RouteUnavailable');
      const notification=prepared.value.notification;
      if(notification.recipientRoles[recipientId]==='admin'){
        const directory=await Validate.callPort(async()=>success([...new Set((await Promise.all(administrativeNotificationPermissions(notification.type).map(permission=>this.ports.directory.admins(permission)))).flat())]),Validate.list(Validate.text('Unauthorized'),'Unauthorized'),'Unauthorized');
        if(!directory.ok)return directory;
        if(!directory.value.includes(recipientId))return failure('Unauthorized');
        // Directory may have changed while awaiting; re-read state immediately before send.
        if(sending){const latest=await Validate.readRepository(repository);if(!latest.ok)return latest;const checkedAccess=access(latest.value,current.value);if(!checkedAccess.ok)return checkedAccess;if(!applicable(latest.value))return failure('RouteUnavailable');state=latest.value;}
      }
      let email:{address:string;revision:number}|undefined;
      const admin=prepared.value.notification.recipientRoles[recipientId]==='admin';
      const remembered=await currentRecipientLocale(state,recipientId,prepared.value.notification.recipientRoles[recipientId]!,this.ports.recipientLocales);
      if(!remembered.ok)return remembered;
      const latest=await Validate.readRepository(repository);if(!latest.ok)return latest;state=latest.value;
      const latestAccess=access(state,current.value);if(!latestAccess.ok)return latestAccess;if(sending&&!applicable(state))return failure('RouteUnavailable');
      if(admin){
        if(capability?.kind==='email'){
          if(!importantAdministrativeEvents.some(type=>type===prepared.value.notification.type)||!this.ports.auth.notificationEmail)return failure('RouteUnavailable');
          const route=await this.ports.auth.notificationEmail(recipientId);if(!route.ok)return route;
          if(!route.value?.enabled||!route.value.verified)return failure('ContactUnverified');email={address:route.value.address,revision:route.value.revision};
          const latest=await Validate.readRepository(repository);if(!latest.ok)return latest;state=latest.value;
          const currentAccess=access(state,current.value);if(!currentAccess.ok)return currentAccess;if(sending&&!applicable(state))return failure('RouteUnavailable');
          const verified=await this.ports.auth.notificationEmail(recipientId);if(!verified.ok)return verified;
          if(!verified.value?.enabled||!verified.value.verified||verified.value.address!==email.address||verified.value.revision!==email.revision)return failure('ContactUnverified');
        }
      }
      return checked(() => {
        if(!admin)Accounts.accountById(state, recipientId);
        const notification = prepared.value.notification;
        const role = own(notification.recipientRoles, recipientId)!;
        const preference = Integrity.notificationPreference(state, recipientId, role,this.ports.notifications.supportedChannels);
        const policy = effectivePolicy(state.policies, this.clock.now(), state.events);
        const locale=remembered.value;requireThat(locale&&[...requiredLocales, ...policy.locales].includes(locale), 'InvalidLocale');
        return { locale, soundRequested: preference?.soundRequested === true,delivery:deliveryAccess(state),...(email?{email}:{}) };
      });
    };
    const bound=await Validate.callPort(()=>repository.transact(`notification-bind:${deliveryId}`,'helpy-notification',signature(capability),'return',Validate.domainCallback(state=>checked(()=>{
      deliveryAccess(state);operationalAudit(state,this.clock,`notification-bind:${deliveryId}`,'notification_bound',deliveryId,{...capability!},this.clock.now(),auth.value.userId);return capability!;
    })),Validate.domainCallback(access)),channelShape,'RepositoryOutcomeUnknown');if(!bound.ok)return bound;
    const saveResult=(status:'delivered'|'failed',attempt:number)=>Validate.callPort(()=>repository.transact(attempt===1?`delivery-result:${deliveryId}`:`delivery-result:${deliveryId}:${attempt}`,'helpy-notification',status,'return',Validate.domainCallback(state=>checked(()=>{
      const delivery=deliveryAccess(state);requireThat(delivery.status==='pending'&&delivery.attempt===attempt,'InvalidTransition');delivery.status=status;
      operationalAudit(state,this.clock,`notification-result:${deliveryId}:${attempt}`,'notification_result',deliveryId,{eventId,channel,attempt,status},this.clock.now(),auth.value.userId);return status;
    }))),value=>requireThat(value==='delivered'||value==='failed','InvalidTransition'),'RepositoryOutcomeUnknown');
    const resume=async():Promise<Result<'delivered'|'failed'|'requested'>>=>{
      const current=await Validate.readRepository(repository);if(!current.ok)return current;const delivery=checked(()=>deliveryAccess(current.value));if(!delivery.ok)return delivery;
      if(delivery.value.status==='delivered'||delivery.value.status==='failed')return success(delivery.value.status);
      if(delivery.value.status!=='pending'||!capability!.reconciliation||!this.ports.notifications.reconcile)return success('requested');
      const polls=current.value.events.filter(record=>record.type==='operation:notification_reconcile'&&record.subjectId===deliveryId&&record.facts.attempt===delivery.value.attempt);
      if(polls.length>=capability!.maxAttempts||polls.length&&this.clock.now()<polls.at(-1)!.at+capability!.retrySeconds)return success('requested');
      const fresh=await reauthorize(true);if(!fresh.ok)return fresh;
      const pollId=`notification-reconcile:${deliveryId}:${fresh.value.delivery.attempt}:${polls.length+1}`;
      const poll=await Validate.callPort(()=>repository.transact(pollId,'helpy-notification',signature({providerId:capability!.providerId,attempt:fresh.value.delivery.attempt}),'reject',Validate.domainCallback(state=>checked(()=>{
        const active=deliveryAccess(state);requireThat(active.status==='pending'&&active.attempt===fresh.value.delivery.attempt,'Conflict');
        const currentPolls=state.events.filter(record=>record.type==='operation:notification_reconcile'&&record.subjectId===deliveryId&&record.facts.attempt===active.attempt);
        requireThat(currentPolls.length===polls.length&&currentPolls.length<capability!.maxAttempts&&(!currentPolls.length||this.clock.now()>=currentPolls.at(-1)!.at+capability!.retrySeconds),'Conflict');
        operationalAudit(state,this.clock,pollId,'notification_reconcile',deliveryId,{eventId,channel,attempt:active.attempt,poll:polls.length+1},this.clock.now(),auth.value.userId);return true;
      })),Validate.domainCallback(access)),Validate.boolean(),'RepositoryOutcomeUnknown');if(!poll.ok)return poll;
      const beforePoll=await reauthorize(true);if(!beforePoll.ok)return beforePoll;
      const observed=await Validate.callPort(()=>this.ports.notifications.reconcile!(fresh.value.delivery),value=>requireThat(['delivered','failed','unknown','absent'].includes(value as string),'InvalidTransition'),'RepositoryOutcomeUnknown');if(!observed.ok)return observed;
      return observed.value==='delivered'||observed.value==='failed'?saveResult(observed.value,fresh.value.delivery.attempt):success('requested');
    };
    const progress=await Validate.readRepository(repository);if(!progress.ok)return progress;const delivery=checked(()=>deliveryAccess(progress.value));if(!delivery.ok)return delivery;
    if(delivery.value.status==='pending'||delivery.value.status==='delivered')return resume();
    if(delivery.value.status==='failed'){
      if(!capability.safeRetry||delivery.value.attempt>=capability.maxAttempts)return success('failed');
      const failure=progress.value.events.findLast(record=>record.type==='operation:notification_result'&&record.subjectId===deliveryId&&record.facts.attempt===delivery.value.attempt&&record.facts.status==='failed');
      if(!failure)return {ok:false,error:{code:'RouteUnavailable',detail:'RouteUnavailable'}};
      if(this.clock.now()<failure.at+capability.retrySeconds)return success('requested');
      const nextAttempt=delivery.value.attempt+1,retry=await Validate.callPort(()=>repository.transact(`notification-retry:${deliveryId}:${nextAttempt}`,'helpy-notification',signature({providerId:capability!.providerId,nextAttempt}),'return',Validate.domainCallback(state=>checked(()=>{
        const current=deliveryAccess(state);requireThat(applicable(state),'RouteUnavailable');requireThat(current.status==='failed'&&current.attempt===nextAttempt-1,'Conflict');put(state.deliveries,deliveryId,{...current,status:'requested',attempt:nextAttempt});
        operationalAudit(state,this.clock,`notification-retry:${deliveryId}:${nextAttempt}`,'notification_retry',deliveryId,{eventId,channel,attempt:nextAttempt},this.clock.now(),auth.value.userId);return true;
      })),Validate.domainCallback(access)),Validate.boolean(),'RepositoryOutcomeUnknown');if(!retry.ok)return retry;
    }
    const beforeClaim = await reauthorize(false,true); if (!beforeClaim.ok) return beforeClaim;
    // A persisted claim is never automatically re-sent after a crash/unknown delivery.
    const claimed = await Validate.callPort(() => this.ports.repository.claimDelivery(deliveryId), Validate.boolean(), 'InvalidTransition');
    if (!claimed.ok) return claimed;
    if (!claimed.value) {
      return resume();
    }
    const beforeDelivery = await reauthorize(true,true); if (!beforeDelivery.ok) return beforeDelivery;
    const pendingDelivery=beforeDelivery.value.delivery;
    const notification = prepared.value.notification;
    const resource = notificationResource(notification,true);
    const safe = snapshotFact({ id: notification.id, type: notification.type as typeof notificationTypes[number], at: notification.at,
      recipientId, recipientRole: prepared.value.delivery.recipientRole, locale: beforeDelivery.value.locale, sender: 'helpy' as const,
      soundRequested: beforeDelivery.value.soundRequested, resource,...(beforeDelivery.value.email?{email:beforeDelivery.value.email}:{}) });
    const result = await Validate.callPort(() => this.ports.notifications.deliver(pendingDelivery, safe),
      value => requireThat(value === 'delivered' || value === 'failed', 'InvalidTransition'), 'InvalidTransition');
    if (!result.ok) return result;
    return saveResult(result.value,pendingDelivery.attempt);
  }
}
