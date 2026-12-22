import { notificationTypes,visibleNotification } from '../../domain/core.js';
import { effectivePolicy } from '../../domain/policy.js';
import { pushChannel } from '../../application/ports.js';
import { backgroundLanes } from '../../application/background-runner.js';
import type { BackgroundDeadline,BackgroundKey,BackgroundLane,BackgroundWindow } from '../../application/background-runner.js';
import type { FinancialTask } from '../../application/payment-execution.js';
import { backgroundFinancialRetry } from '../../application/payment-execution.js';
import { admittedRepositoryMetadata, repositoryMetadataSql } from './d1-atomic-repository.js';
import type { D1AtomicRepository } from './d1-atomic-repository.js';
import { assertRequestActive } from '../request-execution-context.js';
import { codecVersion } from './d1-codec.js';
import { materializeAddressedEvents, materializePolicies,savedTranslationFromRow } from './d1-projection.js';
import type { RecipientLocaleEntry } from '../../application/ports.js';
import {validateSavedTranslation} from '../../application/saved-translations.js';
import type { SavedTranslation,TranslationWorkConfiguration } from '../../application/saved-translations.js';
import { HISTORICAL_RECEIPT_BATCH_SIZE } from '../../application/repayment-instructions.js';
import type { Row } from './d1-projection.js';
import {duePage,retentionPage} from './d1-due-page.js';

// Select by the codec's tagged key, not the position of a key in the object.
const tagged=(value:string,key:string)=>`(SELECT json_extract(field.value,'$[1]') FROM json_each(${value},'$[1]') AS field WHERE json_extract(field.value,'$[0]')='${key}')`;
const field=(value:string,key:string)=>`json_extract(${tagged(value,key)},'$[1]')`;
const root=(column:string)=>`json_extract(${column},'$.value')`;
const due=(timer:string)=>`${field(timer,'deadline')}<=clock.now`;
const pending=(column:string)=>`(instr(${column},'["status",["string","pending"]]')>0 OR instr(${column},'["status",["string","unknown"]]')>0)`;
const retainedMessage=`photo_ids_payload<>'{"version":1,"value":["null"]}'`;
const pushTypes=notificationTypes.filter(type=>visibleNotification(type,'client')||visibleNotification(type,'master'));
const eventOrigin=(type:string,subject:string)=>`SELECT event_sequence FROM domain_events WHERE type='${type}' AND subject_id=${subject} ORDER BY event_sequence LIMIT 1`;
const jobOrigin=`SELECT MIN(e.event_sequence) FROM p01_event_keys k CROSS JOIN domain_events e ON e.event_id=k.event_id
  WHERE k.kind='context:jobId' AND k.value=items.job_id AND e.type='operation:new_job' AND ${field(root('e.context_payload'),'kind')}='job'`;
const retentionOrigin=(id:string)=>`SELECT MIN(e.event_sequence) FROM p01_event_keys k CROSS JOIN domain_events e ON e.event_id=k.event_id WHERE k.kind='retention:fact' AND k.value=${id}`;
const job=root('j.job_payload'),cancellation=tagged(job,'cancellation'),threshold=tagged(job,'inactivityThreshold');
const latestCycle=`json_extract(${tagged(job,'cycles')},'$[1][#-1]')`;
const publicationTimer=tagged(latestCycle,'countdown'),reservationTimer=tagged(root('fin.reservation_payload'),'countdown');
  const eventContext=root('e.context_payload'),eventFacts=root('e.facts_payload');
const thresholdOrigin=`SELECT origin.event_id FROM p01_event_keys k CROSS JOIN domain_events origin ON origin.event_id=k.event_id
  WHERE k.kind='context:jobId' AND k.value=j.job_id AND ${field(root('origin.context_payload'),'kind')}='job'
    AND EXISTS(SELECT 1 FROM json_each(origin.timers_payload,'$.value[1]') timer WHERE ${field('timer.value','kind')}='inactivity_threshold')
  ORDER BY origin.event_sequence DESC LIMIT 1`;
const reminderResponse=tagged(cancellation,'responseTimer');
const reminders=(indexed:boolean,target=false)=>`SELECT j.job_id FROM jobs AS j,clock
  WHERE j.state IN ('published','reserved','assigned','working','client_accepted') AND j.state<>'reserved' AND (
    (j.state='published' AND EXISTS(
      SELECT 1 FROM offers AS o JOIN chat_threads AS t ON t.chat_id=o.chat_id
       WHERE o.job_id=j.job_id AND o.state='open' AND t.mode='temporary' AND t.waiting_for<>'' AND ${due(root('t.reminder_payload'))}
        AND (t.protected=1 OR ${target?'j.active_due_at':field(publicationTimer,'deadline')} IS NULL OR clock.now<${target?'j.active_due_at':field(publicationTimer,'deadline')})
    )) OR
    (j.state IN ('assigned','working','client_accepted') AND (
      ${due(tagged(job,'inactivityReminder'))} OR (${due(threshold)} AND NOT EXISTS(
        SELECT 1 FROM domain_events AS e WHERE e.type='inactivity_threshold_reached' AND e.subject_id=j.job_id
           AND ${field(eventContext,'kind')}='job' AND ${field(eventContext,'jobId')}=j.job_id AND ${indexed?
             `${field(eventFacts,'timerGeneration')} IS (${target?targetThresholdOrigin:thresholdOrigin})`:`${field(eventFacts,'deadline')}=${field(threshold,'deadline')}`}
      )) OR (
         j.state IN ('assigned','working') AND json_extract(${tagged(cancellation,'response')},'$[0]')='null' AND json_extract(${tagged(cancellation,'workStopped')},'$[0]')='null'
        AND ${field(cancellation,'classification')}<>'false_call'
        AND (j.resolution_id IS NULL OR EXISTS(SELECT 1 FROM resolution_cases AS rc WHERE rc.case_id=j.resolution_id AND rc.status='admin_resolution_pending'))
         AND ((${due(reminderResponse)} AND j.resolution_id IS NULL) OR (${field(reminderResponse,'deadline')}>clock.now AND ${due(tagged(cancellation,'reminder'))}))
      )
    ))
  )`;
