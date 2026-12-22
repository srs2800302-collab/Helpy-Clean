import type {LogicalArchive,LogicalCapture,LogicalContent,LogicalStoragePort,RestoreSafetyPort,LogicalReceipt,LogicalTransport} from '../../application/logical-transfer.js';
import {deletionFacts,validateLogicalState,restoreLegalFacts,notificationDeliveryFacts,restoreMediaFacts} from '../../application/logical-transfer.js';
import type {RestoreLegalFacts} from '../../application/logical-transfer.js';
import type {Clock,Principal,Result} from '../../domain/core.js';
import {failure,requireThat,success} from '../../domain/core.js';
import type {LegalRetentionPolicyPort} from '../../application/ports.js';
import {operationalAudit} from '../../application/operational-audit.js';
import {sameFact} from '../../domain/provenance.js';
import {D1AtomicRepository,RepositoryError} from './d1-atomic-repository.js';
import type {Database,Snapshot,Statement} from './d1-atomic-repository.js';
import {pack,unpack} from './d1-codec.js';
import {materialize,project,stateTables} from './d1-projection.js';
import type {Projection,Row} from './d1-projection.js';
import {D1PhotoMetadataStore} from './d1-photo-metadata-store.js';
import {D1BackgroundProgress} from './d1-background-progress.js';
import {assertD1Row} from './d1-limits.js';
import {validFinancialDispatch} from '../../application/payment-execution.js';
import {validPhotoLifecycle} from '../../application/photo-ports.js';
import {validOutcomes} from './d1-background-progress.js';
import {validBackgroundWindow} from '../../application/background-runner.js';
import {D1RecipientLocales,validRecipientLocale,localeWrite} from './d1-recipient-locales.js';
import {hydrateProjection} from './d1-target-projection.js';
import {eventLinks,restoreReceipt} from './d1-event-scope.js';
import {repaymentFormats} from '../payment-formats.js';
import {requestFence} from '../request-execution-context.js';

