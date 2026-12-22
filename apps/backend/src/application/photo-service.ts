import type { AtomicRepository, AuthenticationPort, SupportAttachmentPolicyPort } from './ports.js';
import type { CoreState } from './ports.js';
import type { ImageProcessorPort, PhotoMetadataStorePort, PhotoObjectStorePort, PhotoReference, StoredPhoto, PhotoResult } from './photo-ports.js';
import type { Clock, Principal, Result } from '../domain/core.js';
import { checked, requireThat, success, failure, own, identifier } from '../domain/core.js';
import { jobById, threadById, supportAttachmentSetById, supportRequestById } from './invariants.js';
import { participant } from '../domain/messaging.js';
import { sameFact } from '../domain/provenance.js';
import { accountById, requireActive } from '../domain/accounts.js';
import * as Validate from './validation.js';
import { mediaFrozen } from './media-retention.js';
import type { Diagnostics } from './diagnostics.js';
import { jobForParticipant } from './authorization.js';
export class PhotoApplicationService {
  constructor(private readonly repository:AtomicRepository,private readonly auth:AuthenticationPort,private readonly metadata:PhotoMetadataStorePort,
    private readonly objects:PhotoObjectStorePort,private readonly images:ImageProcessorPort,
    private readonly digest:(bytes:Uint8Array)=>Promise<string>,private readonly clock:Clock,private readonly supportAttachments?:SupportAttachmentPolicyPort,private readonly diagnostics?:Diagnostics) {}
  private authenticate(session:string):Promise<Result<Principal>> {
    return Validate.callPort(()=>this.auth.authenticate(session),value=>{
      Validate.principal(value);
      requireThat(['client','master','admin'].includes((value as Principal).role),'Unauthorized');
    },'Unauthorized');
  }
  private access(state:CoreState,actor:Principal,ref:PhotoReference,owner:string,write:boolean,registration=false,photoId?:string):Result<void> {
    return checked(()=>{
      if(photoId)requireThat(!mediaFrozen(state,photoId),'InvalidPhoto');
      identifier(ref.id);requireThat(['profile','job','chat','support_draft'].includes(ref.kind),'InvalidReference');
      if(actor.role!=='admin') {
        const user=accountById(state,actor.userId);
        if(ref.kind!=='profile')requireActive(user,actor,actor.role);
      }
      if(write)requireThat(actor.userId===owner,'Unauthorized');
      if(ref.kind==='support_draft') {
        const set=supportAttachmentSetById(state,ref.id);requireThat(set.userId===owner&&set.status!=='cancelled','Unauthorized');
        const participant=actor.userId===set.userId&&actor.role===set.userRole;
        if(registration)requireThat(participant&&set.status==='open','InvalidTransition');
        else if(set.status==='open')requireThat(participant,'Unauthorized');
        else {
          const request=supportRequestById(state,set.requestId!);requireThat(request.status!=='withdrawn','Unauthorized');
          requireThat(participant||!write&&actor.role==='admin'&&actor.permissions.includes('support'),'Unauthorized');
          if(photoId)requireThat(request.photoIds.includes(photoId),'InvalidPhoto');
        }
      }
      else if(ref.kind==='profile')requireThat(own(state.users,ref.id)&&ref.id===owner&&(actor.userId===owner||actor.role==='admin'&&actor.permissions.includes('accounts')),'Unauthorized');
      else if(ref.kind==='job') {
         const job=jobById(state,ref.id);
         if(!write&&actor.role==='master'){
           jobForParticipant(state,actor,ref.id,this.clock.now());
           const original=photoId&&owner===job.clientId&&job.snapshot?.photoIds.includes(photoId);
           const assigned=actor.userId===job.selectedMasterId&&['assigned','working','client_accepted','completed','cancelled'].includes(job.state);
           const linked=photoId&&(job.evidence.some(material=>material.photoIds.includes(photoId))||job.cancellation?.evidence.includes(photoId)||job.chatId&&threadById(state,job.chatId).messageIds.some(id=>own(state.messages,id)?.photoIds.includes(photoId)));
           requireThat(original||assigned&&(actor.userId===owner||linked),'Unauthorized');
         }else requireThat(actor.role==='client'&&actor.userId===job.clientId||actor.role==='master'&&(actor.userId===job.selectedMasterId||!!own(job.offers,actor.userId))||actor.role==='admin'&&actor.permissions.includes('resolution'),'Unauthorized');
      }else {
        const thread=threadById(state,ref.id);
         if(actor.role==='admin'&&thread.context.type==='job')requireThat(actor.permissions.includes('resolution'),'Unauthorized');
         else participant(thread,actor);
         if(thread.context.type==='job') {
           const job=jobById(state,thread.context.jobId);
            requireThat(job.selectedMasterId===thread.context.masterId&&['assigned','working','client_accepted','completed','cancelled'].includes(job.state),'InvalidPhoto');
         }
         if(registration) {
           requireThat(thread.mode==='working'||thread.mode==='support','ChatClosed');
           if(thread.context.type==='support') {
             requireThat(this.supportAttachments,'InvalidPhoto');
             const allowed=Validate.syncPort(()=>success(this.supportAttachments!.photosAllowed(actor)),Validate.boolean('InvalidPhoto'),'InvalidPhoto');
             requireThat(allowed.ok&&allowed.value===true,'InvalidPhoto');
           }
         }
         if(!write&&actor.userId!==owner)requireThat(photoId&&thread.messageIds.some(id=>own(state.messages,id)?.photoIds.includes(photoId)),'Unauthorized');
      }
    });
  }
  async store(session:string,operationId:string,id:string,ref:PhotoReference,mime:string,source:Uint8Array):Promise<PhotoResult<StoredPhoto>> {
    if(this.diagnostics)return this.diagnostics.result('media','write',()=>this.storePhoto(session,operationId,id,ref,mime,source),{operation:operationId});
    return this.storePhoto(session,operationId,id,ref,mime,source);
  }
  private async storePhoto(session:string,operationId:string,id:string,ref:PhotoReference,mime:string,source:Uint8Array):Promise<PhotoResult<StoredPhoto>> {
    source=source.slice();ref={...ref};
    const valid=checked(()=>{identifier(operationId);identifier(id);requireThat(source.length>0&&source.length<=10485760,'InvalidPhoto');});if(!valid.ok)return valid;
    const authenticated=await this.authenticate(session);if(!authenticated.ok)return authenticated;
    const actor=authenticated.value;
    const access=(state:CoreState)=>this.access(state,actor,ref,actor.userId,true,false,id);
    const permitted=access(await this.repository.read());if(!permitted.ok)return permitted;
    const signature=JSON.stringify(['photo_store',id,actor.userId,actor.role,ref.kind,ref.id,mime,await this.digest(source)]);
    const replay=await this.metadata.replay(operationId,actor.userId,signature,access);
     if(replay!==null) {
       if(!replay.ok)return replay;
       const registered=await this.metadata.find(id);
       if(!registered||!sameFact(registered,replay.value)||!await this.objects.head(id))return failure('InvalidPhoto');
       const state=await this.repository.read(),current=await this.authenticate(session);if(!current.ok)return current;
       if(current.value.userId!==actor.userId||current.value.role!==actor.role)return failure('Unauthorized');
       const permitted=this.access(state,current.value,ref,actor.userId,true,false,id);return permitted.ok?replay:permitted;
     }
    const limit=await this.metadata.maxBytes(),beforeState=await this.repository.read(),beforeProcessing=await this.authenticate(session);if(!beforeProcessing.ok)return beforeProcessing;
    if(beforeProcessing.value.userId!==actor.userId||beforeProcessing.value.role!==actor.role)return failure('Unauthorized');
     const newRegistration=this.access(beforeState,beforeProcessing.value,ref,actor.userId,true,true,id);if(!newRegistration.ok)return newRegistration;
    const processed=await this.images.process(source,mime,limit);if(!processed.ok)return processed;
    if(processed.value.length===0||processed.value.length>limit)return failure('InvalidPhoto');
    const current=await this.authenticate(session);if(!current.ok)return current;
    if(current.value.userId!==actor.userId||current.value.role!==actor.role)return failure('Unauthorized');
    const currentAccess=(state:CoreState)=>this.access(state,current.value,ref,actor.userId,true,true,id);
    const allowed=currentAccess(await this.repository.read());if(!allowed.ok)return allowed;
    if(this.metadata.prepareUpload){
      const prepared=await this.metadata.prepareUpload(operationId,actor.userId,signature,{id,ownerId:actor.userId,format:'image/webp',businessRef:ref,present:true},currentAccess,current.value.role);if(!prepared.ok)return prepared;
      const fresh=await this.authenticate(session);if(!fresh.ok)return fresh;
      if(fresh.value.userId!==actor.userId||fresh.value.role!==actor.role)return failure('Unauthorized');
      const stillAllowed=this.access(await this.repository.read(),fresh.value,ref,actor.userId,true,true,id);if(!stillAllowed.ok)return stillAllowed;
    }
    const created=await this.objects.create(id,processed.value,signature);if(!created.ok)return created;
    const final=await this.authenticate(session);if(!final.ok)return final;
    if(final.value.userId!==actor.userId||final.value.role!==actor.role)return failure('Unauthorized');
    return this.metadata.register(operationId,actor.userId,signature,{id,ownerId:actor.userId,format:'image/webp',businessRef:ref,present:true},
      state=>this.access(state,final.value,ref,actor.userId,true,true,id),final.value.role);
  }
  async read(session:string,id:string):Promise<PhotoResult<{photo:StoredPhoto;bytes:Uint8Array}>> {
    if(this.diagnostics)return this.diagnostics.result('media','read',()=>this.readPhoto(session,id));return this.readPhoto(session,id);
  }
  private async readPhoto(session:string,id:string):Promise<PhotoResult<{photo:StoredPhoto;bytes:Uint8Array}>> {
    const authenticated=await this.authenticate(session);if(!authenticated.ok)return authenticated;
    const photo=await this.metadata.find(id);if(!photo||!photo.present)return failure('NotFound');
    const allowed=this.access(await this.repository.read(),authenticated.value,photo.businessRef,photo.ownerId,false,false,id);if(!allowed.ok)return allowed;
    const bytes=await this.objects.read(id);if(!bytes)return failure('NotFound');
    const current=await this.authenticate(session);if(!current.ok)return current;
    if(current.value.userId!==authenticated.value.userId||current.value.role!==authenticated.value.role)return failure('Unauthorized');
    const permitted=this.access(await this.repository.read(),current.value,photo.businessRef,photo.ownerId,false,false,id);return permitted.ok?success({photo,bytes}):permitted;
  }
}