const targetThresholdOrigin=`SELECT origin.event_id FROM event_scope k CROSS JOIN domain_events origin ON origin.event_sequence=k.event_sequence
  WHERE k.scope_kind=4 AND k.scope_id=j.job_id AND (k.source_mask & 1)<>0 AND ${field(root('origin.context_payload'),'kind')}='job'
    AND EXISTS(SELECT 1 FROM json_each(origin.timers_payload,'$.value[1]') timer WHERE ${field('timer.value','kind')}='inactivity_threshold')
  ORDER BY k.event_sequence DESC LIMIT 1`;
const maxDeadlines=128;
const deadlines=`SELECT 'publication' AS kind,j.job_id,${field(publicationTimer,'deadline')} AS deadline,
    ${field(latestCycle,'index')} AS cycle_index,${field(publicationTimer,'policyVersion')} AS policy_version,NULL AS master_id
  FROM jobs AS j,clock WHERE j.state IN ('published','reserved','assigned','working','client_accepted') AND j.state='published' AND ${due(publicationTimer)}
  UNION ALL
  SELECT 'reservation',j.job_id,${field(reservationTimer,'deadline')},NULL,NULL,j.selected_master_id
  FROM jobs AS j JOIN job_financials AS fin ON fin.job_id=j.job_id,clock
  WHERE j.state IN ('published','reserved','assigned','working','client_accepted') AND j.state='reserved' AND ${due(reservationTimer)}
  LIMIT ${maxDeadlines+1}`;

const candidateLimit=129;
const deadlineLimit=513;
export interface BackgroundReadiness {
  readonly deadlines:readonly BackgroundDeadline[];
  readonly financial:readonly FinancialTask[];
  readonly retention:readonly string[];
  readonly media:readonly string[];
  readonly purge:readonly {jobId:string;assignmentId:string}[];
  readonly notifications:readonly {eventId:string;recipientId:string;channel:string;deliveryId:string|null}[];
  readonly translations:readonly {messageId:string;eventId:string;recipientId:string;target?:string}[];
  readonly reminders:readonly string[];
  readonly legacyReceipts:readonly string[];
  readonly window?:BackgroundWindow;
}
const requiredText=(value:unknown)=>{if(typeof value!=='string'||!value.trim())throw new Error('Invalid background candidate');return value;};
export async function witnessReadyTranslation(repository:D1AtomicRepository,translation:SavedTranslation,original:string):Promise<boolean>{
  // Check again in the write statement: an intervening redaction, change of
  // cache generation, or transfer fence cannot leave a stale witness.
  const {admission}=await repository.admittedVersion();
  await repository.hasOperationSchema();
  const target=repository.usesEventScope;
  if(target){
    const fingerprint=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),b=>b.toString(16).padStart(2,'0')).join('');
    if(translation.kind!=='message'||translation.sourceFingerprint!==await fingerprint(original)||
      translation.id!==await fingerprint(JSON.stringify(['message',translation.resourceId,translation.target,translation.providerVersion,translation.sourceFingerprint])))return false;
  }
  const result=await repository.db.batch([repository.prepare(`${target?`UPDATE saved_translations SET source_verified=1 WHERE source_verified=0 AND translation_id IN (
    SELECT t.translation_id`:`INSERT OR IGNORE INTO p01_translation_ready(message_id,target,provider_version,translation_id)
    SELECT t.message_id,t.target,t.provider_version,t.translation_id`} FROM saved_translations t JOIN chat_messages m ON m.message_id=t.message_id
    WHERE t.translation_id=? AND t.message_id=? AND t.target=? AND t.provider_version=? AND t.claim_id=? AND t.source_fingerprint=? AND t.status='ready'
      AND m.original=? AND m.${retainedMessage} AND NOT EXISTS(SELECT 1 FROM infrastructure_settings WHERE setting_key IN ('transfer:source-pin','transfer:retired'))
      AND EXISTS(SELECT 1 FROM repository_meta WHERE id='core' AND codec_version=? AND commit_token IS NULL)
       AND (SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:admission') IS ?${target?')':''}
     RETURNING translation_id`,
    [translation.id,translation.resourceId,translation.target,translation.providerVersion,translation.claimId,translation.sourceFingerprint,original,codecVersion,admission])]);
  if(result.length!==1||!result[0]!.success)throw new Error('Translation witness unavailable');
  return result[0]!.results.length===1;
}
export async function witnessExistingTranslation(repository:D1AtomicRepository,messageId:string,target:string,configuration:TranslationWorkConfiguration):Promise<boolean>{
  if(configuration.fingerprintVersion!=='sha256-utf8-v1')return false;
  const [result]=await repository.db.batch([repository.prepare(`SELECT t.*,m.original FROM saved_translations t JOIN chat_messages m ON m.message_id=t.message_id
    WHERE t.message_id=? AND t.target=? AND t.provider_version=? AND t.status='ready' AND m.${retainedMessage}`,[messageId,target,configuration.providerVersion])]);
  if(!result?.success)throw new Error('Translation candidate unavailable');
  for(const row of result.results){
    const original=requiredText(row.original),fingerprint=await configuration.fingerprint(original);
    if(row.source_fingerprint!==fingerprint||row.translation_id!==await configuration.fingerprint(JSON.stringify(['message',messageId,target,configuration.providerVersion,fingerprint])))continue;
    const saved=savedTranslationFromRow(row);
    validateSavedTranslation(saved);
    return witnessReadyTranslation(repository,saved,original);
  }
  return false;
}
function parseDeadlines(rows:readonly Record<string,unknown>[],now:number):BackgroundDeadline[]{
  return rows.map(({kind,job_id:jobId,deadline,cycle_index:cycleIndex,policy_version:policyVersion,master_id:masterId})=>{
    if(typeof jobId!=='string'||typeof deadline!=='number'||!Number.isSafeInteger(deadline)||deadline>now)throw new Error('Invalid background deadline');
    if(kind==='publication'&&typeof cycleIndex==='number'&&Number.isSafeInteger(cycleIndex)&&cycleIndex>=0&&typeof policyVersion==='string')return {kind,jobId,deadline,cycleIndex,policyVersion};
    if(kind==='reservation'&&(typeof masterId==='string'||masterId===null))return {kind,jobId,deadline,masterId};
    throw new Error('Invalid background deadline');
  });
}

