import { checked, notificationTypes, own, requireThat, visibleNotification } from '../domain/core.js';
import type { DomainEvent, Principal, Role } from '../domain/core.js';
import { discardedChat, messageById, participant } from '../domain/messaging.js';
import { administrativeNotificationPermissions } from './notification-resource.js';
import { threadById } from './invariants.js';
import type { CoreState } from './ports.js';

export const readBatchLimit = 50;
export type ReadCommand = { type: 'mark_chat_read'; chatId: string; messageIds: readonly string[] } |
  { type: 'mark_inbox_read'; eventIds: readonly string[]; inboxIds: readonly string[] };
export interface ReadQuery { readonly eventIds: readonly string[]; readonly inboxIds: readonly string[]; readonly chatId?: string }

export function validateReadIds(ids: readonly string[], allowEmpty = false): void {
  requireThat((allowEmpty || ids.length > 0) && ids.length <= readBatchLimit &&
    new Set(ids).size === ids.length && ids.every(id => typeof id === 'string' && id.trim().length > 0 && id.length <= 2048), 'InvalidConfiguration');
}

/** An acknowledgement is scoped to the original recipient and role, not the device or delivery channel. */
function addressed(event: DomainEvent, userId: string, role: Role): boolean {
  return event.recipients.includes(userId) && own(event.recipientRoles, userId) === role &&
    !(event.actorId === userId && event.actorRole === role);
}
/** Stable recipient/role admission for a read scope built before reauthentication.
 * Administrator permissions can change while the repository is being read.
 * Only the canonical projection may apply the current permission filter. */
export function potentialReadEvent(event: DomainEvent, actor: Principal): boolean {
  return notificationTypes.some(type => type === event.type) && visibleNotification(event.type, actor.role) &&
    addressed(event, actor.userId, actor.role);
}
function visible(event: DomainEvent, actor: Principal): boolean {
  return potentialReadEvent(event, actor) &&
    (actor.role !== 'admin' || administrativeNotificationPermissions(event.type).some(permission => actor.permissions.includes(permission)));
}
function index(state: CoreState, actor: Principal, selected?: (event:DomainEvent)=>boolean) {
  const events = new Map<string, DomainEvent>();
  const messages = new Map<string, DomainEvent>();
  const inbox = new Map<string, DomainEvent>();
  const readable = new Map<string, boolean>();
  for (const event of state.events) {
    if (selected && !selected(event) || !visible(event, actor)) continue;
    if (event.type === 'chat_message') {
      const chatId = event.facts.chatId;
      if (typeof chatId !== 'string') continue;
      let permitted = readable.get(chatId);
      if (permitted === undefined) {
        const thread = own(state.threads, chatId);
        permitted = !!thread && !discardedChat(thread, state.events) && checked(() => participant(thread, actor)).ok;
        if (permitted) threadById(state, chatId);
        readable.set(chatId, permitted);
      }
      if (!permitted) continue;
      const message = own(state.messages, event.subjectId);
      if (!message || message.chatId !== chatId || message.original === null || message.authorId !== event.actorId || message.at !== event.at ||
          (actor.role === 'admin' && message.sender === 'helpy')) continue;
      requireThat(!messages.has(message.id), 'InvalidReference');
      messages.set(message.id, event);
    } else if (event.type === 'inbox_message') {
      const message = own(state.inbox, event.subjectId);
      if (!message || message.recipientId !== actor.userId || message.at !== event.at) continue;
      requireThat(!inbox.has(message.id), 'InvalidReference');
      inbox.set(message.id, event);
    }
    requireThat(!events.has(event.id), 'InvalidReference');
    events.set(event.id, event);
  }
  return { events, messages, inbox };
}

/** The Inbox uses exactly the same recipient/role admission as read_state. */
export function unreadInboxIds(state: CoreState, actor: Principal): { eventIds: Set<string>; inboxIds: Set<string> } {
  const current = index(state, actor), read = readEventIds(state, actor);
  return {
    eventIds: new Set([...current.events].filter(([id]) => !read.has(id)).map(([id]) => id)),
    inboxIds: new Set([...current.inbox].filter(([, event]) => !read.has(event.id)).map(([id]) => id)),
  };
}

/** Append-only acknowledgement proofs survive both repository restart and logical transfer. */
export function readEventIds(state: CoreState, actor: Principal): Set<string> {
  validateReadReceipts(state);
  const result = new Set<string>();
  for (const record of state.events) {
    if (record.actorId !== actor.userId || record.actorRole !== actor.role || record.proof?.kind !== 'read_receipt') continue;
    for (const id of record.proof.eventIds) result.add(id);
  }
  return result;
}

