import type { Models } from '@helpy/contracts';
import type { DomainEvent, Principal } from '../domain/core.js';
import { checked } from '../domain/core.js';
import { requireSystemSettings } from './authorization.js';
import { requireRepaymentSettings } from './repayment-instructions.js';

// Only committed changes of the order or its financial obligations belong
// here. Reminder/notification delivery and diagnostic events are separate.
export const orderLifecycleOperations: readonly string[] = [
  'operation:new_job','operation:edit_draft','operation:publish_job',
  'operation:publication_deadline','operation:reminders',
  'operation:initial_offer','operation:revise_price','operation:approve_price',
  'operation:final_application','operation:select_master','operation:terminate_negotiation',
  'operation:cash','operation:initiate_payment','operation:payment_outcome',
  'operation:reservation_deadline','operation:decline_reservation',
  'operation:accept_work','operation:submit_result','operation:complete',
  'operation:cancel','operation:cancellation_response','operation:open_resolution','operation:decide_resolution',
];
export const transferLifecycleOperations: readonly string[] = [
  'operation:start_payout','operation:payout_outcome','operation:start_settlement','operation:settlement_outcome',
];
export const repaymentLifecycleOperations: readonly string[] = [
  'operation:request_repayment','operation:agree_repayment','operation:receive_repayment','operation:close_repayment','operation:receipt_number',
];
export const personalLifecycleOperations: readonly string[] = [
  'operation:preferences','operation:link_jobs','operation:hide_history',
];
// Account facts are shared by both roles of a user; notification preferences
// and read receipts, in contrast, remain strictly role-specific.
export const accountLifecycleOperations: readonly string[] = [
  'operation:profile','operation:activate','operation:locale','operation:bind_contact',
];
export const publicConfigurationOperations: readonly string[] = [
  'operation:publish_catalog','operation:publish_policy','operation:translation_correction',
];
export const administrativeConfigurationOperations: readonly string[] = [
  ...publicConfigurationOperations,'operation:save_catalog','operation:approve_text','operation:approve_content_set','operation:configure_repayment_method',
];
export const financialOrderOperations: readonly string[] = [
  'operation:complete','operation:cancellation_response','operation:decide_resolution',
];

/** An invalidation, never an authorization to read the resource. Use only
 * immutable participant/beneficiary facts and current authenticated role. */