/** Indexed candidate selection is advisory. Recovery and transition proofs
 * remain in the application, under the same CAS when executing work. */
export async function readBackgroundReadiness(repository:D1AtomicRepository,now:number,channels:readonly string[],options:{media:boolean;mediaLifecycleIndex?:boolean;translations:boolean;pushNotBefore:number|null;
  translationFilter?:{providerVersion:string|null;locales:readonly RecipientLocaleEntry[]};
  traversal?:{capacity:number;window?:BackgroundWindow;admission?:string|null}}):Promise<BackgroundReadiness>{
  await assertRequestActive();
  const capacity=options.traversal?.capacity??128,window=options.traversal?.window;
  await repository.hasOperationSchema();
  const target=repository.usesEventScope;
  if(!Number.isSafeInteger(capacity)||capacity<1||capacity>128)throw new Error('Invalid background page capacity');
  const limit=(lane:BackgroundLane)=>options.traversal?capacity+1:lane==='deadlines'?deadlineLimit:candidateLimit;
  const timed=(lane:BackgroundLane)=>lane==='deadlines'||lane==='retention';
  const eventBacked=(lane:BackgroundLane)=>lane==='purge'||lane==='notifications'||lane==='translations';
  const afterKey=(lane:BackgroundLane)=>{
    const key=window?.after[lane];
    if(target&&lane==='deadlines')return key?.length===5?key:undefined;
    // R4 cursors without a finite membership cut restart only their own lane.
    return key&&(timed(lane)?key.length===4:key[2]!==undefined)?key:undefined;
  };
  const page=(lane:BackgroundLane,sql:string,group:string,id:string,args:(number|string|null)[]=[],origin?:string)=>{
    const after=afterKey(lane);
    const membershipTail=timed(lane)?after?.[3]:after?.[2];
    const predicates:string[]=[];
    if(after){predicates.push(`(${group},${id})>(?,?)`);args.push(after[0],after[1]);}
    if(membershipTail!==undefined){
      // The canonical origin stays fixed when eligibility or wall time moves.
      // Missing origin is conservative legacy discovery; execution checks proof.
      predicates.push(eventBacked(lane)?`${group}<=?`:`COALESCE((${origin}),0)<=?`);args.push(membershipTail);
    }
    return repository.prepare(`SELECT items.*,${group} AS key_group,${id} AS key_id FROM (${sql}) items
      ${predicates.length?`WHERE ${predicates.join(' AND ')}`:''} ORDER BY key_group,key_id LIMIT ?`,[...args,limit(lane)]);
  };
  const dueBy=(lane:'deadlines'|'retention')=>Math.min(now,afterKey(lane)?.[2]??now);
  const media=target?`WITH live(id) AS (
      SELECT photo_id FROM photo_metadata WHERE lifecycle_state='frozen'
      UNION SELECT l.photo_id FROM photo_metadata l WHERE l.lifecycle_state IS NOT NULL AND l.business_ref_kind<>'profile' AND l.lifecycle_state<>'erased' AND (
      (l.business_ref_kind='support_draft' AND EXISTS(SELECT 1 FROM support_attachment_sets a WHERE a.set_id=l.business_ref_id AND a.status='cancelled'))
      OR EXISTS(SELECT 1 FROM jobs j JOIN retention_records r ON r.fact_id='evidence:'||j.job_id
        WHERE j.state='completed' AND r.deadline<=? AND j.job_id=CASE l.business_ref_kind
          WHEN 'job' THEN l.business_ref_id WHEN 'chat' THEN (SELECT job_id FROM chat_threads WHERE chat_id=l.business_ref_id) END)))
    SELECT id FROM live l WHERE EXISTS(SELECT 1 FROM domain_events e WHERE e.type='operation:photo_upload_prepared' AND e.subject_id=l.id)
       AND NOT EXISTS(SELECT 1 FROM domain_events a WHERE a.type='operation:retention_media_erased' AND a.subject_id=l.id)`:
    options.mediaLifecycleIndex?`WITH live(id) AS (
      SELECT photo_id FROM p01_media_lifecycle WHERE state='frozen'
      UNION SELECT l.photo_id FROM p01_media_lifecycle l WHERE l.kind<>'profile' AND l.state<>'erased' AND (
      (l.kind='support_draft' AND EXISTS(SELECT 1 FROM support_attachment_sets a WHERE a.set_id=l.resource_id AND a.status='cancelled'))
      OR EXISTS(SELECT 1 FROM jobs j JOIN retention_records r ON r.fact_id='evidence:'||j.job_id AND r.record_kind='current'
        WHERE j.state='completed' AND r.deadline<=? AND j.job_id=CASE l.kind
          WHEN 'job' THEN l.resource_id WHEN 'chat' THEN (SELECT job_id FROM chat_threads WHERE chat_id=l.resource_id) END)))
    SELECT id FROM live l WHERE EXISTS(SELECT 1 FROM domain_events e WHERE e.type='operation:photo_upload_prepared' AND e.subject_id=l.id)
       AND NOT EXISTS(SELECT 1 FROM domain_events a WHERE a.type='operation:retention_media_erased' AND a.subject_id=l.id)`:
    `SELECT DISTINCT e.subject_id AS id FROM domain_events e WHERE e.type='operation:photo_upload_prepared' AND ? IS NOT NULL
       AND NOT EXISTS(SELECT 1 FROM domain_events a WHERE a.type='operation:retention_media_erased' AND a.subject_id=e.subject_id)`;
  const regularChannels=[...new Set(channels.filter(channel=>channel!==pushChannel))];
  const pendingPush="SELECT d.event_id,d.recipient_id,d.channel,d.delivery_id,e.event_sequence FROM deliveries d CROSS JOIN domain_events e ON e.event_id=d.event_id WHERE d.channel='fcm' AND d.status IN ('requested','pending','failed') AND d.status='pending'";
  const pushEnabled=channels.includes(pushChannel)&&options.pushNotBefore!==null;
  const kinds=notificationTypes.map(()=>'?').join(',');
  const notify=[pendingPush];
  const notificationArgs:(number|string|null)[]=[];
  // Pending deliveries must still be reconciled, even if the notification is obsolete.
  const currentRequest=(kind:string,table:string,status:string)=>`(${field(eventContext,'kind')}='${kind}' AND EXISTS(
    SELECT 1 FROM ${table} req WHERE req.request_id=${field(eventContext,'requestId')} AND req.status='${status}'))`;
  const applicable=`CASE e.type WHEN 'contact_requested' THEN ${currentRequest('contact','support_requests','pending')}
    WHEN 'debt_repayment_requested' THEN ${currentRequest('repayment','debt_repayments','requested')} ELSE 1 END`;
  const pushVisibility=(['client','master'] as const).map(role=>
    `(json_extract(role.value,'$[1][1]')='${role}' AND e.type IN (SELECT value FROM json_each(?)))`).join(' OR ');
  if(regularChannels.length){notify.push(`SELECT e.event_id,json_extract(recipient.value,'$[1]'),c.value,d.delivery_id,e.event_sequence
    FROM json_each(?) c CROSS JOIN domain_events e ON e.type IN (${kinds})
    JOIN json_each(e.recipients_payload,'$.value[1]') recipient
    LEFT JOIN deliveries d ON d.event_id=e.event_id AND d.channel=c.value AND d.recipient_id=json_extract(recipient.value,'$[1]')
     WHERE d.status='pending' OR ((d.status IS NULL OR d.status IN ('requested','failed')) AND ${applicable})`);notificationArgs.push(JSON.stringify(regularChannels),...notificationTypes);}
  if(pushEnabled){notify.push(`SELECT e.event_id,json_extract(recipient.value,'$[1]'),'fcm',d.delivery_id,e.event_sequence
     FROM domain_events e INDEXED BY p01_event_type_time CROSS JOIN json_each(e.recipients_payload,'$.value[1]') recipient
     LEFT JOIN deliveries d ON d.event_id=e.event_id AND d.channel='fcm' AND d.recipient_id=json_extract(recipient.value,'$[1]')
      WHERE e.type IN (${pushTypes.map(()=>'?').join(',')}) AND e.at>? AND (d.status IS NULL OR d.status='requested') AND ${applicable}
        AND (e.type<>'chat_message' OR e.actor_id<>json_extract(recipient.value,'$[1]'))
        AND EXISTS(SELECT 1 FROM json_each(e.roles_payload,'$.value[1]') role
          WHERE json_extract(role.value,'$[0]')=json_extract(recipient.value,'$[1]') AND (${pushVisibility}))`);
      notificationArgs.push(...pushTypes,options.pushNotBefore,JSON.stringify(pushTypes.filter(type=>visibleNotification(type,'client'))),JSON.stringify(pushTypes.filter(type=>visibleNotification(type,'master'))));}
  const translations=options.translationFilter;
  const liveChat=(chatId:string)=>`NOT EXISTS(
      SELECT 1 FROM chat_threads t CROSS JOIN domain_events assigned INDEXED BY p01_event_type_subject
      WHERE t.chat_id=${chatId} AND t.context_type='job' AND assigned.type='master_assigned' AND assigned.subject_id=t.job_id
        AND ${field(root('assigned.context_payload'),'kind')}='job' AND ${field(root('assigned.context_payload'),'jobId')}=t.job_id
        AND ${field(root('assigned.context_payload'),'masterId')} IS NOT t.master_id)`;
  const translationQuery=`${translations?`WITH choices AS MATERIALIZED(SELECT json_extract(value,'$.userId') AS user_id,json_extract(value,'$.role') AS role,json_extract(value,'$.locale') AS locale FROM json_each(?)),
    pairs AS NOT MATERIALIZED (`:''}
    SELECT m.message_id,e.event_id,e.event_sequence,json_extract(recipient.value,'$[1]') AS recipient_id${translations?`,m.original_language,m.chat_id,
       COALESCE(ch.locale,CASE WHEN json_extract(r.value,'$[1][1]')<>'admin' THEN
         (SELECT u.locale FROM users u WHERE u.user_id=json_extract(recipient.value,'$[1]')) END) AS target` :''}
    FROM chat_messages m INDEXED BY p01_non_erased_chat_rows CROSS JOIN domain_events e ON e.type='chat_message' AND e.subject_id=m.message_id
    JOIN json_each(e.recipients_payload,'$.value[1]') recipient
    ${translations?`JOIN json_each(e.roles_payload,'$.value[1]') r ON json_extract(r.value,'$[0]')=json_extract(recipient.value,'$[1]')
       LEFT JOIN choices ch ON ch.user_id=json_extract(recipient.value,'$[1]') AND ch.role=json_extract(r.value,'$[1][1]')`:''}
    WHERE m.${retainedMessage} AND m.original<>''${translations?`)
     SELECT message_id,event_id,event_sequence,recipient_id,target FROM pairs p WHERE CASE
      WHEN target IS NULL OR original_language IS target THEN 0
       WHEN EXISTS(SELECT 1 FROM ${target?'saved_translations t WHERE t.source_verified=1 AND':'p01_translation_ready t WHERE'} t.message_id=p.message_id AND t.target=p.target AND t.provider_version=?) THEN 0
      ELSE ${liveChat('p.chat_id')} END`:` AND ${liveChat('m.chat_id')}`}`;
  const off=repository.db.prepare('SELECT 1 WHERE 0');
  const providerProof=root('e.proof_payload'),providerOutcome=tagged(providerProof,'outcome');
  const failureAt=`SELECT e.at FROM ${target?'event_scope k CROSS JOIN domain_events e ON e.event_sequence=k.event_sequence WHERE k.scope_kind=14 AND k.scope_id':
    "p01_event_keys k CROSS JOIN domain_events e ON e.event_id=k.event_id WHERE k.kind='proof:outcome:operationId' AND k.value"}=(SELECT attempt_id FROM transfer_attempts WHERE obligation_id=o.obligation_id ORDER BY position DESC LIMIT 1)
      AND ${field(providerProof,'kind')}='provider' AND ${field(providerOutcome,'status')}='failed'
    ORDER BY e.event_sequence DESC LIMIT 1`;
  const financialOrigin=`SELECT CASE items.source
    WHEN 0 THEN (${eventOrigin('payment_requested','items.id')})
    WHEN 1 THEN (${eventOrigin('payout_requested','items.id')})
    ELSE (${target?"SELECT MIN(event_sequence) FROM event_scope WHERE scope_kind=28 AND scope_id=CASE items.kind WHEN 'payout' THEN 'financial:payout:' ELSE 'financial:obligation:' END||items.obligation_id":retentionOrigin(`CASE items.kind WHEN 'payout' THEN 'financial:payout:' ELSE 'financial:obligation:' END||items.obligation_id`)}) END`;
  // Capture the tail in the same D1 snapshot as the first page, not after
  // another writer may already have appended more work.
  const metadata=repositoryMetadataSql.replace('SELECT repository_meta.*',
    `SELECT repository_meta.*${options.traversal?',(SELECT COALESCE(MAX(event_sequence),0) FROM domain_events) AS background_tail':''}`);
  const results=await repository.db.batch([
    repository.db.prepare(metadata+" AND NOT EXISTS(SELECT 1 FROM infrastructure_settings WHERE setting_key='transfer:source-pin')"),repository.db.prepare('SELECT * FROM policies'),repository.db.prepare("SELECT * FROM domain_events WHERE type='operation:publish_policy'"),
    target?duePage(repository,dueBy('deadlines'),afterKey('deadlines'),options.traversal?capacity:deadlineLimit):page('deadlines','SELECT * FROM p01_deadlines INDEXED BY p01_due_deadline WHERE deadline<=?',options.traversal?'0':'deadline','job_id',[dueBy('deadlines')],jobOrigin),
    repository.db.prepare(target?`SELECT receipt_id FROM debt_repayments WHERE receipt_id IS NOT NULL AND numbering_pending_order IS NOT NULL ORDER BY numbering_pending_order,receipt_id LIMIT ${HISTORICAL_RECEIPT_BATCH_SIZE}`:`SELECT r.receipt_id FROM debt_repayments r WHERE r.receipt_id IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM domain_events e JOIN p01_event_keys k ON k.event_id=e.event_id AND k.kind='facts:receiptId' AND k.value=r.receipt_id
        WHERE e.type='operation:receipt_number' AND e.subject_id=r.receipt_id)
      ORDER BY COALESCE((SELECT MAX(e.event_sequence) FROM p01_event_keys k JOIN domain_events e ON e.event_id=k.event_id
        WHERE k.kind='proof:receipt:id' AND k.value=r.receipt_id AND e.type='operation:receive_repayment'),-1),r.receipt_id LIMIT ${HISTORICAL_RECEIPT_BATCH_SIZE}`),
    page('reminders',`WITH clock(now) AS (VALUES(?)) ${reminders(true,target)}`,'0','job_id',[now],target?"SELECT k.event_sequence FROM event_scope k CROSS JOIN domain_events e ON e.event_sequence=k.event_sequence WHERE k.scope_kind=4 AND k.scope_id=items.job_id AND (k.source_mask & 1)<>0 AND e.type='operation:new_job' ORDER BY k.event_sequence LIMIT 1":jobOrigin),
    page('financial',`SELECT 'operation' AS kind, operation_id AS id,NULL AS attempt_index,0 AS source,NULL AS obligation_id FROM payment_operations WHERE ${pending('operation_payload')}
       UNION ALL SELECT 'operation',attempt_id,NULL,1,NULL FROM transfer_attempts WHERE ${pending('attempt_payload')}
       UNION ALL SELECT CASE WHEN o.kind='payout' THEN 'payout' ELSE 'settlement' END,CASE WHEN o.kind='payout' THEN o.job_id ELSE o.obligation_id END,
         (SELECT COUNT(*) FROM transfer_attempts WHERE obligation_id=o.obligation_id),2,o.obligation_id
      FROM financial_obligations o WHERE o.settled=0 AND o.amount<>'0' AND NOT EXISTS(SELECT 1 FROM transfer_attempts a WHERE a.obligation_id=o.obligation_id AND ${pending('a.attempt_payload')})
        AND NOT EXISTS(SELECT 1 FROM transfer_attempts a WHERE a.obligation_id=o.obligation_id AND a.position>=${backgroundFinancialRetry.maxAttempts-1})
         AND COALESCE((${failureAt})<=?,1)`,'source',"json_array(kind,id)",[now-backgroundFinancialRetry.backoffSeconds],financialOrigin),
    options.media?target?retentionPage(repository,dueBy('retention'),afterKey('retention'),options.traversal?capacity:candidateLimit):page('retention',`SELECT fact_id AS id,deadline FROM retention_records r INDEXED BY p01_retention_deadline WHERE r.record_kind='current' AND r.deadline IS NOT NULL AND r.deadline<=?
       AND NOT EXISTS(SELECT 1 FROM domain_events e WHERE e.event_id=substr(r.fact_id,7) AND r.fact_id='audit:'||e.event_id AND e.type='operation:evaluate_retention')`,options.traversal?'0':'deadline','id',[dueBy('retention')],retentionOrigin('items.id')):off,
    options.media?page('media',media,'0','id',[now],eventOrigin('operation:photo_upload_prepared','items.id')):off,
     page('purge',`WITH affected AS MATERIALIZED (SELECT DISTINCT o.job_id FROM chat_messages m INDEXED BY p01_non_erased_chat_rows
       CROSS JOIN offers o ON o.chat_id=m.chat_id CROSS JOIN jobs j ON j.job_id=o.job_id
       WHERE m.${retainedMessage} AND o.chat_id IS NOT j.selected_chat_id)
      SELECT e.subject_id AS job_id,e.event_id,e.event_sequence FROM affected a CROSS JOIN domain_events e ON e.subject_id=a.job_id
      WHERE e.type='master_assigned' AND ${field(eventContext,'kind')}='job' AND ${field(eventContext,'jobId')}=a.job_id`,'event_sequence','event_id'),
    page('notifications',notify.join(' UNION ALL '),'event_sequence','json_array(recipient_id,channel)',notificationArgs),
    options.translations?page('translations',translationQuery,'event_sequence','recipient_id',translations?[JSON.stringify(translations.locales.map(({userId,role,locale})=>({userId,role,locale}))),translations.providerVersion]:[]):off,
  ]);
  if(results.length!==12||results.some(result=>!result.success))throw new Error('Background readiness unavailable');
  const {admission}=admittedRepositoryMetadata(results[0]!.results);
  if(options.traversal?.admission!==undefined&&options.traversal.admission!==admission)throw new Error('Background generation changed');
  effectivePolicy(materializePolicies(results[1]!.results),now,materializeAddressedEvents(results[2]!.results));
  const rows:Record<BackgroundLane,Row[]>=Object.fromEntries([
    ['deadlines',3],['legacyReceipts',4],['reminders',5],['financial',6],['retention',7],['media',8],['purge',9],['notifications',10],['translations',11],
  ].map(([lane,index])=>[lane,results[index as number]!.results])) as Record<BackgroundLane,Row[]>;
  let nextWindow:BackgroundWindow|undefined;
  const scannedFull=new Set<BackgroundLane>();
  if(target){
    if(options.traversal&&rows.deadlines.length===capacity)scannedFull.add('deadlines');
    rows.deadlines=rows.deadlines.map(row=>({...row,key_group:row.deadline!,key_id:row.job_id!}));
    if(options.media){
      const mode=rows.retention.shift();
      if(!mode||mode.fact_id!==null||![0,1].includes(Number(mode.dense)))throw new Error('Invalid retention probe');
      if(options.traversal&&mode.dense===1&&rows.retention.length===capacity)scannedFull.add('retention');
      rows.retention=rows.retention.map(row=>({...row,id:row.fact_id!,key_group:0,key_id:row.fact_id!}));
    }
  }
  const total=backgroundLanes.reduce((sum,lane)=>sum+(lane==='legacyReceipts'?Number(rows[lane].length>0):rows[lane].length),0);
  if(window||scannedFull.size||(options.traversal?total>capacity:backgroundLanes.some(lane=>lane!=='legacyReceipts'&&rows[lane].length===limit(lane)))){
    const after={...window?.after};
    const start=window?backgroundLanes.indexOf(window.next):0;
    let selected:BackgroundLane|undefined;
    for(let offset=0;offset<backgroundLanes.length;offset++){
      const lane=backgroundLanes[(start+offset)%backgroundLanes.length]!;
      if(rows[lane].length){selected=lane;break;}
      // An empty advisory page may be due to a clock rollback. Do not close
      // another lane's pass unless the rotation actually reached that lane.
      delete after[lane];
    }
    if(selected){
      if(selected!=='legacyReceipts'&&(rows[selected].length>capacity||scannedFull.has(selected))){
        rows[selected]=rows[selected].slice(0,capacity);
        const {key_group, key_id}=rows[selected].at(-1)!;
        if(typeof key_group!=='number'||!Number.isSafeInteger(key_group)||key_group<0)throw new Error('Invalid background page key');
        const previous=afterKey(selected);
        const tail=(timed(selected)?previous?.[3]:previous?.[2])??results[0]!.results[0]?.background_tail;
        const id=requiredText(key_id);
        const indexed=target&&selected==='deadlines';
        if(options.traversal&&(typeof tail!=='number'||!Number.isSafeInteger(tail)||tail<(indexed?0:key_group)))throw new Error('Invalid background window tail');
        const key:BackgroundKey=typeof tail!=='number'?[key_group,id]:indexed?[key_group,id,previous?.[2]??now,tail,2]:timed(selected)?[0,id,previous?.[2]??now,tail]:[key_group,id,tail];
        after[selected]=key;
      }else delete after[selected];
      for(const lane of backgroundLanes)if(lane!==selected)rows[lane]=[];
      // Keep rotation even when no individual lane overflows, otherwise a
      // fixed aggregate of live candidates can starve behind sustained inserts.
      nextWindow={next:backgroundLanes[(backgroundLanes.indexOf(selected)+1)%backgroundLanes.length]!,after};
    }
  }
  return {
    deadlines:parseDeadlines(target?rows.deadlines.filter(r=>r.eligible===1):rows.deadlines,now),
    financial:rows.financial.map(row=>{
      const id=requiredText(row.id),type=row.kind,index=row.attempt_index;
      if(type==='operation')return {type,id};
      if((type==='payout'||type==='settlement')&&typeof index==='number'&&Number.isSafeInteger(index)&&index>=0)return {type,id,index};
      throw new Error('Invalid background financial candidate');
    }),
    retention:rows.retention.filter(row=>!target||row.eligible===1).map(row=>requiredText(row.id)),media:rows.media.map(row=>requiredText(row.id)),
    purge:rows.purge.map(row=>({jobId:requiredText(row.job_id),assignmentId:requiredText(row.event_id)})),
    notifications:rows.notifications.map(row=>({eventId:requiredText(row.event_id),recipientId:requiredText(row.recipient_id),channel:requiredText(row.channel),deliveryId:row.delivery_id===null?null:requiredText(row.delivery_id)})),
    translations:rows.translations.map(row=>({eventId:requiredText(row.event_id),messageId:requiredText(row.message_id),recipientId:requiredText(row.recipient_id),
      ...(typeof row.target==='string'?{target:requiredText(row.target)}:{})})),
    reminders:rows.reminders.map(row=>requiredText(row.job_id)),
    legacyReceipts:rows.legacyReceipts.map(row=>requiredText(row.receipt_id)),
    ...(nextWindow?{window:nextWindow}:{}),
  };
}

