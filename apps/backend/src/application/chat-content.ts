import { own, put, requireThat } from '../domain/core.js';
import type { CoreState } from './ports.js';
import type { ChatContentPurge, ChatMessage } from '../domain/messaging.js';
import { discardedChat } from '../domain/messaging.js';
import { sameFact, snapshotFact } from '../domain/provenance.js';

export function competitorMessages(state: CoreState, jobId: string): readonly ChatMessage[] {
  const job = own(state.jobs, jobId); requireThat(job?.chatId, 'InvalidTransition');
  const chats = new Set(Object.values(job.offers).filter(offer=>offer.chatId!==job.chatId).map(offer=>offer.chatId));
  return Object.values(state.threads).filter(thread => chats.has(thread.id) && thread.context.type === 'job' && thread.context.jobId === jobId).sort((a,b)=>a.id.localeCompare(b.id))
    .flatMap(thread => thread.messageIds.map(id => { const message = own(state.messages, id); requireThat(message, 'InvalidReference'); return message; })).filter(message => message.original !== null);
}
export function purgeCompetitorContent(state: CoreState, jobId: string, captured: readonly ChatMessage[], restrictions: ChatContentPurge['restrictions'], archiveReference: string | null, now: number): void {
  const job = own(state.jobs, jobId); requireThat(job?.chatId && job.selectedMasterId, 'InvalidTransition');
  const assigned = state.events.filter(event => event.type === 'master_assigned' && event.context.kind === 'job' && event.context.jobId === jobId);
  requireThat(assigned.length === 1 && sameFact(competitorMessages(state, jobId), captured), 'InvalidReference');
  requireThat(Number.isSafeInteger(now) && now >= assigned[0]!.at, 'InvalidReference');
  requireThat(!(restrictions.hold || restrictions.notBefore !== null && restrictions.notBefore > now) || archiveReference, 'RetentionBlocked');
  for (const offer of Object.values(job.offers).filter(offer=>offer.chatId!==job.chatId)) {
    const thread = own(state.threads,offer.chatId); requireThat(thread && thread.context.type==='job' && thread.context.jobId===jobId && thread.context.clientId===job.clientId && thread.context.masterId===offer.masterId,'InvalidReference');
    requireThat(thread.mode === 'closed' && discardedChat(thread, state.events), 'InvalidReference');
    if (own(state.chatPurges ?? {}, thread.id)) continue;
    const ids = new Set(thread.messageIds);
    for (const id of ids) { const message = own(state.messages, id); requireThat(message && message.photoIds.length === 0, 'InvalidReference'); state.messages[id] = { ...message, original: null }; }
    state.events = state.events.map(event => event.proof?.kind === 'message' && ids.has(event.proof.message.id)
      ? { ...event, proof: snapshotFact({ ...event.proof, message: { ...event.proof.message, original: null } }) } : event);
    for (const [id, value] of Object.entries(state.savedTranslations ?? {})) if (value.kind === 'message' && ids.has(value.resourceId)) delete state.savedTranslations![id];
    if (state.savedTranslations && !Object.keys(state.savedTranslations).length) delete state.savedTranslations;
    put(state.chatPurges ??= {},thread.id,{ chatId: thread.id, jobId, selectedChatId: job.chatId, assignmentEventId: assigned[0]!.id,
      at: now, messageIds: [...thread.messageIds], archiveReference, restrictions: { ...restrictions } });
  }
}
export function requirePurgedContent(state: CoreState, jobId: string): void {
  for (const thread of Object.values(state.threads).filter(thread => thread.context.type === 'job' && thread.context.jobId === jobId)) {
    const purge = own(state.chatPurges ?? {}, thread.id), messages = thread.messageIds.map(id => own(state.messages, id));
    if (!purge) { requireThat(messages.every(message => message?.original !== null), 'InvalidReference'); continue; }
    const job = own(state.jobs, jobId), event = state.events.find(event => event.id === purge.assignmentEventId);
    requireThat(job && purge.chatId === thread.id && purge.jobId === jobId && purge.selectedChatId === job.chatId && thread.id !== job.chatId &&
      thread.mode === 'closed' && discardedChat(thread, state.events) && event?.type === 'master_assigned' && event.context.kind === 'job' &&
      event.context.jobId === jobId && Number.isSafeInteger(purge.at) && event.at <= purge.at && sameFact(purge.messageIds, thread.messageIds) &&
      typeof purge.restrictions.hold === 'boolean' && (purge.restrictions.notBefore === null || Number.isSafeInteger(purge.restrictions.notBefore)) &&
      (!(purge.restrictions.hold || purge.restrictions.notBefore !== null && purge.restrictions.notBefore > purge.at) || typeof purge.archiveReference === 'string' && purge.archiveReference.trim()) &&
      messages.every(message => message?.original === null && message.photoIds.length === 0) &&
      !Object.values(state.savedTranslations ?? {}).some(value => value.kind === 'message' && thread.messageIds.includes(value.resourceId)), 'InvalidReference');
  }
}