/** Validate immutable proof links, not current permissions (which can subsequently change). */
export function validateReadReceipts(state: CoreState): void {
  const prior = new Map<string, DomainEvent>();
  const acknowledged = new Map<string, Set<string>>();
  for (const record of state.events) {
    if (record.proof?.kind === 'read_receipt') {
      const { chatId, eventIds } = record.proof;
      const role = record.actorRole;
      requireThat(role && ['client', 'master', 'admin'].includes(role) && record.recipients.length === 0 &&
        record.type === (chatId === null ? 'operation:mark_inbox_read' : 'operation:mark_chat_read'), 'InvalidReference');
      validateReadIds(eventIds);
      const key = JSON.stringify([record.actorId, role]);
      const seen = acknowledged.get(key) ?? new Set<string>();
      for (const id of eventIds) {
        const source = prior.get(id);
        requireThat(source && !seen.has(id) && addressed(source, record.actorId, role) &&
          notificationTypes.some(type => type === source.type) && visibleNotification(source.type, role) &&
          (chatId === null ? source.type !== 'chat_message' : source.type === 'chat_message' && source.facts.chatId === chatId), 'InvalidReference');
        seen.add(id);
      }
      acknowledged.set(key, seen);
    } else requireThat(record.type !== 'operation:mark_chat_read' && record.type !== 'operation:mark_inbox_read', 'InvalidReference');
    prior.set(record.id, record);
  }
}

/** Checks every target before the transaction may acknowledge any of them. */
export function admittedReadEvents(state: CoreState, actor: Principal, command: ReadCommand): string[] {
  if (command.type === 'mark_chat_read') {
    validateReadIds(command.messageIds);
    const displayed=new Set(command.messageIds);
    const current=index(state,actor,event=>event.type==='chat_message'&&displayed.has(event.subjectId));
    const thread = threadById(state, command.chatId);
    participant(thread, actor);
    const selected = command.messageIds.map(id => {
      const message = messageById(state, thread, id, state.events);
      const event = current.messages.get(message.id);
      requireThat(event && event.facts.chatId === thread.id, 'Unauthorized');
      return event.id;
    });
    validateReadIds(selected);
    return selected;
  }
  validateReadIds(command.eventIds, true);
  validateReadIds(command.inboxIds, true);
  requireThat(command.eventIds.length + command.inboxIds.length > 0 && command.eventIds.length + command.inboxIds.length <= readBatchLimit, 'InvalidConfiguration');
  const inbox=new Set(command.inboxIds),events=new Set(command.eventIds);
  const current=index(state,actor,event=>event.type==='inbox_message'?inbox.has(event.subjectId):event.type!=='chat_message'&&events.has(event.id));
  const selected = [...command.eventIds.map(id => {
    const event = current.events.get(id);
    requireThat(event && event.type !== 'chat_message' && event.type !== 'inbox_message', 'Unauthorized');
    return event.id;
  }), ...command.inboxIds.map(id => {
    const event = current.inbox.get(id);
    requireThat(event, 'Unauthorized');
    return event.id;
  })];
  validateReadIds(selected);
  return selected;
}

export function notificationReadState(state: CoreState, actor: Principal, input: ReadQuery) {
  validateReadIds(input.eventIds, true);
  validateReadIds(input.inboxIds, true);
  const current = index(state, actor), read = readEventIds(state, actor);
  const dialogs = new Map<string, { chatId: string; unreadCount: number; firstUnreadMessageId: string }>();
  const chatMessages: { id: string; read: boolean }[] = [];
  if (input.chatId !== undefined) participant(threadById(state, input.chatId), actor);
  // Canonical thread order, not timestamp or lexical ID ordering.
  for (const thread of Object.values(state.threads)) {
    for (const id of thread.messageIds) {
      const event = current.messages.get(id);
      if (!event) continue;
      const seen = read.has(event.id);
      if (thread.id === input.chatId) chatMessages.push({ id, read: seen });
      if (seen) continue;
      const group = dialogs.get(thread.id);
      if (group) group.unreadCount++;
      else dialogs.set(thread.id, { chatId: thread.id, unreadCount: 1, firstUnreadMessageId: id });
    }
  }
  const status = (ids: readonly string[], source: ReadonlyMap<string, DomainEvent>) => ids.flatMap(id => {
    const event = source.get(id);
    return event ? [{ id, read: read.has(event.id) }] : [];
  });
  return {
    unreadCount: [...current.events.values()].filter(event => !read.has(event.id)).length,
    dialogs: [...dialogs.values()], chatMessages,
    events: status(input.eventIds, current.events), inboxMessages: status(input.inboxIds, current.inbox),
  };
}
