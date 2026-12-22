import { checked, failure, requireThat, success } from '../domain/core.js';
import type { Clock, Result } from '../domain/core.js';
import { effectivePolicy, evaluateRetention } from '../domain/policy.js';
import { sameFact } from '../domain/provenance.js';
import type { AtomicRepository, CoreState, LegalRetentionPolicyPort, OperationScope } from './ports.js';
import type { MediaDeletionScope, PhotoLifecycle, PhotoLifecyclePort, PhotoObjectStorePort } from './photo-ports.js';
import * as Integrity from './invariants.js';
import * as Validate from './validation.js';

export function mediaFrozen(state:CoreState,id:string):boolean {
  return state.events.some(record=>record.type==='operation:retention_media_freeze'&&record.subjectId===id);
}
export function mediaLinked(state:CoreState,id:string):boolean {
  const seen=new Set<object>();
  const linked=(value:unknown,key=''):boolean=>{
    if(value===null||typeof value!=='object')return key==='photoId'&&value===id;
    if(Array.isArray(value)&&['photoIds','evidence'].includes(key)&&value.includes(id))return true;
    if(seen.has(value))return false;seen.add(value);
    if(Array.isArray(value))return value.some(item=>linked(item,key));
    return Object.entries(value).some(([field,child])=>field==='photos'&&child&&typeof child==='object'
      ?Object.values(child).some(list=>Array.isArray(list)&&list.includes(id)):linked(child,field));
  };
  return linked({...state,events:state.events.filter(record=>!/^operation:(?:photo_|retention_media_)/.test(record.type))});
}
export function retentionScope(factId:string):OperationScope|undefined {
  const [kind,...rest]=factId.split(':'),id=rest.join(':');
  const scope={kind:'retention' as const,factId};
  if(kind==='audit')return {...scope,eventId:id};
  if(kind==='account')return {...scope,actorId:id};
  if(kind==='communication'||kind==='evidence')return {...scope,jobId:id};
  if(kind==='financial'){
    const [record,...parts]=rest;
    if(record==='ledger'||record==='payment'||record==='payout'||record==='obligation'||record==='transfer')
      return {...scope,financialFact:{kind:record,id:parts.join(':')}};
  }
}
export function retentionAssessment(state:CoreState,id:string,clock:Clock,legal:LegalRetentionPolicyPort){
  const fact=Integrity.retentionById(state,id,clock),restrictions=Validate.syncPort(()=>legal.restrictions(id),Validate.restrictions,'RetentionBlocked');
  requireThat(restrictions.ok,'RetentionBlocked');let notBefore=restrictions.value.notBefore;
  requireThat(notBefore===null||Number.isSafeInteger(notBefore),'RetentionBlocked');
  if(legal.applicableExtension){
    const extension=Validate.syncPort(()=>legal.applicableExtension!(id),Validate.object({policyVersion:Validate.nullable(Validate.text('RetentionBlocked'))},'RetentionBlocked'),'RetentionBlocked');
    requireThat(extension.ok,'RetentionBlocked');
    if(extension.value.policyVersion!==null){
      const policy=state.policies.find(value=>value.version===extension.value.policyVersion);
      requireThat(policy&&policy.effectiveAt<=clock.now(),'RetentionBlocked');
      if(fact.anchor!==null)notBefore=Math.max(notBefore??0,clock.add(fact.anchor,policy[`${fact.kind}Retention`]));
    }
  }
  return {fact,assessment:evaluateRetention(fact,clock,{...restrictions.value,notBefore})};
}
export class MediaRetentionExecution {
  constructor(private readonly repository:AtomicRepository,private readonly metadata:PhotoLifecyclePort,private readonly objects:PhotoObjectStorePort,
    private readonly legal:LegalRetentionPolicyPort,private readonly clock:Clock,private readonly identify:(scope:string)=>Promise<string>,
    private readonly preflight?:(record:PhotoLifecycle)=>Promise<Pick<AtomicRepository,'read'>>){this.clock=Validate.guardedClock(clock);}
  tasks(state:CoreState):readonly string[]{
    const erased=new Set(state.events.filter(value=>value.type==='operation:retention_media_erased').map(value=>value.subjectId));
    return [...new Set(state.events.filter(value=>value.type==='operation:photo_upload_prepared'&&!erased.has(value.subjectId)).map(value=>value.subjectId))];
  }
  private scope(state:CoreState,record:PhotoLifecycle):Omit<MediaDeletionScope,'id'>{
    requireThat(!mediaLinked(state,record.photo.id),'RetentionBlocked');
    const origin=state.events.find(value=>value.type==='operation:photo_upload_prepared'&&value.subjectId===record.photo.id);
    requireThat(origin&&origin.facts.signatureDigest===record.signatureDigest&&origin.facts.operationId===record.operationId&&origin.at===record.at,'RetentionBlocked');
    const ref=record.photo.businessRef;let factId:string|null=null,basis:MediaDeletionScope['basis'];
    if(ref.kind==='job'||ref.kind==='chat'){
      const thread=ref.kind==='chat'?Integrity.threadById(state,ref.id):null;
      requireThat(!thread||thread.context.type==='job','RetentionBlocked');
      const job=Integrity.jobById(state,thread?.context.type==='job'?thread.context.jobId:ref.id);
      requireThat(job.state==='completed','RetentionBlocked');factId=`evidence:${job.id}`;
      requireThat(retentionAssessment(state,factId,this.clock,this.legal).assessment.eligibleForRetentionAction,'RetentionBlocked');basis='completed_evidence';
    }else if(ref.kind==='support_draft'){
      const set=Integrity.supportAttachmentSetById(state,ref.id);
      requireThat(set.userId===record.photo.ownerId&&set.status==='cancelled','RetentionBlocked');basis='abandoned_upload';
    }else{requireThat(false,'RetentionBlocked');}
    return {photoId:record.photo.id,signatureDigest:record.signatureDigest,operationId:record.operationId,factId,
      policyVersion:record.scope?.policyVersion??effectivePolicy(state.policies,this.clock.now(),state.events).version,basis};
  }
  async run(id:string):Promise<Result<'applied'>>{
    if(!this.legal.withDeletion||!this.objects.erase)return failure('RetentionBlocked');
    try{
      const record=await this.metadata.lifecycle(id);if(!record)return failure('RetentionBlocked');
      if(record.photo.businessRef.kind==='profile')return failure('RetentionBlocked');
      const loaded=await Validate.readRepository(this.preflight?await this.preflight(record):this.repository);if(!loaded.ok)return loaded;
      const permitted=checked(()=>this.scope(loaded.value,record));if(!permitted.ok)return permitted;
      const scope={...permitted.value,id:await this.identify(JSON.stringify(permitted.value))};
      if(!/^[a-f0-9]{64}$/.test(scope.id))return failure('InvalidConfiguration');
      if(record.scope&&!sameFact(record.scope,scope))return failure('RetentionBlocked');
      return await this.legal.withDeletion(scope,async()=>{
        // The preflight may only disprove eligibility. An empty scoped link set
        // never authorizes deletion: the freeze callback and post-freeze read
        // use the complete canonical reference inventory.
        const access=(state:CoreState)=>checked(()=>requireThat(sameFact(this.scope(state,record),permitted.value),'RetentionBlocked'));
        const frozen=await this.metadata.freeze(record,scope,access);if(!frozen.ok)return frozen;
        const current=await Validate.readRepository(this.repository);if(!current.ok)return current;const rechecked=access(current.value);if(!rechecked.ok)return rechecked;
        const erased=await this.objects.erase!(id,record.signatureDigest,scope.id);if(!erased.ok)return failure(erased.error.code==='InfrastructureUnavailable'?'RepositoryOutcomeUnknown':erased.error.code);
        if(await this.objects.head(id)||await this.objects.read(id)!==null)return failure('RepositoryOutcomeUnknown');
        const confirmed=await this.metadata.confirmErased(record,scope);return confirmed.ok?success('applied'):confirmed;
      });
    }catch(error){if(error instanceof TypeError||error instanceof RangeError||error instanceof ReferenceError||error instanceof SyntaxError)throw error;return failure('RepositoryOutcomeUnknown');}
  }
}
