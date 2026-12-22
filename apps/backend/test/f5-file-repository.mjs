import {repaymentFormats} from '../dist/infrastructure/payment-formats.js';
import {open,readFile,rename,unlink,access} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import {pack,unpack} from '../dist/infrastructure/d1/d1-codec.js';
import {project,materialize} from '../dist/infrastructure/d1/d1-projection.js';
import {RepositoryError} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {logicalHash,validateLogicalContent,validateLogicalTransport} from '../dist/infrastructure/d1/d1-logical-transfer.js';
import {validateLogicalState,deletionFacts,restoreLegalFacts,notificationDeliveryFacts,restoreMediaFacts} from '../dist/application/logical-transfer.js';
import {operationalAudit} from '../dist/application/operational-audit.js';
import {sameFact} from '../dist/domain/provenance.js';
import {success,failure,put} from '../dist/domain/core.js';

const signature=value=>/^sha256:[a-f0-9]{64}$/.test(value)?value:`sha256:${createHash('sha256').update(value).digest('hex')}`;
const exists=async file=>{try{await access(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};

// Alternative test adapter: every read comes from an atomic durable file. It
// neither inherits FakeRepository nor treats a process-memory map as authority.
export class FileAtomicRepository {
  constructor(file,clock,legal){this.file=path.resolve(file);this.clock=clock;this.legal=legal;this.afterCommit=null;}
  async raw(optional=false){
    let bytes;try{bytes=await readFile(this.file);}catch(error){if(optional&&error.code==='ENOENT')return null;throw new RepositoryError();}
    if(bytes.length>64*1024*1024)throw new RepositoryError();const data=unpack(bytes.toString('utf8'));
    if(!data||Object.keys(data).length!==9||data.version!==1||!Number.isSafeInteger(data.revision)||data.revision<1||!Array.isArray(data.receipts)||!Array.isArray(data.photos)||!sameFact(materialize(project(data.state)),data.state))throw new RepositoryError();
    if(!data.admission||Object.keys(data.admission).length!==4||!['active','staged'].includes(data.admission.state)||!/^[a-f0-9]{64}$/.test(data.admission.snapshotId)||!/^[a-f0-9]{64}$/.test(data.admission.safetyDigest)||!/^[a-f0-9]{32}$/.test(data.admission.targetId))throw new RepositoryError();
    validateLogicalState(data.state,this.clock,data.receipts,repaymentFormats);validateLogicalTransport(data.transport);return data;
  }
  admitted(data){if(!data||data.admission?.state!=='active'||data.retired)throw new RepositoryError();}
  async read(){const data=await this.raw();this.admitted(data);return structuredClone(data.state);}
  async locked(operation){
    const lockFile=`${this.file}.lock`,recovery=`${this.file}.recover`;let lock,nonce;
    for(let attempt=0;attempt<32;attempt++){
      if(await exists(recovery)){await new Promise(resolve=>setTimeout(resolve,5));continue;}
      try{lock=await open(lockFile,'wx',0o600);nonce=randomUUID().replaceAll('-','');if(await exists(recovery)){await lock.close();await unlink(lockFile);lock=null;continue;}break;}
      catch(error){if(error.code!=='EEXIST')return failure('RepositoryUnavailable');await new Promise(resolve=>setTimeout(resolve,5));}
    }
    if(!lock)return failure('RepositoryUnavailable');
    const temporary=`${this.file}.tmp-${nonce}`;
    try{await lock.writeFile(JSON.stringify({version:1,pid:process.pid,nonce,temporary:path.basename(temporary)}));await lock.sync();return await operation(temporary);}
    finally{await lock.close();try{await unlink(lockFile);}catch(error){if(error.code!=='ENOENT')throw error;}try{await unlink(temporary);}catch(error){if(error.code!=='ENOENT')throw error;}}
  }
  async save(data,temporary){
    let committed=false,file;
    try{data.revision++;const bytes=pack(data);if(Buffer.byteLength(bytes)>64*1024*1024)return failure('RepositoryUnavailable');file=await open(temporary,'wx',0o600);await file.writeFile(bytes);await file.sync();await file.close();file=null;await rename(temporary,this.file);committed=true;const directory=await open(path.dirname(this.file),'r');try{await directory.sync();}finally{await directory.close();}await this.afterCommit?.();return success(undefined);}
    catch{return failure(committed?'RepositoryOutcomeUnknown':'RepositoryUnavailable');}finally{await file?.close();}
  }
  async edit(update,privateOperation=false){return this.locked(async temporary=>{
    const data=await this.raw();if(!privateOperation){this.admitted(data);if(data.pin)return failure('RepositoryUnavailable');}
    const before=pack(data),result=update(data);if(!result.ok)return result;if(pack(data)===before)return structuredClone(result);
    if(!sameFact(materialize(project(data.state)),data.state))throw new RepositoryError();validateLogicalState(data.state,this.clock,data.receipts,repaymentFormats);validateLogicalTransport(data.transport);const saved=await this.save(data,temporary);return saved.ok?structuredClone(result):saved;
  });}
  async receiptHint(operationId){try{const data=await this.raw();this.admitted(data);return success(data.receipts.some(value=>value.operationId===operationId));}catch{return failure('RepositoryUnavailable');}}
  async replay(operationId,actorId,input,access){const data=await this.raw();this.admitted(data);const allowed=access(structuredClone(data.state));if(!allowed.ok)return allowed;const old=data.receipts.find(value=>value.operationId===operationId);return !old?null:old.actorId===actorId&&old.signatureDigest===signature(input)?structuredClone(old.result):failure('Conflict');}
  async transact(operationId,actorId,input,replay,update,access){return this.edit(data=>{
    if(access){const allowed=access(structuredClone(data.state));if(!allowed.ok)return allowed;}const old=data.receipts.find(value=>value.operationId===operationId);
    if(old)return replay==='return'&&old.actorId===actorId&&old.signatureDigest===signature(input)?structuredClone(old.result):failure('Conflict');
    const before=structuredClone(data.state),working=structuredClone(data.state),result=update(working);if(!result.ok)return result;
    const removed=new Map(Object.values(before.messages).filter(message=>message.original!==null&&working.messages[message.id]?.original===null).map(message=>[message.id,message]));
    const scrub=value=>{if(Array.isArray(value))return value.map(scrub);if(!value||typeof value!=='object')return value;const original=typeof value.id==='string'?removed.get(value.id):null;if(original&&value.chatId===original.chatId&&Object.hasOwn(value,'original')){if(!sameFact(value,original))throw new RepositoryError();return {...original,original:null};}return Object.fromEntries(Object.entries(value).map(([key,child])=>[key,scrub(child)]));};
    if(removed.size)for(const receipt of data.receipts)receipt.result=scrub(receipt.result);
    data.state=working;data.receipts.push({operationId,actorId,signatureDigest:signature(input),result:structuredClone(result)});return result;
  });}
  async claimDelivery(id){return this.edit(data=>{const value=data.state.deliveries[id];if(!value||value.status!=='requested')return success(false);value.status='pending';return success(true);});}
  async stage(archive,actor){return this.locked(async temporary=>{
    validateLogicalContent(archive.content);const old=await this.raw(true);if(old)return old.admission.snapshotId===archive.id&&old.admission.safetyDigest===archive.safetyDigest?success(undefined):failure('Conflict');
    const state=structuredClone(archive.content.state);operationalAudit(state,this.clock,`logical-import:${archive.id}`,'logical_import',archive.id,{contentDigest:archive.contentDigest,safetyDigest:archive.safetyDigest},this.clock.now(),actor.userId);
    const data={version:1,revision:0,admission:{state:'staged',snapshotId:archive.id,safetyDigest:archive.safetyDigest,targetId:randomUUID().replaceAll('-','')},retired:null,pin:null,state,receipts:structuredClone(archive.content.receipts),photos:archive.content.photos.map(({bytesHex:_,...value})=>structuredClone(value)),transport:structuredClone(archive.content.transport)};
    return this.save(data,temporary);
  });}
  async targetIdentity(snapshotId){try{const data=await this.raw();return data.admission.snapshotId===snapshotId?success(data.admission.targetId):failure('InvalidReference');}catch{return failure('RepositoryUnavailable');}}
  async activate(archive,actor,legalFacts){
    if(!this.legal?.withRestoreAdmission)return failure('RetentionBlocked');const target=await this.targetIdentity(archive.id);if(!target.ok)return target;
    return this.legal.withRestoreAdmission(archive.id,target.value,()=>this.edit(data=>{
    const ids=Object.keys(archive.content.state.retention),current=restoreLegalFacts(this.legal,ids);if(!current.ok||!legalFacts||!sameFact(current.value,Object.fromEntries(ids.map(id=>[id,legalFacts[id]]))))return failure('RetentionBlocked');
    if(data.admission.snapshotId!==archive.id||data.admission.safetyDigest!==archive.safetyDigest)return failure('InvalidReference');if(data.admission.state==='active')return success(undefined);
    const state=structuredClone(data.state),imported=state.events.find(value=>value.type==='operation:logical_import'&&value.subjectId===archive.id);if(!imported)return failure('InvalidReference');state.events=state.events.filter(value=>value.id!==imported.id);delete state.retention[`audit:${imported.id}`];delete state.retentionOrigins[`audit:${imported.id}`];
    if(!sameFact(state,archive.content.state)||!sameFact(data.receipts,archive.content.receipts)||!sameFact(data.photos,archive.content.photos.map(({bytesHex:_,...value})=>value))||!sameFact(data.transport,archive.content.transport))return failure('InvalidReference');
    operationalAudit(data.state,this.clock,`logical-activate:${archive.id}`,'logical_activate',archive.id,{contentDigest:archive.contentDigest,safetyDigest:archive.safetyDigest},this.clock.now(),actor.userId);data.admission.state='active';return success(undefined);
  },true));}
  async capture(pinId,actor){return this.edit(data=>{
    this.admitted(data);if(data.pin&&data.pin.id!==pinId)return failure('Conflict');if(!data.pin){operationalAudit(data.state,this.clock,`logical-export:${pinId}`,'logical_export_requested',pinId,{phase:'requested'},this.clock.now(),actor.userId);data.pin={id:pinId,at:this.clock.now(),revision:data.revision+1};}
    return success({capturedAt:data.pin.at,revision:data.pin.revision,state:structuredClone(data.state),receipts:structuredClone(data.receipts),photos:data.photos.filter(value=>value.registered).map(value=>structuredClone(value.photo)),transport:structuredClone(data.transport)});
  },true);}
  async release(pinId){return this.edit(data=>{if(data.pin?.id===pinId)data.pin=null;return success(undefined);},true);}
  async seal(pinId,archive,actor){return this.edit(data=>{if(data.pin?.id!==pinId)return failure('Conflict');operationalAudit(data.state,this.clock,`logical-seal:${pinId}`,'logical_export_sealed',pinId,{snapshotId:archive.id,contentDigest:archive.contentDigest,safetyDigest:archive.safetyDigest},this.clock.now(),actor.userId);return success(undefined);},true);}
  async current(snapshotId){try{const data=await this.raw(),seal=data.state.events.find(value=>value.type==='operation:logical_export_sealed'&&value.facts.snapshotId===snapshotId),facts=this.legal?restoreLegalFacts(this.legal,Object.keys(data.state.retention)):failure('RetentionBlocked');return seal?success({contentDigest:seal.facts.contentDigest,deletionDigest:await logicalHash(deletionFacts(data.state)),legalReady:!!this.legal?.withRestoreAdmission&&facts.ok,legalFacts:facts.ok?facts.value:{},financialDispatch:data.transport.financialDispatch,notificationFacts:notificationDeliveryFacts(data.state),mediaFacts:restoreMediaFacts(data.photos.filter(value=>value.registered).map(value=>value.photo),data.transport)}):failure('RetentionBlocked');}catch{return failure('RetentionBlocked');}}
  async withAdmission(snapshotId,targetId,operation){if(!this.legal?.withRestoreAdmission)return failure('RetentionBlocked');return this.legal.withRestoreAdmission(snapshotId,targetId,async()=>{
    const prepared=await this.edit(data=>{if(data.retired?.phase==='retired'||data.retired&&data.retired.targetId!==targetId||data.pin&&data.pin.id!==`restore:${snapshotId}:${targetId}`)return failure('Conflict');data.retired={phase:'pending',snapshotId,targetId};data.pin={id:`restore:${snapshotId}:${targetId}`};return success(undefined);},true);if(!prepared.ok)return prepared;
    const result=await operation();if(result.ok){const retired=await this.edit(data=>{data.retired.phase='retired';data.pin=null;return success(undefined);},true);return retired.ok?result:retired;}if(result.error.code!=='RepositoryOutcomeUnknown')await this.edit(data=>{data.retired=null;data.pin=null;return success(undefined);},true);return result;
  });}
  async recoverAbandonedLock(ownerPid){
    let recovery;try{recovery=await open(`${this.file}.recover`,'wx',0o600);const value=JSON.parse(await readFile(`${this.file}.lock`,'utf8'));if(value.version!==1||value.pid!==ownerPid||!Number.isSafeInteger(ownerPid)||ownerPid<=0||!/^[a-f0-9]{32}$/.test(value.nonce)||value.temporary!==`${path.basename(this.file)}.tmp-${value.nonce}`)return failure('Conflict');
      try{process.kill(ownerPid,0);return failure('Conflict');}catch(error){if(error.code!=='ESRCH')return failure('Conflict');}
      await this.raw();try{await unlink(path.join(path.dirname(this.file),value.temporary));}catch(error){if(error.code!=='ENOENT')throw error;}await unlink(`${this.file}.lock`);return success(undefined);
    }catch{return failure('RepositoryUnavailable');}finally{await recovery?.close();if(recovery)await unlink(`${this.file}.recover`);}
  }
}

export class FilePhotoMetadata {
  constructor(repository){this.repository=repository;}
  async maxBytes(){const data=await this.repository.raw();this.repository.admitted(data);return data.transport.maxStoredPhotoBytes;}
  async find(id){const data=await this.repository.raw();this.repository.admitted(data);return structuredClone(data.photos.find(value=>value.registered&&value.photo.id===id)?.photo??null);}
  replay(...args){return this.repository.replay(...args);}
  async lifecycle(id){const data=await this.repository.raw();this.repository.admitted(data);return structuredClone(data.transport.photoLifecycles.find(value=>value.photo.id===id)??null);}
  prepareUpload(operationId,actor,input,photo,access){return this.repository.edit(data=>{const allowed=access(data.state);if(!allowed.ok)return allowed;const digest=signature(input).slice(7),old=data.transport.photoLifecycles.find(value=>value.photo.id===photo.id);if(old)return old.operationId===operationId&&old.photo.ownerId===actor&&old.signatureDigest===digest&&sameFact(old.photo,photo)&&!old.scope?success(undefined):failure('Conflict');if(data.photos.some(value=>value.photo.id===photo.id))return failure('Conflict');const at=this.repository.clock.now();data.transport.photoLifecycles.push({photo:structuredClone(photo),operationId,signatureDigest:digest,at,state:'uploading',scope:null});operationalAudit(data.state,this.repository.clock,`photo-prepare:${operationId}`,'photo_upload_prepared',photo.id,{operationId,signatureDigest:digest},at);return success(undefined);});}
  register(operationId,actor,input,photo,access){return this.repository.edit(data=>{
    const allowed=access(data.state);if(!allowed.ok)return allowed;const old=data.receipts.find(value=>value.operationId===operationId);if(old)return old.actorId===actor&&old.signatureDigest===signature(input)?structuredClone(old.result):failure('Conflict');
    const origin=data.transport.photoLifecycles.find(value=>value.photo.id===photo.id);if(!origin||origin.scope||origin.operationId!==operationId||origin.photo.ownerId!==actor||!sameFact(origin.photo,photo)||origin.signatureDigest!==signature(input).slice(7)||data.photos.some(value=>value.photo.id===photo.id))return failure('Conflict');origin.state='registered';data.photos.push({photo:structuredClone(photo),registered:true,signatureDigest:origin.signatureDigest,erasedScope:null});operationalAudit(data.state,this.repository.clock,`photo-register:${operationId}`,'photo_registered',photo.id,{operationId,signatureDigest:origin.signatureDigest});const result=success(structuredClone(photo));data.receipts.push({operationId,actorId:actor,signatureDigest:signature(input),result});return result;
  });}
  freeze(record,scope,access){return this.repository.edit(data=>{const allowed=access(data.state);if(!allowed.ok)return allowed;const current=data.transport.photoLifecycles.find(value=>value.photo.id===record.photo.id);if(!current||current.signatureDigest!==record.signatureDigest)return failure('RetentionBlocked');if(current.scope)return sameFact(current.scope,scope)?success(undefined):failure('RetentionBlocked');current.scope=structuredClone(scope);current.state='frozen';let photo=data.photos.find(value=>value.photo.id===record.photo.id);if(!photo){photo={photo:{...record.photo},registered:true,signatureDigest:record.signatureDigest,erasedScope:scope.id};data.photos.push(photo);}photo.photo.present=false;photo.erasedScope=scope.id;operationalAudit(data.state,this.repository.clock,`media-freeze:${scope.id}`,'retention_media_freeze',record.photo.id,{scopeId:scope.id,signatureDigest:scope.signatureDigest,factId:scope.factId,policyVersion:scope.policyVersion,basis:scope.basis});return success(undefined);});}
  confirmErased(record,scope){return this.repository.edit(data=>{const current=data.transport.photoLifecycles.find(value=>value.photo.id===record.photo.id);if(!current?.scope||!sameFact(current.scope,scope))return failure('RetentionBlocked');if(current.state==='erased')return success(undefined);current.state='erased';operationalAudit(data.state,this.repository.clock,`media-erased:${scope.id}`,'retention_media_erased',record.photo.id,{scopeId:scope.id,signatureDigest:scope.signatureDigest,factId:scope.factId,policyVersion:scope.policyVersion,basis:scope.basis});return success(undefined);});}
}

export class FileFinancialDispatch {
  constructor(repository){this.repository=repository;}
  async read(id){try{const data=await this.repository.raw();this.repository.admitted(data);return success(structuredClone(data.transport.financialDispatch.find(value=>value.id===id)??null));}catch{return failure('RepositoryUnavailable');}}
  claim(id,providerId,fingerprint,claimId,now,until){if(typeof id!=='string'||!id.trim()||typeof providerId!=='string'||!providerId.trim()||typeof claimId!=='string'||!claimId.trim()||!/^[a-f0-9]{64}$/.test(fingerprint)||!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(until)||until<=now)return Promise.resolve(failure('InvalidConfiguration'));return this.repository.edit(data=>{const old=data.transport.financialDispatch.find(value=>value.id===id);if(old&&(old.providerId!==providerId||old.fingerprint!==fingerprint))return failure('ProviderConflict');if(old&&(old.blocked||old.until>now))return success(structuredClone(old));const value={id,providerId,fingerprint,revision:(old?.revision??0)+1,claimId,until,reference:old?.reference??null,blocked:false};if(old)data.transport.financialDispatch.splice(data.transport.financialDispatch.indexOf(old),1,value);else data.transport.financialDispatch.push(value);return success(value);});}
  async observe(record,reference,blocked){
    // Commit the protective state before reporting the conflicting observation.
    const saved=await this.repository.edit(data=>{const old=data.transport.financialDispatch.find(value=>value.id===record.id);if(!old||old.claimId!==record.claimId||old.providerId!==record.providerId||old.fingerprint!==record.fingerprint)return failure('ProviderConflict');const conflict=old.reference!==null&&reference!==null&&old.reference!==reference;old.reference??=reference;old.blocked||=blocked||conflict;old.revision++;return success({record:structuredClone(old),conflict});});
    return !saved.ok?saved:saved.value.conflict?failure('ProviderConflict'):success(saved.value.record);
  }
}
