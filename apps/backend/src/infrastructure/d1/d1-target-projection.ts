import {receiptUtcYear} from '../../application/repayment-instructions.js';
import {sameFact} from '../../domain/provenance.js';
import {splitActiveTimer,restoreActiveTimer} from './d1-active-timer.js';
import {CodecError,pack,unpack} from './d1-codec.js';
import {eventLinks,splitReceipt,restoreReceipt} from './d1-event-scope.js';
import type {Projection,Row,Table} from './d1-projection.js';

export type Tables=Record<string,Row[]>;
function check(condition:unknown):asserts condition {if(!condition)throw new CodecError();}
function text(value:unknown){check(typeof value==='string');return value;}
function integer(value:unknown){check(typeof value==='number'&&Number.isSafeInteger(value));return value;}
function index(rows:Row[],key:string){
  const result=new Map<string,Row>();
  for(const row of rows){const id=text(row[key]);check(!result.has(id));result.set(id,row);}
  return result;
}
function sameMap(a:Map<string,Row>,b:Map<string,Row>){
  check(a.size===b.size);
  for(const [id,row] of a)check(sameFact(row,b.get(id)));
}
function retention(rows:Row[],events:Row[]){
  const current=new Map<string,Row>(),origin=new Map<string,Row>(),proof=new Map<string,Row>();
  for(const {record_kind,...record} of rows){
    check(record_kind==='current'||record_kind==='origin');
    const target=record_kind==='current'?current:origin,id=text(record.fact_id);
    check(!target.has(id));target.set(id,record);
  }
  sameMap(current,origin);
  for(const event of events)for(const {id,fact} of unpack<{id:string;fact:Row}[]>(event.retentions_payload)){
    proof.set(id,{fact_id:id,kind:fact.kind!,anchor:fact.anchor!,anchor_kind:fact.anchorKind!,deadline:fact.deadline!,policy_version:fact.policyVersion!});
  }
  sameMap(current,proof);
  return [...current.values()];
}

function pending(rows:Row[],events:Row[]){
  const repayments=index(rows.filter(r=>r.receipt_id!==null),'receipt_id');
  const received=new Map<string,number>(),numbered=new Set<string>(),counters=new Map<string,number>();
  for(const event of events){
    if(event.type==='operation:receive_repayment'){
      const {receipt}=unpack<{receipt:{id:string;receivedAt:number;amount:bigint;requestId:string;masterId:string}}>(event.proof_payload);
      const row=repayments.get(receipt.id);
      check(row&&!received.has(receipt.id)&&receipt.receivedAt===row.received_at&&String(receipt.amount)===row.received_amount&&
        receipt.requestId===row.request_id&&receipt.masterId===row.master_id);
      received.set(receipt.id,integer(event.event_sequence));
    }else if(event.type==='operation:receipt_number'){
      const {receiptId,publicNumber}=unpack<{receiptId:string;publicNumber:string}>(event.facts_payload);
      const context=unpack<Row>(event.context_payload),row=repayments.get(receiptId);
      check(row&&received.has(receiptId)&&!numbered.has(receiptId)&&/^HP-\d{2}-\d{8}$/.test(publicNumber)&&
        context.kind==='repayment'&&context.requestId===row.request_id&&context.masterId===row.master_id);
      const year=String(receiptUtcYear(integer(row.received_at))%100).padStart(2,'0'),serial=Number(publicNumber.slice(-8));
      check(publicNumber.slice(3,5)===year&&serial>(counters.get(year)??0));
      counters.set(year,serial);numbered.add(receiptId);
    }
  }
  check(received.size===repayments.size);
  return rows.map(row=>({...row,numbering_pending_order:typeof row.receipt_id==='string'&&!numbered.has(row.receipt_id)?received.get(row.receipt_id)!:null}));
}

