import { unreadInboxIds } from './notification-read.js';
import { authorize, checked, notificationTypes, visibleNotification, own, requireThat } from '../domain/core.js';
import type { Principal } from '../domain/core.js';
import type { CoreState } from './ports.js';
import { discardedChat } from '../domain/messaging.js';
import type { Job } from '../domain/marketplace.js';
import * as Integrity from './invariants.js';
import { administrativeNotificationPermissions, importantAdministrativeEvents, notificationApplicable, notificationDeliveryView, notificationResource } from './notification-resource.js';

/** Localized catalog labels contain no address or private job details. */
export function jobNotificationLabels(state:CoreState,job:Job|null){
  if(!job?.snapshot)return [];
  const snapshot=job.snapshot,labels=Integrity.catalogByKey(state,snapshot.catalogKey,'published');
  return ['th','ru','en'].map(locale=>({locale,text:[...new Set(snapshot.items.map(item=>{
    const scenario=labels.scenarios.find(value=>value.id===item.scenarioId),entity=labels.entities.find(value=>value.id===item.entityId);
    return [entity?.title,scenario?.title].flatMap(id=>id?[labels.texts.find(value=>value.id===id)?.editions[locale]?.text??'']:[]).filter(Boolean).join(' · ');
  }))].join('; ')}));
}

function inboxResource(state:CoreState,actor:Principal,event:CoreState['events'][number]){
  const resource=notificationResource(event),context=event.context;
  if(resource?.kind==='feedback'){
    const permitted=checked(()=>feedbackForRecipient(state,actor,resource.id));
    if(!permitted.ok)return {...resource,available:false};
    const {feedback,source}=permitted.value;
    return {...resource,available:true,authorId:feedback.authorId,authorName:own(state.users,feedback.authorId)?.displayName??null,
      ...(source.actorRole==='client'||source.actorRole==='master'?{authorRole:source.actorRole}:{})};
  }
  if(resource&&context.kind==='contact'){
    const request=Integrity.supportRequestById(state,context.requestId);
    if(actor.role==='admin'&&actor.permissions.includes('support')||actor.userId===request.userId&&actor.role===request.userRole)return {...resource,authorId:request.userId,authorRole:request.userRole,authorName:own(state.users,request.userId)?.displayName??null};
  }
  if(resource&&context.kind==='repayment'){
    const request=Integrity.repaymentById(state,context.requestId);
    if(actor.role==='admin'&&(actor.permissions.includes('support')||actor.permissions.includes('finance'))||actor.role==='master'&&actor.userId===request.masterId)return {...resource,authorId:request.masterId,authorRole:'master' as const,authorName:own(state.users,request.masterId)?.displayName??null,amount:request.amount};
  }
  if(!resource||context.kind!=='job')return resource;
  const job=own(state.jobs,context.jobId);
  if(!job||job.clientId!==context.clientId)return resource;
  const message=event.type==='chat_message'?own(state.messages,event.subjectId):null;
  const messageThread=message?own(state.threads,message.chatId):null;
  const masterId=messageThread?.context.type==='job'&&messageThread.context.jobId===job.id
    ?messageThread.context.masterId:context.masterId;
  const offer=masterId?own(job.offers,masterId):null;
  const thread=offer?own(state.threads,offer.chatId):null;
  const paired=Boolean(masterId&&(job.selectedMasterId===masterId||thread?.context.type==='job'&&thread.context.jobId===job.id&&thread.context.masterId===masterId&&!discardedChat(thread,state.events)));
  const client=actor.role==='client'&&actor.userId===job.clientId;
  const master=actor.role==='master'&&actor.userId===masterId&&paired;
  const admin=actor.role==='admin'&&actor.permissions.includes('resolution');
  const publicJob=actor.role==='master'&&event.type==='job_published'&&job.state==='published'&&!job.excludedMasters.includes(actor.userId);
  if(!client&&!master&&!admin&&!publicJob)return resource;
  const counterpartId=client&&paired?masterId:master?job.clientId:null;
   const chatEvents=['initial_offer_sent','price_adjustment_requested','price_adjustment_approved','price_adjustment_rejected','final_application_sent','chat_closed','negotiation_reminder'];
   const linked=messageThread??(chatEvents.includes(event.type)?thread:null);
   const chatId=linked?.context.type==='job'&&linked.context.jobId===job.id&&linked.context.masterId===masterId&&!discardedChat(linked,state.events)&&
     (client&&linked.context.clientId===actor.userId||master&&linked.context.masterId===actor.userId)?linked.id:null;
  return {...resource,jobLabels:jobNotificationLabels(state,job),chatId,
    counterpartId,counterpartName:counterpartId?own(state.users,counterpartId)?.displayName??null:null,
    counterpartRole:counterpartId?(client?'master':'client'):null};
}

