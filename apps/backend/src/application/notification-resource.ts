import {compoundId,sameFact} from '../domain/provenance.js';
import {discardedChat} from '../domain/messaging.js';
import {acceptingOffers} from '../domain/marketplace.js';
import type { DomainEvent,Timer } from '../domain/core.js';
import type { NotificationPayload } from './ports.js';
import type {CoreState,Delivery} from './ports.js';
import {pushChannel} from './ports.js';
import {pushTargetViews} from './device-push.js';

export function notificationResource(notification:DomainEvent, exactChat=false):NotificationPayload['resource']{
  if(notification.type==='feedback_received')return {kind:'feedback',id:notification.subjectId};
  const context=notification.context;
  if(exactChat&&notification.type==='chat_message'&&context.kind==='job'){
    return typeof notification.facts.chatId==='string'?{kind:'chat',id:notification.facts.chatId}:null;
  }
  return context.kind==='job'?{kind:'job',id:context.jobId}:context.kind==='support'?{kind:'support',id:context.chatId}:
     context.kind==='repayment'?{kind:'repayment',id:context.requestId}:context.kind==='contact'?{kind:'contact',id:context.requestId}:context.kind==='account'?{kind:'account',id:context.userId}:null;
}
export const importantAdministrativeEvents=['contact_requested','debt_repayment_requested','resolution_opened','inactivity_threshold_reached'] as const;
export function administrativeNotificationPermissions(type:string):readonly string[]{return type==='debt_repayment_requested'?['finance','support']:type==='resolution_opened'||type==='inactivity_threshold_reached'?['resolution']:['support'];}
export function notificationDeliveryView(delivery:Delivery,events:readonly DomainEvent[]=[]){
  const result=events.findLast(record=>record.type==='operation:notification_result'&&record.subjectId===delivery.id&&record.facts.attempt===delivery.attempt&&record.facts.status===delivery.status);
  const targets=delivery.channel===pushChannel?[...pushTargetViews(delivery,events).values()].map(({id,attempt,status})=>({id,attempt,status})):undefined;
  return {id:delivery.id.length<=256?delivery.id:'[bounded delivery]',recipientId:delivery.recipientId,resultAt:result?.at??null,channel:delivery.channel,recipientRole:delivery.recipientRole,attempt:delivery.attempt,status:delivery.status,...(targets?{targets}:{})};
}

/** Historical reminder events remain in Inbox/audit, but cannot trigger obsolete
 * external reminders. The exact persisted timer generation must still be current.
 */
export function inactivityGeneration(state:CoreState,jobId:string):string|null {
  const id=compoundId('inactivity_threshold',jobId,jobId);
  return state.events.findLast(record=>record.timers.some(fact=>fact.id===id))?.id??null;
}

export function notificationApplicable(state:CoreState,event:DomainEvent,recipientId:string,now:number):boolean{
  const {type,context}=event;
  if(type==='contact_requested')return context.kind==='contact'&&state.supportRequests?.[context.requestId]?.status==='pending';
  if(type==='debt_repayment_requested')return context.kind==='repayment'&&state.repayments[context.requestId]?.status==='requested';
  if(type==='resolution_opened')return context.kind==='job'&&state.cases[state.jobs[context.jobId]?.resolutionId??'']?.status==='admin_resolution_pending';
  if(type==='inactivity_threshold_reached'){
    const job=context.kind==='job'?state.jobs[context.jobId]:null;
    return !!job&&!!job.inactivityThreshold&&['assigned','working','client_accepted'].includes(job.state)&&job.inactivityThreshold.deadline===event.facts.deadline&&(typeof event.facts.timerGeneration==='string'?inactivityGeneration(state,job.id)===event.facts.timerGeneration:job.inactivityThreshold.startedAt<=event.at)&&now>=job.inactivityThreshold.deadline&&(!job.resolutionId||state.cases[job.resolutionId]?.status==='admin_resolution_pending');
  }
  if(type==='chat_message'){
    const message=state.messages[event.subjectId],thread=message&&state.threads[message.chatId];
    if(!message||!thread)return false;
    return thread.context.type!=='job'||!discardedChat(thread,state.events);
  }
  if(type!=='negotiation_reminder'&&type!=='cancellation_reminder'&&type!=='inactivity_reminder')return true;
  if(context.kind!=='job')return false;
  const job=state.jobs[context.jobId];
  if(!job)return false;
  let timer:Timer|null, ownerId:string;
  if(type==='negotiation_reminder'){
    const thread=state.threads[event.subjectId];
    if(job.state!=='published'||!thread||thread.mode!=='temporary'||thread.waitingFor!==recipientId||
      !Object.values(job.offers).some(offer=>offer.chatId===thread.id&&offer.state==='open')||
      !(acceptingOffers(job,now)||thread.protected))return false;
    timer=thread.reminder;ownerId=thread.id;
  }else if(type==='cancellation_reminder'){
    const request=job.cancellation;
    if(!request||!['assigned','working'].includes(job.state)||request.response!==null||request.workStopped!==null||request.classification==='false_call'||
      now>=request.responseTimer.deadline||job.resolutionId&&state.cases[job.resolutionId]?.status!=='admin_resolution_pending'||
      recipientId!==(request.initiator===job.clientId?job.selectedMasterId:job.clientId))return false;
    timer=request.reminder;ownerId=request.id;
  }else{
    if(!['assigned','working','client_accepted'].includes(job.state)||
      recipientId!==job.selectedMasterId&&(job.state==='client_accepted'||recipientId!==job.clientId))return false;
    timer=job.inactivityReminder;ownerId=job.id;
  }
  if(!timer||now>=timer.deadline)return false;
  const timerId=compoundId(type,job.id,ownerId);
  const latest=state.events.findLast(record=>record.timers.some(fact=>fact.id===timerId));
  return latest?.type==='operation:reminders'&&latest.operationId===event.operationId&&
    latest.timers.some(fact=>fact.id===timerId&&sameFact(fact.value,timer));
}