function timers(tables:Tables,reverse:boolean){
  const financials=index(tables.job_financials!,'job_id');
  tables.jobs=tables.jobs!.map(job=>{
    const {active_due_at,active_cycle_index,active_policy_version,...rest}=job;
    const id=text(job.job_id),financial=financials.get(id),state=text(job.state);
    check(financial);
    const payloads={job_payload:text(job.job_payload),reservation_payload:text(financial.reservation_payload)};
    const {reservation_payload,...columns}=reverse?restoreActiveTimer(state,{...payloads,
      active_due_at:active_due_at===null?null:integer(active_due_at),
      active_cycle_index:active_cycle_index===null?null:integer(active_cycle_index),
      active_policy_version:active_policy_version===null?null:text(active_policy_version)}):splitActiveTimer(state,payloads);
    financials.set(id,{...financial,reservation_payload});
    return {...rest,...columns};
  });
  tables.job_financials=[...financials.values()];
}

async function digest(value:string){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
type Lifecycle={photo:{id:string;ownerId:string;format:string;businessRef:{kind:string;id:string};present:boolean};
  state:string;operationId:string;signatureDigest:string;at:number;scope:unknown};
const emptyLifecycle={lifecycle_state:null,lifecycle_operation_id:null,lifecycle_signature_digest:null,lifecycle_at:null,
  lifecycle_revision:null,lifecycle_descriptor_present:null,lifecycle_scope_payload:null};
const emptyLocale={locale:null,locale_revision:null,locale_selections_payload:null};

async function settings(tables:Tables,preferences:Row[]){
  const photos=index(tables.photo_metadata!.map(row=>({...row,...emptyLifecycle})),'photo_id');
  const prefs=new Map<string,Row>();
  for(const row of preferences)prefs.set(JSON.stringify([row.user_id,row.role]),{...row,...emptyLocale});
  const keep:Row[]=[];
  for(const row of tables.infrastructure_settings!){
    const key=text(row.setting_key);
    if(key.startsWith('photo-lifecycle:')){
      const v=unpack<Lifecycle>(row.value_payload),p=v.photo;
      check(key==='photo-lifecycle:'+await digest(p.id));
      const descriptor={photo_id:p.id,owner_id:p.ownerId,format:p.format,business_ref_kind:p.businessRef.kind,business_ref_id:p.businessRef.id};
      const existing=photos.get(p.id);
      if(existing)for(const [k,value] of Object.entries(descriptor))check(existing[k]===value);
      photos.set(p.id,{...descriptor,present:existing?.present??null,lifecycle_state:v.state,lifecycle_operation_id:v.operationId,
        lifecycle_signature_digest:v.signatureDigest,lifecycle_at:v.at,lifecycle_revision:integer(row.revision),
        lifecycle_descriptor_present:+p.present,lifecycle_scope_payload:v.scope===null?null:pack(v.scope)});
    }else if(key.startsWith('recipient-locale:')){
      const {userId,role,locale,...selections}=unpack<{userId:string;role:string;locale:string}>(row.value_payload);
      const id=JSON.stringify([userId,role]);
      check(key==='recipient-locale:'+await digest(id));
      const base=prefs.get(id)??{user_id:userId,role,events_payload:null,channels_payload:null,sound_requested:null};
      prefs.set(id,{...base,locale,locale_revision:integer(row.revision),locale_selections_payload:pack(selections)});
    }else keep.push(row);
  }
  tables.infrastructure_settings=keep;
  tables.photo_metadata=[...photos.values()];tables.recipient_preferences=[...prefs.values()];
}

export function translationIdentity(row:Row){
  check((row.message_id===null)!==(row.request_id===null));
  return {resource_kind:row.message_id===null?'support_request':'message',resource_id:text(row.message_id??row.request_id)};
}

export const targetSources:Partial<Record<Table,string>>={
  refusal_streaks:'(SELECT master_id,refusal_streak AS streak FROM master_state WHERE refusal_streak IS NOT NULL)',
  master_finance:'(SELECT master_id,debt_amount,threshold_amount FROM master_state WHERE debt_amount IS NOT NULL OR threshold_amount IS NOT NULL)',
  notification_preferences:'(SELECT user_id,role,events_payload,channels_payload,sound_requested FROM recipient_preferences WHERE events_payload IS NOT NULL)',
};

export function hydrateProjection(rows:Projection,full=false,receiptInventory=full){
  if(rows.jobs.some(row=>Object.hasOwn(row,'active_due_at')))timers(rows,true);
  rows.domain_events=rows.domain_events.map(row=>Object.hasOwn(row,'receipt_fact_id')?restoreReceipt(row):row);
  rows.saved_translations=rows.saved_translations.map(row=>{
    if(!Object.hasOwn(row,'source_verified'))return row;
    const {source_verified:_,...rest}=row;
    return {...rest,...translationIdentity(row)};
  });
  if(receiptInventory){
    const events=[...rows.domain_events].sort((a,b)=>integer(a.event_sequence)-integer(b.event_sequence));
    const expected=pending(rows.debt_repayments,events);
    check(sameFact(expected,rows.debt_repayments));
  }
  rows.debt_repayments=rows.debt_repayments.map(({numbering_pending_order:_,...row})=>row);
  rows.retention_records=rows.retention_records.flatMap(row=>Object.hasOwn(row,'record_kind')?[row]:
    ['current','origin'].map(record_kind=>({...row,record_kind})));
  if(full)retention(rows.retention_records,[...rows.domain_events].sort((a,b)=>integer(a.event_sequence)-integer(b.event_sequence)));
  return rows;
}

// The application owns only the preference half of recipient_preferences.
export function physicalProjection(rows:Projection,receiptInventory=true):Projection {
  const physical={...rows};
  timers(physical,false);
  const masters=index(rows.master_finance,'master_id');
  for(const row of rows.refusal_streaks){
    const id=text(row.master_id);
    masters.set(id,{...masters.get(id)??{master_id:id,debt_amount:null,threshold_amount:null},refusal_streak:integer(row.streak)});
  }
  physical.master_finance=[...masters.values()].map(row=>({refusal_streak:null,...row}));
  physical.refusal_streaks=[];
  const current=new Map<string,Row>(),origin=new Map<string,Row>();
  for(const {record_kind,...row} of rows.retention_records){
    check(record_kind==='current'||record_kind==='origin');
    const map=record_kind==='current'?current:origin;
    check(!map.has(text(row.fact_id)));map.set(text(row.fact_id),row);
  }
  sameMap(current,origin);
  physical.retention_records=[...current.values()];
  physical.domain_events=rows.domain_events.map(splitReceipt);
  // Master history can include receive proofs without their repayment rows.
  // Only inventory writers own numbering_pending_order; scoped diffs omit it.
  if(receiptInventory)physical.debt_repayments=pending(rows.debt_repayments,[...rows.domain_events].sort((a,b)=>integer(a.event_sequence)-integer(b.event_sequence)));
  physical.saved_translations=rows.saved_translations.map(({resource_kind,resource_id,...row})=>{
    check(sameFact(translationIdentity(row),{resource_kind,resource_id}));return row;
  });
  return physical;
}
async function translations(tables:Tables,positive:Row[]){
  const messages=index(tables.chat_messages!,'message_id'),ready=index(positive,'translation_id');
  const rows:Row[]=[];
  for(const {resource_kind,resource_id,...row} of tables.saved_translations!){
    check(sameFact(translationIdentity(row),{resource_kind,resource_id}));
    const id=text(row.translation_id),witness=ready.get(id);
    if(witness){
      const message=messages.get(text(row.message_id));
      check(message&&message.photo_ids_payload!==pack(null)&&row.status==='ready'&&row.source_fingerprint===await digest(text(message.original)));
      check(id===await digest(JSON.stringify(['message',row.message_id,row.target,row.provider_version,row.source_fingerprint])));
      for(const k of ['message_id','target','provider_version'])check(witness[k]===row[k]);
      ready.delete(id);
    }
    rows.push({...row,source_verified:witness?1:0});
  }
  check(!ready.size);tables.saved_translations=rows;
}

/** Closed, complete R8 snapshot only. Partial scopes cannot prove absence of a registration. */
export async function targetSnapshot(source:Tables):Promise<Tables>{
  const {p01_deadlines:deadlines,p01_media_lifecycle:_media,p01_translation_ready:positive,p01_event_keys:_keys,
    refusal_streaks:streaks,master_finance:finance,notification_preferences:preferences,...rest}=source;
  const target:Tables=rest;
  const events=[...source.domain_events!].sort((a,b)=>integer(a.event_sequence)-integer(b.event_sequence));
  const masters=index(finance!,'master_id');
  for(const row of streaks!){
    const id=text(row.master_id);
    masters.set(id,{...masters.get(id)??{master_id:id,debt_amount:null,threshold_amount:null},refusal_streak:integer(row.streak)});
  }
  target.master_state=[...masters.values()].map(row=>({refusal_streak:null,...row}));
  await settings(target,preferences!);
  timers(target,false);
  const active=target.jobs!.filter(row=>row.active_due_at!==null);
  const due=index(deadlines!,'job_id');
  check(active.length===due.size);
  for(const row of active){
    const old=due.get(text(row.job_id));
    check(old&&old.kind===(row.state==='published'?'publication':'reservation')&&old.deadline===row.active_due_at);
  }
  target.retention_records=retention(source.retention_records!,events);
  target.debt_repayments=pending(source.debt_repayments!,events);
  target.domain_events=events.map(splitReceipt);
  target.event_scope=events.flatMap(row=>eventLinks(row).map(([scope_kind,scope_id,source_mask])=>
    ({scope_kind,scope_id,event_sequence:integer(row.event_sequence),source_mask})));
  await translations(target,positive!);
  return target;
}

export async function logicalSnapshot(source:Tables):Promise<Tables>{
  const {master_state,recipient_preferences,event_scope:_scope,...rest}=source;
  const tables:Tables=rest;
  tables.master_finance=master_state!.filter(r=>r.debt_amount!==null||r.threshold_amount!==null).map(({refusal_streak:_,...r})=>r);
  tables.refusal_streaks=master_state!.filter(r=>r.refusal_streak!==null).map(r=>({master_id:text(r.master_id),streak:integer(r.refusal_streak)}));
  tables.notification_preferences=[];
  tables.infrastructure_settings=[...source.infrastructure_settings!];
  for(const {locale,locale_revision,locale_selections_payload,...r} of recipient_preferences!){
    if(r.events_payload!==null)tables.notification_preferences.push(r);
    if(locale!==null){
      const value={userId:r.user_id,role:r.role,locale,...unpack<object>(locale_selections_payload)};
      tables.infrastructure_settings.push({setting_key:'recipient-locale:'+await digest(JSON.stringify([r.user_id,r.role])),
        value_payload:pack(value),revision:integer(locale_revision)});
    }
  }
  tables.photo_metadata=[];
  for(const row of source.photo_metadata!){
    const {photo_id,owner_id,format,business_ref_kind,business_ref_id,present}=row;
    if(present!==null)tables.photo_metadata.push({photo_id:text(photo_id),owner_id:text(owner_id),format:text(format),
      business_ref_kind:text(business_ref_kind),business_ref_id:text(business_ref_id),present:integer(present)});
    if(row.lifecycle_state!==null){
      const photo={id:photo_id,ownerId:owner_id,format,businessRef:{kind:business_ref_kind,id:business_ref_id},present:!!row.lifecycle_descriptor_present};
      const value={photo,operationId:row.lifecycle_operation_id,signatureDigest:row.lifecycle_signature_digest,at:row.lifecycle_at,
        state:row.lifecycle_state,scope:row.lifecycle_scope_payload===null?null:unpack(row.lifecycle_scope_payload)};
      tables.infrastructure_settings.push({setting_key:'photo-lifecycle:'+await digest(text(photo_id)),value_payload:pack(value),revision:integer(row.lifecycle_revision)});
    }
  }
  timers(tables,true);
  tables.saved_translations=source.saved_translations!.map(({source_verified:_,...row})=>({...row,...translationIdentity(row)}));
  tables.domain_events=source.domain_events!.map(restoreReceipt);
  tables.debt_repayments=source.debt_repayments!.map(({numbering_pending_order:_,...row})=>row);
  tables.retention_records=source.retention_records!.flatMap(row=>['current','origin'].map(record_kind=>({...row,record_kind})));
  return tables;
}
