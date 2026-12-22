import type { AtomicRepository, CoreState, InformationReadScope, ReferenceReadScope, ReferenceReadState, AdminSessionReadState, AddressedUpdateReadState, PreferenceTransaction, PreferenceWriteState, OperationScope, OperationTransaction } from '../../application/ports.js';
import type { Principal, Result, Role } from '../../domain/core.js';
import type { InboxFilter } from '../../application/platform-inbox.js';
import { failure, success, own } from '../../domain/core.js';
import { compoundId, sameFact } from '../../domain/provenance.js';
import { pack, unpack, codecVersion, CodecError } from './d1-codec.js';
import { stateTables, project, materialize, materializeTransaction, materializeReference, materializeEventScope, materializeAddressedEvents, projectionKeys, indexProjectionRows, materializePreferenceAccess, materializePreferenceWrite, eventRow, preferenceRow, retentionRow } from './d1-projection.js';
import { operationGraph, operationStatements, readOperationGraph, selectsReceiptInventory, staticGraph } from './d1-operation-scope.js';
import { readAuditState } from './d1-audit-reader.js';
import { readFinancialOverviewState } from './d1-financial-overview-reader.js';
import { readDialogState, readPlatformInboxState } from './d1-dialog-reader.js';
import { readReadStateProjection } from './d1-read-state-reader.js';
import { readJobState, readHistoryState } from './d1-job-reader.js';
import { readPublicState } from './d1-public-reader.js';
import { readAdministrativeState } from './d1-administrative-reader.js';
import { readOrdinaryState } from './d1-ordinary-reader.js';
import type { AuditReadState } from '../../application/audit-projection.js';
import type { Row, Table, Projection } from './d1-projection.js';
import {assertD1Row,assertD1Values,D1CapacityError} from './d1-limits.js';
import type {D1Value} from './d1-limits.js';
import type { ChatMessage } from '../../domain/messaging.js';
import {assertRequestActive,observeRequestAdmission,requestFence} from '../request-execution-context.js';
import type {RequestFence} from '../request-execution-context.js';
import type { Diagnostics } from '../../application/diagnostics.js';
import { notificationPreference } from '../../application/invariants.js';
import { orderLifecycleOperations,transferLifecycleOperations,repaymentLifecycleOperations,financialOrderOperations,personalLifecycleOperations,accountLifecycleOperations,publicConfigurationOperations,administrativeConfigurationOperations } from '../../application/addressed-lifecycle.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import {hydrateProjection,physicalProjection,targetSources} from './d1-target-projection.js';
import {scopeStatements,splitReceipt} from './d1-event-scope.js';
import {readPlan} from './d1-planned-reader.js';

// Structural subset shared by D1 and the Node SQLite integration harness.
export interface Statement { bind(...values:D1Value[]):Statement }
interface ScopeWrite {token:string;guard:Statement[]}
export interface Database {
  prepare(sql:string):Statement;
  batch(statements:Statement[]):Promise<{success:boolean;results:Row[]}[]>;
}
export class RepositoryError extends Error {
  constructor(readonly code:'RepositoryUnavailable'|'RepositoryOutcomeUnknown'='RepositoryUnavailable') {super(code);}
}
const appendOnly=new Set<Table>(['consumed_claims','policies','refusal_records','inbox_messages','ledger_entries','domain_events','chat_content_purges']);
const tombstonePhotos=pack(null);
async function signatureDigest(value:string):Promise<string> {
  if(/^sha256:[a-f0-9]{64}$/.test(value))return value;
  return 'sha256:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');
}
// Persistence metadata, not source-control history. Shared admission validation
// keeps maintenance writes and domain reads subject to the same restore rules.
export const repositoryMetadataSql = "SELECT repository_meta.*,(SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:admission') AS transfer_admission,(SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:retired') AS transfer_retired FROM repository_meta WHERE id='core'";
export const repositoryMetadataWithSettingSql = `SELECT meta.*, setting.value_payload,setting.revision AS setting_revision
  FROM (${repositoryMetadataSql}) meta LEFT JOIN infrastructure_settings setting ON setting.setting_key=?`;
export interface RepositoryVersion {revision:number;admission:string|null}
export const transferWritePredicate = `NOT EXISTS(SELECT 1 FROM infrastructure_settings WHERE setting_key IN('transfer:source-pin','transfer:retired'))
  AND (SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:admission') IS ?`;
