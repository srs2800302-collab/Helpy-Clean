import {authorize,requireThat} from '../domain/core.js';
import type {DomainEvent,Principal} from '../domain/core.js';
import type {Policy} from '../domain/policy.js';
import {repaymentRoutes} from '../domain/policy.js';
import type {CoreState} from './ports.js';
import {notificationDeliveryView} from './notification-resource.js';

export interface AuditFilter {readonly from:number;readonly to:number;readonly operation:string|null;readonly status:string|null;readonly identifier:string|null;readonly cursor:number|null;readonly limit:number}
function available(event:DomainEvent,actor:Principal):boolean{
  if(['operation:photo_upload_prepared','operation:photo_registered','operation:retention_media_freeze','operation:retention_media_erased'].includes(event.type)){
    const permission=event.facts.mediaPermission;
    if(permission==='accounts'||permission==='resolution'||permission==='support')return actor.permissions.includes(permission);
    // Older operational records have no trusted scope: never expose them to audit-only roles.
    return ['accounts','resolution','support'].every(permission=>actor.permissions.includes(permission as 'accounts'|'resolution'|'support'));
  }
  if(/payment|payout|settlement|repayment|threshold|^completed$|operation:complete$/.test(event.type)&&!actor.permissions.includes('finance'))return false;
  return event.context.kind==='support'||event.context.kind==='contact'?actor.permissions.includes('support'):
    event.context.kind==='job'?actor.permissions.includes('resolution')||actor.permissions.includes('finance'):
    event.context.kind==='account'?actor.permissions.includes('accounts'):true;
}
function policyText(value:unknown):string|null{
  if(value===undefined||value===null)return null;if(typeof value==='bigint'||typeof value==='number'||typeof value==='boolean'||typeof value==='string')return String(value).slice(0,512);
  if(Array.isArray(value))return value.map(item=>String(item)).join(', ').slice(0,512);
  if(typeof value==='object'&&'numerator'in value&&'denominator'in value)return `${value.numerator}/${value.denominator}`;
  if(typeof value==='object'&&'value'in value&&'unit'in value)return `${value.value} ${value.unit}`;
  return null;
}
function relatedIds(event:DomainEvent):string[]{
  const context=event.context,ids=[event.id,event.operationId,event.subjectId,event.actorId];
  if(context.kind==='job')ids.push(context.jobId,context.clientId,...(context.masterId?[context.masterId]:[]));
  if(context.kind==='repayment')ids.push(context.requestId,context.masterId);
  if(context.kind==='support')ids.push(context.chatId,context.userId,context.basisId);
  if(context.kind==='contact')ids.push(context.requestId,context.userId);
  if(context.kind==='account')ids.push(context.userId);
  if(event.proof?.kind==='repayment')ids.push(...[event.proof.request.agreementId,event.proof.request.receiptId].filter((value):value is string=>value!==null));
  if(event.proof?.kind==='threshold')ids.push(event.proof.masterId);
  return ids;
}
/** Detached information-only view. No operational aggregate may consume it. */
export type AuditReadState = Pick<CoreState,'events'|'policies'|'thresholdHistory'|'deliveries'> & {
  readonly users: Readonly<Record<string,Pick<CoreState['users'][string],'displayName'>>>;
  readonly activeResolutionCases: number;
};
export function auditProjection(state:CoreState,actor:Principal,filter:AuditFilter){
  return auditReadProjection({events:state.events,policies:state.policies,thresholdHistory:state.thresholdHistory,
    deliveries:state.deliveries,users:state.users,activeResolutionCases:Object.values(state.cases).filter(value=>value.status==='admin_resolution_pending').length},actor,filter);
}
export function auditReadProjection(state:AuditReadState,actor:Principal,filter:AuditFilter){
  authorize(actor,'audit');
  requireThat(Number.isSafeInteger(filter.from)&&filter.from>=0&&Number.isSafeInteger(filter.to)&&filter.to>=filter.from&&Number.isSafeInteger(filter.limit)&&filter.limit>=1&&filter.limit<=50&&
    (filter.cursor===null||Number.isSafeInteger(filter.cursor)&&filter.cursor>=0)&&(filter.operation===null||filter.operation.length<=128)&&(filter.identifier===null||filter.identifier.length<=4096)&&
    (filter.status===null||['recorded','pending','unknown','success','failed','eligible','blocked'].includes(filter.status)),'InvalidConfiguration');
  const allowed=state.events.map((event,sequence)=>({event,sequence})).filter(({event})=>available(event,actor));
  const status=(event:DomainEvent)=>typeof event.facts.eligible==='boolean'?event.facts.eligible?'eligible' as const:'blocked' as const:
    event.facts.status==='pending'||event.facts.status==='unknown'||event.facts.status==='success'||event.facts.status==='failed'?event.facts.status:'recorded' as const;
  const rows=allowed.filter(({event,sequence})=>event.at>=filter.from&&event.at<=filter.to&&(filter.cursor===null||sequence<filter.cursor)&&(filter.operation===null||event.type===filter.operation)&&(filter.status===null||status(event)===filter.status)&&(filter.identifier===null||relatedIds(event).includes(filter.identifier))).sort((a,b)=>b.sequence-a.sequence),page=rows.slice(0,filter.limit);
  const summaries=allowed.filter(({event})=>event.at>=filter.from&&event.at<=filter.to),negotiations=summaries.flatMap(({event})=>event.type==='operation:final_application'&&event.proof?.kind==='offer'?[Math.max(0,event.at-event.proof.offer.initialAt)]:[]);
  const responses=summaries.flatMap(({event})=>{if(event.type!=='operation:cancellation_response'||event.context.kind!=='job')return [];const jobId=event.context.jobId,requestId=event.proof?.kind==='cancellation'?event.proof.request.id:null,request=state.events.findLast(value=>value.type==='cancellation_requested'&&value.at<=event.at&&value.context.kind==='job'&&value.context.jobId===jobId&&(!requestId||state.events.some(source=>source.operationId===value.operationId&&source.proof?.kind==='cancellation'&&source.proof.request.id===requestId)));return request?[Math.max(0,event.at-request.at)]:[];});
  return {rows:page.map(({event,sequence})=>{
    const changes:{field:string;before:string|null;after:string|null}[]=[];
    if(event.proof?.kind==='policy'){
      const current=event.proof.policy,initial=state.events.find(value=>value.proof?.kind==='policy'&&value.proof.initial)?.proof;
      // Reconstruct the state confirmed before this action, not later backdated revisions.
      const known=[...(initial?.kind==='policy'?initial.initial??[]:[]),...state.events.slice(0,sequence).flatMap(value=>value.proof?.kind==='policy'?[value.proof.policy]:[])];
      const previous:Policy|undefined=known.filter(value=>value.effectiveAt<=event.at).sort((a,b)=>b.effectiveAt-a.effectiveAt)[0];
      for(const field of Object.keys(current) as (keyof Policy)[]){const before=policyText(field==='repaymentRoutes'&&previous?repaymentRoutes(previous):previous?.[field]),after=policyText(field==='repaymentRoutes'?repaymentRoutes(current):current[field]);if(before!==after)changes.push({field,before,after});}
    }
    if(event.proof?.kind==='threshold'){
      const masterId=event.proof.masterId,history=state.thresholdHistory.filter(value=>value.masterId===masterId),index=history.findIndex(value=>value.version===event.operationId);
      const policy=state.policies.find(policy=>policy.version===event.policyVersion),previous=index>0?history[index-1]!.amount:null;
      const known=index>=0&&Boolean(policy);
      changes.push({field:'individualDebtThreshold',before:policyText(index>0&&previous!==null?previous:known?policy!.globalDebtThreshold:null),after:policyText(event.proof.amount??policy?.globalDebtThreshold)});
      changes.push({field:'thresholdSource',before:known?previous===null?'global':'individual':null,after:event.proof.amount===null?'global':'individual'});
    }
    if(event.type==='operation:administrative_access')for(const field of ['Permissions','Active','Revision','Seats','CredentialVersion','SettingsEnabled']){
      let before=event.facts[`old${field}`],after=event.facts[`new${field}`];if(before===undefined&&after===undefined)continue;
      if(field==='Permissions'){
        const permissions=(value:unknown)=>{try{const list=typeof value==='string'?JSON.parse(value):null;return Array.isArray(list)&&list.every(item=>typeof item==='string'&&/^[a-z_]{1,32}$/.test(item))?list.join(', '):null;}catch{return null;}};
        before=permissions(before);after=permissions(after);
      }
      changes.push({field,before:policyText(before),after:policyText(after)});
    }
    const closure=event.context.kind==='repayment'&&['debt_repayment_closed','operation:close_repayment'].includes(event.type)?state.events.find(value=>value.type==='debt_repayment_closed'&&value.operationId===event.operationId&&value.context.kind==='repayment'&&event.context.kind==='repayment'&&value.context.requestId===event.context.requestId):null;
    const reason=typeof closure?.facts.reason==='string'?closure.facts.reason:typeof event.facts.reason==='string'&&['eligible','anchor_missing','before_deadline','legal_restriction','insufficient_funds','declined','unavailable','unspecified'].includes(event.facts.reason)?event.facts.reason:null;
    const details:{field:string;value:string}[]=[],add=(field:string,value:unknown)=>{if(typeof value==='string'||typeof value==='number'||typeof value==='bigint')details.push({field,value:String(value)});};
    if(event.proof?.kind==='threshold'){add('professional',event.proof.masterId);const name=state.users[event.proof.masterId]?.displayName;if(name)add('counterpartName',name);}
    if(event.context.kind==='job'){add('jobIdentifier',event.context.jobId);add('customer',event.context.clientId);if(event.context.masterId)add('professional',event.context.masterId);}
    if(event.context.kind==='support'){add('supportChat',event.context.chatId);add('identifier',event.context.basisId);add('actor',event.context.userId);}
    if(event.context.kind==='repayment'){
      add('repayment',event.context.requestId);add('professional',event.context.masterId);
      const source=event.proof?.kind==='repayment'?event:state.events.find(value=>value.operationId===event.operationId&&value.proof?.kind==='repayment');
      if(source?.proof?.kind==='repayment'){const {request,receipt}=source.proof;add('requestedAmount',request.amount);if(request.agreedAmount!==null)add('agreedAmount',request.agreedAmount);if(request.method)add('policyRepaymentRoutes',request.method);if(request.agreementId)add('agreementIdentifier',request.agreementId);if(receipt){add('receivedAmount',receipt.amount);add('receipt',receipt.id);add('actor',receipt.actorId);add('processedAt',receipt.receivedAt);if(receipt.basis){add('receivingBasis',receipt.basis.kind);if(receipt.basis.reference)add('receivingReference',receipt.basis.reference);if(receipt.basis.channel)add('receivingChannel',receipt.basis.channel);}}else add('fundsNotReceived','not_received');}
    }
    if(event.type==='operation:administrative_access'){add('operationType',event.facts.action);if(typeof event.facts.after==='string'){try{const delegation=JSON.parse(event.facts.after);if(delegation){add('permissions',Array.isArray(delegation.permissions)?delegation.permissions.join(', '):'');if(delegation.expiresAt!==null)add('delegationUntil',delegation.expiresAt);}}catch{/* Only the allowlisted delegation shape is displayed. */}}}
    const level=event.facts.actorLevel==='superadmin'||event.facts.actorLevel==='administrator'?event.facts.actorLevel:null;
    return {sequence,id:event.id,type:event.type,operationId:event.operationId,subjectId:event.subjectId,actorId:event.actorId,role:event.actorRole,level,at:event.at,policyVersion:event.policyVersion,status:status(event),reason,changes,details,deliveries:Object.values(state.deliveries).filter(value=>value.eventId===event.id).map(delivery=>notificationDeliveryView(delivery,state.events))};
  }),nextCursor:rows.length>filter.limit?page.at(-1)!.sequence:null,operations:[...new Set(allowed.map(({event})=>event.type))].sort(),summary:{activeResolutionCases:actor.permissions.includes('resolution')?state.activeResolutionCases:null,negotiationSamples:negotiations.length,negotiationTotalSeconds:negotiations.reduce((a,b)=>a+b,0),cancellationSamples:responses.length,cancellationTotalSeconds:responses.reduce((a,b)=>a+b,0)}};
}