/** Use this page only when it represents the complete candidate set. Mixed
 * work and overflow retain the original cursor traversal; the page never
 * grants execution or omits another class from that traversal. */
export async function readBackgroundDeadlines(repository:D1AtomicRepository,now:number,channels:readonly string[],options:{media:boolean;translations:boolean;pushNotBefore:number|null}):Promise<readonly BackgroundDeadline[]|null> {
  await assertRequestActive();
  // All configured non-push channels use the existing discovery, including
  // capability changes and old attempts that might now be reconcilable.
  if(channels.some(channel=>channel!==pushChannel))return null;
  const tests=[reminders(false),
    `SELECT 1 FROM chat_messages AS m JOIN offers AS o ON o.chat_id=m.chat_id JOIN jobs AS j ON j.job_id=o.job_id
      WHERE m.${retainedMessage} AND o.state<>'selected' AND o.chat_id IS NOT j.selected_chat_id AND EXISTS(
        SELECT 1 FROM domain_events AS e WHERE e.type='master_assigned' AND e.subject_id=j.job_id AND ${field(eventContext,'kind')}='job' AND ${field(eventContext,'jobId')}=j.job_id)`,
    "SELECT 1 FROM deliveries WHERE channel='fcm' AND status IN ('requested','pending','failed') AND status='pending'",
    "SELECT 1 FROM financial_obligations WHERE settled=0 AND amount<>'0'",
    `SELECT 1 FROM payment_operations WHERE ${pending('operation_payload')}`,
    `SELECT 1 FROM transfer_attempts WHERE ${pending('attempt_payload')}`,
    // Numbered receipts still require global serial/origin proof. Until that
    // check has its own projection, preserve the entire existing path.
    "SELECT 1 FROM debt_repayments WHERE receipt_id IS NOT NULL",
    "SELECT 1 FROM domain_events WHERE type='operation:receipt_number'",
  ];
  if(options.translations)tests.push(`SELECT 1 FROM chat_messages WHERE ${retainedMessage} AND original<>''`);
  if(options.media)tests.push(
    `SELECT 1 FROM retention_records AS r,clock WHERE r.record_kind='current' AND r.deadline IS NOT NULL AND r.deadline<=clock.now
      AND NOT EXISTS(SELECT 1 FROM domain_events AS e WHERE e.type='operation:evaluate_retention' AND e.event_id=substr(r.fact_id,7) AND r.fact_id='audit:'||e.event_id)`,
    `SELECT 1 FROM domain_events AS e WHERE e.type='operation:photo_upload_prepared' AND NOT EXISTS(
      SELECT 1 FROM domain_events AS done WHERE done.type='operation:retention_media_erased' AND done.subject_id=e.subject_id)`,
  );
  if(channels.includes(pushChannel)&&options.pushNotBefore!==null)tests.push(`SELECT 1 FROM domain_events AS e
    WHERE e.type IN (${notificationTypes.map(()=>'?').join(',')}) AND e.at>? AND EXISTS(
      SELECT 1 FROM json_each(e.recipients_payload,'$.value[1]') AS recipient WHERE NOT EXISTS(
        SELECT 1 FROM deliveries d WHERE d.event_id=e.event_id AND d.channel='fcm' AND d.recipient_id=json_extract(recipient.value,'$[1]')
          AND d.status IN ('accepted','delivered','unknown','failed')))`);
  const args=[now,...(channels.includes(pushChannel)&&options.pushNotBefore!==null?[...notificationTypes,options.pushNotBefore]:[])];
  const other=tests.map(sql=>`EXISTS(${sql})`).join(' OR ');
  // The marker makes a mixed batch independently distinguishable from idle.
  const result=await repository.db.batch([repository.db.prepare(repositoryMetadataSql),repository.prepare(
    `WITH clock(now) AS (VALUES(?)), other(mixed) AS MATERIALIZED (SELECT ${other})
     SELECT 'mixed' AS kind,NULL AS job_id,NULL AS deadline,NULL AS cycle_index,NULL AS policy_version,NULL AS master_id FROM other WHERE mixed
     UNION ALL SELECT * FROM (${deadlines}) WHERE NOT (SELECT mixed FROM other)`,args),
    repository.db.prepare('SELECT * FROM policies'),repository.db.prepare("SELECT * FROM domain_events WHERE type='operation:publish_policy'")]);
  if(result.length!==4||result.some(row=>!row.success))throw new Error('Background readiness unavailable');
  admittedRepositoryMetadata(result[0]!.results);
  const rows=result[1]!.results;
  if(rows.length===1&&rows[0]!.kind==='mixed'||rows.length===maxDeadlines+1)return null;
  if(rows.length>maxDeadlines)throw new Error('Background readiness unavailable');
  effectivePolicy(materializePolicies(result[2]!.results),now,materializeAddressedEvents(result[3]!.results));
  return parseDeadlines(rows,now);
}
