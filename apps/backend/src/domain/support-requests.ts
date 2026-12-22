import { authorize, identifier, own, owner, put, requireThat } from './core.js';
import type { Principal } from './core.js';
import type { PhotoMetadata } from './catalog.js';
import type { ChatState } from './messaging.js';

export interface SupportAttachmentSet {
  readonly id: string; readonly userId: string; readonly userRole: 'client' | 'master'; readonly createdAt: number;
  status: 'open' | 'submitted' | 'cancelled'; requestId: string | null;
}
export interface SupportRequest {
  readonly id: string; readonly userId: string; readonly userRole: 'client' | 'master'; readonly reason: string;
  readonly photoIds: readonly string[]; readonly attachmentSetId: string | null; readonly createdAt: number;
  readonly policyVersion: string; readonly photoLimit: number;
  readonly originalLanguage?: string | null;
  status: 'pending' | 'opened' | 'withdrawn'; chatId: string | null;
}
export interface SupportRequestState {
  supportRequests?: Record<string, SupportRequest>;
  supportAttachmentSets?: Record<string, SupportAttachmentSet>;
}
export function validateAttachmentSet(value: SupportAttachmentSet): void {
  requireThat(value && typeof value === 'object' && Object.keys(value).length === 6 &&
    typeof value.id === 'string' && value.id.trim() && typeof value.userId === 'string' && value.userId.trim() &&
    ['client', 'master'].includes(value.userRole) && Number.isSafeInteger(value.createdAt) && value.createdAt >= 0 &&
    ['open', 'submitted', 'cancelled'].includes(value.status) && (value.requestId === null || typeof value.requestId === 'string' && value.requestId.trim()) &&
    (value.status === 'submitted' ? value.requestId !== null : value.requestId === null), 'InvalidReference');
}
export function validateSupportRequest(value: SupportRequest): void {
  requireThat(value && typeof value === 'object' && Object.keys(value).length === (Object.hasOwn(value,'originalLanguage')?12:11) &&
    (value.originalLanguage===undefined||value.originalLanguage===null||typeof value.originalLanguage==='string'&&value.originalLanguage.trim()) &&
    typeof value.id === 'string' && value.id.trim() && typeof value.userId === 'string' && value.userId.trim() &&
    ['client', 'master'].includes(value.userRole) && typeof value.reason === 'string' && value.reason.trim() &&
    Array.isArray(value.photoIds) && value.photoIds.every(id => typeof id === 'string' && id.trim()) && new Set(value.photoIds).size === value.photoIds.length &&
    (value.attachmentSetId === null || typeof value.attachmentSetId === 'string' && value.attachmentSetId.trim()) &&
    (!value.photoIds.length || value.attachmentSetId !== null) && Number.isSafeInteger(value.createdAt) && value.createdAt >= 0 &&
    typeof value.policyVersion === 'string' && value.policyVersion.trim() && Number.isSafeInteger(value.photoLimit) && value.photoLimit > 0 && value.photoIds.length <= value.photoLimit &&
    ['pending', 'opened', 'withdrawn'].includes(value.status) && (value.chatId === null || typeof value.chatId === 'string' && value.chatId.trim()) &&
    (value.status === 'opened' ? value.chatId !== null : value.chatId === null), 'InvalidReference');
}
export function prepareAttachments(state: SupportRequestState, actor: Principal, id: string, now: number): SupportAttachmentSet {
  requireThat(actor.role === 'client' || actor.role === 'master', 'Unauthorized'); identifier(id);
  requireThat(!own(state.supportAttachmentSets ?? {}, id), 'Conflict');
  const set: SupportAttachmentSet = { id, userId: actor.userId, userRole: actor.role, createdAt: now, status: 'open', requestId: null };
  put(state.supportAttachmentSets ??= {}, id, set); return set;
}
export function cancelAttachments(set: SupportAttachmentSet, actor: Principal): void {
  owner(actor, set.userId, set.userRole); requireThat(set.status !== 'submitted', 'InvalidTransition'); set.status = 'cancelled';
}
export function validateRequestPhotoCount(photoIds: readonly string[], limit: number): void {
  requireThat(Number.isSafeInteger(limit) && limit > 0, 'InvalidConfiguration');
  requireThat(Array.isArray(photoIds) && photoIds.every(id => typeof id === 'string' && id.trim()) && new Set(photoIds).size === photoIds.length && photoIds.length <= limit, 'InvalidPhoto');
}
export function validateRequestReason(reason:string):void{
  requireThat(typeof reason==='string'&&reason.trim(),'InvalidScope');
  let characters=0;
  for(const _ of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(reason))requireThat(++characters<=1000,'InvalidScope');
}
export function requestSupport(state: SupportRequestState & Pick<ChatState, 'threads'>, actor: Principal, id: string, reason: string, photoIds: readonly string[], attachmentSetId: string | null,
  photos: readonly PhotoMetadata[], policyVersion: string, limit: number, now: number, originalLanguage: string | null = null): SupportRequest {
  requireThat(actor.role === 'client' || actor.role === 'master', 'Unauthorized'); identifier(id);
  requireThat(!own(state.supportRequests ?? {}, id) && typeof reason === 'string' && reason.trim(), 'InvalidScope');
  validateRequestReason(reason);
  validateRequestPhotoCount(photoIds, limit); requireThat(photos.length === photoIds.length, 'InvalidPhoto');
  let set: SupportAttachmentSet | undefined;
  if (attachmentSetId !== null) {
    set = own(state.supportAttachmentSets ?? {}, attachmentSetId); requireThat(set, 'NotFound'); validateAttachmentSet(set);
    owner(actor, set.userId, set.userRole); requireThat(set.status === 'open', 'InvalidTransition');
  }
  requireThat(!photoIds.length || set, 'InvalidPhoto');
  requireThat(new Set(photos.map(photo => photo.id)).size === photos.length && photos.every(photo => photoIds.includes(photo.id) && photo.ownerId === actor.userId && photo.present && photo.format === 'image/webp' &&
    photo.businessRef?.kind === 'support_draft' && photo.businessRef.id === attachmentSetId), 'InvalidPhoto');
  requireThat(!Object.values(state.supportRequests ?? {}).some(request => request.userId === actor.userId && request.userRole === actor.role && request.status === 'pending') &&
    !Object.values(state.threads).some(thread => thread.mode === 'support' && thread.context.type === 'support' && thread.context.userId === actor.userId && thread.context.userRole === actor.role), 'Conflict');
  const request: SupportRequest = { id, userId: actor.userId, userRole: actor.role, reason, photoIds: [...photoIds], attachmentSetId, createdAt: now,
    policyVersion, photoLimit: limit, originalLanguage, status: 'pending', chatId: null };
  if (set) { set.status = 'submitted'; set.requestId = id; }
  put(state.supportRequests ??= {}, id, request); return request;
}
export function withdrawSupport(request: SupportRequest, actor: Principal): void {
  owner(actor, request.userId, request.userRole); requireThat(request.status !== 'opened', 'InvalidTransition'); request.status = 'withdrawn';
}
export function openRequestedSupport(request: SupportRequest, actor: Principal, userId: string, userRole: 'client' | 'master', chatId: string): void {
  authorize(actor, 'support'); requireThat(request.status === 'pending' && request.userId === userId && request.userRole === userRole && !request.chatId, 'InvalidReference');
  request.status = 'opened'; request.chatId = chatId;
}
