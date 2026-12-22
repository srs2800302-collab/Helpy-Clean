import type { PhotoMetadataStorePort, StoredPhoto, PhotoLifecycle, MediaDeletionScope, PhotoLifecyclePort } from '../../application/photo-ports.js';
import { validPhotoLifecycle } from '../../application/photo-ports.js';
import type { CoreState } from '../../application/ports.js';
import type { Result,Role } from '../../domain/core.js';
import { checked, failure, own, requireThat, success } from '../../domain/core.js';
import type { Clock } from '../../domain/core.js';
import type {EventContext} from '../../domain/provenance.js';
import { sameFact } from '../../domain/provenance.js';
import { operationalAudit } from '../../application/operational-audit.js';
import { WorkerClock } from '../clock/worker-clock.js';
import { D1AtomicRepository, RepositoryError } from './d1-atomic-repository.js';
import { pack, unpack } from './d1-codec.js';
import {assertD1Row,D1CapacityError} from './d1-limits.js';
import type {Database,Statement} from './d1-atomic-repository.js';
import {requestFence} from '../request-execution-context.js';
/** Media audit scope comes from the same authorized descriptor used for persistence.
 * An unattached support draft has no request ID yet; preserve its draft ID as a fact.
 */
function mediaAudit(state:CoreState,clock:Clock,operationId:string,type:'photo_upload_prepared'|'photo_registered'|'retention_media_freeze'|'retention_media_erased',photo:StoredPhoto,facts:Record<string,string|number|boolean|null>,now=clock.now(),actorId='helpy-media-lifecycle',actorRole:Role|null='admin'){
  const ref=photo.businessRef;
  let context:EventContext={kind:'configuration'};
  let permission:'accounts'|'resolution'|'support';
  if(ref.kind==='profile'){context={kind:'account',userId:ref.id};permission='accounts';}
  else if(ref.kind==='job'){
    const job=own(state.jobs,ref.id);requireThat(job||actorRole===null,'InvalidReference');
    if(job)context={kind:'job',jobId:job.id,clientId:job.clientId,masterId:job.selectedMasterId};permission='resolution';
  }else if(ref.kind==='chat'){
    const thread=own(state.threads,ref.id);requireThat(thread||actorRole===null,'InvalidReference');
    if(thread)context=thread.context.type==='job'?{kind:'job',jobId:thread.context.jobId,clientId:thread.context.clientId,masterId:thread.context.masterId}:
      {kind:'support',chatId:thread.id,userId:thread.context.userId,userRole:thread.context.userRole,basis:thread.context.basis,basisId:thread.context.basisId};
    permission=thread?.context.type==='support'?'support':'resolution';
  }else{
    permission='support';
    const set=own(state.supportAttachmentSets??{},ref.id);
    if(set?.requestId)context={kind:'contact',requestId:set.requestId,userId:set.userId,userRole:set.userRole};
  }
  operationalAudit(state,clock,operationId,type,photo.id,{...facts,resourceKind:ref.kind,resourceId:ref.id,mediaPermission:permission},now,actorId,actorRole,context);
}
export class D1PhotoMetadataStore implements PhotoMetadataStorePort,PhotoLifecyclePort {
  constructor(private readonly repository:D1AtomicRepository,private readonly clock:Clock=new WorkerClock()) {}
  uses(db:Database):boolean {return this.repository.db===db;}
  private async hash(value:string){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');}
  private async lifecycleKey(id:string){return `photo-lifecycle:${await this.hash(id)}`;}
  async lifecycle(id:string):Promise<PhotoLifecycle|null>{
    if(await this.repository.hasEventScope()){
      const [result]=await this.repository.db.batch([this.repository.prepare('SELECT * FROM photo_metadata WHERE photo_id=? AND lifecycle_state IS NOT NULL',[id])]);
      if(!result?.success||result.results.length>1)throw new RepositoryError();
      const row=result.results[0];if(!row)return null;
      const value={photo:{id,ownerId:row.owner_id,format:row.format,businessRef:{kind:row.business_ref_kind,id:row.business_ref_id},present:row.lifecycle_descriptor_present===1},
        operationId:row.lifecycle_operation_id,signatureDigest:row.lifecycle_signature_digest,at:row.lifecycle_at,state:row.lifecycle_state,
        scope:row.lifecycle_scope_payload===null?null:unpack(row.lifecycle_scope_payload)} as PhotoLifecycle;
      if(!validPhotoLifecycle(value)||!Number.isSafeInteger(row.lifecycle_revision)||Number(row.lifecycle_revision)<1)throw new RepositoryError();
      return value;
    }
    const result=await this.repository.db.batch([this.repository.prepare('SELECT value_payload,revision FROM infrastructure_settings WHERE setting_key=?',[await this.lifecycleKey(id)])]);
    if(result.length!==1||!result[0]!.success||result[0]!.results.length>1)throw new RepositoryError();const row=result[0]!.results[0];if(!row)return null;
    const value=unpack<PhotoLifecycle>(row.value_payload);
    if(!validPhotoLifecycle(value)||value.photo.id!==id||!Number.isSafeInteger(row.revision)||Number(row.revision)<1)throw new RepositoryError();return value;
  }
  async lifecycleStatement(value:PhotoLifecycle){
    if(this.repository.usesEventScope){
      const p=value.photo;
      const row={photo_id:p.id,owner_id:p.ownerId,format:p.format,business_ref_kind:p.businessRef.kind,business_ref_id:p.businessRef.id,
        present:value.state==='uploading'?null:Number(value.state==='registered'),lifecycle_state:value.state,lifecycle_operation_id:value.operationId,
        lifecycle_signature_digest:value.signatureDigest,lifecycle_at:value.at,lifecycle_revision:1,lifecycle_descriptor_present:+p.present,
        lifecycle_scope_payload:value.scope===null?null:pack(value.scope)};
      assertD1Row(row);
      const columns=Object.keys(row);
      return this.repository.prepare(`INSERT INTO photo_metadata(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})
        ON CONFLICT(photo_id) DO UPDATE SET present=excluded.present,lifecycle_state=excluded.lifecycle_state,
        lifecycle_operation_id=excluded.lifecycle_operation_id,lifecycle_signature_digest=excluded.lifecycle_signature_digest,
        lifecycle_at=excluded.lifecycle_at,lifecycle_revision=COALESCE(photo_metadata.lifecycle_revision,0)+1,
        lifecycle_descriptor_present=excluded.lifecycle_descriptor_present,lifecycle_scope_payload=excluded.lifecycle_scope_payload`,Object.values(row));
    }
    const row={setting_key:await this.lifecycleKey(value.photo.id),value_payload:pack(value),revision:1};assertD1Row(row);
    return this.repository.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=infrastructure_settings.revision+1',[row.setting_key,row.value_payload]);
  }
  async prepareUpload(operationId:string,actor:string,signature:string,photo:StoredPhoto,access:(state:CoreState)=>Result<void>,actorRole:Role|null=null):Promise<Result<void>>{
    const signatureDigest=await this.hash(signature);
    for(let attempt=0;attempt<this.repository.attempts;attempt++){
      const snapshot=await this.repository.snapshot(),allowed=access(snapshot.state);if(!allowed.ok)return allowed;
      const old=await this.lifecycle(photo.id);
      if(old)return old.operationId===operationId&&old.photo.ownerId===actor&&old.signatureDigest===signatureDigest&&sameFact(old.photo,photo)&&!old.scope?success(undefined):failure('Conflict');
      if(await this.find(photo.id))return failure('Conflict');
      const at=this.clock.now(),record:PhotoLifecycle={photo,operationId,signatureDigest,at,state:'uploading',scope:null},token=crypto.randomUUID();
      mediaAudit(snapshot.state,this.clock,`photo-prepare:${operationId}`,'photo_upload_prepared',photo,{operationId,signatureDigest},at,actor,actorRole);
      try{const statements=[this.repository.guard(snapshot,token,await requestFence()),...this.repository.auditedWrites(snapshot,token,[await this.lifecycleStatement(record)])],result=await this.repository.db.batch(statements);if(result.length!==statements.length||result.some(value=>!value.success))throw new RepositoryError();return success(undefined);}
      catch{const confirmed=await this.lifecycle(photo.id);if(!await this.sameAdmission(snapshot.admission))return failure('RepositoryOutcomeUnknown');if(confirmed?.operationId===operationId&&confirmed.signatureDigest===signatureDigest&&!confirmed.scope)return success(undefined);}
    }return failure('RepositoryOutcomeUnknown');
  }
  async freeze(record:PhotoLifecycle,scope:MediaDeletionScope,access:(state:CoreState)=>Result<void>):Promise<Result<void>>{
    for(let attempt=0;attempt<this.repository.attempts;attempt++){
      const snapshot=await this.repository.snapshot(),current=await this.lifecycle(record.photo.id);if(!current)return failure('RetentionBlocked');
      if(current.scope)return sameFact(current.scope,scope)?access(snapshot.state):failure('RetentionBlocked');
      if(current.operationId!==record.operationId||current.signatureDigest!==record.signatureDigest||!sameFact(current.photo,record.photo))return failure('RetentionBlocked');
      const allowed=access(snapshot.state);if(!allowed.ok)return allowed;
      const photo=await this.find(record.photo.id);if(current.state==='registered'&&!photo||photo&&!sameFact(photo,record.photo))return failure('RetentionBlocked');
      mediaAudit(snapshot.state,this.clock,`media-freeze:${scope.id}`,'retention_media_freeze',record.photo,{scopeId:scope.id,signatureDigest:scope.signatureDigest,factId:scope.factId,policyVersion:scope.policyVersion,basis:scope.basis});
      const token=crypto.randomUUID(),descriptor=record.photo;
      try{
        const writes=this.repository.usesEventScope?[]:[this.repository.prepare('INSERT INTO photo_metadata(photo_id,owner_id,format,business_ref_kind,business_ref_id,present) VALUES(?,?,?,?,?,0) ON CONFLICT(photo_id) DO UPDATE SET present=0',[descriptor.id,descriptor.ownerId,descriptor.format,descriptor.businessRef.kind,descriptor.businessRef.id])];
        writes.push(await this.lifecycleStatement({...current,state:'frozen',scope}));
        const statements=[this.repository.guard(snapshot,token,await requestFence()),...this.repository.auditedWrites(snapshot,token,writes)];
        const result=await this.repository.db.batch(statements);if(result.length!==statements.length||result.some(value=>!value.success))throw new RepositoryError();return success(undefined);
      }catch{const saved=await this.lifecycle(record.photo.id);if(!await this.sameAdmission(snapshot.admission))return failure('RepositoryOutcomeUnknown');if(saved?.scope&&sameFact(saved.scope,scope))return success(undefined);}
    }return failure('RepositoryOutcomeUnknown');
  }
  async confirmErased(record:PhotoLifecycle,scope:MediaDeletionScope):Promise<Result<void>>{
    for(let attempt=0;attempt<this.repository.attempts;attempt++){
      const snapshot=await this.repository.snapshot(),current=await this.lifecycle(record.photo.id),photo=await this.find(record.photo.id);
      if(!current?.scope||!sameFact(current.scope,scope)||photo?.present!==false)return failure('RetentionBlocked');if(current.state==='erased')return success(undefined);
      mediaAudit(snapshot.state,this.clock,`media-erased:${scope.id}`,'retention_media_erased',record.photo,{scopeId:scope.id,signatureDigest:scope.signatureDigest,factId:scope.factId,policyVersion:scope.policyVersion,basis:scope.basis});
      const token=crypto.randomUUID();
      try{const statements=[this.repository.guard(snapshot,token,await requestFence()),...this.repository.auditedWrites(snapshot,token,[await this.lifecycleStatement({...current,state:'erased'})])],result=await this.repository.db.batch(statements);if(result.length!==statements.length||result.some(value=>!value.success))throw new RepositoryError();return success(undefined);}
      catch{const saved=await this.lifecycle(record.photo.id);if(!await this.sameAdmission(snapshot.admission))return failure('RepositoryOutcomeUnknown');if(saved?.state==='erased'&&sameFact(saved.scope,scope))return success(undefined);}
    }return failure('RepositoryOutcomeUnknown');
  }
  private async sameAdmission(admission:string|null):Promise<boolean>{
    try{return (await this.repository.admittedVersion()).admission===admission;}catch{return false;}
  }
  async maxBytes():Promise<number> {
    try {
    const r=await this.repository.db.batch([this.repository.db.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key='maxStoredPhotoBytes'")]);
    const value=unpack<number>(r[0]?.results[0]?.value_payload);if(!r[0]?.success||!Number.isSafeInteger(value)||value<=0)throw new RepositoryError();return value;
    }catch{throw new RepositoryError();}
  }
  async find(id:string):Promise<StoredPhoto|null> {
    try {
    const result=await this.repository.db.batch([this.repository.prepare('SELECT * FROM photo_metadata WHERE photo_id=? AND present IS NOT NULL',[id])]);
    if(!result[0]?.success)throw new RepositoryError();const row=result[0].results[0];if(!row)return null;
    if(row.format!=='image/webp'||!['profile','job','chat','support_draft'].includes(String(row.business_ref_kind))||typeof row.owner_id!=='string'||typeof row.business_ref_id!=='string'||typeof row.present!=='number'||![0,1].includes(row.present))throw new RepositoryError();
    return {id,ownerId:row.owner_id,format:'image/webp',businessRef:{kind:row.business_ref_kind as StoredPhoto['businessRef']['kind'],id:row.business_ref_id},present:row.present===1};
    }catch{throw new RepositoryError();}
  }
  replay(id:string,actor:string,signature:string,access:(state:CoreState)=>Result<void>) {return this.repository.replay<StoredPhoto>(id,actor,signature,access);}
  async register(id:string,actor:string,signature:string,photo:StoredPhoto,access:(state:CoreState)=>Result<void>,actorRole:Role|null=null):Promise<Result<StoredPhoto>> {
    const signatureDigest=await this.hash(signature);
    for(let attempt=0;attempt<this.repository.attempts;attempt++) {
      const s=await this.repository.snapshot(id),allowed=access(s.state);if(!allowed.ok)return allowed;
       const old=await this.repository.receipt<StoredPhoto>(s.receipts,actor,signature);if(old!==null)return old;
      const token=crypto.randomUUID(),saved=success(photo);let statements:Statement[];
      try {
        const lifecycle=await this.lifecycle(photo.id);
        if(lifecycle){const valid=checked(()=>requireThat(lifecycle.operationId===id&&lifecycle.photo.ownerId===actor&&lifecycle.signatureDigest===signatureDigest&&sameFact(lifecycle.photo,photo)&&lifecycle.state==='uploading'&&!lifecycle.scope,'InvalidPhoto'));if(!valid.ok)return valid;}
        if(lifecycle||actorRole!==null)mediaAudit(s.state,this.clock,`photo-register:${id}`,'photo_registered',photo,{operationId:id,signatureDigest},this.clock.now(),actor,actorRole);
        const row={photo_id:photo.id,owner_id:photo.ownerId,format:photo.format,business_ref_kind:photo.businessRef.kind,business_ref_id:photo.businessRef.id,present:+photo.present};
        assertD1Row(row);
        const descriptor=lifecycle&&this.repository.usesEventScope?[]:[this.repository.prepare('INSERT INTO photo_metadata(photo_id,owner_id,format,business_ref_kind,business_ref_id,present) VALUES (?,?,?,?,?,?)',Object.values(row))];
        statements=[this.repository.guard(s,token,await requestFence()),...this.repository.auditedWrites(s,token,[...descriptor,
          ...(lifecycle?[await this.lifecycleStatement({...lifecycle,state:'registered'})]:[]),
          ...await this.repository.receiptStatements(id,actor,signature,saved)])];
      }catch(error){if(error instanceof D1CapacityError)return failure('RepositoryUnavailable');throw error;}
      if(await this.find(photo.id))return failure('Conflict');
      try {const r=await this.repository.db.batch(statements);if(r.length!==statements.length||r.some(x=>!x.success))throw new RepositoryError();return saved;}
      catch {
         let confirmed;try{confirmed=await this.repository.snapshot(id);}catch{return failure('RepositoryOutcomeUnknown');}
         if(confirmed.admission!==s.admission)return failure('RepositoryOutcomeUnknown');
        const permitted=access(confirmed.state);if(!permitted.ok)return permitted;
         const receipt=await this.repository.receipt<StoredPhoto>(confirmed.receipts,actor,signature);if(receipt!==null)return receipt;if(confirmed.revision===s.revision)return failure('RepositoryUnavailable');}
    }
    return failure('RepositoryUnavailable');
  }
}
