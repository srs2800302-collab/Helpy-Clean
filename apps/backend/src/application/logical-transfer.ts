import {authorize,checked,failure,requireThat,success} from '../domain/core.js';
import type {Clock,Principal,Result} from '../domain/core.js';
import {accountList} from '../domain/accounts.js';
import {discardedChat} from '../domain/messaging.js';
import {sameFact} from '../domain/provenance.js';
import type {AuthenticationPort,CoreState,LegalRetentionPolicyPort,RecipientLocaleEntry,RepaymentFormatPort} from './ports.js';
import type {StoredPhoto,PhotoLifecycle,PhotoObjectStorePort} from './photo-ports.js';
import type {FinancialDispatch} from './payment-execution.js';
import type {BackgroundProgress,BackgroundReport} from './background-runner.js';
import * as Integrity from './invariants.js';
import * as Validate from './validation.js';
import { validateReadReceipts } from './notification-read.js';
import {validateRepaymentImages,validateRepaymentMetadata} from './repayment-instructions.js';

export interface LogicalReceipt {readonly operationId:string;readonly actorId:string;readonly signatureDigest:string;readonly result:Result<unknown>}
export interface LogicalPhoto {readonly photo:StoredPhoto;readonly registered:boolean;readonly signatureDigest:string;readonly erasedScope:string|null;readonly bytesHex:string|null}
export interface LogicalTransport {
  readonly financialDispatch:readonly FinancialDispatch[];readonly photoLifecycles:readonly PhotoLifecycle[];readonly maxStoredPhotoBytes:number;
  readonly recipientLocales?:readonly RecipientLocaleEntry[];
  readonly background:(BackgroundProgress&{at:number;outcomes:BackgroundReport['outcomes']})|null;
}
export interface LogicalContent {readonly state:CoreState;readonly receipts:readonly LogicalReceipt[];readonly photos:readonly LogicalPhoto[];readonly transport:LogicalTransport}
export interface LogicalArchive {readonly version:1;readonly id:string;readonly capturedAt:number;readonly revision:number;readonly contentDigest:string;readonly safetyDigest:string;readonly content:LogicalContent}
export interface LogicalCapture {readonly capturedAt:number;readonly revision:number;readonly state:CoreState;readonly receipts:readonly LogicalReceipt[];readonly photos:readonly StoredPhoto[];readonly transport:LogicalTransport}
export interface LogicalStoragePort {
  capture(pinId:string,actor:Principal):Promise<Result<LogicalCapture>>;
  release(pinId:string):Promise<Result<void>>;
  seal(pinId:string,archive:LogicalArchive,actor:Principal):Promise<Result<void>>;
  stage(archive:LogicalArchive,actor:Principal):Promise<Result<void>>;
  targetIdentity(snapshotId:string):Promise<Result<string>>;
  activate(archive:LogicalArchive,actor:Principal,legalFacts:RestoreLegalFacts):Promise<Result<void>>;
}
export type RestoreLegalFacts=Readonly<Record<string,{readonly hold:boolean;readonly notBefore:number|null;readonly extension:string|null}>>;
export function restoreLegalFacts(legal:LegalRetentionPolicyPort,ids:readonly string[]):Result<RestoreLegalFacts>{return checked(()=>{
  const facts:Record<string,{hold:boolean;notBefore:number|null;extension:string|null}>={};
  for(const id of ids){const value=Validate.syncPort(()=>legal.restrictions(id),Validate.restrictions,'RetentionBlocked'),extension=legal.applicableExtension?Validate.syncPort(()=>legal.applicableExtension!(id),Validate.object({policyVersion:Validate.nullable(Validate.text('RetentionBlocked'))},'RetentionBlocked'),'RetentionBlocked'):undefined;requireThat(value.ok&&(!extension||extension.ok),'RetentionBlocked');
    requireThat(typeof value.value.hold==='boolean'&&(value.value.notBefore===null||Number.isSafeInteger(value.value.notBefore)&&value.value.notBefore>=0),'RetentionBlocked');
    const policyVersion=extension?.ok?extension.value.policyVersion:null;requireThat(policyVersion===null||typeof policyVersion==='string'&&!!policyVersion.trim(),'RetentionBlocked');
    Object.defineProperty(facts,id,{value:{...value.value,extension:policyVersion},enumerable:true});
  }
  return facts;
});}
export interface RestoreSafetyPort {
  current(snapshotId:string):Promise<Result<{readonly contentDigest:string;readonly deletionDigest:string;readonly legalReady:boolean;readonly legalFacts:RestoreLegalFacts;readonly financialDispatch:readonly FinancialDispatch[];readonly notificationFacts:ReturnType<typeof notificationDeliveryFacts>;readonly mediaFacts:ReturnType<typeof restoreMediaFacts>}>>;
  withAdmission(snapshotId:string,targetId:string,operation:()=>Promise<Result<void>>):Promise<Result<void>>;
}
export function deletionFacts(state:CoreState){return {
  chats:Object.values(state.chatPurges??{}).sort((a,b)=>a.chatId.localeCompare(b.chatId)),
  media:state.events.filter(value=>value.type==='operation:retention_media_freeze'||value.type==='operation:retention_media_erased').map(value=>({id:value.id,type:value.type,subjectId:value.subjectId,facts:value.facts,at:value.at})),
};}
// Compare external-delivery claims, results and reconciliation evidence only at cutover.
export function notificationDeliveryFacts(state:CoreState){return {
  deliveries:state.deliveries,
  events:state.events.filter(value=>['operation:notification_bound','operation:notification_retry','operation:notification_result','operation:notification_reconcile','operation:push_claim','operation:push_result'].includes(value.type)),
};}
export function restoreMediaFacts(photos:readonly StoredPhoto[],transport:Pick<LogicalTransport,'photoLifecycles'|'maxStoredPhotoBytes'>){
  const byId=(a:StoredPhoto,b:StoredPhoto)=>a.id<b.id?-1:a.id>b.id?1:0;
  return {photos:[...photos].sort(byId),photoLifecycles:[...transport.photoLifecycles].sort((a,b)=>byId(a.photo,b.photo)),maxStoredPhotoBytes:transport.maxStoredPhotoBytes};
}
export function validateLogicalState(state:CoreState,clock:Clock,receipts:readonly LogicalReceipt[],formats:RepaymentFormatPort):void{
  validateReadReceipts(state);
  validateRepaymentMetadata(state,formats);
  accountList(state);for(const key of Object.keys(state.drafts))Integrity.catalogByKey(state,key,'drafts');for(const key of Object.keys(state.published))Integrity.catalogByKey(state,key,'published');
  for(const id of Object.keys(state.jobs))Integrity.jobById(state,id);for(const id of Object.keys(state.repayments))Integrity.repaymentById(state,id);for(const id of Object.keys(state.obligations))Integrity.settlementById(state,id);
  for(const id of Object.keys(state.retention))Integrity.retentionById(state,id,clock);for(const id of Object.keys(state.deliveries))Integrity.notificationDelivery(state,id);
  const removed=new Set(Object.values(state.threads).filter(thread=>discardedChat(thread,state.events)).flatMap(thread=>thread.messageIds));
  for(const id of removed)requireThat(state.messages[id]?.original===null,'InvalidReference');
  for(const translation of Object.values(state.savedTranslations??{}))requireThat(translation.kind!=='message'||!removed.has(translation.resourceId),'InvalidReference');
  for(const event of state.events)if(event.proof?.kind==='message'&&removed.has(event.proof.message.id))requireThat(event.proof.message.original===null,'InvalidReference');
  const inspect=(value:unknown):void=>{if(!value||typeof value!=='object')return;if(Array.isArray(value)){for(const child of value)inspect(child);return;}const item=value as Record<string,unknown>;if(typeof item.id==='string'&&removed.has(item.id)&&Object.hasOwn(item,'original'))requireThat(item.original===null,'InvalidReference');for(const child of Object.values(item))inspect(child);};
  const keys=new Set<string>();for(const receipt of receipts){requireThat(!keys.has(receipt.operationId)&&/^(?:sha256:)[a-f0-9]{64}$/.test(receipt.signatureDigest)&&receipt.result?.ok===true,'InvalidReference');keys.add(receipt.operationId);inspect(receipt.result);}
}
export class LogicalTransfer {
  constructor(private readonly auth:AuthenticationPort,private readonly clock:Clock,private readonly identify:(value:unknown)=>Promise<string>,private readonly validate:(content:LogicalContent)=>void,private readonly formats:RepaymentFormatPort){}
  private actor(session:string){return Validate.callPort(()=>this.auth.authenticate(session),Validate.principal,'Unauthorized');}
  private async permitted(session:string,previous?:Principal){const actor=await this.actor(session);if(!actor.ok)return actor;return checked(()=>{authorize(actor.value,'portability');if(previous)requireThat(actor.value.userId===previous.userId&&actor.value.role===previous.role,'Unauthorized');return actor.value;});}
  async export(session:string,operationId:string,source:LogicalStoragePort,objects:PhotoObjectStorePort):Promise<Result<LogicalArchive>>{
    const actor=await this.permitted(session);if(!actor.ok)return actor;if(!objects.identity)return failure('RouteUnavailable');
    if(typeof operationId!=='string'||!operationId.trim()||operationId.length>256)return failure('InvalidIdentity');
    const pinId=await this.identify([actor.value.userId,operationId]);if(!/^[a-f0-9]{64}$/.test(pinId))return failure('InvalidConfiguration');
    const captured=await source.capture(pinId,actor.value);if(!captured.ok)return captured;
    try{
      const capture=captured.value,photos:LogicalPhoto[]=[],known=new Map(capture.photos.map(photo=>[photo.id,{photo,registered:true}]));
      for(const record of capture.transport.photoLifecycles)if(!known.has(record.photo.id))known.set(record.photo.id,{photo:{...record.photo,present:false},registered:false});
      for(const {photo,registered}of known.values()){
        const origin=capture.transport.photoLifecycles.find(value=>value.photo.id===photo.id),erasedScope=origin?.scope?.id??null;
        const identity=await objects.identity(photo.id),bytes=erasedScope===null?await objects.read(photo.id):null;
        requireThat(!registered||!photo.present||identity&&bytes,'InvalidPhoto');
        if(identity&&origin)requireThat(identity.signatureDigest===origin.signatureDigest,'InvalidReference');
        requireThat(!photo.present||identity?.erasedScope===null,'InvalidPhoto');
        const signatureDigest=origin?.signatureDigest??identity?.signatureDigest;if(!signatureDigest)return failure('InvalidReference');
        requireThat(bytes===null||bytes.length<=capture.transport.maxStoredPhotoBytes,'InvalidPhoto');
        photos.push({photo,registered,signatureDigest,erasedScope,bytesHex:bytes?Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join(''):null});
      }
      const content:LogicalContent={state:capture.state,receipts:capture.receipts,photos,transport:capture.transport};this.validate(content);validateLogicalState(content.state,this.clock,content.receipts,this.formats);requireThat(await validateRepaymentImages(content.state,this.formats),'InvalidReference');
      const contentDigest=await this.identify(content),safetyDigest=await this.identify(deletionFacts(content.state)),id=await this.identify([1,capture.capturedAt,capture.revision,contentDigest,safetyDigest]);
      const archive:LogicalArchive={version:1,id,capturedAt:capture.capturedAt,revision:capture.revision,contentDigest,safetyDigest,content};
      const final=await this.permitted(session,actor.value);if(!final.ok)return final;const sealed=await source.seal(pinId,archive,final.value);return sealed.ok?success(archive):sealed;
    }catch(error){if(error instanceof TypeError||error instanceof ReferenceError||error instanceof RangeError||error instanceof SyntaxError)throw error;return failure('InvalidReference');}
    finally{await source.release(pinId);}
  }
  async restore(session:string,archive:LogicalArchive,target:LogicalStoragePort,objects:PhotoObjectStorePort,safety:RestoreSafetyPort):Promise<Result<void>>{
    const actor=await this.permitted(session);if(!actor.ok)return actor;if(!objects.restore||!objects.identity)return failure('RouteUnavailable');
    const valid=await this.verify(archive);if(!valid.ok)return valid;
    // A live-source cutover must not discard provider claims or observations
    // committed after the archive was sealed. Recheck under source admission.
    const ordered=(values:readonly FinancialDispatch[])=>[...values].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    const expectedDispatch=ordered(archive.content.transport.financialDispatch),expectedNotifications=notificationDeliveryFacts(archive.content.state);
    const expectedMedia=restoreMediaFacts(archive.content.photos.filter(value=>value.registered).map(value=>value.photo),archive.content.transport);
    const sameDispatch=(values:readonly FinancialDispatch[])=>Array.isArray(values)&&sameFact(ordered(values),expectedDispatch);
    const current=await safety.current(archive.id);if(!current.ok)return current;
    const compatible=(facts:typeof current.value)=>facts.legalReady&&facts.contentDigest===archive.contentDigest&&facts.deletionDigest===archive.safetyDigest&&sameDispatch(facts.financialDispatch)&&sameFact(facts.notificationFacts,expectedNotifications)&&sameFact(facts.mediaFacts,expectedMedia);
    if(!compatible(current.value))return failure('RetentionBlocked');
    const staged=await target.stage(archive,actor.value);if(!staged.ok)return staged;
    const targetId=await target.targetIdentity(archive.id);if(!targetId.ok)return targetId;
    for(const photo of archive.content.photos){
      const bytes=photo.bytesHex===null?null:Uint8Array.from(photo.bytesHex.match(/../g)??[],value=>Number.parseInt(value,16));
      const restored=await objects.restore(photo.photo.id,bytes,photo.signatureDigest,photo.erasedScope);if(!restored.ok)return failure(restored.error.code==='InfrastructureUnavailable'?'RepositoryUnavailable':restored.error.code);
    }
    return safety.withAdmission(archive.id,targetId.value,async()=>{
      const checkedSafety=await safety.current(archive.id);if(!checkedSafety.ok)return checkedSafety;
      if(!compatible(checkedSafety.value))return failure('RetentionBlocked');
      // Recheck associated bytes and conditional-object identities at admission,
      // including absence/tombstones, rather than trusting earlier write replies.
      for(const photo of archive.content.photos){
        const identity=await objects.identity!(photo.photo.id),bytes=await objects.read(photo.photo.id);
        const hex=bytes===null?null:Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
        if(hex!==photo.bytesHex||(!identity?photo.bytesHex!==null||photo.erasedScope!==null:identity.signatureDigest!==photo.signatureDigest||identity.erasedScope!==photo.erasedScope))return failure('InvalidPhoto');
      }
      const final=await this.permitted(session,actor.value);if(!final.ok)return final;return target.activate(archive,final.value,checkedSafety.value.legalFacts);
    });
  }
  private async verify(archive:LogicalArchive):Promise<Result<void>>{
    try{
      requireThat(archive&&Object.keys(archive).length===7&&archive.version===1&&Number.isSafeInteger(archive.capturedAt)&&archive.capturedAt>=0&&Number.isSafeInteger(archive.revision)&&archive.revision>=0,'InvalidReference');
      this.validate(archive.content);validateLogicalState(archive.content.state,this.clock,archive.content.receipts,this.formats);requireThat(await validateRepaymentImages(archive.content.state,this.formats),'InvalidReference');
      requireThat(await this.identify(archive.content)===archive.contentDigest&&await this.identify(deletionFacts(archive.content.state))===archive.safetyDigest&&await this.identify([1,archive.capturedAt,archive.revision,archive.contentDigest,archive.safetyDigest])===archive.id,'InvalidReference');
      return success(undefined);
    }catch{return failure('InvalidReference');}
  }
}
