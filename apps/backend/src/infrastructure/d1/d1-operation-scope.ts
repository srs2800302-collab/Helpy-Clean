import type { OperationScope } from '../../application/ports.js';
import type { D1AtomicRepository, Statement } from './d1-atomic-repository.js';
import type { Table } from './d1-projection.js';
import { CodecError } from './d1-codec.js';
import type { Row } from './d1-projection.js';

const graphNames=['initial_chats','requests','repayments','job_ids','case_ids','chat_ids','scope_users','attachment_ids','masters','delivery_ids','delivery_events'] as const;
type Graph=Record<typeof graphNames[number],string[]>;
export function staticGraph(scope:OperationScope):Graph|null {
  const common=['kind','actorId','role'];
  const allowed=scope.kind==='administration'?[...common,'accountId','catalog','correction','repaymentSettings','thresholdUpdate','photoIds','accountPhoto','feedbackId','inboxIds']:
    scope.kind==='inbox_read'?[...common,'inboxIds','eventIds']:null;
  if(!allowed||Object.keys(scope).some(k=>!allowed.includes(k)))return null;
  const users=[scope.actorId,scope.accountId].filter(v=>v!==undefined);
  if(users.some(v=>typeof v!=='string'))return null;
  const graph=Object.fromEntries(graphNames.map(k=>[k,[] as string[]])) as Graph;
  graph.scope_users=[...new Set(users)].sort();
  if(scope.thresholdUpdate&&scope.accountId!==undefined)graph.masters=[scope.accountId];
  return graph;
}
const tagged=(value:string,key:string)=>`(SELECT json_extract(f.value,'$[1]') FROM json_each(${value},'$[1]') f WHERE json_extract(f.value,'$[0]')='${key}')`;
const field=(value:string,key:string)=>`json_extract(${tagged(value,key)},'$[1]')`;
const root=(column:string)=>`json_extract(${column},'$.value')`;
const accountEvents="('operation:login','operation:recover','operation:profile','operation:activate','operation:locale','operation:bind_contact')";
const operands:Record<string,[number,number]>={
  'job:transaction':[4,15],'chat:transaction':[2,7],
  'context:userId':[1,1],'context:masterId':[1,2],'proof:refusal:masterId':[1,4],'facts:recipientId':[1,8],
  'context:chatId':[2,1],'facts:chatId':[2,2],'proof:message:chatId':[2,4],'proof:offer:chatId':[2,128],
  'context:basisId':[3,1],'context:jobId':[4,1],'facts:jobId':[4,2],'proof:jobId':[4,4],'proof:linkedJobId':[4,8],
  'proof:initialMethods':[5,1],'proof:kind':[6,1],'proof:message:id':[7,1],'proof:offer:id':[9,1],
  'proof:operation:id':[11,1],'proof:outcome:operationId':[14,1],'proof:request:attachmentSetId':[16,1],
  'proof:resolution:decision:id':[18,1],'proof:resolution:id':[19,1],'proof:resolution:requestId':[21,1],
  'proof:review:id':[22,1],'proof:set:id':[23,1],'read:source':[25,1],'facts:receiptId':[26,1],
  'context:requestId':[27,1],'proof:request:id':[27,2],'retention:fact':[28,1],
};
function eventKey(repository:D1AtomicRepository,kind:string,values:string){
  if(!repository.usesEventScope)return `SELECT event_id FROM p01_event_keys WHERE kind='${kind}' AND value IN (${values})`;
  const operand=operands[kind];if(!operand)throw new CodecError();
  const [code,mask]=operand,exact=(code===1||code===26)&&mask===1;
  return `SELECT e.event_id FROM event_scope k ${exact?'INDEXED BY event_scope_exact_context':''} CROSS JOIN domain_events e ON e.event_sequence=k.event_sequence
    WHERE k.scope_kind=${code} AND k.scope_id IN (${values}) ${exact?'AND k.scope_kind IN (1,26)':''} AND (k.source_mask & ${mask})<>0`;
}
/** D1's compound-SELECT bound also applies to lookups used in a CTE. */
function unionBuilder(define:(name:string,sql:string)=>void){
  let index=0;
  const union=(parts:string[]):string=>{
    if(parts.length<=4)return parts.length?parts.join(' UNION '):'SELECT NULL WHERE 0';
    const groups=[];
    for(let i=0;i<parts.length;i+=4){
      const name=`scope_union_${index++}`;
      define(name,union(parts.slice(i,i+4)));groups.push(`SELECT * FROM ${name}`);
    }
    return union(groups);
  };
  return union;
}
export function readOperationGraph(rows:Row[]):Graph {
  if(rows.length!==1)throw new CodecError();
  return Object.fromEntries(graphNames.map(name=>{
    const raw=rows[0]![name];if(typeof raw!=='string')throw new CodecError();
    const values:unknown=JSON.parse(raw);if(!Array.isArray(values)||values.some(value=>typeof value!=='string'))throw new CodecError();
    return [name,values];
  })) as Graph;
}