export function feedbackForRecipient(state:CoreState,actor:Principal,id:string){
  authorize(actor,'support');const feedback=own(state.feedback,id);requireThat(feedback,'NotFound');
  requireThat(Object.keys(feedback).length===4&&feedback.id===id&&typeof feedback.original==='string'&&typeof feedback.authorId==='string'&&Number.isSafeInteger(feedback.at),'InvalidReference');
  const sources=state.events.filter(event=>event.type==='feedback_received'&&event.subjectId===id);
  requireThat(sources.length===1,'InvalidReference');const source=sources[0]!;
  requireThat(source.actorId===feedback.authorId&&source.at===feedback.at,'InvalidReference');
  requireThat(source.recipients.includes(actor.userId)&&source.recipientRoles[actor.userId]==='admin','Unauthorized');
  return {feedback,source};
}

export interface InboxFilter {readonly cursor:string|null;readonly limit:number;readonly audience?:string;readonly employeeId?:string|null;readonly from?:number;readonly to?:number;readonly eventType?:string|null;readonly needsAction?:boolean;readonly unreadOnly?:boolean}
export function platformInbox(state:CoreState,actor:Principal,input:InboxFilter,messages:readonly CoreState['inbox'][string][],now:number){
  requireThat(Number.isSafeInteger(input.limit)&&input.limit>=1&&input.limit<=50&&
    (input.from===undefined||Number.isSafeInteger(input.from)&&input.from>=0)&&
    (input.to===undefined||Number.isSafeInteger(input.to)&&input.to>=(input.from??0)), 'InvalidConfiguration');
  const processedCache=new Map<string,CoreState['events'][number]|undefined>();
  const processedFor=(event:CoreState['events'][number])=>{
    const cached=processedCache.get(event.id);if(cached!==undefined||processedCache.has(event.id))return cached;
    const processed=state.events.findLast(record=>{
      if(record.actorRole!=='admin'||record.at<event.at)return false;
      if(event.type==='contact_requested')return event.context.kind==='contact'&&record.type==='operation:support'&&record.context.kind==='support'&&record.context.basis==='contact'&&record.context.basisId===event.context.requestId&&record.context.userId===event.context.userId;
      if(event.type==='debt_repayment_requested')return event.context.kind==='repayment'&&['operation:agree_repayment','operation:receive_repayment','operation:close_repayment'].includes(record.type)&&record.proof?.kind==='repayment'&&record.proof.request.id===event.context.requestId&&record.proof.request.masterId===event.context.masterId;
      if(event.context.kind!=='job'||record.type!=='operation:decide_resolution'||record.proof?.kind!=='resolution'||record.proof.resolution.jobId!==event.context.jobId)return false;
      if(event.type==='resolution_opened')return record.proof.resolution.id===event.subjectId;
      const jobId=event.context.jobId;
      if(event.type==='inactivity_threshold_reached'){
        const origin=state.events.slice(0,state.events.indexOf(record)).findLast(value=>value.timers.some(timer=>timer.kind==='inactivity_threshold'&&value.context.kind==='job'&&value.context.jobId===jobId));
        return event.facts.timerGeneration===origin?.id;
      }
      return false;
    });
    processedCache.set(event.id,processed);return processed;
  };
  const oversight=input.audience==='staff';
  requireThat(!oversight||actor.role==='admin'&&actor.administrativeLevel==='superadmin','Unauthorized');
  requireThat(input.audience===undefined||['mine','staff'].includes(input.audience),'InvalidConfiguration');
  requireThat(!input.employeeId||oversight,'Unauthorized');
  requireThat(!input.unreadOnly || actor.role === 'client' || actor.role === 'master', 'Unauthorized');
  const unread = input.unreadOnly ? unreadInboxIds(state,actor) : null;
  const scope=JSON.stringify([actor.userId,actor.role,input.audience??'mine',input.employeeId??null,input.from??null,input.to??null,input.eventType??null,input.needsAction??false,...(unread?['unread']:[])]);
  type Cursor={scope:string;at:number;id:string};let cursor:Cursor|null=null;
  if(input.cursor){try{cursor=JSON.parse(input.cursor) as Cursor;}catch{requireThat(false,'InvalidConfiguration');}requireThat(cursor&&cursor.scope===scope&&Number.isSafeInteger(cursor.at)&&typeof cursor.id==='string','InvalidConfiguration');}
  const events=state.events.filter(record=>notificationTypes.includes(record.type as typeof notificationTypes[number])&&record.type!=='inbox_message'&&visibleNotification(record.type,actor.role))
    .filter(record=>oversight?record.recipients.some(id=>record.recipientRoles[id]==='admin'&&(!input.employeeId||id===input.employeeId)):record.recipients.includes(actor.userId)&&record.recipientRoles[actor.userId]===actor.role)
    .filter(record=>oversight||actor.role!=='admin'||administrativeNotificationPermissions(record.type).some(permission=>actor.permissions.includes(permission)))
    .filter(record=>(input.from===undefined||record.at>=input.from)&&(input.to===undefined||record.at<=input.to)&&(!input.eventType||record.type===input.eventType)&&(!input.needsAction||importantAdministrativeEvents.some(type=>type===record.type)&&notificationApplicable(state,record,actor.userId,now)&&!processedFor(record)));
  const rows=[...events.filter(event=>!unread||unread.eventIds.has(event.id)).map(event=>({id:`event:${event.id}`,at:event.at,event})),...(oversight?[]:messages.filter(message=>(!unread||unread.inboxIds.has(message.id))&&(input.from===undefined||message.at>=input.from)&&(input.to===undefined||message.at<=input.to)&&!input.needsAction&&(!input.eventType||input.eventType==='inbox_message')).map(message=>({id:`message:${message.id}`,at:message.at,message})))].sort((a,b)=>b.at-a.at||(a.id<b.id?1:a.id>b.id?-1:0))
    .filter(row=>!cursor||row.at<cursor.at||row.at===cursor.at&&row.id<cursor.id);
  const page=rows.slice(0,input.limit);
  const deliveriesByEvent=new Map<string,CoreState['deliveries'][string][]>();
  for(const delivery of Object.values(state.deliveries))if(delivery.recipientRole===actor.role&&(oversight||delivery.recipientId===actor.userId))deliveriesByEvent.set(delivery.eventId,[...deliveriesByEvent.get(delivery.eventId)??[],delivery]);
  return {events:page.flatMap(row=>{
    if(!('event'in row))return [];const event=row.event,processed=processedFor(event);
    const status=event.facts.status;
    const resource=inboxResource(state,actor,event);
    return [{id:event.id,type:event.type,at:event.at,resource,status:status==='pending'||status==='unknown'||status==='success'||status==='failed'?status:null,
      deliveries:(deliveriesByEvent.get(event.id)??[]).map(delivery=>notificationDeliveryView(delivery,state.events)),
      recipients:oversight?event.recipients.filter(id=>event.recipientRoles[id]==='admin'):[actor.userId],actionRequired:!processed&&importantAdministrativeEvents.some(type=>type===event.type)&&notificationApplicable(state,event,actor.userId,now),processedBy:processed?.actorId??null,processedAt:processed?.at??null}];
  }),messages:page.flatMap(row=>'message'in row?[row.message]:[]),nextCursor:rows.length>input.limit?JSON.stringify({scope,at:page.at(-1)!.at,id:page.at(-1)!.id}):null,
    employees:oversight?[...new Set(state.events.flatMap(event=>event.recipients.filter(id=>event.recipientRoles[id]==='admin')))].sort():[]};
}