export const logicalHash=async(value:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(pack(value)))),byte=>byte.toString(16).padStart(2,'0')).join('');
type Pin={id:string;actorId:string;at:number;revision:number};
// Set by the caller's trusted migration inventory, not inferred from the
// recovered DB. Legacy is an explicit compatibility choice for old targets.
type RestoreSchema = '0007' | '0009' | 'P';
const schemaDigest:Record<RestoreSchema,string>={
  P:'1bbc42d564df4f42681ba6104bf69390a17679e09bd8723d2fefcf5dbfacd9bd',
  '0007':'3f031559cdc29b0cde67b9ece321056b35152b3fbfa36395455820f8f314d9e6',
  '0009':'a188e01900f7cc2c37e766b5416cfac1e18e01c584adaeda576922d5d1041184',
};
// Wrangler's migration ledger is deployment metadata, not domain DDL.
// A direct migration runner may not create it; when present it must match
// the same externally selected schema generation, not choose that generation.
const migrationNames = [
  '0001_f3_base.sql', '0002_f5_support_requests.sql',
  '0003_f5_contact_support_basis.sql', '0004_f5_saved_translations.sql',
  '0005_f5_chat_content_purges.sql', '0006_f5_repayment_methods.sql',
  '0007_f5_device_push.sql', '0008_p01_transaction_background_indexes.sql',
  '0009_p01_addressed_work.sql',
] as const;
export function validateLogicalTransport(transport:LogicalTransport):void{
  requireThat(transport&&Object.keys(transport).length===(transport.recipientLocales===undefined?4:5)&&Array.isArray(transport.financialDispatch)&&transport.financialDispatch.every(validFinancialDispatch)&&new Set(transport.financialDispatch.map(value=>value.id)).size===transport.financialDispatch.length&&Array.isArray(transport.photoLifecycles)&&transport.photoLifecycles.every(validPhotoLifecycle)&&new Set(transport.photoLifecycles.map(value=>value.photo.id)).size===transport.photoLifecycles.length&&Number.isSafeInteger(transport.maxStoredPhotoBytes)&&transport.maxStoredPhotoBytes>0,'InvalidReference');
  if(transport.recipientLocales!==undefined)requireThat(Array.isArray(transport.recipientLocales)&&transport.recipientLocales.every(validRecipientLocale)&&new Set(transport.recipientLocales.map(value=>JSON.stringify([value.userId,value.role]))).size===transport.recipientLocales.length,'InvalidReference');
  const background=transport.background;
  requireThat(background===null||background&&Object.keys(background).length===(background.window===undefined?4:5)&&Number.isSafeInteger(background.revision)&&background.revision>=1&&Number.isSafeInteger(background.at)&&background.at>=0&&(background.cursor===null||typeof background.cursor==='string'&&/^[a-f0-9]{64}$/.test(background.cursor))&&validOutcomes(background.outcomes)&&
    (background.window===undefined||validBackgroundWindow(background.window)),'InvalidReference');
}
export function validateLogicalContent(content:LogicalContent,maxBytes=64*1024*1024):void{
  requireThat(content&&Object.keys(content).length===4&&content.transport&&Array.isArray(content.receipts)&&Array.isArray(content.photos),'InvalidReference');
  requireThat(new TextEncoder().encode(pack(content)).byteLength<=maxBytes,'RepositoryUnavailable');
  validateLogicalTransport(content.transport);
  requireThat(sameFact(materialize(project(content.state)),content.state),'InvalidReference');
  const ids=new Set<string>();for(const value of content.photos){
    requireThat(value&&Object.keys(value).length===5&&!ids.has(value.photo.id)&&typeof value.registered==='boolean'&&value.photo.format==='image/webp'&&typeof value.photo.present==='boolean'&&/^[a-f0-9]{64}$/.test(value.signatureDigest)&&(value.erasedScope===null||/^[a-f0-9]{64}$/.test(value.erasedScope)),'InvalidReference');ids.add(value.photo.id);
    requireThat(value.bytesHex===null||typeof value.bytesHex==='string'&&/^(?:[a-f0-9]{2})+$/.test(value.bytesHex)&&value.bytesHex.length<=content.transport.maxStoredPhotoBytes*2&&value.bytesHex.startsWith('52494646')&&value.bytesHex.slice(16,24)==='57454250','InvalidPhoto');
    requireThat(value.erasedScope===null||value.bytesHex===null,'InvalidPhoto');requireThat(!value.registered||!value.photo.present||value.bytesHex!==null&&value.erasedScope===null,'InvalidPhoto');
  }
  const refs=new Set<string>();
  const visit=(value:unknown,key=''):void=>{
    if(typeof value==='string'&&key==='photoId'){refs.add(value);return;}
    if(Array.isArray(value)){if(key==='photoIds'){for(const id of value){requireThat(typeof id==='string','InvalidReference');refs.add(id);}}else for(const child of value)visit(child,key);return;}
    if(value&&typeof value==='object')for(const [field,child]of Object.entries(value)){
      if(field==='photos'&&child&&typeof child==='object'){for(const list of Object.values(child))if(Array.isArray(list))for(const id of list){requireThat(typeof id==='string','InvalidReference');refs.add(id);}}
      else visit(child,field);
    }
  };
  visit(content.state);for(const id of refs)requireThat(content.photos.some(value=>value.photo.id===id&&value.registered&&value.photo.present&&value.bytesHex!==null),'InvalidPhoto');
}
export class D1LogicalTransfer implements LogicalStoragePort,RestoreSafetyPort {
  private readonly repository:D1AtomicRepository;
  constructor(private readonly db:Database,private readonly clock:Clock,private readonly legal:LegalRetentionPolicyPort,private readonly expectedSchema:RestoreSchema='0009'){this.repository=new D1AtomicRepository(db);}
  private async setting(key:string){const result=await this.db.batch([this.db.prepare('SELECT value_payload,revision FROM infrastructure_settings WHERE setting_key=?').bind(key)]);if(result.length!==1||!result[0]!.success||result[0]!.results.length>1)throw new RepositoryError();return result[0]!.results[0]??null;}
  private set(key:string,value:unknown,revision=1){const payload=pack(value);assertD1Row({setting_key:key,value_payload:payload,revision});return this.db.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,?) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=excluded.revision').bind(key,payload,revision);}
  private async commit(statements:Statement[]){const result=await this.db.batch(statements);if(result.length!==statements.length||result.some(value=>!value.success))throw new RepositoryError('RepositoryOutcomeUnknown');}
  private async raw():Promise<Snapshot>{
    await this.repository.hasOperationSchema();
    const result=await this.db.batch([this.db.prepare("SELECT repository_meta.*,(SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:admission') AS admission FROM repository_meta WHERE id='core'"),...stateTables.map(table=>this.db.prepare(`SELECT * FROM ${this.repository.source(table)}`)),this.db.prepare('SELECT * FROM operation_receipts ORDER BY operation_id,chunk_index')]);
    if(result.length!==stateTables.length+2||result.some(value=>!value.success)||result[0]!.results.length!==1)throw new RepositoryError();const meta=result[0]!.results[0]!;
    if(meta.codec_version!==1||meta.commit_token!==null||!Number.isSafeInteger(meta.revision)||Number(meta.revision)<0||meta.admission!==null&&typeof meta.admission!=='string')throw new RepositoryError();
    const rows=Object.fromEntries(stateTables.map((table,index)=>[table,result[index+1]!.results])) as Projection;
    if(this.repository.usesEventScope)hydrateProjection(rows,true);
    return {state:materialize(rows),rows,revision:Number(meta.revision),admission:meta.admission,receipts:result.at(-1)!.results};
  }
  private async receipts(rows:Row[]):Promise<LogicalReceipt[]>{
    const groups=new Map<string,Row[]>();for(const row of rows){const key=String(row.operation_id);groups.set(key,[...groups.get(key)??[],row]);}
    const result:LogicalReceipt[]=[];for(const [operationId,group]of groups){const actorId=String(group[0]!.actor_id),signature=String(group[0]!.signature),value=await this.repository.receipt(group,actorId,signature);if(!value)throw new RepositoryError();
      const signatureDigest=/^sha256:[a-f0-9]{64}$/.test(signature)?signature:'sha256:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature))),byte=>byte.toString(16).padStart(2,'0')).join('');result.push({operationId,actorId,signatureDigest,result:value});}
    return result;
  }
  private async financialDispatches(rows:readonly Row[]):Promise<LogicalTransport['financialDispatch']>{
    const dispatch:LogicalTransport['financialDispatch'][number][]=[];
    for(const row of rows){
      const value=unpack<LogicalTransport['financialDispatch'][number]>(row.value_payload);
      if(!validFinancialDispatch(value)||value.revision!==row.revision||row.setting_key!==`financial-dispatch:${await this.rawHash(value.id)}`)throw new RepositoryError();
      dispatch.push(value);
    }
    return dispatch;
  }
  private async transport():Promise<LogicalTransport>{
    const result=await this.db.batch([this.db.prepare("SELECT setting_key,value_payload,revision FROM infrastructure_settings WHERE setting_key LIKE 'photo-lifecycle:%' OR setting_key LIKE 'financial-dispatch:%'")]);if(result.length!==1||!result[0]!.success)throw new RepositoryError();
    const metadata=new D1PhotoMetadataStore(this.repository,this.clock),photoLifecycles:LogicalTransport['photoLifecycles'][number][]=[];
    if(this.repository.usesEventScope){
      const [photos]=await this.db.batch([this.db.prepare('SELECT photo_id FROM photo_metadata WHERE lifecycle_state IS NOT NULL')]);
      if(!photos?.success)throw new RepositoryError();
      for(const row of photos.results){const value=await metadata.lifecycle(String(row.photo_id));if(!value)throw new RepositoryError();photoLifecycles.push(value);}
    }
    for(const row of result[0]!.results)if(String(row.setting_key).startsWith('photo-lifecycle:')){const candidate=unpack<LogicalTransport['photoLifecycles'][number]>(row.value_payload),value=await metadata.lifecycle(candidate.photo.id);if(!value)throw new RepositoryError();photoLifecycles.push(value);}
    const financialDispatch=await this.financialDispatches(result[0]!.results.filter(row=>String(row.setting_key).startsWith('financial-dispatch:')));
    const background=await this.setting('background:progress:v1');if(background)await new D1BackgroundProgress(this.db).read();
    return {photoLifecycles,financialDispatch,recipientLocales:await new D1RecipientLocales(this.db).all(),maxStoredPhotoBytes:await metadata.maxBytes(),background:background?{revision:Number(background.revision),...unpack<Omit<NonNullable<LogicalTransport['background']>,'revision'>>(background.value_payload)}:null};
  }
  private async photoDescriptors(){
    const [result]=await this.db.batch([this.db.prepare('SELECT photo_id FROM photo_metadata WHERE present IS NOT NULL')]);
    if(!result?.success)throw new RepositoryError();
    const metadata=new D1PhotoMetadataStore(this.repository,this.clock),descriptors=[];
    for(const row of result.results){const value=await metadata.find(String(row.photo_id));if(!value)throw new RepositoryError();descriptors.push(value);}
    return descriptors;
  }
  /** Logical imports rebuild lookup tables via the existing migration triggers.
   * Staged targets cannot serve ordinary requests or background writes. Check
   * their derived contents before admission, not on operational reads. */
  private async derivedRestoreIntegrity():Promise<boolean>{
    if(this.expectedSchema==='P'){
      const [events,links,verified]=await this.db.batch([
        this.db.prepare('SELECT * FROM domain_events ORDER BY event_sequence'),
        this.db.prepare('SELECT * FROM event_scope'),
        this.db.prepare('SELECT 1 FROM saved_translations WHERE source_verified=1 LIMIT 1'),
      ]);
      if(!events?.success||!links?.success||!verified?.success||verified.results.length)return false;
      const expected=new Set<string>();
      for(const row of events.results)for(const [kind,id,mask] of eventLinks(restoreReceipt(row)))
        expected.add(JSON.stringify([kind,id,row.event_sequence,mask]));
      for(const row of links.results)if(!expected.delete(JSON.stringify([row.scope_kind,row.scope_id,row.event_sequence,row.source_mask])))return false;
      return expected.size===0;
    }
    const pairs=[
      ['p01_event_keys','p01_event_key_source','kind,value,event_id'],
      ['p01_deadlines','p01_deadline_source','job_id,kind,deadline,cycle_index,policy_version,master_id'],
      ['p01_media_lifecycle','p01_media_source','setting_key,photo_id,state,kind,resource_id'],
    ] as const;
    // Exact sqlite_master definitions from migration 0009. A matching name
    // or self-consistent view/table pair is not enough to prove the schema.
    // The test suite creates the schema from the migration, not from this list.
    const names=[
      'p01_deadline_fin_delete','p01_deadline_fin_insert','p01_deadline_fin_update',
      'p01_deadline_jobs_insert','p01_deadline_jobs_update','p01_deadline_source','p01_deadlines','p01_due_deadline',
      'p01_event_key_source','p01_event_keys','p01_event_keys_insert','p01_event_keys_owner','p01_event_keys_update',
      'p01_event_operation','p01_events_subject_type','p01_financial_job','p01_job_threads','p01_ledger_master',
      'p01_media_frozen','p01_media_lifecycle','p01_media_lifecycle_insert','p01_media_lifecycle_update',
      'p01_media_source','p01_media_work','p01_open_repayment_master','p01_refusal_master','p01_support_basis_threads',
      'p01_translation_cache_update','p01_translation_message','p01_translation_ready','p01_translation_source_update',
      'p01_translation_witness_id',
    ];
    const result=await this.db.batch([this.db.prepare(`SELECT name,type,tbl_name,sql FROM sqlite_master WHERE name IN (${names.map(()=>'?').join(',')}) ORDER BY name COLLATE BINARY`).bind(...names)]);
    if(result.length!==1||!result[0]!.success)throw new RepositoryError();
    const schema=result[0]!.results;
    if(!schema.length)return this.expectedSchema==='0007';
    if(schema.length!==names.length||schema.some(row=>typeof row.sql!=='string'))return false;
    if(await this.rawHash(JSON.stringify(schema.map(row=>[row.name,row.type,row.tbl_name,row.sql])))!==
      '0255b0a6e86c5c223d5730b6baf47c84192f28baecd06ce272068d4328090be4')return false;
    const statements=pairs.map(([table,view,columns])=>this.db.prepare(`SELECT 1 AS mismatch WHERE
      EXISTS(SELECT ${columns} FROM ${table} EXCEPT SELECT ${columns} FROM ${view}) OR
      EXISTS(SELECT ${columns} FROM ${view} EXCEPT SELECT ${columns} FROM ${table})`));
    // Positive translation witnesses are target-local and not transported.
    statements.push(this.db.prepare('SELECT 1 AS mismatch FROM p01_translation_ready LIMIT 1'));
    const results=await this.db.batch(statements);
    if(results.length!==statements.length||results.some(result=>!result.success))throw new RepositoryError();
    return results.every(result=>result.results.length===0);
  }
  private async restoreSchemaMatches():Promise<boolean>{
    const [result]=await this.db.batch([this.db.prepare(`SELECT name,type,tbl_name,sql FROM sqlite_master
      WHERE sql IS NOT NULL AND substr(name,1,7)<>'sqlite_' AND name<>'_cf_KV' ORDER BY name COLLATE BINARY`)]);
    if(!result?.success)throw new RepositoryError();
    const ledger=result.results.find(row=>row.name==='d1_migrations'&&row.type==='table'&&row.tbl_name==='d1_migrations');
    const schema=result.results.filter(row=>row!==ledger);
    if(await this.rawHash(JSON.stringify(schema.map(row=>[row.name,row.type,row.tbl_name,row.sql])))!==schemaDigest[this.expectedSchema])return false;
    if(!ledger)return true;
    if(this.expectedSchema==='P')return false;
    const [applied]=await this.db.batch([this.db.prepare('SELECT name FROM d1_migrations ORDER BY id')]);
    if(!applied?.success)throw new RepositoryError();
    const expected=migrationNames.slice(0,this.expectedSchema==='0007'?7:9);
    return sameFact(applied.results.map(row=>row.name),expected);
  }
  async capture(pinId:string,actor:Principal):Promise<Result<LogicalCapture>>{
    try{
      let pin:Pin|undefined;
      for(let attempt=0;attempt<8;attempt++){
        const snapshot=await this.repository.snapshot(),row=await this.setting('transfer:source-pin');
        if(row){const saved=unpack<Pin>(row.value_payload);if(saved.id!==pinId||saved.actorId!==actor.userId)return failure('Conflict');pin=saved;break;}
        if(snapshot.state.events.some(value=>value.type==='operation:logical_export_sealed'&&value.subjectId===pinId))return failure('Conflict');
        pin={id:pinId,actorId:actor.userId,at:this.clock.now(),revision:snapshot.revision+1};operationalAudit(snapshot.state,this.clock,`logical-export:${pinId}`,'logical_export_requested',pinId,{phase:'requested'},pin.at,actor.userId);
         const token=crypto.randomUUID();try{await this.commit([this.repository.guard(snapshot,token,await requestFence()),...this.repository.auditedWrites(snapshot,token,[this.set('transfer:source-pin',pin)])]);break;}catch{if((await this.repository.admittedVersion()).admission!==snapshot.admission)return failure('RepositoryOutcomeUnknown');pin=undefined;}
      }
       if(!pin)return failure('RepositoryUnavailable');const snapshot=await this.raw();
       return success({capturedAt:pin.at,revision:pin.revision,state:snapshot.state,receipts:await this.receipts(snapshot.receipts),photos:await this.photoDescriptors(),transport:await this.transport()});
    }catch{await this.release(pinId);return failure('RepositoryUnavailable');}
  }
  async release(pinId:string):Promise<Result<void>>{try{const row=await this.setting('transfer:source-pin');if(!row)return success(undefined);const pin=unpack<Pin>(row.value_payload);if(pin.id!==pinId)return failure('Conflict');await this.commit([this.db.prepare("DELETE FROM infrastructure_settings WHERE setting_key='transfer:source-pin' AND value_payload=?").bind(String(row.value_payload))]);return success(undefined);}catch{return failure('RepositoryUnavailable');}}
  private ownGuard(snapshot:Snapshot,token:string,pin:Row){return this.db.prepare("UPDATE repository_meta SET revision=revision+1,commit_token=? WHERE id='core' AND revision=? AND codec_version=1 AND commit_token IS NULL AND (SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:source-pin')=? AND (SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:admission') IS ? AND NOT EXISTS(SELECT 1 FROM infrastructure_settings WHERE setting_key='transfer:retired')").bind(token,snapshot.revision,String(pin.value_payload),snapshot.admission);}
  async seal(pinId:string,archive:LogicalArchive,actor:Principal):Promise<Result<void>>{
    try{const row=await this.setting('transfer:source-pin');if(!row||unpack<Pin>(row.value_payload).id!==pinId)return failure('Conflict');const snapshot=await this.raw();if(await logicalHash(deletionFacts(snapshot.state))!==archive.safetyDigest)return failure('RetentionBlocked');
      operationalAudit(snapshot.state,this.clock,`logical-seal:${pinId}`,'logical_export_sealed',pinId,{snapshotId:archive.id,contentDigest:archive.contentDigest,safetyDigest:archive.safetyDigest},this.clock.now(),actor.userId);const token=crypto.randomUUID();await this.commit([this.ownGuard(snapshot,token,row),...this.repository.auditedWrites(snapshot,token,[])]);return success(undefined);
    }catch{return failure('RepositoryOutcomeUnknown');}
  }
  async current(snapshotId:string){try{const snapshot=await this.raw(),seal=snapshot.state.events.find(value=>value.type==='operation:logical_export_sealed'&&value.facts.snapshotId===snapshotId);if(!seal||typeof seal.facts.contentDigest!=='string')return failure('RetentionBlocked');
     const transport=await this.transport(),mediaFacts=restoreMediaFacts(await this.photoDescriptors(),transport);
     const facts=restoreLegalFacts(this.legal,Object.keys(snapshot.state.retention)),legalReady=!!this.legal.withRestoreAdmission&&facts.ok;return success({contentDigest:seal.facts.contentDigest,deletionDigest:await logicalHash(deletionFacts(snapshot.state)),legalReady,legalFacts:facts.ok?facts.value:{},financialDispatch:transport.financialDispatch,notificationFacts:notificationDeliveryFacts(snapshot.state),mediaFacts});
  }catch{return failure('RetentionBlocked');}}
  async withAdmission(snapshotId:string,targetId:string,operation:()=>Promise<Result<void>>):Promise<Result<void>>{
    if(!this.legal.withRestoreAdmission)return failure('RetentionBlocked');
    return this.legal.withRestoreAdmission(snapshotId,targetId,async()=>{
      const pinId=await logicalHash(['restore-admission',snapshotId,targetId]);let release=false,started=false;
      try{
        const snapshot=await this.raw(),old=await this.setting('transfer:source-pin'),retired=await this.setting('transfer:retired');
        if(retired){const value=unpack<{phase:string;snapshotId:string;targetId:string}>(retired.value_payload);if(value.phase!=='pending'||value.snapshotId!==snapshotId||value.targetId!==targetId)return failure('Conflict');}
        if(old){if(unpack<Pin>(old.value_payload).id!==pinId)return failure('Conflict');}
        else{const token=crypto.randomUUID();await this.commit([this.repository.guard(snapshot,token,await requestFence()),this.set('transfer:source-pin',{id:pinId,actorId:`restore:${targetId}`,at:this.clock.now(),revision:snapshot.revision+1}),this.set('transfer:retired',{snapshotId,targetId,phase:'pending'}),...this.repository.end(token)]);}
        started=true;const result=await operation();
        if(result.ok){await this.commit([this.set('transfer:retired',{snapshotId,targetId,phase:'retired'})]);release=true;return result;}
        if(result.error.code!=='RepositoryOutcomeUnknown'){await this.commit([this.db.prepare("DELETE FROM infrastructure_settings WHERE setting_key='transfer:retired'")]);release=true;}return result;
      }catch{return failure(started?'RepositoryOutcomeUnknown':'RetentionBlocked');}finally{if(release)await this.release(pinId);}
    });
  }
  async stage(archive:LogicalArchive,actor:Principal):Promise<Result<void>>{
    try{validateLogicalContent(archive.content);validateLogicalState(archive.content.state,this.clock,archive.content.receipts,repaymentFormats);const admission=await this.setting('transfer:admission');if(admission){const saved=unpack<{snapshotId:string;safetyDigest:string}>(admission.value_payload);return saved.snapshotId===archive.id&&saved.safetyDigest===archive.safetyDigest?success(undefined):failure('Conflict');}
      const snapshot=await this.repository.snapshot();if(snapshot.admission!==null||snapshot.revision!==0||snapshot.state.events.length||Object.keys(snapshot.state.users).length)return failure('Conflict');
      const state=structuredClone(archive.content.state);operationalAudit(state,this.clock,`logical-import:${archive.id}`,'logical_import',archive.id,{contentDigest:archive.contentDigest,safetyDigest:archive.safetyDigest},this.clock.now(),actor.userId);
       const token=crypto.randomUUID(),statements:Statement[]=[];
       const target=this.repository.usesEventScope,metadata=new D1PhotoMetadataStore(this.repository,this.clock);
       const lifecycles=new Set(archive.content.transport.photoLifecycles.map(v=>v.photo.id));
      for(const receipt of archive.content.receipts)statements.push(...await this.repository.receiptStatements(receipt.operationId,receipt.actorId,receipt.signatureDigest,receipt.result));
       for(const value of archive.content.photos)if(value.registered&&!(target&&lifecycles.has(value.photo.id)))statements.push(this.db.prepare('INSERT INTO photo_metadata(photo_id,owner_id,format,business_ref_kind,business_ref_id,present) VALUES(?,?,?,?,?,?)').bind(value.photo.id,value.photo.ownerId,value.photo.format,value.photo.businessRef.kind,value.photo.businessRef.id,+value.photo.present));
       for(const value of archive.content.transport.photoLifecycles)statements.push(target?await metadata.lifecycleStatement(value):this.set(`photo-lifecycle:${await this.rawHash(value.photo.id)}`,value));
      for(const value of archive.content.transport.financialDispatch)statements.push(this.set(`financial-dispatch:${await this.rawHash(value.id)}`,value,value.revision));
       for(const value of archive.content.transport.recipientLocales??[])statements.push(target?localeWrite(this.db,value):this.set(await new D1RecipientLocales(this.db).key(value.userId,value.role),value));
      if(archive.content.transport.background){const {revision,...value}=archive.content.transport.background;statements.push(this.set('background:progress:v1',value,revision));}
       statements.push(this.set('maxStoredPhotoBytes',archive.content.transport.maxStoredPhotoBytes),this.set('transfer:admission',{state:'staged',snapshotId:archive.id,safetyDigest:archive.safetyDigest,targetId:crypto.randomUUID().replaceAll('-','')}));
       await this.commit([this.repository.guard(snapshot,token,await requestFence()),...this.repository.auditedWrites(snapshot,token,statements,state)]);return success(undefined);
    }catch{return failure('RepositoryOutcomeUnknown');}
  }
  private async rawHash(value:string){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');}
  async targetIdentity(snapshotId:string):Promise<Result<string>>{try{const row=await this.setting('transfer:admission');if(!row)return failure('RetentionBlocked');const value=unpack<{snapshotId:string;targetId:string}>(row.value_payload);return value.snapshotId===snapshotId&&/^[a-f0-9]{32}$/.test(value.targetId)?success(value.targetId):failure('InvalidReference');}catch{return failure('RepositoryUnavailable');}}
  async activate(archive:LogicalArchive,actor:Principal,legalFacts:RestoreLegalFacts):Promise<Result<void>>{
    if(!this.legal.withRestoreAdmission)return failure('RetentionBlocked');const target=await this.targetIdentity(archive.id);if(!target.ok)return target;
    return this.legal.withRestoreAdmission(archive.id,target.value,()=>this.activateChecked(archive,actor,legalFacts));
  }
  private async activateChecked(archive:LogicalArchive,actor:Principal,legalFacts:RestoreLegalFacts):Promise<Result<void>>{
    const ids=Object.keys(archive.content.state.retention),current=restoreLegalFacts(this.legal,ids);
    if(!current.ok||!legalFacts||!sameFact(current.value,Object.fromEntries(ids.map(id=>[id,legalFacts[id]]))))return failure('RetentionBlocked');
    try{const admission=await this.setting('transfer:admission');if(!admission)return failure('RetentionBlocked');const saved=unpack<{state:string;snapshotId:string;safetyDigest:string;targetId:string}>(admission.value_payload);if(saved.snapshotId!==archive.id||saved.safetyDigest!==archive.safetyDigest)return failure('RetentionBlocked');if(saved.state==='active')return success(undefined);
       const snapshot=await this.raw();if(snapshot.admission!==admission.value_payload||saved.state!=='staged')return failure('RetentionBlocked');
       const state=structuredClone(snapshot.state),imported=state.events.find(value=>value.type==='operation:logical_import'&&value.subjectId===archive.id);if(!imported||imported.facts.contentDigest!==archive.contentDigest)return failure('InvalidReference');
      const auditId=`audit:${imported.id}`;state.events=state.events.filter(value=>value.id!==imported.id);delete state.retention[auditId];delete state.retentionOrigins[auditId];if(!sameFact(state,archive.content.state))return failure('InvalidReference');
      const sorted=<T>(values:readonly T[],key:(value:T)=>string)=>[...values].sort((a,b)=>key(a).localeCompare(key(b)));
      if(!sameFact(sorted(await this.receipts(snapshot.receipts),value=>value.operationId),sorted(archive.content.receipts,value=>value.operationId)))return failure('InvalidReference');
       if(!sameFact(sorted(await this.photoDescriptors(),value=>value.id),sorted(archive.content.photos.filter(value=>value.registered).map(value=>value.photo),value=>value.id)))return failure('InvalidReference');
      const transport=await this.transport(),expected=archive.content.transport;
      if(!sameFact({...transport,recipientLocales:sorted(transport.recipientLocales??[],value=>JSON.stringify([value.userId,value.role])),financialDispatch:sorted(transport.financialDispatch,value=>value.id),photoLifecycles:sorted(transport.photoLifecycles,value=>value.photo.id)},
        {...expected,recipientLocales:sorted(expected.recipientLocales??[],value=>JSON.stringify([value.userId,value.role])),financialDispatch:sorted(expected.financialDispatch,value=>value.id),photoLifecycles:sorted(expected.photoLifecycles,value=>value.photo.id)}))return failure('InvalidReference');
       if(!await this.restoreSchemaMatches()||!await this.derivedRestoreIntegrity())return failure('InvalidReference');
       const [credentials]=await this.db.batch([this.db.prepare(`SELECT 1 WHERE EXISTS(SELECT 1 FROM push_bindings) OR EXISTS(SELECT 1 FROM push_unbound_sessions) OR EXISTS(SELECT 1 FROM push_invalid_tokens)`)]);
       if(!credentials?.success||credentials.results.length)return failure('RetentionBlocked');
       // The target stays private until cutover. Clear even target-local leases
       // atomically; logical replay receipts and financial claims are not leases.
       operationalAudit(snapshot.state,this.clock,`logical-activate:${archive.id}`,'logical_activate',archive.id,{contentDigest:archive.contentDigest,safetyDigest:archive.safetyDigest},this.clock.now(),actor.userId);const token=crypto.randomUUID();await this.commit([this.repository.guard(snapshot,token,await requestFence()),...this.repository.auditedWrites(snapshot,token,[this.db.prepare("DELETE FROM infrastructure_settings WHERE setting_key GLOB 'request-rate:*'"),this.set('transfer:admission',{...saved,state:'active'})])]);return success(undefined);
    }catch{return failure('RepositoryOutcomeUnknown');}
  }
}
