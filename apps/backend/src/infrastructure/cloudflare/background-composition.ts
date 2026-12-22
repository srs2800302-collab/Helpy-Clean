import { BackgroundRunner } from '../../application/background-runner.js';
import { DomainCore } from '../../application/domain-core.js';
import type { CorePorts } from '../../application/domain-core.js';
import { failure, success } from '../../domain/core.js';
import { D1BackgroundProgress } from '../d1/d1-background-progress.js';
import type { Database } from '../d1/d1-atomic-repository.js';
import { D1AtomicRepository,withinRepositoryAdmission } from '../d1/d1-atomic-repository.js';
import { readBackgroundDeadlines,readBackgroundReadiness,witnessExistingTranslation,witnessReadyTranslation } from '../d1/d1-background-readiness.js';
import { D1RecipientLocales } from '../d1/d1-recipient-locales.js';
import { D1PhotoMetadataStore } from '../d1/d1-photo-metadata-store.js';
import { PaymentExecution } from '../../application/payment-execution.js';
import { D1FinancialDispatch } from '../d1/d1-financial-dispatch.js';
import { financialIdentity } from '../financial-identity.js';
import { MediaRetentionExecution,retentionAssessment,retentionScope } from '../../application/media-retention.js';
import type { PhotoLifecyclePort,PhotoObjectStorePort } from '../../application/photo-ports.js';
import { checked } from '../../domain/core.js';
import type { BackgroundCheckpoint,BackgroundTask } from '../../application/background-runner.js';
import { effectivePolicy } from '../../domain/policy.js';
import { BackgroundTranslations,currentRecipientLocale } from '../../application/background-translations.js';
import type {RecipientLocalePort} from '../../application/ports.js';
import {pushChannel} from '../../application/ports.js';
import {notificationPreference} from '../../application/invariants.js';
import {notificationApplicable} from '../../application/notification-resource.js';
import {notificationTypes,own} from '../../domain/core.js';
import {discoverPush} from '../../application/device-push.js';