export function selectsReceiptInventory(scope:OperationScope):boolean {
  return scope.kind==='receipt_numbering'||scope.repaymentMode==='receive';
}

/** Resolve related keys before loading their immutable proof. Both batches
 * must observe the same admitted revision; the second also reads receipt/tail. */
export function operationGraph(repository:D1AtomicRepository,scope:OperationScope):Statement {
  const ctes:string[]=[];
  const define=(name:string,sql:string)=>ctes.push(`${name}${graphNames.some(key=>key===name)?'(value)':''} AS MATERIALIZED (${sql})`);
  const words=unionBuilder(define);
  define('input','SELECT ? AS data');
  const arg=(key:keyof OperationScope)=>`json_extract((SELECT data FROM input),'$.${key}')`;
  const key=(kind:string,values:string)=>eventKey(repository,kind,values);
  const deliveryContext=(field:'jobId'|'requestId')=>repository.usesEventScope?
    `SELECT k.scope_id FROM domain_events e CROSS JOIN event_scope k ON k.event_sequence=e.event_sequence WHERE e.event_id=${arg('eventId')} AND k.scope_kind=${field==='jobId'?4:27} AND (k.source_mask & 1)<>0`:
    `SELECT value FROM p01_event_keys WHERE kind='context:${field}' AND event_id=${arg('eventId')}`;
  const one=(name:keyof OperationScope)=>`SELECT ${arg(name)} WHERE ${arg(name)} IS NOT NULL`;
  const financialId=`json_extract(${arg('financialFact')},'$.id')`;
  const initialChats=scope.chatId===undefined?[]:[one('chatId')];
  if(scope.messageId!==undefined&&(scope.kind==='message'||scope.kind==='translation'))initialChats.push(`SELECT chat_id FROM chat_messages WHERE message_id=${arg('messageId')}`);
  if(scope.kind==='delivery')initialChats.push(`SELECT chat_id FROM chat_messages WHERE message_id=(SELECT subject_id FROM domain_events WHERE event_id=${arg('eventId')} AND type='chat_message')`);
  define('initial_chats',words(initialChats));
  define('requests',words([
    ...(initialChats.length?[`SELECT basis_id FROM chat_threads WHERE chat_id IN (SELECT * FROM initial_chats) AND basis='contact'`]:[]),
    ...(scope.kind==='delivery'?[deliveryContext('requestId')]:[]),
    ...(scope.requestId===undefined?[]:[one('requestId')]),
    ...(scope.attachmentSetId===undefined?[]:[`SELECT request_id FROM support_attachment_sets WHERE set_id=${arg('attachmentSetId')} AND request_id IS NOT NULL`]),
    ...(scope.checkOpenSupport?[`SELECT request_id FROM support_requests WHERE user_id=${arg('actorId')} AND user_role=${arg('role')} AND status='pending'`]:[]),
  ]));
  define('repayments',words([
    ...(initialChats.length?[`SELECT basis_id FROM chat_threads WHERE chat_id IN (SELECT * FROM initial_chats) AND basis='repayment'`]:[]),
    ...(scope.kind==='delivery'?[deliveryContext('requestId')]:[]),
    ...(selectsReceiptInventory(scope)?['SELECT request_id FROM debt_repayments WHERE receipt_id IS NOT NULL']:[]),
    ...(scope.repaymentId===undefined?[]:[one('repaymentId')]),
    ...(scope.repaymentMode==='request'?[`SELECT request_id FROM debt_repayments WHERE master_id=${arg('actorId')} AND status IN ('requested','agreed')`]:[]),
  ]));
  define('base_jobs',words([
    ...(scope.jobId===undefined?[]:[one('jobId')]),...(scope.linkedJobId===undefined?[]:[one('linkedJobId')]),
    ...(scope.offerId===undefined?[]:[`SELECT job_id FROM offers WHERE offer_id=${arg('offerId')}`]),
    ...(initialChats.length?[`SELECT job_id FROM chat_threads WHERE chat_id IN (SELECT * FROM initial_chats) AND job_id IS NOT NULL`]:[]),
    ...(scope.caseId!==undefined||initialChats.length?[`SELECT job_id FROM resolution_cases WHERE case_id=${arg('caseId')} OR case_id IN (SELECT basis_id FROM chat_threads WHERE chat_id IN (SELECT * FROM initial_chats) AND basis='resolution')`]:[]),
    ...(scope.obligationId!==undefined||scope.operationId!==undefined?[`SELECT job_id FROM financial_obligations WHERE obligation_id=${arg('obligationId')} OR obligation_id=(SELECT obligation_id FROM transfer_attempts WHERE attempt_id=${arg('operationId')})`]:[]),
    ...(scope.operationId===undefined?[]:[`SELECT job_id FROM payment_operations WHERE operation_id=${arg('operationId')}`]),
    ...(scope.kind==='delivery'?[deliveryContext('jobId')]:[]),
    ...(scope.reviewId===undefined?[]:[`SELECT job_id FROM reviews WHERE review_id=${arg('reviewId')}`]),
    ...(scope.cancellationId===undefined?[]:[`SELECT job_id FROM jobs WHERE ${field(tagged(root('job_payload'),'cancellation'),'id')}=${arg('cancellationId')}`]),
    ...(scope.financialFact?.kind==='payment'?[`SELECT job_id FROM payment_operations WHERE operation_id=${financialId}`]:[]),
    ...(scope.financialFact?.kind==='payout'||scope.financialFact?.kind==='obligation'?[`SELECT job_id FROM financial_obligations WHERE obligation_id=${financialId}`]:[]),
    ...(scope.financialFact?.kind==='transfer'?[`SELECT job_id FROM financial_obligations WHERE obligation_id=(SELECT obligation_id FROM transfer_attempts WHERE attempt_id=${financialId})`]:[]),
  ]));
  define('job_ids',words(['SELECT * FROM base_jobs','SELECT linked_job_id FROM jobs WHERE job_id IN (SELECT * FROM base_jobs) AND linked_job_id IS NOT NULL']));
  define('masters',words([
    'SELECT selected_master_id FROM jobs WHERE job_id IN (SELECT * FROM base_jobs) AND selected_master_id IS NOT NULL',
    ...(scope.refusalMasterId===undefined?[]:[one('refusalMasterId')]),
    ...(scope.thresholdUpdate?[one('accountId')]:[]),
    ...(scope.repaymentMode==='request'?[one('actorId')]:[]),
    ...(scope.repaymentMode==='receive'?[`SELECT master_id FROM debt_repayments WHERE request_id=${arg('repaymentId')}`]:[]),
  ]));
  define('timeout_cases',scope.timeoutCase?`SELECT DISTINCT 'case:'||json_extract(id.value,'$[1][1]') FROM jobs j,json_each(j.job_payload,'$.value[1]') f,json_each(f.value,'$[1][1]') id
    WHERE j.job_id=${arg('jobId')} AND json_extract(f.value,'$[0]')='cancellation' AND json_extract(id.value,'$[0]')='id' AND json_extract(id.value,'$[1][0]')='string'`:'SELECT NULL WHERE 0');
  define('case_ids',words([one('caseId'),'SELECT case_id FROM resolution_cases WHERE job_id IN (SELECT * FROM job_ids)','SELECT * FROM timeout_cases',
    ...(scope.decisionId===undefined?[]:[`SELECT case_id FROM resolution_cases WHERE decision_id=${arg('decisionId')}`])]));
  define('chat_ids',words([
    'SELECT * FROM initial_chats','SELECT chat_id FROM offers WHERE job_id IN (SELECT * FROM job_ids)',
    'SELECT chat_id FROM chat_threads WHERE job_id IN (SELECT * FROM job_ids) AND job_id IS NOT NULL',
    "SELECT chat_id FROM chat_threads WHERE basis='resolution' AND basis_id IN (SELECT * FROM case_ids) AND basis_id IS NOT NULL",
    ...(scope.kind==='support_write'?['SELECT chat_id FROM support_requests WHERE request_id IN (SELECT * FROM requests) AND chat_id IS NOT NULL']:[]),
    ...(scope.checkOpenSupport?[`SELECT chat_id FROM chat_threads WHERE user_id=${arg('actorId')} AND user_role=${arg('role')} AND mode='support'`]:[]),
    ...(scope.kind==='receipt_numbering'?['SELECT support_chat_id FROM debt_repayments WHERE request_id IN (SELECT * FROM repayments) AND support_chat_id IS NOT NULL']:
      scope.repaymentId===undefined?[]:[`SELECT support_chat_id FROM debt_repayments WHERE request_id=${arg('repaymentId')} AND support_chat_id IS NOT NULL`]),
  ]));
  const requestSets='SELECT attachment_set_id FROM support_requests WHERE request_id IN (SELECT * FROM requests) AND attachment_set_id IS NOT NULL';
  define('attachment_ids',scope.attachmentSetId===undefined?requestSets:words([one('attachmentSetId'),requestSets]));
  define('scope_users',words([one('actorId'),...(scope.accountId===undefined?[]:[one('accountId')]),'SELECT client_id FROM jobs WHERE job_id IN (SELECT * FROM job_ids)',
    'SELECT master_id FROM offers WHERE job_id IN (SELECT * FROM job_ids)',
    'SELECT user_id FROM chat_threads WHERE chat_id IN (SELECT * FROM chat_ids) AND user_id IS NOT NULL',
    ...(scope.publicationAudience?['SELECT user_id FROM users WHERE master_active=1']:[])]));
  define('legacy_invalid',scope.channel==='fcm'?`SELECT subject_id FROM domain_events WHERE type='operation:push_result' AND event_id IN (${key('facts:recipientId',one('actorId'))}) AND EXISTS(
    SELECT 1 FROM json_each(facts_payload,'$.value[1]') f WHERE json_extract(f.value,'$[0]')='status' AND json_extract(f.value,'$[1][1]')='invalid') AND NOT EXISTS(
    SELECT 1 FROM json_each(facts_payload,'$.value[1]') f WHERE json_extract(f.value,'$[0]')='retiredAtomically' AND json_extract(f.value,'$[1][1]')=1)`:'SELECT NULL WHERE 0');
  define('deliveries_scope',scope.kind==='delivery'?`SELECT delivery_id,event_id FROM deliveries WHERE delivery_id=${arg('deliveryId')} OR (event_id=${arg('eventId')} AND recipient_id=${arg('actorId')} AND channel=${arg('channel')}) OR delivery_id IN (SELECT * FROM legacy_invalid)`:'SELECT NULL AS delivery_id,NULL AS event_id WHERE 0');
  define('delivery_ids','SELECT delivery_id FROM deliveries_scope');
  define('delivery_events','SELECT event_id FROM deliveries_scope');
  return repository.prepare(`WITH ${ctes.join(', ')} SELECT ${graphNames.map(name=>`(SELECT json_group_array(value) FROM ${name}) AS ${name}`).join(',')}`,[JSON.stringify(scope)]);
}

