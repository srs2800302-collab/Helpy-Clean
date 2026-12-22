import { exactFields, isApiCommand, isModel, type ApiCommand, type CommandEnvelope, type Models } from '@helpy/contracts';

export type CommandArea = 'catalog' | 'settings' | 'repayment_settings' | 'support' | 'finance' | 'notifications' | 'resolution' | 'administration';
export const personalPreferencePrefix='notification-settings:';
export function commandArea(command: ApiCommand): CommandArea | null {
  if (['save_catalog','approve_text','approve_content_set','publish_catalog','translation_correction'].includes(command.type)) return 'catalog';
  if(command.type==='configure_repayment_method')return 'repayment_settings';
  if (command.type === 'publish_policy') return 'settings';
  if (['message','support','close_support'].includes(command.type)) return 'support';
  if (['agree_repayment','receive_repayment','close_repayment','threshold'].includes(command.type)) return 'finance';
  if(command.type==='preferences')return 'notifications';
  if(command.type==='inspect_resolution')return 'resolution';
  return null;
}
export function commandResource(command: ApiCommand): string {
  if(command.type==='configure_repayment_method')return JSON.stringify(['repayment-method',command.configuration.method]);
  if (command.type === 'message' || command.type === 'close_support') return JSON.stringify(['chat',command.chatId]);
  if (command.type === 'support') return JSON.stringify(['support',command.userId,command.userRole,command.basis,command.basisId]);
  if(command.type==='agree_repayment'||command.type==='receive_repayment'||command.type==='close_repayment')return JSON.stringify(['repayment',command.requestId]);
  if(command.type==='threshold')return JSON.stringify(['threshold',command.masterId]);
  if(command.type==='preferences')return JSON.stringify(['preferences',command.preference.userId,command.preference.role]);
  if(command.type==='inspect_resolution')return JSON.stringify(['resolution',command.caseId]);
  return commandArea(command) ?? '';
}
export function commandText(value: unknown): string {
  if (!exactFields(value,['operationId','command']) || typeof value.operationId !== 'string' || !value.operationId.trim() || !isApiCommand(value.command) || !commandArea(value.command)) throw new Error('Invalid stored command');
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([key,child]) => [key,canonical(child)])) : value;
  return JSON.stringify(canonical(value));
}
export interface CommandJournal {
  /** Preserve invocation order, including clear after an in-flight save. */
  save(scope: string, envelope: CommandEnvelope): Promise<void>;
  load(scope: string, visible: readonly CommandArea[], retain: readonly CommandArea[]): Promise<readonly CommandEnvelope[]>;
  remove(scope: string, operationId: string): Promise<void>;
  clear(scope: string): Promise<void>;
  revoke?(scope:string):Promise<void>;
  saveAdministrative?(scope:string,envelope:Models['AdministrativeEnvelope']):Promise<void>;
  loadAdministrative?(scope:string):Promise<readonly Models['AdministrativeEnvelope'][]>;
  removeAdministrative?(scope:string,operationId:string):Promise<void>;
  savePhoto(scope: string, value: PhotoIntent): Promise<void>;
  confirmPhoto(scope: string, id: string, photo: Models['StoredPhotoView']): Promise<void>;
  removePhoto(scope: string, id: string): Promise<void>;
  saveDraft(scope: string, chatId: string, text: string): Promise<void>;
  loadMedia(scope: string): Promise<{ photos: readonly PhotoIntent[]; drafts: readonly ChatDraft[] }>;
}
export interface PhotoIntent { readonly id: string; readonly operationId: string; readonly chatId: string; readonly mime: string; readonly source: string | null; readonly photo: Models['StoredPhotoView'] | null }
export interface ChatDraft { readonly chatId: string; readonly text: string }
export interface AdminMediaState { readonly photos: readonly { readonly id: string; readonly operationId: string; readonly chatId: string; readonly registered: boolean }[]; readonly drafts: readonly ChatDraft[] }
export type StoredIntent = { readonly kind: 'command'; readonly value: CommandEnvelope } | { readonly kind: 'photo'; readonly value: PhotoIntent } | { readonly kind: 'draft'; readonly value: ChatDraft } | { readonly kind: 'administrative';readonly value:Models['AdministrativeEnvelope'] };
export function photoText(value: unknown): string {
  if (!exactFields(value,['id','operationId','chatId','mime','source','photo']) || !['id','operationId','chatId'].every(key=>typeof value[key]==='string'&&(value[key] as string).trim()) ||
      !['image/png','image/jpeg','image/webp'].includes(String(value.mime)) || !(typeof value.source==='string'&&value.source.length>0&&value.photo===null || value.source===null&&isModel(value.photo,'StoredPhotoView'))) throw new Error('Invalid stored upload');
  if (value.photo && (!isModel(value.photo,'StoredPhotoView') || !value.photo.present || value.photo.id!==value.id || value.photo.businessRef.kind!=='chat' || value.photo.businessRef.id!==value.chatId)) throw new Error('Invalid stored upload');
  return JSON.stringify({id:value.id,operationId:value.operationId,chatId:value.chatId,mime:value.mime,source:value.source,photo:value.photo});
}
export function draftText(value: unknown): string {
  if(!exactFields(value,['chatId','text'])||typeof value.chatId!=='string'||!value.chatId.trim()||typeof value.text!=='string')throw new Error('Invalid stored draft');
  return JSON.stringify({chatId:value.chatId,text:value.text});
}
export class CommandJournalConflict extends Error { constructor() { super('Pending command conflict'); } }

export function administrativeText(value:unknown):string {
  if(!isModel(value,'AdministrativeEnvelope')||!['assign','revoke','delegate','seats','email'].includes(value.action.action))throw new Error('Invalid stored administrative intent');
  const canonical=(value:unknown):unknown=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([key,child])=>[key,canonical(child)])):value;
  return JSON.stringify(canonical(value));
}