/** Its capability is private to this composition, never part of HTTP auth. */
export function composeBackground(ports: CorePorts, db: Database, maxTasks: number, financialKey?:string,media?:{metadata:PhotoLifecyclePort;objects:PhotoObjectStorePort},recipientLocales?:RecipientLocalePort): BackgroundRunner {
  const capability = crypto.randomUUID();
  const core = new DomainCore({ ...ports, auth: {
    async authenticate(token) { return token === capability ? success({ userId: 'helpy-background', role: 'admin' as const, permissions: ['scheduler','communication_purge','payment_execution','retention_evaluation'] }) : failure('Unauthorized'); },
    async verifyClaim() { return failure('ContactUnverified'); },
    ...(ports.auth.notificationEmail?{notificationEmail:(id:string)=>ports.auth.notificationEmail!(id)}:{}),
  } });
  const repository=ports.repository;
  const d1=repository instanceof D1AtomicRepository&&repository.db===db?repository:null;
  const identify=async(scope:string)=>{
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
  };
  const mediaLifecycleIndex=media?.metadata instanceof D1PhotoMetadataStore&&media.metadata.uses(db);
  const retention=media?new MediaRetentionExecution(ports.repository,media.metadata,media.objects,ports.legalRetention,ports.clock,identify,
    d1&&mediaLifecycleIndex?async({photo})=>{
      const ref=photo.businessRef;
      return await d1.operationTransaction({kind:'retention',mediaId:photo.id,...(ref.kind==='job'?{jobId:ref.id}:ref.kind==='chat'?{chatId:ref.id}:{attachmentSetId:ref.id})})??repository;
    }:undefined):null;
  const translations=ports.translationWork?new BackgroundTranslations(ports.repository,ports.clock,ports.translationWork,identify,async(messageId,userId,role,target)=>{
    const token=crypto.randomUUID();
    const reader=new DomainCore({...ports,auth:{async authenticate(candidate){
      if(candidate!==token)return failure('Unauthorized');
      try{const scope=await ports.repository.operationTransaction?.({kind:'translation',messageId,actorId:userId,role});
        const state=await (scope??ports.repository).read(),event=state.events.find(value=>value.type==='chat_message'&&value.subjectId===messageId),known=await currentRecipientLocale(state,userId,role,recipientLocales);
        if(!known.ok)return failure('RepositoryUnavailable');
        const locale=known.value;
        if(role==='admin'&&!(await ports.directory.admins('support')).includes(userId))return failure('Unauthorized');
        return locale===target&&event?.recipients.includes(userId)&&event.recipientRoles[userId]===role?success({userId,role,permissions:role==='admin'?['support']:[]}):failure('Unauthorized');
      }catch{return failure('RepositoryUnavailable');}
    },async verifyClaim(){return failure('Unauthorized');}}});
    return reader.translateMessage(token,messageId,target);
  },30,3,recipientLocales,d1?async(value,original)=>{if(await d1.hasOperationSchema())await witnessReadyTranslation(d1,value,original);}:undefined):null;
  const options={media:!!retention,mediaLifecycleIndex,translations:!!translations,pushNotBefore:ports.notifications.push?.provider.notBefore??null};
  const readDeadlines=d1 ? async (now:number,channels:readonly string[])=>
    await d1.hasOperationSchema()?null:readBackgroundDeadlines(d1,now,channels,options) : undefined;
  const execute=(id:string,command:Parameters<DomainCore['execute']>[2])=>core.execute(capability,id,command);
  const dispatch=(id:string,eventId:string,recipientId:string,channel:string)=>core.dispatchNotification(capability,eventId,recipientId,channel,id);
  const retentionTask=async(factId:string,load:()=>Promise<Awaited<ReturnType<typeof repository.read>>>):Promise<BackgroundTask>=>{
    const id=await identify(JSON.stringify(['retention-candidate',factId]));
    return {id,run:async()=>{
      const state=await load(),policy=effectivePolicy(state.policies,ports.clock.now(),state.events);
      const assessment=checked(()=>retentionAssessment(state,factId,ports.clock,ports.legalRetention));
      const operation=await identify(JSON.stringify(['retention',factId,policy.version,assessment.ok?assessment.value:assessment.error.code]));
      const key=`background:${operation}`;
      if(repository.receiptHint){const old=await repository.receiptHint(key);if(!old.ok)return old;if(old.value)return success('skipped');}
      else if(state.events.some(event=>event.operationId===key))return success('skipped');
      return execute(key,{type:'evaluate_retention',factId});
    }};
  };
  const readCandidates=d1?async(now:number,channels:readonly string[],checkpoint?:BackgroundCheckpoint)=>{
    if(!await d1.hasOperationSchema())return null;
    // The translation lane already searches retained sources. A separate
    // absence probe bills that lookup again on every pass with live text.
    const locales=translations?(recipientLocales instanceof D1RecipientLocales&&recipientLocales.uses(db)?await recipientLocales.all():recipientLocales===undefined?[]:null):null;
    const candidates=await readBackgroundReadiness(d1,now,channels,{...options,
      traversal:{capacity:maxTasks,...(checkpoint?.window?{window:checkpoint.window}:{}),...(checkpoint?.admission===undefined?{}:{admission:checkpoint.admission})},
      ...(locales===null?{}:{translationFilter:{locales,providerVersion:ports.translationWork?.fingerprintVersion==='sha256-utf8-v1'?ports.translationWork.providerVersion:null}})});
    const tasks:BackgroundTask[]=[];
    if(translations)for(const {eventId,messageId,recipientId,target} of candidates.translations){
      if(target&&ports.translationWork&&await witnessExistingTranslation(d1,messageId,target,ports.translationWork))continue;
      const scoped=await d1.operationTransaction({kind:'translation',messageId,actorId:recipientId});
      const state=await (scoped??repository).read();
      tasks.push(...await translations.discover(state,{eventId,recipientId,...(target?{target}:{})}));
    }
    for(const factId of candidates.retention)tasks.push(await retentionTask(factId,async()=>{
      const scope=retentionScope(factId);
      return (scope?await d1.operationTransaction(scope)??repository:repository).read();
    }));
    for(const photoId of candidates.media){const id=await identify(JSON.stringify(['media-retention',photoId]));tasks.push({id,run:()=>retention!.run(photoId)});}
    for(const {jobId,assignmentId} of candidates.purge){
      const id=await identify(JSON.stringify(['communication-purge',jobId,assignmentId]));tasks.push({id,run:()=>execute(`background:${id}`,{type:'purge_chat_content',jobId})});
    }
    for(const {eventId,recipientId,channel,deliveryId} of candidates.notifications){
      const state=await (await d1.operationTransaction({kind:'delivery',actorId:recipientId,eventId,channel,...(deliveryId===null?{}:{deliveryId})})??repository).read();
      const event=state.events.find(record=>record.id===eventId),role=event&&own(event.recipientRoles,recipientId);
      if(!event||!role||!event.recipients.includes(recipientId))continue;
      const delivery=deliveryId===null?undefined:own(state.deliveries,deliveryId),recover=delivery?.channel===pushChannel&&delivery.status==='pending';
      if(!recover){
        const preference=notificationPreference(state,recipientId,role,channels);
        if(!channels.includes(channel)||!preference.channels.includes(channel)||!preference.eventTypes.includes(event.type as typeof notificationTypes[number])||
          channel===pushChannel&&!discoverPush(ports,state,event,recipientId,delivery)||delivery&&['delivered','accepted','unknown'].includes(delivery.status)||
           delivery?.status!=='pending'&&!notificationApplicable(state,event,recipientId,now))continue;
        if(delivery&&(delivery.status==='pending'||delivery.status==='failed')){
          const bound=state.events.find(record=>record.type==='operation:notification_bound'&&record.subjectId===delivery.id)?.facts;
          if(bound&&typeof bound.maxAttempts==='number'&&typeof bound.retrySeconds==='number'){
            if(delivery.status==='failed'){
              const failed=state.events.findLast(record=>record.type==='operation:notification_result'&&record.subjectId===delivery.id&&record.facts.attempt===delivery.attempt&&record.facts.status==='failed');
              if(bound.safeRetry===false||delivery.attempt>=bound.maxAttempts||failed&&now<failed.at+bound.retrySeconds)continue;
            }else{
              const polls=state.events.filter(record=>record.type==='operation:notification_reconcile'&&record.subjectId===delivery.id&&record.facts.attempt===delivery.attempt);
              if(bound.reconciliation===false||polls.length>=bound.maxAttempts||polls.length&&now<polls.at(-1)!.at+bound.retrySeconds)continue;
            }
          }
        }
      }
      const base=await identify(JSON.stringify(['notification',eventId,recipientId,role,channel]));
      const id=delivery?await identify(JSON.stringify(['notification-attempt',base,delivery.attempt,delivery.status])):base;
      tasks.push({id,run:()=>dispatch(deliveryId??`background:${base}`,eventId,recipientId,channel)});
    }
    const reminders=[];
    for(const jobId of candidates.reminders){
      const scoped=await d1.operationTransaction({kind:'job',jobId});
      reminders.push({jobId,state:await (scoped??repository).read()});
    }
    return {deadlines:candidates.deadlines,financial:candidates.financial,work:tasks,reminders,legacyReceipts:candidates.legacyReceipts,
      ...(candidates.window?{window:candidates.window}:{})};
  }:undefined;
  return new BackgroundRunner(ports.repository, ports.clock, new D1BackgroundProgress(db), identify, (id, command) => core.execute(capability, id, command), maxTasks, {
    channels: () => ports.notifications.supportedChannels,
    dispatch: (id, eventId, recipientId, channel) => core.dispatchNotification(capability, eventId, recipientId, channel, id),
    candidate: (state,event,recipient,channel,delivery) => channel!==pushChannel||discoverPush(ports,state,event,recipient,delivery),
  },new PaymentExecution(ports.repository,ports.payments,new D1FinancialDispatch(db),ports.clock,financialIdentity(financialKey),()=>crypto.randomUUID(),(id,command)=>core.execute(capability,id,command)),{
    async discover(state){
      const tasks:BackgroundTask[]=[...await translations?.discover(state)??[]],policy=effectivePolicy(state.policies,ports.clock.now(),state.events);
      if(!media)return tasks;
      const evaluations=new Set(state.events.filter(event=>event.type==='operation:evaluate_retention').map(event=>`audit:${event.id}`));
      const operations=new Set(state.events.map(event=>event.operationId));
      for(const factId of Object.keys(state.retention)){
        const fact=state.retention[factId]!;
        if(fact.deadline===null||fact.deadline>ports.clock.now()||evaluations.has(factId))continue;
        const id=await identify(JSON.stringify(['retention-candidate',factId]));
        tasks.push({id,run:async()=>{
          const assessment=checked(()=>retentionAssessment(state,factId,ports.clock,ports.legalRetention));
          const operation=await identify(JSON.stringify(['retention',factId,policy.version,assessment.ok?assessment.value:assessment.error.code]));
          if(operations.has(`background:${operation}`))return success('skipped' as const);
          return core.execute(capability,`background:${operation}`,{type:'evaluate_retention',factId});
        }});
      }
      for(const photoId of retention!.tasks(state)){const id=await identify(JSON.stringify(['media-retention',photoId]));tasks.push({id,run:()=>retention!.run(photoId)});}
      return tasks;
    },
  },ports.diagnostics,readDeadlines,readCandidates,d1?withinRepositoryAdmission:undefined);
}
