import type { CoreState } from './ports.js';
import type { Result, Role } from '../domain/core.js';
export type PhotoResult<T> = Result<T>|{readonly ok:false;readonly error:{readonly code:'InfrastructureUnavailable';readonly detail:string}};
export interface PhotoReference {readonly kind:'profile'|'job'|'chat'|'support_draft';readonly id:string}
export interface StoredPhoto {readonly id:string;readonly ownerId:string;readonly format:'image/webp';readonly businessRef:PhotoReference;readonly present:boolean}
export interface MediaDeletionScope {
  readonly id:string;readonly photoId:string;readonly signatureDigest:string;readonly operationId:string;
  readonly factId:string|null;readonly policyVersion:string;readonly basis:'completed_evidence'|'abandoned_upload';
}
export interface PhotoLifecycle {
  readonly photo:StoredPhoto;readonly operationId:string;readonly signatureDigest:string;readonly at:number;
  readonly state:'uploading'|'registered'|'frozen'|'erased';readonly scope:MediaDeletionScope|null;
}
export function validPhotoLifecycle(value:unknown):value is PhotoLifecycle{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;const item=value as PhotoLifecycle,photo=item.photo;
  if(Object.keys(item).length!==6||!photo||Object.keys(photo).length!==5||typeof photo.id!=='string'||!photo.id.trim()||typeof photo.ownerId!=='string'||!photo.ownerId.trim()||photo.format!=='image/webp'||typeof photo.present!=='boolean'||!photo.businessRef||Object.keys(photo.businessRef).length!==2||!['profile','job','chat','support_draft'].includes(photo.businessRef.kind)||typeof photo.businessRef.id!=='string'||!photo.businessRef.id.trim()||typeof item.operationId!=='string'||!item.operationId.trim()||!/^[a-f0-9]{64}$/.test(item.signatureDigest)||!Number.isSafeInteger(item.at)||item.at<0||!['uploading','registered','frozen','erased'].includes(item.state))return false;
  const scope=item.scope;
  return (scope===null||!!scope&&Object.keys(scope).length===7&&scope.photoId===photo.id&&scope.signatureDigest===item.signatureDigest&&scope.operationId===item.operationId&&/^[a-f0-9]{64}$/.test(scope.id)&&['completed_evidence','abandoned_upload'].includes(scope.basis)&&typeof scope.policyVersion==='string'&&!!scope.policyVersion.trim()&&(scope.factId===null||typeof scope.factId==='string'&&!!scope.factId.trim()))&&((item.state==='frozen'||item.state==='erased')===(scope!==null));
}
export interface PhotoLifecyclePort {
  prepareUpload(operationId:string,actor:string,signature:string,photo:StoredPhoto,access:(state:CoreState)=>Result<void>,actorRole?:Role):Promise<Result<void>>;
  lifecycle(id:string):Promise<PhotoLifecycle|null>;
  freeze(record:PhotoLifecycle,scope:MediaDeletionScope,access:(state:CoreState)=>Result<void>):Promise<Result<void>>;
  confirmErased(record:PhotoLifecycle,scope:MediaDeletionScope):Promise<Result<void>>;
}
export interface PhotoMetadataStorePort extends Partial<PhotoLifecyclePort> {
  maxBytes():Promise<number>;
  find(id:string):Promise<StoredPhoto|null>;
  replay(operationId:string,actor:string,signature:string,access:(state:CoreState)=>Result<void>):Promise<Result<StoredPhoto>|null>;
  register(operationId:string,actor:string,signature:string,photo:StoredPhoto,access:(state:CoreState)=>Result<void>,actorRole?:Role):Promise<Result<StoredPhoto>>;
}
export interface PhotoObjectStorePort {
  create(id:string,bytes:Uint8Array,signature:string):Promise<PhotoResult<void>>;
  head(id:string):Promise<boolean>;
  read(id:string):Promise<Uint8Array|null>;
  erase?(id:string,signatureDigest:string,scopeId:string):Promise<PhotoResult<void>>;
  identity?(id:string):Promise<{readonly signatureDigest:string;readonly erasedScope:string|null}|null>;
  restore?(id:string,bytes:Uint8Array|null,signatureDigest:string,erasedScope:string|null):Promise<PhotoResult<void>>;
}
export interface ImageProcessorPort {process(source:Uint8Array,mime:string,limit:number):Promise<PhotoResult<Uint8Array>>}