export function operationStatements(repository:D1AtomicRepository,scope:OperationScope,graph:Graph):[Table,Statement][] {
  const ctes:string[]=[];
  const define=(name:string,sql:string)=>ctes.push(`${name} AS MATERIALIZED (${sql})`);
  const words=unionBuilder(define);
  define('input','SELECT ? AS data');
  const arg=(key:keyof OperationScope)=>`json_extract((SELECT data FROM input),'$.${key}')`;
  const list=(key:keyof OperationScope)=>`SELECT value FROM json_each(${arg(key)})`;
  const one=(name:keyof OperationScope)=>`SELECT ${arg(name)} WHERE ${arg(name)} IS NOT NULL`;
  const key=(kind:string,values:string)=>eventKey(repository,kind,values);
  const target=repository.usesEventScope;
  const bySubject=(values:string,filter='1')=>`SELECT event_id FROM domain_events WHERE subject_id IN (${values}) AND (${filter})`;
  const proof=root('e.proof_payload'),resolution=tagged(proof,'resolution');
  const resolutionProof=(condition:string)=>`SELECT e.event_id FROM p01_event_keys k CROSS JOIN domain_events e ON e.event_id=k.event_id
    WHERE k.kind='proof:resolution:id' AND ${field(proof,'kind')}='resolution' AND ${condition}`;
  for(const name of graphNames)define(name,`SELECT value FROM json_each((SELECT data FROM input),'$.graph.${name}')`);
  const targets=scope.kind==='chat_read'?bySubject(list('messageIds'),"type='chat_message'"):
    scope.kind==='inbox_read'?words([`SELECT event_id FROM domain_events WHERE event_id IN (${list('eventIds')})`,bySubject(list('inboxIds'),"type='inbox_message'")]):'SELECT NULL WHERE 0';
  define('targets',targets);
  define('matching_receipts',key('read:source','SELECT * FROM targets'));
  define('prior_receipts',`SELECT DISTINCT e.event_id FROM matching_receipts m CROSS JOIN domain_events e ON e.event_id=m.event_id
    WHERE e.actor_id=${arg('actorId')} AND e.actor_role=${arg('role')}`);
  const any=(...names:(keyof Graph)[])=>names.some(name=>graph[name].length);
  const hasScopeJobs=any('job_ids'),hasScopeChats=any('chat_ids');
  const accountIds=scope.publicationAudience?'SELECT * FROM scope_users':scope.accountId===undefined?one('actorId'):`${one('actorId')} UNION ${one('accountId')}`;
  const e=[
    "SELECT event_id FROM domain_events WHERE type='operation:publish_policy'",
    ...(scope.publicationAudience||scope.actorId!==undefined||scope.accountId!==undefined?[`SELECT event_id FROM domain_events WHERE event_id IN (${key('context:userId',accountIds)}) AND type IN ${accountEvents}`]:[]),
    ...(hasScopeJobs?[...(target?['job:transaction']:['context:jobId','facts:jobId','proof:linkedJobId','proof:jobId']).map(k=>key(k,'SELECT * FROM job_ids')),
      bySubject('SELECT * FROM job_ids',"type IN ('completed','master_selected','master_assigned')")]:[]),
    ...(hasScopeChats?[...(target?['chat:transaction']:['context:chatId','facts:chatId','proof:message:chatId']).map(k=>key(k,'SELECT * FROM chat_ids')),
      bySubject('SELECT * FROM chat_ids',"type IN ('support_opened','support_closed')")]:[]),
    ...(any('requests','repayments')?[key('context:requestId','SELECT * FROM requests UNION SELECT * FROM repayments')]:[]),
    ...(any('requests')?[key('proof:request:id','SELECT * FROM requests')]:[]),...(any('attachment_ids')?[key('proof:set:id','SELECT * FROM attachment_ids')]:[]),
    ...(any('case_ids')?[bySubject('SELECT * FROM case_ids',"type IN ('resolution_opened','resolution_decided','resolution_inspected')")]:[]),
    ...((scope.timeoutCase||scope.caseId!==undefined)&&any('case_ids')?[key('proof:resolution:id','SELECT * FROM case_ids'),key('context:basisId','SELECT * FROM case_ids')]:[]),
    ...(scope.cancellationId===undefined?[]:[key('proof:request:id',one('cancellationId')),target?key('proof:resolution:requestId',one('cancellationId')):resolutionProof(`${field(resolution,'requestId')}=${arg('cancellationId')}`)]),
    ...(scope.decisionId===undefined?[]:[target?key('proof:resolution:decision:id',one('decisionId')):resolutionProof(`${field(tagged(resolution,'decision'),'id')}=${arg('decisionId')}`)]),
    ...(scope.reviewId===undefined?[]:[bySubject(one('reviewId'),"type='review_hidden'"),target?key('proof:review:id',one('reviewId')):`SELECT e.event_id FROM domain_events e
      WHERE e.type IN ('operation:review','operation:hide_review') AND ${field(tagged(proof,'review'),'id')}=${arg('reviewId')}`]),
    ...(scope.kind==='support_write'&&hasScopeChats?[key('proof:offer:chatId','SELECT * FROM chat_ids'),bySubject('SELECT * FROM requests',"type='contact_requested'")]:[]),
    ...(scope.attachmentSetId===undefined?[]:[target?key('proof:request:attachmentSetId',one('attachmentSetId')):`SELECT e.event_id FROM p01_event_keys k CROSS JOIN domain_events e ON e.event_id=k.event_id
      WHERE k.kind='proof:request:id' AND ${field(proof,'kind')}='support_request' AND ${field(tagged(proof,'request'),'attachmentSetId')}=${arg('attachmentSetId')}`]),
    ...(scope.kind==='administration'&&scope.inboxIds?.length?[bySubject(list('inboxIds'),"type='inbox_message'"),key('proof:message:id',list('inboxIds'))]:[]),
    ...(scope.feedbackId===undefined?[]:[bySubject(one('feedbackId'),"type='feedback_received'")]),
    ...(scope.photoIds?.length?[bySubject(list('photoIds'),"type='operation:retention_media_freeze'")]:[]),
    ...(scope.mediaId===undefined?[]:[bySubject(one('mediaId'),"type='operation:photo_upload_prepared'")]),
    ...(scope.accountPhoto?[bySubject(`SELECT photo_id FROM users WHERE user_id=${arg('actorId')} AND photo_id IS NOT NULL`,"type='operation:retention_media_freeze'")]:[]),
    ...(scope.messageId!==undefined?[key('proof:message:id',one('messageId')),bySubject(one('messageId'),"type='chat_message'")]:[]),
    ...(scope.offerId!==undefined?[key('proof:offer:id',one('offerId')),bySubject(one('offerId'),"type='initial_offer_sent'"),key('proof:offer:chatId','SELECT * FROM initial_chats')]:[]),
    ...(scope.operationId!==undefined?[key('proof:operation:id',one('operationId')),key('proof:outcome:operationId',one('operationId'))]:[]),
    ...(scope.factId!==undefined?[key('retention:fact',one('factId'))]:[]),
    ...(scope.translationScope!==undefined?[bySubject(one('translationScope'),"type='operation:translation_background_claim'")]:[]),
    ...(scope.kind==='chat_read'||scope.kind==='inbox_read'?['SELECT * FROM targets']:[]),
    ...(scope.eventId!==undefined?[`SELECT event_id FROM domain_events WHERE event_id=${arg('eventId')}`]:[]),
  ];
  if(scope.catalog)e.push("SELECT event_id FROM domain_events WHERE type IN ('operation:save_catalog','operation:approve_text','operation:approve_content_set','operation:publish_catalog')",key('proof:kind',"SELECT 'catalog'"));
  if(scope.correction)e.push("SELECT event_id FROM domain_events WHERE type='operation:translation_correction'");
  if(scope.repaymentSettings)e.push("SELECT event_id FROM domain_events WHERE type IN ('operation:configure_repayment_method','operation:agree_repayment')",key('proof:initialMethods',"SELECT 'present'"));
  if(scope.thresholdUpdate)e.push("SELECT event_id FROM domain_events WHERE type='operation:threshold'");
  if(scope.kind==='receipt_numbering')e.push("SELECT event_id FROM domain_events WHERE type='operation:receipt_number'",`SELECT event_id FROM domain_events WHERE type='support_opened' AND event_id IN (${key('context:basisId','SELECT * FROM repayments')})`);
  if(scope.repaymentId!==undefined)e.push(key('context:basisId',one('repaymentId')),key('proof:request:id',one('repaymentId')));
  if(scope.repaymentMode==='agree')e.push("SELECT event_id FROM domain_events WHERE type='operation:configure_repayment_method'",key('proof:initialMethods',"SELECT 'present'"));
  if(scope.repaymentMode==='receive')e.push("SELECT event_id FROM domain_events WHERE type='operation:receipt_number'");
  if(scope.lookupOwnerFinance||scope.refusalMasterId!==undefined){
    define('master_history',words([
      `SELECT event_id FROM domain_events WHERE event_id IN (${key('context:masterId','SELECT * FROM masters')}) AND type IN ('completed','operation:complete','operation:decide_resolution','operation:receive_repayment','debt_repayment_received')`,
      ...(scope.kind==='repayment'?[]:[key('proof:refusal:masterId','SELECT * FROM masters'),
        `SELECT event_id FROM domain_events e WHERE e.type='master_voluntary_refusal' AND EXISTS(SELECT 1 FROM json_each(e.recipients_payload,'$.value[1]') r WHERE json_extract(r.value,'$[1]') IN (SELECT * FROM masters))`]),
    ]));
    e.push('SELECT * FROM master_history');
    if(scope.kind!=='repayment')e.push(`SELECT event_id FROM domain_events WHERE type IN ('completed','refusal_streak_reset') AND operation_id IN (SELECT e.operation_id FROM domain_events e JOIN master_history USING(event_id) WHERE e.type IN ('operation:complete','operation:decide_resolution'))`);
    if(scope.lookupOwnerFinance&&scope.kind!=='repayment')e.push("SELECT event_id FROM domain_events WHERE type='operation:threshold'");
  }
  if(scope.kind==='delivery')e.push(
    `SELECT event_id FROM domain_events WHERE type='operation:preferences' AND actor_id=${arg('actorId')}`,
    'SELECT * FROM delivery_events',
    `SELECT event_id FROM domain_events WHERE event_id IN (${list('bindingBoundaries')})`,
    bySubject(`SELECT * FROM delivery_ids UNION ${one('deliveryId')}`,"type IN ('operation:notification_bound','operation:notification_result','operation:notification_retry','operation:notification_reconcile','operation:push_claim','operation:push_result')"),
  );
  const where=(column:string,name:string)=>`${column} IN (SELECT * FROM ${name})`;
  const chats=where('chat_id','chat_ids'),jobs=where('job_id','job_ids'),users=where('user_id','scope_users');
  const finance=scope.lookupOwnerFinance?' OR master_id IN (SELECT * FROM masters)':'';
  const financialId=`json_extract(${arg('financialFact')},'$.id')`;
  const settlement=scope.decisionId===undefined?'':` OR obligation_id IN (${arg('decisionId')}||':refund',${arg('decisionId')}||':compensation')`;
  const obligations=jobs+settlement;
  const refusal=scope.refusalMasterId===undefined?'':` OR refusal_id IN (SELECT 'withdraw:'||offer_id FROM offers WHERE job_id=${arg('jobId')} AND master_id=${arg('refusalMasterId')})`;
  const refusalDecision=scope.decisionId===undefined?'':` OR refusal_id='resolution:'||${arg('decisionId')}`;
  define('selected_events',words(e));
  const read=scope.kind==='chat_read'||scope.kind==='inbox_read';
  const eventIds=words([
    read?`SELECT e.event_id FROM selected_events s CROSS JOIN domain_events e ON e.event_id=s.event_id
      WHERE e.type NOT IN ('operation:mark_chat_read','operation:mark_inbox_read') AND NOT EXISTS(${target?'SELECT 1 FROM event_scope WHERE event_sequence=e.event_sequence AND scope_kind=25':"SELECT 1 FROM p01_event_keys WHERE event_id=e.event_id AND kind='read:source'"})`:'SELECT * FROM selected_events',
    ...(read?['SELECT * FROM prior_receipts',target?'SELECT k.scope_id FROM prior_receipts p CROSS JOIN domain_events e ON e.event_id=p.event_id CROSS JOIN event_scope k INDEXED BY event_scope_owner ON k.event_sequence=e.event_sequence WHERE k.scope_kind=25':"SELECT k.value FROM prior_receipts p CROSS JOIN p01_event_keys k INDEXED BY p01_event_keys_owner ON k.event_id=p.event_id WHERE k.kind='read:source'"]:[]),
  ]);
  const version='WITH '+ctes.join(', ');
  const payload=JSON.stringify({...scope,graph});
  const query=(table:Table,sql:string):[Table,Statement]=>[table,repository.prepare(`${version} ${sql}`,[payload])];
  // Keep dependency rows even if their proof is absent, so the existing
  // invariant reports a failure rather than a different aggregate.
  const keyed=(table:Table,condition:string)=>query(table,`SELECT * FROM ${target?repository.source(table):table} WHERE ${condition} AND (SELECT data FROM input) IS NOT NULL`);
  return [
    ['policies',repository.db.prepare('SELECT * FROM policies')],
    ...(scope.catalog?(['catalog_revisions','catalog_texts','catalog_items'] as const).map((table):[Table,Statement]=>[table,repository.db.prepare(`SELECT * FROM ${table}`)]):[]),
    ...(scope.correction?[keyed('translation_corrections',`old_catalog_key=json_extract(${arg('correction')},'$.catalogKey') AND text_id=json_extract(${arg('correction')},'$.textId')`)]:[]),
    ...(any('scope_users')?[keyed('users',users),keyed('user_identities',users)]:[]),
    ...(hasScopeJobs?[keyed('jobs',jobs),keyed('job_financials',jobs),keyed('offers',jobs),keyed('payment_operations',jobs),
       keyed('financial_obligations',obligations),keyed('transfer_attempts',`obligation_id IN (SELECT obligation_id FROM financial_obligations WHERE ${obligations})`)]:[]),
    ...(hasScopeJobs||scope.financialFact?.kind==='ledger'?[keyed('ledger_entries',`ledger_id IN (SELECT 'commission:'||value FROM job_ids UNION SELECT 'recovery:'||value FROM job_ids) OR basis IN (SELECT 'recovery:'||value FROM job_ids)${finance}${scope.financialFact?.kind==='ledger'?` OR ledger_id=${financialId}`:''}${scope.decisionId!==undefined&&scope.lookupOwnerFinance?' OR basis IN (SELECT \'commission:\'||value FROM job_ids)':''}`)]:[]),
    ...(any('case_ids')?[keyed('resolution_cases',where('case_id','case_ids'))]:[]),
    ...(hasScopeChats?[keyed('chat_threads',chats),keyed('chat_messages',chats),keyed('chat_content_purges',chats),keyed('saved_translations',`message_id IN (SELECT message_id FROM chat_messages WHERE ${chats})`)]:[]),
    ...(any('requests')?[keyed('support_requests',where('request_id','requests'))]:[]),
    ...(any('attachment_ids')?[keyed('support_attachment_sets',where('set_id','attachment_ids'))]:[]),
    ...(any('repayments')?[keyed('debt_repayments',where('request_id','repayments'))]:[]),
    ...(scope.kind==='receipt_numbering'?[keyed('ledger_entries','ledger_id IN (SELECT receipt_id FROM debt_repayments WHERE request_id IN (SELECT * FROM repayments))')]:[]),
    ...(scope.kind==='repayment'&&scope.lookupOwnerFinance?[keyed('ledger_entries',`master_id IN (SELECT * FROM masters) OR ledger_id=${arg('receiptId')} OR basis='repayment:'||${arg('repaymentId')}`)]:[]),
    ...(scope.lookupOwnerFinance||scope.thresholdUpdate||target&&scope.refusalMasterId!==undefined?[keyed('master_finance',`master_id IN (SELECT * FROM masters)`)]:[]),
    ...((scope.lookupOwnerFinance&&scope.kind!=='repayment')||scope.refusalMasterId!==undefined||target&&(scope.thresholdUpdate||scope.lookupOwnerFinance)?[keyed('refusal_streaks','master_id IN (SELECT * FROM masters)')]:[]),
    ...((scope.lookupOwnerFinance&&scope.kind!=='repayment')||scope.refusalMasterId!==undefined?[keyed('refusal_records',`master_id IN (SELECT * FROM masters)${refusal}${refusalDecision}`)]:[]),
    ...(scope.thresholdUpdate||scope.lookupOwnerFinance&&scope.kind!=='repayment'?[['threshold_history',repository.db.prepare('SELECT * FROM threshold_history')] as [Table,Statement]]:[]),
    ...(scope.reviewId!==undefined?[keyed('reviews',`review_id=${arg('reviewId')} OR ${jobs}`)]:[]),
    ...(scope.hideHistory?[keyed('hidden_history',`user_id=${arg('actorId')} AND role=${arg('role')} AND job_id=${arg('jobId')}`)]:[]),
    ...(scope.inboxIds?.length?[keyed('inbox_messages',`message_id IN (${list('inboxIds')})`)]:[]),
    ...(scope.feedbackId===undefined?[]:[keyed('feedback',`feedback_id=${arg('feedbackId')}`)]),
    ...(scope.factId!==undefined||hasScopeJobs?[keyed('retention_records',`fact_id=${arg('factId')} OR fact_id IN (SELECT 'communication:'||value FROM job_ids UNION SELECT 'evidence:'||value FROM job_ids)` )]:[]),
    ...(scope.kind==='delivery'?[keyed('deliveries','delivery_id IN (SELECT * FROM delivery_ids)'),keyed('notification_preferences',`user_id=${arg('actorId')}`)]:[]),
    query('domain_events',`SELECT * FROM domain_events WHERE event_id IN (${eventIds}) ORDER BY event_sequence`),
  ];
}