const requestWritePredicate = "EXISTS(SELECT 1 FROM infrastructure_settings AS rate, json_each(rate.value_payload,'$.value[1]') AS field, json_each(field.value,'$[1][1]') AS claim, json_each(claim.value,'$[1]') AS identity, json_each(claim.value,'$[1]') AS expiry WHERE rate.setting_key=? AND json_extract(field.value,'$[0]')='claims' AND json_extract(identity.value,'$[0]')='id' AND json_extract(identity.value,'$[1][1]')=? AND json_extract(expiry.value,'$[0]')='expiresAt' AND json_extract(expiry.value,'$[1][1]')>?)";
export function writeFence(admission:string|null,fence?:RequestFence){
  return {sql:transferWritePredicate+(fence?` AND ${requestWritePredicate}`:''),args:[admission,...(fence?[fence.key,fence.claimId,fence.now]:[])]};
}
const backgroundAdmission=new AsyncLocalStorage<string|null>();
export function withinRepositoryAdmission<T>(admission:string|null,run:()=>Promise<T>):Promise<T>{
  return backgroundAdmission.run(admission,run);
}
function assertAdmission(admission:string|null,db?:Database):void{
  const expected=backgroundAdmission.getStore();
  if(expected!==undefined&&expected!==admission||db&&!observeRequestAdmission(db,admission))throw new CodecError();
}
export function admittedRepositoryMetadata(rows: readonly Row[], db?:Database): RepositoryVersion {
  const row=rows[0];
  if(rows.length!==1||!row||row.codec_version!==codecVersion||typeof row.revision!=='number'||!Number.isSafeInteger(row.revision)||row.revision<0||row.commit_token!==null)throw new CodecError();
  if(row.transfer_retired!==null&&row.transfer_retired!==undefined)throw new CodecError();
  const payload=row.transfer_admission??null;
  if(payload!==null){
    const admission=unpack<{state:string;snapshotId:string;safetyDigest:string;targetId:string}>(payload);
    if(!admission||Object.keys(admission).length!==4||admission.state!=='active'||
      typeof admission.snapshotId!=='string'||!/^[a-f0-9]{64}$/.test(admission.snapshotId)||
      typeof admission.safetyDigest!=='string'||!/^[a-f0-9]{64}$/.test(admission.safetyDigest)||
      typeof admission.targetId!=='string'||!/^[a-f0-9]{32}$/.test(admission.targetId)||typeof payload!=='string')throw new CodecError();
    assertAdmission(payload,db);
    return {revision:row.revision,admission:payload};
  }
  assertAdmission(null,db);
  return {revision:row.revision,admission:null};
}
export interface Snapshot extends RepositoryVersion {state:CoreState;rows:Projection;receipts:Row[]}
interface TransactionRead<S> extends RepositoryVersion { state:S;receipts:Row[] }
const eventTailSql='SELECT event_sequence FROM domain_events ORDER BY event_sequence DESC LIMIT 1';
function nextEventSequence(tail:Row[]):number {
  if(!tail.length)return 0;
  const sequence=tail[0]!.event_sequence;
  if(tail.length!==1||typeof sequence!=='number'||!Number.isSafeInteger(sequence)||sequence<0||!Number.isSafeInteger(sequence+1))throw new CodecError();
  return sequence+1;
}
export class D1AtomicRepository implements AtomicRepository {
  private target=false;
  get usesEventScope(){return this.target;}
  async hasEventScope(){await this.hasSupportSchema();return this.target;}
  source(table:Table){return this.target?targetSources[table]??table:table;}
  private supportSchema:Promise<ReadonlySet<string>>|undefined;
  private operationSchema?:boolean;
  // 32 optimistic attempts bound contention without exposing F2 StaleRevision.
  constructor(readonly db:Database, readonly attempts=32,private readonly diagnostics?:Diagnostics) {
    if(!Number.isSafeInteger(attempts)||attempts<1||attempts>128)throw new Error('Invalid retry bound');
  }
  prepare(sql:string,values:readonly D1Value[]=[]):Statement {
    assertD1Values(values);
    const statement=this.db.prepare(sql);return values.length?statement.bind(...values):statement;
  }
  private hasSupportSchema():Promise<ReadonlySet<string>> {
    return this.supportSchema??=(async()=>{
      try {
        const result=await this.db.batch([this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN('support_attachment_sets','support_requests','saved_translations','chat_content_purges','event_scope')")]);
        if(result[0]?.results.some(row=>row.name==='event_scope')){
          this.target=true;
          result[0].results=result[0].results.filter(row=>row.name!=='event_scope');
        }
        if(result.length!==1||!result[0]!.success||![0,2,3,4].includes(result[0]!.results.length))throw new RepositoryError();
        if(result[0]!.results.some(row=>typeof row.name!=='string'||!['support_attachment_sets','support_requests','saved_translations','chat_content_purges'].includes(row.name)))throw new RepositoryError();
        const names=new Set(result[0]!.results.map(row=>String(row.name)));
        if(names.size!==result[0]!.results.length)throw new RepositoryError();
        if(names.size&&(!names.has('support_attachment_sets')||!names.has('support_requests')))throw new RepositoryError();
        if(this.target)names.add('event_scope');
        return names;
      }catch {this.supportSchema=undefined;throw new RepositoryError();}
    })();
  }
  /** Portable auxiliary settings use the global revision fence but do not
   * consume domain aggregates. Read only the same admission metadata. */
  async admittedRevision():Promise<number> {
    return (await this.admittedVersion()).revision;
  }
  async admittedVersion():Promise<RepositoryVersion> {
    try {
      await assertRequestActive();
      const result=await this.db.batch([this.db.prepare(repositoryMetadataSql)]);
      if(result.length!==1||!result[0]!.success)throw new RepositoryError();
      return admittedRepositoryMetadata(result[0]!.results,this.db);
    }catch{this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readEventCursor():Promise<number> {
    try {
      await assertRequestActive();
      const result=await this.db.batch([this.db.prepare(repositoryMetadataSql),this.db.prepare(eventTailSql)]);
      if(result.length!==2||result.some(row=>!row.success))throw new RepositoryError();
      admittedRepositoryMetadata(result[0]!.results);
      return nextEventSequence(result[1]!.results);
    }catch{this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async snapshot(operationId='',includeReceipts=true):Promise<Snapshot> {
    try {
      await assertRequestActive();
      const support=await this.hasSupportSchema();
      const statements=[this.db.prepare(repositoryMetadataSql),
        ...stateTables.map(t=>this.db.prepare((t==='support_attachment_sets'||t==='support_requests'||t==='saved_translations'||t==='chat_content_purges')&&!support.has(t)?'SELECT 1 AS empty_projection WHERE 0':`SELECT * FROM ${this.source(t)}`))];
      if(includeReceipts)statements.push(this.prepare('SELECT * FROM operation_receipts WHERE operation_id=? ORDER BY chunk_index',[operationId]));
      const result=await this.db.batch(statements);
      if(result.length!==statements.length||result.some(r=>!r.success))throw new RepositoryError();
      const meta=admittedRepositoryMetadata(result[0]!.results,this.db);
      const rows=Object.fromEntries(stateTables.map((table,i)=>[table,result[i+1]!.results.map(row=>({...row}))])) as Projection;
      if(this.target)hydrateProjection(rows,true);
      return {state:materialize(rows),rows,...meta,receipts:includeReceipts?result.at(-1)!.results:[]};
    }catch {throw new RepositoryError();}
  }
  async readAudit():Promise<AuditReadState> {
    try{return await readAuditState(this.db);}catch(error){this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw error;}
  }
  async readFinancialOverview(actor?:Principal,masterId:string|null=null,requestId?:string): Promise<CoreState> {
    try {
      await assertRequestActive();
      const schema=await this.hasSupportSchema();
      if(this.target&&actor&&(requestId!==undefined||masterId!==null))return await readPlan(this.db,requestId===undefined?'overview':'adminRepayment',
        {actor:actor.userId,role:actor.role,master:masterId,target:requestId??null});
      return await readFinancialOverviewState(this.db,schema);
    } catch {this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readDialogs(role: Role): Promise<CoreState> {
    try {
      await assertRequestActive();
      return await readDialogState(this.db, await this.hasSupportSchema(), role);
    } catch {this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readPlatformInbox(actor: Principal, input: InboxFilter): Promise<CoreState> {
    try {
      await assertRequestActive();
      return await readPlatformInboxState(this.db, await this.hasSupportSchema(), actor, input);
    } catch {this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readNotificationState(actor: Principal): Promise<CoreState> {
    try {
      await assertRequestActive();
      return await readReadStateProjection(this.db, await this.hasSupportSchema(), actor);
    } catch {this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readJob(jobId: string, actorId?: string): Promise<CoreState> {
    try {
      await assertRequestActive();
      const schema=await this.hasSupportSchema();
      if(this.target)return await readPlan(this.db,'job',{target:jobId,actor:actorId??''});
      return await readJobState(this.db,schema, {jobId, ...(actorId === undefined ? {} : {actorId})});
    } catch {this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readHistory(actorId: string, role: 'client' | 'master'): Promise<CoreState> {
    try {
      await assertRequestActive();
      const schema=await this.hasSupportSchema();
      return await readHistoryState(this.db,schema, {actorId, role});
    } catch {this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readInformationScope(scope:InformationReadScope):Promise<CoreState> {
    try {
      await assertRequestActive();
      await this.hasSupportSchema();
      if(this.target)switch(scope.kind){
        case 'public_jobs':return await readPlan(this.db,'public',{actor:'',role:'guest'});
        case 'feed':return await readPlan(this.db,'feed',{actor:scope.actorId,role:'master'});
        case 'debt':case 'cash_availability':return await readPlan(this.db,'debt',{actor:scope.actor.userId,target:scope.masterId});
        case 'repayment':return await readPlan(this.db,'repayment',{actor:scope.actor.userId,target:scope.requestId});
        case 'administrative':if(['feedback','contact','resolution'].includes(scope.resourceKind))
          return await readPlan(this.db,scope.resourceKind,{actor:scope.actor.userId,target:scope.id,role:scope.actor.role});
      }
      switch(scope.kind){
        case 'public_jobs': return await readPublicState(this.db,await this.hasSupportSchema(),{catalog:true});
        case 'feed': return await readPublicState(this.db,await this.hasSupportSchema(),{catalog:false,actorId:scope.actorId});
        case 'administrative': return await readAdministrativeState(this.db,await this.hasSupportSchema(),{kind:scope.resourceKind,id:scope.id,actor:scope.actor},this);
        case 'debt': case 'cash_availability': await this.hasSupportSchema();return await readOrdinaryState(this.db,{type:scope.kind,masterId:scope.masterId,actor:scope.actor},this);
        case 'repayment': return await readOrdinaryState(this.db,{type:'repayment',requestId:scope.requestId,actor:scope.actor},this);
      }
    } catch {this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readAdminSession(userId: string): Promise<AdminSessionReadState> {
    try {
      await assertRequestActive();
      const schema = await this.hasSupportSchema();
      // Count the canonical pending work, not notification deliveries or reads.
      // The last sender is selected by the existing (chat_id, position) index.
      const pendingSupport = schema.has('support_requests') ? "(SELECT COUNT(*) FROM support_requests WHERE status='pending')" : '0';
      const result = await this.db.batch([
        this.db.prepare(repositoryMetadataSql),
        this.prepare('SELECT display_name FROM users WHERE user_id=?', [userId]),
        this.db.prepare('SELECT * FROM policies'),
        this.db.prepare("SELECT * FROM domain_events WHERE type='operation:publish_policy' OR (type='resolution_opened' AND subject_id IN (SELECT case_id FROM resolution_cases WHERE status='admin_resolution_pending')) ORDER BY event_sequence"),
        this.db.prepare(`SELECT finance, pending + ${pendingSupport} + (SELECT COUNT(*) FROM chat_threads AS thread WHERE thread.context_type='support' AND thread.mode<>'closed' AND COALESCE((SELECT sender FROM chat_messages WHERE chat_id=thread.chat_id ORDER BY position DESC LIMIT 1),'user')<>'helpy') AS support FROM (SELECT COUNT(*) AS finance, COUNT(CASE WHEN support_chat_id IS NULL THEN 1 END) AS pending FROM debt_repayments WHERE status IN ('requested','agreed'))`),
      ]);
      if (result.length !== 5 || result.some(row => !row.success)) throw new RepositoryError();
      admittedRepositoryMetadata(result[0]!.results);
      const names = result[1]!.results;
      if (names.length > 1 || names.some(row => typeof row.display_name !== 'string')) throw new CodecError();
      const displayName = names.length ? names[0]!.display_name as string : userId;
      const { policies, events } = materializeReference({ policies: result[2]!.results, domain_events: result[3]!.results });
      const counts = result[4]!.results;
      const support = counts[0]?.support, finance = counts[0]?.finance;
      if (counts.length !== 1 || typeof support !== 'number' || !Number.isSafeInteger(support) || support < 0 ||
          typeof finance !== 'number' || !Number.isSafeInteger(finance) || finance < 0) throw new CodecError();
      // Only opening events belonging to still-pending cases were selected.
      const inbox = new Set(events.filter(event => event.type === 'resolution_opened' && event.recipients.includes(userId) &&
        own(event.recipientRoles, userId) === 'admin').map(event => event.subjectId)).size;
      return { displayName, policies, events, work: { support, finance, inbox } };
    } catch { this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable'); throw new RepositoryError(); }
  }
  async readReference(scope:ReferenceReadScope,userId?:string):Promise<ReferenceReadState> {
    try {
      await assertRequestActive();
      const statements:Statement[]=[this.db.prepare(repositoryMetadataSql)];
      const tables:Table[]=[];
      const add=(table:Table,sql:string,values:readonly D1Value[]=[])=>{tables.push(table);statements.push(this.prepare(sql,values));};
      // Match the exact dependencies of currentCatalog/catalogByKey and
      // effectivePolicy, including a catalog proof with an unexpected type.
      // JSON fields are encoded by the existing D1 codec, not a second schema.
      const fieldMatch=(column:'proof_payload'|'context_payload',field:string)=>
        `EXISTS(SELECT 1 FROM json_each(${column},'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='${field}' AND json_extract(field.value,'$[1][1]')=?)`;
      let events:string,values:D1Value[];
      if(scope==='catalog') {
        for(const table of ['catalog_revisions','catalog_texts','catalog_items'] as const)add(table,`SELECT * FROM ${table}`);
        events="type IN ('operation:save_catalog','operation:approve_text','operation:approve_content_set','operation:publish_catalog') OR "+fieldMatch('proof_payload','kind');
        values=['catalog'];
      }else if(scope==='policy') {
        add('policies','SELECT * FROM policies');events="type='operation:publish_policy'";values=[];
      }else if(scope==='repayment_methods'&&userId===undefined) {
        // Reuse the canonical method history, including the one-time snapshot
        // of initial methods. Policy provenance is part of the original query.
        add('policies','SELECT * FROM policies');
        events="type IN ('operation:publish_policy','operation:configure_repayment_method') OR ("+fieldMatch('proof_payload','kind')+" AND EXISTS(SELECT 1 FROM json_each(proof_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='initialMethods'))";
        values=['repayment'];
      }else if(scope==='preferences'&&userId!==undefined) {
        await this.hasSupportSchema();
        add('notification_preferences',`SELECT * FROM ${this.source('notification_preferences')} WHERE user_id=?`,[userId]);
        events="(type='operation:preferences' AND actor_id=?)";values=[userId];
      }else throw new CodecError();
      if(userId!==undefined){
        add('users','SELECT * FROM users WHERE user_id=?',[userId]);
        add('user_identities','SELECT * FROM user_identities WHERE user_id=?',[userId]);
        events+=" OR (type IN ('operation:login','operation:recover','operation:profile','operation:activate','operation:locale','operation:bind_contact') AND "+fieldMatch('context_payload','userId')+")";
        values.push(userId);
      }
      add('domain_events',`SELECT * FROM domain_events WHERE ${events} ORDER BY event_sequence`,values);
      const result=await this.db.batch(statements);
      if(result.length!==statements.length||result.some(row=>!row.success))throw new RepositoryError();
      admittedRepositoryMetadata(result[0]!.results);
      const selected:Partial<Projection>={};
      tables.forEach((table,index)=>{selected[table]=result[index+1]!.results;});
      return materializeReference(selected);
    }catch(error){this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readPushRegistration(userId:string,previous?:{userId:string;role:'client'|'master'}):Promise<Pick<CoreState,'users'|'events'|'deliveries'>> {
    try {
      await assertRequestActive();
      await this.hasSupportSchema();
      const statements=[this.db.prepare(repositoryMetadataSql),
        this.prepare('SELECT * FROM users WHERE user_id=?',[userId]),
        this.prepare('SELECT * FROM user_identities WHERE user_id=?',[userId]),
        this.db.prepare('SELECT * FROM domain_events ORDER BY event_sequence DESC LIMIT 1')];
      if(previous){
        statements.push(this.prepare(`SELECT * FROM ${this.source('deliveries')} WHERE recipient_role=? AND recipient_id=? AND channel='fcm'`,[previous.role,previous.userId]),
          this.prepare(`SELECT e.* FROM ${this.source('deliveries')} d CROSS JOIN domain_events e
            WHERE d.recipient_role=? AND d.recipient_id=? AND d.channel='fcm' AND e.subject_id=d.delivery_id
            AND e.type IN ('operation:push_result','operation:push_claim','operation:notification_bound','operation:notification_result') ORDER BY e.event_sequence`,[previous.role,previous.userId]),
          this.prepare(`SELECT e.* FROM ${this.source('deliveries')} d CROSS JOIN domain_events e
            WHERE d.recipient_role=? AND d.recipient_id=? AND d.channel='fcm' AND e.event_id=d.event_id ORDER BY e.event_sequence`,[previous.role,previous.userId]));
      }
      const result=await this.db.batch(statements);
      if(result.length!==statements.length||result.some(row=>!row.success))throw new RepositoryError();
      admittedRepositoryMetadata(result[0]!.results);
      const events=new Map<string,Row>();
      for(const row of [...(result[5]?.results??[]),...(result[6]?.results??[]),...result[3]!.results]){
        if(typeof row.event_id!=='string')throw new CodecError();
        const prior=events.get(row.event_id);
        if(prior&&!sameFact(prior,row))throw new CodecError();
        events.set(row.event_id,row);
      }
      const state=materializeEventScope({users:result[1]!.results,user_identities:result[2]!.results,
        deliveries:result[4]?.results??[],domain_events:[...events.values()]});
      return {users:state.users,events:state.events,deliveries:state.deliveries};
    }catch {this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readSupportRequests(userId:string,role:'client'|'master'|'admin'):Promise<CoreState> {
    try {
      await assertRequestActive();
      const schema=await this.hasSupportSchema();
      const hasRequests=schema.has('support_requests');
      // Inventory is global by contract. Keep its exact request rows, but
      // load complete dependent threads, sets and messages only for the
      // requests that the ordinary support projection will actually inspect.
      const filter=role==='admin'?'1=1':'user_id=? AND user_role=?',values=role==='admin'?[]:[userId,role];
      const requests=hasRequests?`SELECT * FROM support_requests WHERE ${filter}`:'SELECT 1 WHERE 0';
      const chats=hasRequests?`SELECT chat_id FROM support_requests WHERE ${filter} AND chat_id IS NOT NULL`:'SELECT 1 WHERE 0';
      const owners=hasRequests?`SELECT user_id FROM support_requests WHERE ${filter}`:'SELECT 1 WHERE 0';
      const args=hasRequests?values:[];
      const users=`user_id=? OR user_id IN (${owners})`;
      const proofKind=`EXISTS(SELECT 1 FROM json_each(proof_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='kind' AND json_extract(field.value,'$[1][1]') IN ('support_request','support_attachments'))`;
      const proofChat=`EXISTS(SELECT 1 FROM json_each(proof_payload,'$.value[1]') AS message WHERE json_extract(message.value,'$[0]')='message' AND EXISTS(SELECT 1 FROM json_each(message.value,'$[1][1]') AS field WHERE json_extract(field.value,'$[0]')='chatId' AND json_extract(field.value,'$[1][1]') IN (${chats})))`;
      const factChat=`EXISTS(SELECT 1 FROM json_each(facts_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='chatId' AND json_extract(field.value,'$[1][1]') IN (${chats}))`;
      const accountProof=`type IN ('operation:login','operation:recover','operation:profile','operation:activate','operation:locale','operation:bind_contact') AND EXISTS(SELECT 1 FROM json_each(context_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='userId' AND json_extract(field.value,'$[1][1]')=?)`;
      const result=await this.db.batch([
        this.db.prepare(repositoryMetadataSql),
        this.db.prepare(hasRequests?'SELECT * FROM support_requests':'SELECT 1 WHERE 0'),
        this.prepare(hasRequests?`SELECT * FROM support_attachment_sets WHERE set_id IN (SELECT attachment_set_id FROM (${requests}))`:'SELECT 1 WHERE 0',args),
        this.prepare(`SELECT * FROM chat_threads WHERE chat_id IN (${chats})`,args),
        this.prepare(`SELECT * FROM chat_messages WHERE chat_id IN (${chats})`,args),
        this.prepare(`SELECT * FROM users WHERE ${users}`,[userId,...args]),
        this.prepare(`SELECT * FROM user_identities WHERE ${users}`,[userId,...args]),
        this.prepare(`SELECT * FROM domain_events WHERE ${proofKind} OR type IN ('operation:request_support','contact_requested','support_opened','support_closed','operation:close_support') OR (type='operation:message' AND ${proofChat}) OR (type='chat_message' AND ${factChat}) OR (${accountProof}) ORDER BY event_sequence`,[...args,...args,userId]),
      ]);
      if(result.length!==8||result.some(row=>!row.success))throw new RepositoryError();
      admittedRepositoryMetadata(result[0]!.results);
      return materializeEventScope({support_requests:result[1]!.results,support_attachment_sets:result[2]!.results,chat_threads:result[3]!.results,chat_messages:result[4]!.results,users:result[5]!.results,user_identities:result[6]!.results,domain_events:result[7]!.results});
    }catch{this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  /** Qualified support history scopes; job/resolution still use the full
   * canonical path. No scoped state from this read may be used for writes. */
  async readAdministrativeChat(chatId:string,actor:Principal){
    await assertRequestActive();
    await this.hasSupportSchema();
    return this.target?this.readChatHistory(chatId,actor.userId,actor.role):this.read();
  }
  async readChatHistory(chatId:string,userId:string,role:Role):Promise<CoreState> {
    try {
      await assertRequestActive();
      const schema=await this.hasSupportSchema();
      if(!schema.has('support_requests'))return this.read();
      // Do not filter by the actor: an existing foreign conversation must
      // remain Unauthorized, rather than being misreported as NotFound.
      const probe=await this.db.batch([this.prepare('SELECT context_type,basis FROM chat_threads WHERE chat_id=?',[chatId])]);
      if(probe.length!==1||!probe[0]!.success||probe[0]!.results.length>1)throw new RepositoryError();
      const kind=probe[0]!.results[0];
      if(this.target){
        const plan=kind?.context_type==='support'&&kind.basis==='contact'?'contactChat':
          kind?.context_type==='support'&&kind.basis==='repayment'?'repaymentChat':
          kind?.context_type==='support'&&kind.basis==='resolution'?'resolutionChat':'jobChat';
        const state=await readPlan(this.db,plan,{chat:chatId,actor:userId,role});
        const thread=own(state.threads,chatId);
        if(thread&&(thread.context.type!==kind?.context_type||thread.context.type==='support'&&thread.context.basis!==kind?.basis))throw new RepositoryError();
        return state;
      }
      if(kind&&(kind.context_type!=='support'||(kind.basis!=='contact'&&kind.basis!=='repayment')))return this.read();
      const thread='SELECT * FROM chat_threads WHERE chat_id=?';
      const field=(column:string,name:string,comparison:string)=>
        `EXISTS(SELECT 1 FROM json_each(${column},'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='${name}' AND json_extract(field.value,'$[1][1]') ${comparison})`;
      const nested=(name:string,key:string,comparison:string)=>
        `EXISTS(SELECT 1 FROM json_each(proof_payload,'$.value[1]') AS proof WHERE json_extract(proof.value,'$[0]')='${name}' AND EXISTS(SELECT 1 FROM json_each(proof.value,'$[1][1]') AS child WHERE json_extract(child.value,'$[0]')='${key}' AND json_extract(child.value,'$[1][1]') ${comparison}))`;
      const requestIds=`IN (SELECT basis_id FROM (${thread}))`;
      const messageIds='IN (SELECT message_id FROM chat_messages WHERE chat_id=?)';
      const scope=["type='operation:publish_policy'"];
      const eventArgs:D1Value[]=[];
      if(kind){
        scope.push("(type IN ('support_opened','support_closed') AND subject_id=?)",
          `(type='operation:close_support' AND ${field('context_payload','chatId','= ?')})`,
          `(type='operation:message' AND (${nested('message','chatId','= ?')} OR ${nested('message','id',messageIds)}))`,
          `(type='chat_message' AND ${field('facts_payload','chatId','= ?')})`);
        eventArgs.push(chatId,chatId,chatId,chatId,chatId);
      }
      const statements:Statement[]=[this.db.prepare(repositoryMetadataSql)];
      const tables:Table[]=[];
      const add=(table:Table,sql:string,values:readonly D1Value[]=[])=>{tables.push(table);statements.push(this.prepare(sql,values));};
      add('chat_threads',thread,[chatId]);
      if(kind)add('chat_messages','SELECT * FROM chat_messages WHERE chat_id=?',[chatId]);
      add('policies','SELECT * FROM policies');
      // Account evidence is needed for the requesting identity, not for
      // every participant or every registered account.
      add('users',"SELECT * FROM users WHERE user_id=? AND ?<>'admin'",[userId,role]);
      add('user_identities',"SELECT * FROM user_identities WHERE user_id=? AND ?<>'admin'",[userId,role]);
      if(kind?.basis==='contact'){
        const request=`SELECT * FROM support_requests WHERE request_id ${requestIds}`;
        const setIds=`IN (SELECT attachment_set_id FROM (${request}))`;
        add('support_requests',request,[chatId]);
        add('support_attachment_sets',`SELECT * FROM support_attachment_sets WHERE set_id ${setIds}`,[chatId]);
        // Match proofs by their immutable operands, including an unexpected
        // operation type. Routing by a mutable request owner or by the
        // physical subject alone would omit relevant contradictory proofs.
        scope.push(`(type='contact_requested' AND subject_id ${requestIds})`,
          `(${field('proof_payload','kind',"= 'support_request'")} AND ${nested('request','id',requestIds)})`,
          `(${field('proof_payload','kind',"= 'support_attachments'")} AND ${nested('set','id',setIds)})`);
        eventArgs.push(chatId,chatId,chatId);
      }else if(kind?.basis==='repayment'){
        const repayment=`SELECT * FROM debt_repayments WHERE request_id ${requestIds}`;
        add('debt_repayments',repayment,[chatId]);
        const receiptIds=`IN (SELECT receipt_id FROM (${repayment}))`;
        // The repayment basis itself and its received receipt remain part of
        // the canonical projection, including the immutable receipt basis.
        scope.push(`(${field('proof_payload','kind',"= 'repayment'")} AND (${nested('request','id',requestIds)} OR ${nested('receipt','id',receiptIds)}))`);
        eventArgs.push(chatId,chatId);
      }
      if(role!=='admin'){
        scope.push(`(type IN ('operation:login','operation:recover','operation:profile','operation:activate','operation:locale','operation:bind_contact') AND ${field('context_payload','userId','= ?')})`);
        eventArgs.push(userId);
      }
      add('domain_events',`SELECT * FROM domain_events WHERE ${scope.join(' OR ')} ORDER BY event_sequence`,eventArgs);
      const result=await this.db.batch(statements);
      if(result.length!==statements.length||result.some(row=>!row.success))throw new RepositoryError();
      admittedRepositoryMetadata(result[0]!.results);
      const current=result[1]!.results[0];
      // Recheck the discriminator inside the same batch as the evidence.
      // A restore or concurrent change cannot switch to an incomplete scope.
      if(kind ? result[1]!.results.length!==1||current?.context_type!=='support'||current.basis!==kind.basis : result[1]!.results.length!==0)return this.read();
      const selected:Partial<Projection>={};
      tables.forEach((table,index)=>{selected[table]=result[index+1]!.results;});
      return materializeEventScope(selected);
    }catch{this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async readAddressedUpdates(userId:string,role:'client'|'master'|'admin',start:number|null,limit:number,anchored=false):Promise<AddressedUpdateReadState> {
    try {
      await assertRequestActive();
      if(start!==null&&(!Number.isSafeInteger(start)||start<0)||!Number.isSafeInteger(limit)||limit<1||limit>500)throw new CodecError();
      // Both cursor and event window belong to the same serializable batch.
      const tail='COALESCE((SELECT event_sequence+1 FROM domain_events ORDER BY event_sequence DESC LIMIT 1),0)';
      const recipient=`EXISTS(SELECT 1 FROM json_each(recipients_payload,'$.value[1]') AS recipient WHERE json_extract(recipient.value,'$[0]')='string' AND json_extract(recipient.value,'$[1]')=?)`;
      // In addition to original notification recipients, include support
      // lifecycle operations in the same bounded window. The application
      // applies current permissions and checks the exact immutable context.
      const supportContext=`EXISTS(SELECT 1 FROM json_each(context_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='kind' AND json_extract(field.value,'$[1][1]')='support')`;
      const supportScope=role==='admin'?`type IN ('operation:support','operation:close_support','operation:withdraw_support_request') OR (((type='chat_message' AND actor_role IN ('client','master')) OR (type='operation:message' AND actor_role='admin')) AND ${supportContext})`:
        `type IN ('operation:request_support','operation:withdraw_support_request','operation:close_support'${role==='master'?",'operation:support'":''}) AND EXISTS(SELECT 1 FROM json_each(context_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='userId' AND json_extract(field.value,'$[1][1]')=?) AND EXISTS(SELECT 1 FROM json_each(context_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='userRole' AND json_extract(field.value,'$[1][1]')=?)`;
      // Own immutable receipts and messages are invalidations for other
      // active devices of the same role, not notifications to other users.
      const ownTypes=[...personalLifecycleOperations,'operation:mark_chat_read','operation:mark_inbox_read',...(role==='admin'?[]:['operation:message'])];
      const ownScope=`actor_id=? AND actor_role=? AND type IN (${ownTypes.map(()=>'?').join(',')})`;
      // Use the same explicit allowlists as the application and restrict
      // mobile candidates to their immutable participant/repayment context.
      const inTypes=(types:readonly string[])=>`type IN (${types.map(()=>'?').join(',')})`;
      const contextField=(key:'kind'|'clientId'|'masterId')=>`EXISTS(SELECT 1 FROM json_each(context_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='${key}' AND json_extract(field.value,'$[1][1]')=?)`;
      const jobTypes=role==='admin'?[...financialOrderOperations,...transferLifecycleOperations]:[...orderLifecycleOperations,...transferLifecycleOperations];
      const lifecycleScope=role==='admin'?`${inTypes(jobTypes)} OR ${inTypes(repaymentLifecycleOperations)}`:
        `(${inTypes(jobTypes)} AND ${contextField('kind')} AND ${contextField(role==='client'?'clientId':'masterId')})${role==='master'?` OR (${inTypes(repaymentLifecycleOperations)} AND ${contextField('kind')} AND ${contextField('masterId')})`:''}`;
      const lifecycleArgs:D1Value[]=role==='admin'?[...jobTypes,...repaymentLifecycleOperations]:
        [...jobTypes,'job',userId,...(role==='master'?[...repaymentLifecycleOperations,'repayment',userId]:[])];
      const configTypes=role==='admin'?administrativeConfigurationOperations:publicConfigurationOperations;
      const configurationScope=inTypes(configTypes);
      const accountScope=role==='admin'?'0':`actor_id=? AND ${inTypes(accountLifecycleOperations)}`;
      const configurationArgs:D1Value[]=[...configTypes,...(role==='admin'?[]:[userId,...accountLifecycleOperations])];
      // Select only the entitled master's threshold candidate within the
      // existing bounded window. The application validates the complete proof.
      const thresholdScope=role==='admin'?"type='operation:threshold'":role==='master'?
        "type='operation:threshold' AND actor_role='admin' AND EXISTS(SELECT 1 FROM json_each(proof_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='masterId' AND json_extract(field.value,'$[1][1]')=?)":'0';
      const thresholdArgs:D1Value[]=role==='master'?[userId]:[];
      const scopeArgs=role==='admin'?[]:[userId,role];
      const statements:Statement[]=[
        this.db.prepare(`SELECT meta.*,${tail} AS event_cursor FROM (${repositoryMetadataSql}) AS meta`),
        this.prepare(`WITH cursor AS (SELECT CASE WHEN ? BETWEEN 0 AND total THEN ? ELSE total END AS start FROM (SELECT ${tail} AS total)) SELECT * FROM domain_events WHERE event_sequence>=(SELECT start FROM cursor) AND event_sequence<(SELECT start FROM cursor)+? AND (${recipient} OR (${supportScope}) OR (${ownScope}) OR (${lifecycleScope}) OR (${configurationScope}) OR (${accountScope}) OR (${thresholdScope})) ORDER BY event_sequence`,[start,start,limit,userId,...scopeArgs,userId,role,...ownTypes,...lifecycleArgs,...configurationArgs,...thresholdArgs]),
      ];
      if(role!=='admin')statements.push(
        this.prepare('SELECT * FROM users WHERE user_id=?',[userId]),
        this.prepare('SELECT * FROM user_identities WHERE user_id=?',[userId]),
        this.prepare(`SELECT * FROM domain_events WHERE type IN ('operation:login','operation:recover','operation:profile','operation:activate','operation:locale','operation:bind_contact') AND EXISTS(SELECT 1 FROM json_each(context_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='userId' AND json_extract(field.value,'$[1][1]')=?) ORDER BY event_sequence`,[userId]),
      );
      if(anchored){
        // The end marker is from this same snapshot, including windows with
        // no events addressed to this principal. Never send raw markers.
        const marker=(alias:string)=>`json_array(${['event_id','event_sequence','operation_id','type','subject_id','actor_id','actor_role','at','recipients_payload','roles_payload','context_payload','facts_payload','proof_payload','timers_payload','retentions_payload','policy_version'].map(column=>`${alias}.${column}`).join(',')})`;
        const beforeSequence=start===null?null:start-1,afterSequence=start===null?null:Math.min(Number.MAX_SAFE_INTEGER,start+limit-1);
        statements.push(this.prepare(`SELECT last.event_sequence+1 AS tip,${marker('last')} AS tail_marker,
          CASE WHEN ?<last.event_sequence THEN (SELECT ${marker('e')} FROM domain_events e WHERE e.event_sequence=?) END AS before_marker,
          CASE WHEN ?<last.event_sequence THEN (SELECT ${marker('e')} FROM domain_events e WHERE e.event_sequence=?) END AS after_marker
          FROM domain_events last ORDER BY last.event_sequence DESC LIMIT 1`,[beforeSequence,beforeSequence,afterSequence,afterSequence]));
      }
      const result=await this.db.batch(statements);
      if(result.length!==statements.length||result.some(row=>!row.success))throw new RepositoryError();
      const {admission}=admittedRepositoryMetadata(result[0]!.results,this.db);
      const generation=admission===null?'initial':unpack<{targetId:string}>(admission).targetId;
      const total=result[0]!.results[0]?.event_cursor;
      if(typeof total!=='number'||!Number.isSafeInteger(total)||total<0)throw new CodecError();
      const from=start!==null&&start<=total?start:total;
      const after=Math.min(from+limit,total),rows=result[1]!.results;
      if(rows.length>limit||rows.some(row=>typeof row.event_sequence!=='number'||row.event_sequence<from||row.event_sequence>=after))throw new CodecError();
      const {users,consumedClaims,events}=materializeReference(role==='admin'?{}:{users:result[2]!.results,user_identities:result[3]!.results,domain_events:result[4]!.results});
      const marker=anchored?result.at(-1)!.results[0]:undefined;
      if(anchored&&(marker?.tip??0)!==total)throw new CodecError();
      const anchorText=(value:unknown)=>typeof value==='string'?value:null;
      const tailMarker=anchorText(marker?.tail_marker);
      const anchors=anchored?{before:start===total?tailMarker:anchorText(marker?.before_marker),after:after===total?tailMarker:anchorText(marker?.after_marker),tail:tailMarker}:undefined;
      return {account:{users,consumedClaims,events},events:materializeAddressedEvents(rows),after,tail:total,generation,...(anchors?{anchors}:{})};
    }catch{this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw new RepositoryError();}
  }
  async read():Promise<CoreState> {
    try{return (await this.snapshot('',false)).state;}catch(error){this.diagnostics?.start('database','read').finish('unavailable','RepositoryUnavailable');throw error;}
  }
  async receiptHint(operationId:string):Promise<Result<boolean>> {
    try {
      const result=await this.db.batch([this.prepare('SELECT 1 AS present FROM operation_receipts WHERE operation_id=? LIMIT 1',[operationId])]);
      if(result.length!==1||!result[0]!.success||result[0]!.results.length>1||result[0]!.results.some(row=>row.present!==1))return failure('RepositoryUnavailable');
      return success(result[0]!.results.length===1);
    }catch{return failure('RepositoryUnavailable');}
  }
  async receipt<T>(rows:Row[],actor:string,signature:string):Promise<Result<T>|null> {
    if(!rows.length)return null;
    if(rows.some((r,i)=>r.chunk_index!==i||r.chunk_count!==rows.length||r.codec_version!==codecVersion||r.actor_id!==rows[0]!.actor_id||r.signature!==rows[0]!.signature||typeof r.payload_chunk!=='string'))throw new RepositoryError();
    if(rows[0]!.actor_id!==actor||rows[0]!.signature!==signature&&rows[0]!.signature!==await signatureDigest(signature))return failure('Conflict');
    let result:Result<T>;try{result=unpack<Result<T>>(rows.map(r=>r.payload_chunk).join(''));}catch{throw new RepositoryError();}
    if(!result||result.ok!==true||!Object.hasOwn(result,'value')||Object.keys(result).length!==2)throw new RepositoryError();
    return result;
  }
  async replay<T>(id:string,actor:string,signature:string,access:(s:CoreState)=>Result<void>):Promise<Result<T>|null> {
    const s=await this.snapshot(id),allowed=access(structuredClone(s.state));
    return allowed.ok?this.receipt<T>(s.receipts,actor,signature):allowed;
  }
  async hasOperationSchema():Promise<boolean> {
    if(this.operationSchema!==undefined)return this.operationSchema;
    const result=await this.db.batch([this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN('p01_event_keys','event_scope')")]);
    if(result.length!==1||!result[0]!.success||result[0]!.results.length>1)throw new RepositoryError();
    this.target=result[0]!.results[0]?.name==='event_scope';
    return this.operationSchema=result[0]!.results.length===1;
  }
  async operationTransaction(scope:OperationScope):Promise<OperationTransaction|null> {
    await assertRequestActive();
    if(!await this.hasOperationSchema())return null;
    const immutableScope=structuredClone(scope),fixed=this.target?staticGraph(immutableScope):null;
    const receiptInventory=selectsReceiptInventory(immutableScope);
    type Graph=ReturnType<typeof readOperationGraph>;
    let cached:{origin:RepositoryVersion;graph:Graph}|undefined;
    const load=async(id?:string,write=false)=>{
      let speculative=!!cached;
      for(let attempt=0;attempt<this.attempts;attempt++){
        await assertRequestActive();
        let origin:RepositoryVersion|undefined,graph:Graph;
        if(fixed)graph=fixed;
        else if(speculative&&cached)({origin,graph}=cached);
        else {
          const keys=await this.db.batch([this.db.prepare(repositoryMetadataSql),operationGraph(this,immutableScope)]);
          if(keys.length!==2||keys.some(row=>!row.success))throw new RepositoryError();
          origin=admittedRepositoryMetadata(keys[0]!.results,this.db);
          graph=readOperationGraph(keys[1]!.results);
        }
        const selected=operationStatements(this,immutableScope,graph);
        const statements=[this.db.prepare(repositoryMetadataSql),...selected.map(([,statement])=>statement)];
        if(write)statements.push(this.db.prepare(eventTailSql));
        if(id!==undefined)statements.push(this.prepare('SELECT * FROM operation_receipts WHERE operation_id=? ORDER BY chunk_index',[id]));
        const result=await this.db.batch(statements);
        if(result.length!==statements.length||result.some(row=>!row.success))throw new RepositoryError();
        const {revision,admission}=admittedRepositoryMetadata(result[0]!.results,this.db);
        if(origin&&(revision!==origin.revision||admission!==origin.admission)){
          cached=undefined;
          if(speculative){attempt--;speculative=false;}
          continue;
        }
        if(this.target&&!fixed)cached={origin:{revision,admission},graph};
        const rows=Object.fromEntries(stateTables.map(table=>[table,[] as Row[]])) as Projection;
        selected.forEach(([table],index)=>{rows[table]=result[index+1]!.results;});
        if(this.target)hydrateProjection(rows,false,receiptInventory);
        const state=materializeTransaction(rows),sequence=write?nextEventSequence(result[selected.length+1]!.results):0;
        return {state,rows,revision,admission,sequence,receipts:id===undefined?[]:result.at(-1)!.results};
      }
      throw new RepositoryError();
    };
    const transact=<T>(id:string,actor:string,signature:string,replay:'return'|'reject',update:(state:CoreState)=>Result<T>,access?: (state:CoreState)=>Result<void>,retirement?:{readonly providerId:string;readonly tokenDigest:string})=>{
      const run=()=>this.commitChanges(id,actor,signature,replay,()=>load(id,true),update,async(before,after,scope)=>{
        cached=undefined;
        const old=new Map(before.rows.domain_events.map(row=>[row.event_id,row.event_sequence as number]));
        const length=before.state.events.length;
        if(after.events.length<length||before.state.events.some((event,i)=>event.id!==after.events[i]?.id))throw new RepositoryError();
        const rows=project(after,(event,i)=>{
          const sequence=i<length?old.get(event.id):before.sequence+i-length;
          if(sequence===undefined||!Number.isSafeInteger(sequence))throw new CodecError();
          return sequence;
        });
        const redacted:string[]=[];
        const diff=this.diff(before.rows,rows,messageId=>redacted.push(messageId),scope,receiptInventory);
        if(!sameFact(after,materializeTransaction(rows)))throw new RepositoryError();
        return [...diff,...(redacted.length?await this.scrubMessageReceipts(before.state,redacted):[]),...(retirement?[
          this.prepare('INSERT OR IGNORE INTO push_invalid_tokens(provider,token_digest) VALUES(?,?)',[retirement.providerId,retirement.tokenDigest]),
          this.prepare('DELETE FROM push_bindings WHERE provider=? AND token_digest=?',[retirement.providerId,retirement.tokenDigest]),
        ]:[])];
      },access);
      return this.diagnostics?this.diagnostics.result('database','write',run,{operation:id}):run();
    };
    return {
      read:async()=>(await load()).state,
      replay:async<T>(id:string,actor:string,signature:string,access:(state:CoreState)=>Result<void>)=>{
        const current=await load(id),allowed=access(current.state);
        return allowed.ok?this.receipt<T>(current.receipts,actor,signature):allowed;
      },
      transact,
      transactWithPushRetirement:<T>(id:string,actor:string,signature:string,update:(s:CoreState)=>Result<T>,retirement:{readonly providerId:string;readonly tokenDigest:string})=>{
        if(!retirement.providerId||retirement.providerId.length>256||!/^[a-f0-9]{64}$/.test(retirement.tokenDigest))return Promise.resolve(failure('InvalidReference'));
        return transact(id,actor,signature,'return',update,undefined,retirement);
      },
    };
  }
  preferenceTransaction(userId:string,role:Role):PreferenceTransaction {
    const actor=`${userId}:${role}`,key=actor;
    const read=async(id?:string,write=false)=>{
      await assertRequestActive();
      await this.hasSupportSchema();
      const statements=[this.db.prepare(repositoryMetadataSql),
        this.prepare("SELECT * FROM users WHERE user_id=? AND ?<>'admin'",[userId,role]),
        this.prepare("SELECT * FROM user_identities WHERE user_id=? AND ?<>'admin'",[userId,role]),
        this.prepare(`SELECT e.* FROM ${this.target?'event_scope s INDEXED BY event_scope_exact_context CROSS JOIN domain_events e ON e.event_sequence=s.event_sequence':'domain_events e'} WHERE e.type IN ('operation:login','operation:recover','operation:profile','operation:activate','operation:locale','operation:bind_contact') AND ?<>'admin' ${this.target?'AND s.scope_kind=1 AND s.scope_id=? AND s.scope_kind IN (1,26) AND (s.source_mask & 1)<>0':''} AND EXISTS(SELECT 1 FROM json_each(e.context_payload,'$.value[1]') AS field WHERE json_extract(field.value,'$[0]')='userId' AND json_extract(field.value,'$[1][1]')=?) ORDER BY e.event_sequence`,this.target?[role,userId,userId]:[role,userId]),
      ];
      if(write)statements.push(this.db.prepare('SELECT * FROM policies'),
        this.db.prepare("SELECT * FROM domain_events WHERE type='operation:publish_policy'"),
        this.prepare("SELECT * FROM domain_events WHERE type='operation:preferences' AND actor_id=? AND actor_role=? ORDER BY event_sequence DESC LIMIT 1",[userId,role]),
        this.prepare(`SELECT * FROM ${this.source('notification_preferences')} WHERE user_id=? AND role=?`,[userId,role]),
        this.db.prepare(eventTailSql));
      if(id!==undefined)statements.push(this.prepare('SELECT * FROM operation_receipts WHERE operation_id=? ORDER BY chunk_index',[id]));
      const result=await this.db.batch(statements);
      if(result.length!==statements.length||result.some(r=>!r.success))throw new RepositoryError();
      const meta=admittedRepositoryMetadata(result[0]!.results,this.db),receipts=id===undefined?[]:result.at(-1)!.results;
      const state=materializePreferenceAccess(result[1]!.results,result[2]!.results,write?[...result[3]!.results,...result[5]!.results,...result[6]!.results]:result[3]!.results);
      return {state,...meta,receipts,results:result};
    };
    const load=async(id:string)=>{
      const current=await read(id,true);
      const state=materializePreferenceWrite(current.state,current.results[4]!.results,current.results[7]!.results);
      notificationPreference(state,userId,role);
      return {...current,state,sequence:nextEventSequence(current.results[8]!.results)};
    };
    const changes=(before:Awaited<ReturnType<typeof load>>,after:PreferenceWriteState,scope:ScopeWrite)=>{
      const {events,preferences,retention,retentionOrigins,...identity}=after;
      const prior=before.state,added=events.at(-1),next=own(preferences,key);
      if(!sameFact(identity,{users:prior.users,consumedClaims:prior.consumedClaims,policies:prior.policies})||
        events.length!==prior.events.length+1||!sameFact(events.slice(0,-1),prior.events)||!added||!next||Object.keys(preferences).length!==1||
        added.type!=='operation:preferences'||added.actorId!==userId||added.actorRole!==role||added.proof?.kind!=='preferences'||
        !sameFact(added.proof.preference,next)||added.id!==compoundId(added.operationId,added.type,added.subjectId))throw new RepositoryError();
      const factId=`audit:${added.id}`,fact=own(retention,factId);
      if(!fact||!sameFact(retention,retentionOrigins)||Object.keys(retention).length!==1||!sameFact(added.retentions,[{id:factId,fact}]))throw new RepositoryError();
      const row=eventRow(added,before.sequence),pref=preferenceRow(key,next),statements:Statement[]=[];
      materializeAddressedEvents([row]);
      if(!sameFact(next,own(prior.preferences,key))) {
        assertD1Row(pref);
        statements.push(this.prepare(`INSERT INTO ${this.target?'recipient_preferences':'notification_preferences'}(user_id,role,events_payload,channels_payload,sound_requested) VALUES(?,?,?,?,?) ON CONFLICT(user_id,role) DO UPDATE SET events_payload=excluded.events_payload,channels_payload=excluded.channels_payload,sound_requested=excluded.sound_requested`,Object.values(pref)));
      }
      const {record_kind:_,...record}=retentionRow(factId,'current',fact);
      const changes:[string,Row][]=this.target?[['domain_events',splitReceipt(row)],['retention_records',record]]:
        [['domain_events',row],['retention_records',retentionRow(factId,'current',fact)],['retention_records',retentionRow(factId,'origin',fact)]];
      for(const [table,value] of changes) {
        assertD1Row(value);
        const columns=Object.keys(value);
        statements.push(this.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`,Object.values(value)));
        if(this.target&&table==='domain_events')statements.push(...this.writeScope([row],scope));
      }
      return statements;
    };
    return {
      read:async()=>(await read()).state,
      replay:async<T>(id:string,signature:string,access:Parameters<PreferenceTransaction['replay']>[2])=>{
        const current=await read(id),allowed=access(current.state);
        return allowed.ok?this.receipt<T>(current.receipts,actor,signature):allowed;
      },
      transact:<T>(id:string,signature:string,update:(s:PreferenceWriteState)=>Result<T>,access:Parameters<PreferenceTransaction['transact']>[3])=>{
        const run=()=>this.commitChanges(id,actor,signature,'return',()=>load(id),update,changes,access);
        return this.diagnostics?this.diagnostics.result('database','write',run,{operation:id}):run();
      },
    };
  }
  guard({revision,admission}:RepositoryVersion,token:string,fence?:RequestFence):Statement {
    const guard=writeFence(admission,fence);
    return this.prepare(`UPDATE repository_meta SET revision=revision+1,commit_token=? WHERE id='core' AND revision=? AND codec_version=? AND commit_token IS NULL AND ${guard.sql}`,[token,revision,codecVersion,...guard.args]);
  }
  end(token:string,checks:Statement[]=[]):Statement[] {return [
    ...checks.length?checks:[this.prepare("UPDATE repository_meta SET revision=CASE WHEN commit_token=? THEN revision ELSE -1 END WHERE id='core'",[token])],
    this.prepare("UPDATE repository_meta SET commit_token=NULL WHERE id='core' AND commit_token=?",[token])];}
  private writeScope(events:Row[],scope:ScopeWrite){
    const plan=scopeStatements(this.db,events,scope.token);
    scope.guard.push(...plan.guard);
    return plan.insert;
  }
  auditedWrites(snapshot:Snapshot,token:string,additional:Statement[],state=snapshot.state){
    const scope:ScopeWrite={token,guard:[]};
    return [...this.diff(snapshot.rows,project(state),undefined,scope),...additional,...this.end(token,scope.guard)];
  }
  diff(before:Projection,after:Projection,onRedactMessage?:(id:string)=>void,scope?:ScopeWrite,receiptInventory=true):Statement[] {
    const deletes:Statement[]=[],inserts:Statement[]=[],updates:Statement[]=[],privateUpdates:Statement[]=[],earlyUpdates:Statement[]=[],sizes=new Map<string,number>();
    const events=after.domain_events;
    if(this.target){before=physicalProjection(before,receiptInventory);after=physicalProjection(after,receiptInventory);}
    for(const table of stateTables) {
      const name=this.target&&table==='master_finance'?'master_state':this.target&&table==='notification_preferences'?'recipient_preferences':table;
      const single=this.target&&table==='retention_records';
      const columns=single?['fact_id']:projectionKeys[table];
      const indexed=(rows:Row[])=>single?new Map(rows.map(row=>[String(row.fact_id),row])):indexProjectionRows(table,rows);
      const old=indexed(before[table]),next=indexed(after[table]);
      const changedRows=new Set<string>();
      if(this.target&&!receiptInventory&&table==='debt_repayments'){
        for(const [id,row] of old)if(row.receipt_id!==null&&!sameFact(row,next.get(id)))throw new CodecError();
        for(const [id,row] of next)if(row.receipt_id!==null&&!sameFact(row,old.get(id)))throw new CodecError();
      }
      // Compare and validate each changed row once, retaining full-row limits.
      for(const [id,row] of next)if(!sameFact(row,old.get(id))){assertD1Row(row,sizes);changedRows.add(id);}
      for(const [id,row] of old)if(!next.has(id)||changedRows.has(id)) {
        const replacement=next.get(id);
        if(table==='chat_messages'&&onRedactMessage&&replacement&&row.photo_ids_payload!==tombstonePhotos&&replacement.photo_ids_payload===tombstonePhotos)onRedactMessage(String(row.message_id));
        let redaction=false;
        if(table==='domain_events'&&replacement) {
          const a=unpack<{kind:string;message:ChatMessage}>(row.proof_payload),b=unpack<{kind:string;message:ChatMessage}>(replacement.proof_payload);
          redaction=row.type==='operation:message'&&a?.kind==='message'&&b?.kind==='message'&&typeof a.message.original==='string'&&b.message.original===null&&
            sameFact({...a,message:{...a.message,original:null}},b)&&sameFact({...row,proof_payload:''},{...replacement,proof_payload:''})&&
            after.chat_content_purges.some(p=>p.chat_id===a.message.chatId&&(JSON.parse(String(p.message_ids_json)) as string[]).includes(a.message.id));
        }
        if(appendOnly.has(table)&&!redaction)throw new RepositoryError();
        if(replacement&&row.position===replacement.position) {
          const changed=Object.keys(replacement).filter(c=>!columns.includes(c)&&!Object.is(row[c],replacement[c]));
          const update=this.prepare(`UPDATE ${name} SET ${changed.map(c=>`${c}=?`).join(',')} WHERE ${columns.map(c=>`${c}=?`).join(' AND ')}`,
            [...changed.map(c=>replacement[c]!),...columns.map(c=>row[c]!)]);
          (redaction?privateUpdates:table==='catalog_revisions'&&row.is_current===1&&replacement.is_current===0?earlyUpdates:updates).push(update);
        }else if(name==='recipient_preferences'){
          const args=columns.map(c=>row[c]!);
          deletes.push(this.prepare('DELETE FROM recipient_preferences WHERE user_id=? AND role=? AND locale IS NULL',args),
            this.prepare('UPDATE recipient_preferences SET events_payload=NULL,channels_payload=NULL,sound_requested=NULL WHERE user_id=? AND role=? AND locale IS NOT NULL',args));
        }else deletes.push(this.prepare(`DELETE FROM ${name} WHERE ${columns.map(c=>`${c}=?`).join(' AND ')}`,columns.map(c=>row[c]!)));
      }
      for(const [id,row] of next)if(changedRows.has(id)) {
        if(old.has(id)&&old.get(id)!.position===row.position)continue;
        const cols=Object.keys(row);
        const conflict=name==='recipient_preferences'?' ON CONFLICT(user_id,role) DO UPDATE SET events_payload=excluded.events_payload,channels_payload=excluded.channels_payload,sound_requested=excluded.sound_requested':'';
        inserts.push(this.prepare(`INSERT INTO ${name} (${cols.join(',')}) VALUES (${cols.map(()=>'?').join(',')})${conflict}`,cols.map(c=>row[c]!)));
      }
      if(this.target&&table==='domain_events'){
        const added=events.filter(row=>!old.has(compoundId(String(row.event_id))));
        if(!receiptInventory&&added.some(row=>row.type==='operation:receive_repayment'||row.type==='operation:receipt_number'))throw new CodecError();
        if(added.length){
          if(!scope)throw new RepositoryError();
          inserts.push(...this.writeScope(added,scope));
        }
      }
    }
    return [this.db.prepare('PRAGMA defer_foreign_keys=ON'),...earlyUpdates,...deletes.reverse(),...updates,...inserts,...privateUpdates];
  }
  async receiptStatements(id:string,actor:string,signature:string,result:Result<unknown>):Promise<Statement[]> {
    assertD1Row({operation_id:id,actor_id:actor,signature,chunk_index:0,chunk_count:1,payload_chunk:'',codec_version:codecVersion});
    signature=await signatureDigest(signature);
    const payload=pack(result),chunks:string[]=[],sizes=new Map<string,number>();
    for(let i=0;i<payload.length;){let end=Math.min(i+8192,payload.length);const last=payload.charCodeAt(end-1);if(end<payload.length&&last>=0xd800&&last<=0xdbff)end--;chunks.push(payload.slice(i,end));i=end;}
    return chunks.map((chunk,index)=>{
      const row={operation_id:id,chunk_index:index,actor_id:actor,signature,chunk_count:chunks.length,payload_chunk:chunk,codec_version:codecVersion};
      assertD1Row(row,sizes);
      return this.prepare('INSERT INTO operation_receipts (operation_id,chunk_index,actor_id,signature,chunk_count,payload_chunk,codec_version) VALUES (?,?,?,?,?,?,?)',Object.values(row));
    });
  }
  async transact<T>(id:string,actor:string,signature:string,replay:'return'|'reject',update:(s:CoreState)=>Result<T>,access?:(s:CoreState)=>Result<void>):Promise<Result<T>> {
    if(this.diagnostics)return this.diagnostics.result('database','write',()=>this.commit(id,actor,signature,replay,update,access),{operation:id});
    return this.commit(id,actor,signature,replay,update,access);
  }
  async transactWithPushRetirement<T>(id:string,actor:string,signature:string,update:(s:CoreState)=>Result<T>,retirement:{readonly providerId:string;readonly tokenDigest:string}):Promise<Result<T>> {
    if(!retirement.providerId||retirement.providerId.length>256||!/^[a-f0-9]{64}$/.test(retirement.tokenDigest))return failure('InvalidReference');
    const run=()=>this.commit(id,actor,signature,'return',update,undefined,retirement);
    return this.diagnostics?this.diagnostics.result('database','write',run,{operation:id}):run();
  }
  private async commit<T>(id:string,actor:string,signature:string,replay:'return'|'reject',update:(s:CoreState)=>Result<T>,access?:(s:CoreState)=>Result<void>,retirement?:{readonly providerId:string;readonly tokenDigest:string}):Promise<Result<T>> {
    return this.commitChanges(id,actor,signature,replay,()=>this.snapshot(id),update,async(s,working,scope)=>{
      const next=project(working);
      // Apply physical bounds before duplicating payloads for round-trip validation.
      const redacted:string[]=[];
      const diff=this.diff(s.rows,next,id=>redacted.push(id),scope),scrubbed=redacted.length?await this.scrubMessageReceipts(s.state,redacted):[];
      if(!sameFact(working,materialize(next)))throw new RepositoryError();
      return [...diff,...scrubbed,...(retirement?[
        this.prepare('INSERT OR IGNORE INTO push_invalid_tokens(provider,token_digest) VALUES(?,?)',[retirement.providerId,retirement.tokenDigest]),
        this.prepare('DELETE FROM push_bindings WHERE provider=? AND token_digest=?',[retirement.providerId,retirement.tokenDigest]),
      ]:[])];
    },access);
  }
  private async commitChanges<S,R extends TransactionRead<S>,T>(id:string,actor:string,signature:string,replay:'return'|'reject',load:()=>Promise<R>,update:(s:S)=>Result<T>,changes:(before:R,after:S,scope:ScopeWrite)=>Statement[]|Promise<Statement[]>,access?:(s:S)=>Result<void>):Promise<Result<T>> {
    let admission:string|null|undefined;
    for(let attempt=0;attempt<this.attempts;attempt++) {
      let s:R;try{s=await load();}catch{return failure('RepositoryUnavailable');}
      if(admission!==undefined&&admission!==s.admission)return failure('RepositoryOutcomeUnknown');
      admission=s.admission;
      if(access) {const allowed=access(structuredClone(s.state));if(!allowed.ok)return structuredClone(allowed);}
      const old=await this.receipt<T>(s.receipts,actor,signature);if(old!==null)return replay==='return'?old:failure('Conflict');
      const working=structuredClone(s.state),result=update(working);if(!result.ok)return structuredClone(result);
      const token=crypto.randomUUID();
      let statements:Statement[];
      try{
        const scope:ScopeWrite={token,guard:[]};
        const writes=await changes(s,working,scope),receipts=await this.receiptStatements(id,actor,signature,result);
        const fence=await requestFence();
        statements=[this.guard(s,token,fence),...writes,...receipts,...this.end(token,scope.guard)];
      }
      catch(error){if(error instanceof D1CapacityError||error instanceof RepositoryError||error instanceof CodecError)return failure('RepositoryUnavailable');throw error;}
      try {
        const committed=await this.db.batch(statements);
        if(committed.length!==statements.length||committed.some(r=>!r.success))throw new RepositoryError('RepositoryOutcomeUnknown');
        return structuredClone(result);
      }catch {
        let confirmed:R;try{confirmed=await load();}catch{return failure('RepositoryOutcomeUnknown');}
        if(confirmed.admission!==s.admission)return failure('RepositoryOutcomeUnknown');
        if(access) {const allowed=access(structuredClone(confirmed.state));if(!allowed.ok)return allowed;}
        // A rejecting transaction is an execution claim. A competing writer's
        // receipt (or an unconfirmed own commit) cannot grant another execution.
        const saved=await this.receipt<T>(confirmed.receipts,actor,signature);if(saved!==null)return replay==='return'?saved:failure('Conflict');
        if(confirmed.revision===s.revision)return failure('RepositoryUnavailable');
      }
    }
    return failure('RepositoryUnavailable');
  }
  private async scrubMessageReceipts(before:CoreState,redacted:readonly string[]):Promise<Statement[]> {
    const originals=new Map(redacted.map(id=>[id,before.messages[id]!]));
    const operationIds=before.events.filter(event=>event.type==='operation:message'&&event.proof?.kind==='message'&&originals.has(event.proof.message.id)).map(event=>event.operationId),statements:Statement[]=[];
    const scrub=(value:unknown):unknown=>{
      if(Array.isArray(value))return value.map(scrub);
      if(!value||typeof value!=='object')return value;
      const record=value as Record<string,unknown>,original=typeof record.id==='string'?originals.get(record.id):undefined;
      if(original&&record.chatId===original.chatId&&Object.hasOwn(record,'original')) {if(!sameFact(record,original))throw new RepositoryError();return {...original,original:null};}
      return Object.fromEntries(Object.entries(record).map(([key,child])=>[key,scrub(child)]));
    };
    for(const id of operationIds) {
      const result=await this.db.batch([this.prepare('SELECT * FROM operation_receipts WHERE operation_id=? ORDER BY chunk_index',[id])]);
      if(result.length!==1||!result[0]!.success)throw new RepositoryError();
      const rows=result[0]!.results;if(!rows.length)continue;
      const row=rows[0]!,saved=await this.receipt<unknown>(rows,String(row.actor_id),String(row.signature));if(!saved)throw new RepositoryError();
      const clean=scrub(saved) as Result<unknown>;
      statements.push(this.prepare('DELETE FROM operation_receipts WHERE operation_id=?',[id]),...await this.receiptStatements(id,String(row.actor_id),String(row.signature),clean));
    }
    return statements;
  }
  async claimDelivery(id:string):Promise<Result<boolean>> {
    if(this.diagnostics)return this.diagnostics.result('database','claim',()=>this.claim(id),{attempt:id});return this.claim(id);
  }
  private async claim(id:string):Promise<Result<boolean>> {
    const read=async()=>{
      await assertRequestActive();
      const result=await this.db.batch([
        this.db.prepare(repositoryMetadataSql),
        this.prepare('SELECT * FROM deliveries WHERE delivery_id=?',[id]),
        this.prepare(`SELECT * FROM domain_events WHERE event_id=(SELECT event_id FROM deliveries WHERE delivery_id=?) OR (subject_id=? AND type IN ('operation:notification_bound','operation:notification_retry','operation:notification_result','operation:push_claim','operation:push_result')) ORDER BY event_sequence`,[id,id]),
      ]);
      if(result.length!==3||result.some(row=>!row.success))throw new RepositoryError();
      const meta=admittedRepositoryMetadata(result[0]!.results,this.db),rows=result[1]!.results;
      if(rows.length>1)throw new CodecError();
      materializeEventScope({deliveries:rows,domain_events:result[2]!.results});
      return {...meta,row:rows[0]};
    };
    let admission:string|null|undefined;
    for(let attempt=0;attempt<this.attempts;attempt++) {
      let current:Awaited<ReturnType<typeof read>>;try{current=await read();}catch{return failure('RepositoryUnavailable');}
      if(admission!==undefined&&admission!==current.admission)return failure('RepositoryOutcomeUnknown');
      admission=current.admission;
      if(!current.row||current.row.status!=='requested')return success(false);
      const token=crypto.randomUUID();
      try{assertD1Row({...current.row,status:'pending'});}catch(error){if(error instanceof D1CapacityError)return failure('RepositoryUnavailable');throw error;}
      try {
        const statements=[this.guard(current,token,await requestFence()),this.prepare("UPDATE deliveries SET status='pending' WHERE delivery_id=? AND status='requested'",[id]),...this.end(token)];
        const r=await this.db.batch(statements);if(r.length!==statements.length||r.some(x=>!x.success))throw new RepositoryError();return success(true);
      }catch(error) {
        let confirmed:Awaited<ReturnType<typeof read>>;try{confirmed=await read();}catch{return failure('RepositoryOutcomeUnknown');}
        if(confirmed.admission!==current.admission)return failure('RepositoryOutcomeUnknown');
        // A proven rollback may retry, but not against a different admission.
        if(error instanceof Error&&/CHECK constraint failed:.*revision/i.test(error.message)&&confirmed.revision!==current.revision)continue;
        // A lost acknowledgement must never authorize a second external send.
        if(confirmed.row?.status!=='requested')return failure('RepositoryOutcomeUnknown');
        if(confirmed.revision===current.revision)return failure('RepositoryUnavailable');
      }
    }
    return failure('RepositoryUnavailable');
  }
}