export function addressedLifecycleResource(source: DomainEvent, actor: Principal): Models['AddressedUpdate']['resource'] | undefined {
  const context = source.context;
  if (source.recipients.length !== 0) return undefined;
  if (source.type === 'operation:threshold') {
    const proof = source.proof;
    if (context.kind !== 'configuration' || source.actorRole !== 'admin' ||
        source.subjectId !== source.operationId || proof?.kind !== 'threshold' ||
        typeof proof.masterId !== 'string' || !proof.masterId.trim() ||
        (proof.amount !== null && (typeof proof.amount !== 'bigint' || proof.amount < 0n))) return undefined;
    // The individual threshold is a financial dependency, not an audible
    // notification. An administrator receives a collection invalidation only.
    if (actor.role === 'admin') return actor.permissions.includes('finance') ? null : undefined;
    return actor.role === 'master' && actor.userId === proof.masterId ? {kind:'account',id:actor.userId} : undefined;
  }
  if (accountLifecycleOperations.includes(source.type)) {
    return actor.role !== 'admin' && context.kind === 'account' && context.userId === actor.userId &&
      source.actorId === actor.userId && source.proof?.kind === 'account' && source.proof.user.id === actor.userId &&
      (source.actorRole === 'client' || source.actorRole === 'master') &&
      (source.type !== 'operation:bind_contact' || source.proof.claimPurpose === 'bind' && Boolean(source.proof.claimId)) ?
      {kind:'account',id:actor.userId} : undefined;
  }
  if (administrativeConfigurationOperations.includes(source.type)) {
    if (context.kind !== 'configuration' || source.actorRole !== 'admin') return undefined;
    const proof = source.proof;
    const catalogAccess = actor.role === 'admin' && (actor.permissions.includes('catalog') || actor.permissions.includes('content_approval'));
    // These are collection invalidations, not a way to disclose drafts,
    // instructions or contact/payment data. Re-read through admitted queries.
    switch (source.type) {
      case 'operation:publish_policy':
        return proof?.kind === 'policy' && (actor.role !== 'admin' || checked(()=>requireSystemSettings(actor)).ok) ? null : undefined;
      case 'operation:publish_catalog':
        return proof?.kind === 'catalog' && proof.status === 'published' && (actor.role !== 'admin' || catalogAccess) ? null : undefined;
      case 'operation:save_catalog': case 'operation:approve_text': case 'operation:approve_content_set':
        return proof?.kind === 'catalog' && proof.status === 'draft' && catalogAccess ? null : undefined;
      case 'operation:translation_correction':
        return proof?.kind === 'translation_correction' && proof.oldCatalogKey !== proof.newCatalogKey &&
          (actor.role !== 'admin' || catalogAccess) ? null : undefined;
      case 'operation:configure_repayment_method':
        return proof?.kind === 'repayment_method' && checked(()=>requireRepaymentSettings(actor)).ok ? null : undefined;
      default: return undefined;
    }
  }
  if (personalLifecycleOperations.includes(source.type)) {
    if (source.actorId !== actor.userId || source.actorRole !== actor.role) return undefined;
    if (source.type === 'operation:preferences') {
      const preference = source.proof?.kind === 'preferences' ? source.proof.preference : null;
      return preference?.userId === actor.userId && preference.role === actor.role && context.kind === 'configuration' ?
        {kind:'account',id:actor.userId} : undefined;
    }
    if (context.kind !== 'job' || source.facts.jobId !== context.jobId) return undefined;
    if (source.type === 'operation:link_jobs') {
      // Both orders belong to the same client. A collection invalidation
      // covers both without publishing a second identifier or inventing an event.
      return actor.role === 'client' && actor.userId === context.clientId && source.proof?.kind === 'link' &&
        source.proof.jobId === context.jobId && source.proof.linkedJobId !== context.jobId ? null : undefined;
    }
    // Historical visibility is private to the actor's current role.
    const permitted = actor.role === 'client' ? actor.userId === context.clientId : actor.role === 'master' && actor.userId === context.masterId;
    return permitted ? {kind:'job',id:context.jobId} : undefined;
  }

  if (repaymentLifecycleOperations.includes(source.type)) {
    if (source.type === 'operation:receipt_number') {
      // Historical preparation can number a previously received receipt in a
      // different transaction. The number itself is not part of this signal.
      return actor.role === 'master' && context.kind === 'repayment' && context.masterId === actor.userId &&
        source.actorRole === 'admin' && source.proof === null && source.facts.receiptId === source.subjectId &&
        typeof source.facts.publicNumber === 'string' && /^HP-\d{2}-\d{8}$/.test(source.facts.publicNumber) ?
        {kind:'repayment',id:context.requestId} : undefined;
    }
    if (context.kind !== 'repayment' || source.proof?.kind !== 'repayment' ||
        source.proof.request.id !== context.requestId || source.proof.request.masterId !== context.masterId) return undefined;
    if (source.type === 'operation:receive_repayment') {
      const {request, receipt} = source.proof;
      if (request.status !== 'received' || !receipt || request.receiptId !== receipt.id ||
          receipt.requestId !== context.requestId || receipt.masterId !== context.masterId ||
          receipt.actorId !== source.actorId || receipt.receivedAt !== source.at) return undefined;
    }
    const permitted = actor.role === 'admin' ? actor.permissions.includes('finance') || actor.permissions.includes('support') :
      actor.role === 'master' && actor.userId === context.masterId;
    return permitted ? {kind:'repayment',id:context.requestId} : undefined;
  }
  if (context.kind !== 'job') return undefined;
  if (transferLifecycleOperations.includes(source.type)) {
    const starting = source.type === 'operation:start_payout' || source.type === 'operation:start_settlement';
    const binding = starting ? source.proof?.kind === 'instruction' ? source.proof.operation.binding : null :
      source.proof?.kind === 'provider' ? source.proof.outcome.binding : null;
    if (!binding || binding.jobId !== context.jobId) return undefined;
    const payout = source.type === 'operation:start_payout' || source.type === 'operation:payout_outcome';
    const role = binding.kind === 'refund' ? 'client' : 'master';
    if (payout ? binding.kind !== 'payout' : binding.kind !== 'refund' && binding.kind !== 'compensation') return undefined;
    if (binding.beneficiaryId !== (role === 'client' ? context.clientId : context.masterId)) return undefined;
    const permitted = actor.role === 'admin' ? actor.permissions.includes('finance') :
      actor.role === role && actor.userId === binding.beneficiaryId;
    return permitted ? {kind:'job',id:context.jobId} : undefined;
  }
  if (!orderLifecycleOperations.includes(source.type)) return undefined;
  // A completion or resolution can change debt without a visible transfer
  // record. Invalidate the authorized financial collection without revealing
  // an order identifier to an employee who has no order-reading permission.
  if (actor.role === 'admin') return actor.permissions.includes('finance') && financialOrderOperations.includes(source.type) ? null : undefined;
  const permitted = actor.role === 'client' ? actor.userId === context.clientId : actor.role === 'master' && actor.userId === context.masterId;
  return permitted ? {kind:'job',id:context.jobId} : undefined;
}
