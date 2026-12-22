import {CodecError,pack,unpack} from './d1-codec.js';
import type {Row} from './d1-projection.js';
import type {Database,Statement} from './d1-atomic-repository.js';

type Fields = Record<string,unknown>;
export type Link = [kind:number,id:string,mask:number];
type Entry = [sequence:number,id:string,links:Link[]];

export function splitReceipt(row:Row):Row {
  if(row.type!=='operation:receipt_number')return {...row,receipt_fact_id:null,receipt_public_number:null};
  const facts=unpack<Fields>(row.facts_payload);
  const {receiptId,publicNumber}=facts;
  if(typeof receiptId!=='string'||typeof publicNumber!=='string')throw new CodecError();
  facts.receiptId=facts.publicNumber=undefined;
  return {...row,facts_payload:pack(facts),receipt_fact_id:receiptId,receipt_public_number:publicNumber};
}

export function restoreReceipt({receipt_fact_id,receipt_public_number,...row}:Row):Row {
  if(row.type!=='operation:receipt_number') {
    if(receipt_fact_id!==null||receipt_public_number!==null)throw new CodecError();
    return row;
  }
  const facts=unpack<Fields>(row.facts_payload);
  if(typeof receipt_fact_id!=='string'||typeof receipt_public_number!=='string'||
    !Object.hasOwn(facts,'receiptId')||!Object.hasOwn(facts,'publicNumber')||
    facts.receiptId!==undefined||facts.publicNumber!==undefined)throw new CodecError();
  facts.receiptId=receipt_fact_id;
  facts.publicNumber=receipt_public_number;
  return {...row,facts_payload:pack(facts)};
}

// Q1.5: derive from the logical event, before receipt fields are split.
export function eventLinks(row:Row):Link[] {
  const context=unpack<Fields>(row.context_payload), facts=unpack<Fields>(row.facts_payload);
  const proof=unpack<Record<string,unknown>>(row.proof_payload)??{};
  const links=new Map<string,Link>();
  function put(kind:number,id:unknown,mask=1){
    if(typeof id!=='string')return;
    const key=kind+':'+id;
    const previous=links.get(key);
    if(previous)previous[2]|=mask;
    else links.set(key,[kind,id,mask]);
  }
  function field(value:unknown,key:string):unknown {
    return value && typeof value==='object' && Object.hasOwn(value,key) ? (value as Fields)[key] : undefined;
  }
  put(1,context.userId);put(1,context.masterId,2);
  put(1,field(field(proof.refusal,'record'),'masterId'),4);put(1,facts.recipientId,8);
  for(const id of unpack<string[]>(row.recipients_payload)){
    if(typeof id!=='string')throw new CodecError();
    put(1,id,16);
  }
  for(const [id,role] of Object.entries(unpack<Fields>(row.roles_payload))){
    if(role!=='client'&&role!=='master'&&role!=='admin')throw new CodecError();
    put(1,id,{client:32,master:64,admin:128}[role]);
  }
  put(2,context.chatId);put(2,facts.chatId,2);
  put(3,context.basisId);
  put(4,context.jobId);put(4,facts.jobId,2);put(4,proof.jobId,4);put(4,proof.linkedJobId,8);
  if(Object.hasOwn(proof,'initialMethods'))put(5,'present');
  if(['catalog','support_request','support_attachments'].includes(String(proof.kind)))put(6,proof.kind);
  // [proof member, id kind, id mask, operationId kind, chatId mask]
  for(const [key,kind,mask,operation,chat] of [
    ['message',7,1,8,4],['request',27,2,17,8],['set',23,1,24,16],['operation',11,1,12,32],
    ['outcome',13,1,14,64],['offer',9,1,10,128],['resolution',19,1,20,256],['receipt',26,2,15,512],
  ] as const){
    put(kind,field(proof[key],'id'),mask);
    put(operation,field(proof[key],'operationId'));
    put(2,field(proof[key],'chatId'),chat);
  }
  put(16,field(proof.request,'attachmentSetId'));
  put(18,field(field(proof.resolution,'decision'),'id'));
  put(21,field(proof.resolution,'requestId'));put(22,field(proof.review,'id'));
  if(Array.isArray(proof.eventIds))for(const id of proof.eventIds)put(25,id);
  put(26,facts.receiptId);put(27,context.requestId);
  for(const item of unpack<Fields[]>(row.retentions_payload))put(28,item.id);
  put(29,facts.obligationId);
  for(const [key,job,obligation] of [['operation',16,2],['outcome',32,4]] as const){
    const binding=field(proof[key],'binding');
    put(4,field(binding,'jobId'),job);put(29,field(binding,'obligationId'),obligation);
  }
  return [...links.values()].sort(([a,x],[b,y])=>a-b||(x<y?-1:x>y?1:0));
}

