import { authorize, own, owner, requireDifferentJobParties, requireThat } from '../domain/core.js';
import type { Principal } from '../domain/core.js';
import { accountById, requireActive } from '../domain/accounts.js';
import { participant, discardedChat } from '../domain/messaging.js';
import { jobById, threadById, supportRequestById, supportAttachmentSetById } from './invariants.js';
import type { Command } from './domain-core.js';
import type { CoreState, PreferenceAccessState } from './ports.js';
import { feed } from '../domain/marketplace.js';
import { admittedReadEvents } from './notification-read.js';
import {requireRepaymentSettings} from './repayment-instructions.js';

export function jobForParticipant(state: CoreState, actor: Principal, id: string, now: number) {
  const job = jobById(state, id);
  if (actor.role === 'admin') authorize(actor, 'resolution');
  else {
    const user = accountById(state, actor.userId); requireActive(user, actor, actor.role);
    const offer=actor.role==='master'?own(job.offers,actor.userId):null;
    const retained=offer&&!job.excludedMasters.includes(actor.userId)&&!discardedChat(threadById(state,offer.chatId),state.events);
    requireThat(actor.role === 'client' && actor.userId === job.clientId || actor.role === 'master' &&
      (retained || job.state === 'published' && feed(state, actor.userId, user.specialization, now).some(item => item.id === id)), 'Unauthorized');
  }
  return job;
}

const permissions: Partial<Record<Command['type'], string>> = {
  publish_policy: 'policy', threshold: 'policy',
  save_catalog: 'catalog', publish_catalog: 'catalog',
  approve_text: 'content_approval', approve_content_set: 'content_approval', translation_correction: 'content_approval',
  publication_deadline: 'scheduler', reservation_deadline: 'scheduler', reminders: 'scheduler',
  payment_outcome: 'provider', payout_outcome: 'provider', settlement_outcome: 'provider',
  start_payout: 'finance', start_settlement: 'finance', agree_repayment: 'finance', receive_repayment: 'finance', close_repayment: 'finance',
  inspect_resolution: 'resolution', decide_resolution: 'resolution',
  support: 'support', inbox: 'support', hide_review: 'reviews', evaluate_retention: 'retention',
};

export function requireSystemSettings(actor: Principal): void {
  authorize(actor, 'policy');
  requireThat(actor.permissions.includes('system_settings'), 'Unauthorized');
}
const financialCommands = ['start_payout','start_settlement','payment_outcome','payout_outcome','settlement_outcome'];
export function authorizeFinancialExecution(actor: Principal, permission: 'finance' | 'provider'): void {
  if(actor.role==='admin'&&actor.permissions.includes('payment_execution'))return;
  authorize(actor,permission);
}
export function authorizeRetentionEvaluation(actor:Principal):void{
  if(actor.role==='admin'&&actor.permissions.includes('retention_evaluation'))return;
  authorize(actor,'retention');
}

/** Access, not transition validation: legitimate terminal-operation replays
 * remain possible, but a persisted receipt never grants an old permission. */
function authorizeCommandActor(state: PreferenceAccessState, actor: Principal, onboarding: boolean): void {
  requireThat(['client', 'master', 'admin'].includes(actor.role), 'Unauthorized');
  if (actor.role !== 'admin') {
    if (onboarding) accountById(state, actor.userId);
    else { requireActive(own(state.users, actor.userId), actor, actor.role); accountById(state, actor.userId); }
  }
}
export function authorizePreferenceCommand(state: PreferenceAccessState, actor: Principal, command: Extract<Command, {type:'preferences'}>): void {
  authorizeCommandActor(state, actor, false);
  requireThat(command.preference.userId === actor.userId &&
    (command.preference.role === undefined || command.preference.role === actor.role), 'Unauthorized');
}
export function authorizeCommand(state: CoreState, actor: Principal, command: Command): void {
  if (command.type === 'preferences') return authorizePreferenceCommand(state, actor, command);
  authorizeCommandActor(state, actor, ['profile', 'activate', 'switch_role', 'locale', 'bind_contact'].includes(command.type));
   const permission = own(permissions, command.type);
   if(command.type==='evaluate_retention'){authorizeRetentionEvaluation(actor);return;}
   if(actor.role==='admin'&&actor.permissions.includes('payment_execution')&&financialCommands.includes(command.type))return;
  if (permission) { authorize(actor, permission); if (command.type === 'publish_policy') requireSystemSettings(actor); return; }
  switch (command.type) {
    case 'configure_repayment_method':requireRepaymentSettings(actor);return;
    case 'purge_chat_content': requireThat(actor.role === 'admin' && (actor.permissions.includes('retention') || actor.permissions.includes('communication_purge')), 'Unauthorized'); return;
    case 'profile': case 'activate': case 'switch_role': case 'locale': case 'bind_contact':
      requireThat(own(state.users, actor.userId), 'NotFound'); return;
    case 'new_job': requireThat(actor.role === 'client', 'Unauthorized'); return;
    case 'prepare_support_attachments': case 'request_support': requireThat(actor.role === 'client' || actor.role === 'master', 'Unauthorized'); return;
    case 'cancel_support_attachments': { const set = supportAttachmentSetById(state, command.setId); owner(actor, set.userId, set.userRole); return; }
    case 'withdraw_support_request': { const request = supportRequestById(state, command.requestId); owner(actor, request.userId, request.userRole); return; }
    case 'edit_draft': case 'publish_job': case 'link_jobs': case 'approve_price': case 'select_master':
    case 'cash': case 'initiate_payment': case 'decline_reservation': case 'accept_work': case 'review':
      owner(actor, jobById(state, command.jobId).clientId, 'client'); return;
    case 'initial_offer': {
      const job = jobById(state, command.jobId); requireThat(actor.role === 'master', 'Unauthorized');
      requireDifferentJobParties(job.clientId, actor.userId); return;
    }
    case 'revise_price': case 'final_application':
      jobById(state, command.jobId); owner(actor, command.masterId, 'master'); return;
    case 'terminate_negotiation': {
      const job = jobById(state, command.jobId);
      if (actor.role === 'admin') authorize(actor, 'negotiation');
      else requireThat(actor.role === 'client' && actor.userId === job.clientId ||
        actor.role === 'master' && actor.userId === command.masterId, 'Unauthorized');
      return;
    }
    case 'mark_chat_read': case 'mark_inbox_read': admittedReadEvents(state, actor, command); return;
    case 'message': participant(threadById(state, command.chatId), actor); return;
    case 'close_support': {
      const thread = threadById(state, command.chatId); requireThat(thread.context.type === 'support', 'InvalidTransition'); participant(thread, actor); return;
    }
    case 'submit_result': case 'complete': {
      const job = jobById(state, command.jobId); requireThat(job.selectedMasterId, 'InvalidTransition');
      owner(actor, job.selectedMasterId, 'master'); return;
    }
    case 'open_resolution': case 'cancel': case 'cancellation_response': case 'hide_history': {
      const job = jobById(state, command.jobId);
      if (command.type === 'open_resolution' && actor.role === 'admin') authorize(actor, 'resolution');
      else requireThat(actor.role === 'client' && actor.userId === job.clientId ||
        actor.role === 'master' && actor.userId === job.selectedMasterId, 'Unauthorized');
      return;
    }
    case 'request_repayment': requireThat(actor.role === 'master', 'Unauthorized'); return;
    case 'feedback': return;
    // Permission-governed variants return above; unknown runtime variants must
    // not reach a cached receipt or any content/provider port.
    default: requireThat(false, 'InvalidTransition', 'Unsupported operation');
  }
}