const grouped=`WITH wanted AS MATERIALIZED (
 SELECT json_extract(value,'$[0]') AS seq,json_extract(value,'$[1]') AS id,
 json_extract(value,'$[2]') AS links FROM json_each(?)
) UPDATE repository_meta SET revision=CASE WHEN commit_token=? AND NOT EXISTS (
 SELECT 1 FROM wanted w WHERE NOT EXISTS (SELECT 1 FROM domain_events e WHERE e.event_sequence=w.seq AND e.event_id=w.id)
 OR (SELECT count(*) FROM event_scope s WHERE s.event_sequence=w.seq)<>json_array_length(w.links)
 OR EXISTS (SELECT 1 FROM json_each(w.links) k WHERE NOT EXISTS (
 SELECT 1 FROM event_scope s WHERE s.event_sequence=w.seq AND s.scope_kind=json_extract(k.value,'$[0]')
 AND s.scope_id=json_extract(k.value,'$[1]') AND s.source_mask=json_extract(k.value,'$[2]')))
) THEN revision ELSE -1 END WHERE id='core'`;

export function scopeStatements(db:Database,events:readonly Row[],token:string){
  const insert:Statement[]=[],guard:Statement[]=[];
  const ids=new Set<string>(),sequences=new Set<number>();
  const entries:Entry[]=events.map(row=>{
    const {event_id:id,event_sequence:seq}=row;
    if(typeof id!=='string'||typeof seq!=='number'||!Number.isSafeInteger(seq)||ids.has(id)||sequences.has(seq))throw new CodecError();
    ids.add(id);sequences.add(seq);
    return [seq,id,eventLinks(row)];
  });
  const rows=entries.flatMap(([seq,,links])=>links.map(([k,id,m])=>[k,id,seq,m] as const));
  rows.sort(([a,x,i],[b,y,j])=>a-b||(x<y?-1:x>y?1:i-j));
  for(let i=0;i<rows.length;i+=20){
    const part=rows.slice(i,i+20);
    insert.push(db.prepare('INSERT INTO event_scope VALUES '+part.map(()=>'(?,?,?,?)').join(',')).bind(...part.flat()));
  }
  function single([seq,id,links]:Entry){
    for(let i=0;i<Math.max(1,links.length);i+=20){
      const part=links.slice(i,i+20);
      const prefix=part.length?'WITH wanted(kind,id,mask) AS (VALUES '+part.map(()=>'(?,?,?)').join(',')+') ':'';
      const conditions:string[]=[],args:(number|string)[]=[...part.flat(),token];
      if(!i){
        conditions.push('EXISTS(SELECT 1 FROM domain_events WHERE event_sequence=? AND event_id=?)',
          '(SELECT count(*) FROM event_scope WHERE event_sequence=?)=?');
        args.push(seq,id,seq,links.length);
      }
      if(part.length){
        conditions.push('NOT EXISTS(SELECT 1 FROM wanted w WHERE NOT EXISTS(SELECT 1 FROM event_scope s WHERE s.scope_kind=w.kind AND s.scope_id=w.id AND s.event_sequence=? AND s.source_mask=w.mask))');
        args.push(seq);
      }
      guard.push(db.prepare(`${prefix}UPDATE repository_meta SET revision=CASE WHEN commit_token=? AND (${conditions.join(' AND ')}) THEN revision ELSE -1 END WHERE id='core'`).bind(...args));
    }
  }
  let block:string[]=[],bytes=2;
  function flush(){
    if(block.length)guard.push(db.prepare(grouped).bind('['+block.join(',')+']',token));
    block=[];bytes=2;
  }
  const encoder=new TextEncoder();
  for(const entry of entries){
    const text=JSON.stringify(entry),size=encoder.encode(text).length;
    if(block.length===64||bytes+size+1>65536)flush();
    if(entries.length===1||size+2>65536)single(entry);
    else {bytes+=size+(block.length?1:0);block.push(text);}
  }
  flush();
  return {insert,guard};
}
