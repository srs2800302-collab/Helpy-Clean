import {checked,event,requireThat} from '../domain/core.js';
import type {Clock,Principal} from '../domain/core.js';
import type {AtomicRepository,CoreState,RepaymentFormatPort} from './ports.js';
import {sameFact,snapshotFact} from '../domain/provenance.js';
import {effectivePolicy,retentionFact} from '../domain/policy.js';
import {registerRetention,repaymentById} from './invariants.js';

import type {RepaymentMethod,RepaymentInstruction} from '../domain/finance.js';
export type {RepaymentMethod,RepaymentInstruction} from '../domain/finance.js';
export function requireRepaymentSettings(actor:Principal):void{
  requireThat(actor.role==='admin'&&(actor.administrativeLevel==='superadmin'||actor.delegatedPermissions?.includes('policy')),'Unauthorized');
}
export function validateRepaymentShape(value:RepaymentMethod):void{
  requireThat(value&&['cash','bank_transfer','promptpay','wallet','card'].includes(value.method)&&typeof value.revision==='string'&&value.revision.trim()&&value.revision.length<=256,'InvalidConfiguration');
  requireThat(Object.keys(value).every(key=>['method','revision','instruction','recipient','bank','account','promptPayId','qrPng','actionUrl'].includes(key)),'InvalidConfiguration');
  for(const key of ['instruction','recipient','bank','account','promptPayId','actionUrl'] as const)requireThat(value[key]===undefined||typeof value[key]==='string'&&value[key]!.trim()&&value[key]!.length<=2000,'InvalidConfiguration');
  requireThat(typeof value.instruction==='string'&&value.instruction.trim(),'InvalidConfiguration');
  if(value.method==='bank_transfer')requireThat(value.recipient&&value.bank&&value.account&&!value.promptPayId&&!value.qrPng&&!value.actionUrl,'InvalidConfiguration');
  else if(value.method==='promptpay')requireThat(value.recipient&&value.promptPayId&&typeof value.qrPng==='string'&&value.qrPng.length>0&&!value.bank&&!value.account&&!value.actionUrl,'InvalidConfiguration');
  else if(value.method==='cash')requireThat(!value.recipient&&!value.bank&&!value.account&&!value.promptPayId&&!value.qrPng&&!value.actionUrl,'InvalidConfiguration');
  else requireThat(value.actionUrl&&!value.bank&&!value.account&&!value.promptPayId&&!value.qrPng,'InvalidConfiguration');
}
export function validateRepaymentFormat(value:RepaymentMethod,formats?:RepaymentFormatPort):void{
  if(value.method==='promptpay')requireThat(formats?.validQrContainer(value.qrPng)===true,'InvalidConfiguration');
  if(value.method==='wallet'||value.method==='card')requireThat(
    typeof value.actionUrl==='string'&&formats?.validActionUrl(value.actionUrl)===true,'InvalidConfiguration');
}
export function validateRepaymentMethod(value:RepaymentMethod,formats?:RepaymentFormatPort):void{
  validateRepaymentShape(value);validateRepaymentFormat(value,formats);
}
function* methodHistory(state:Pick<CoreState,'events'>,initial:readonly RepaymentMethod[]=[],formats?:RepaymentFormatPort){
  const methods=new Map<string,RepaymentMethod>(),configured=new Set<string>();let initialized=false;
  for(const method of initial){validateRepaymentMethod(method,formats);methods.set(method.method,method);}
  for(const record of state.events){
    if(record.proof?.kind==='repayment'&&Object.hasOwn(record.proof,'initialMethods')){
      requireThat(!initialized&&record.actorRole==='admin'&&record.type==='operation:agree_repayment'&&record.proof.instruction&&Array.isArray(record.proof.initialMethods),'InvalidReference');initialized=true;
      const observed=new Set<string>();
      for(const method of record.proof.initialMethods){validateRepaymentMethod(method,formats);requireThat(!observed.has(method.method),'InvalidReference');observed.add(method.method);if(!configured.has(method.method))methods.set(method.method,method);}
    }
    if(record.type==='operation:configure_repayment_method'){
      requireThat(record.actorRole==='admin'&&record.proof?.kind==='repayment_method','InvalidReference');const method=record.proof.configuration;validateRepaymentMethod(method,formats);
      const previous=record.proof.previousRevision;requireThat(previous===undefined||previous===null||typeof previous==='string'&&previous.trim()&&previous!==method.revision,'InvalidReference');methods.set(method.method,method);configured.add(method.method);
    }
    yield {record,methods,initialized};
  }
}
export function repaymentMethods(state:Pick<CoreState,'events'>,initial:readonly RepaymentMethod[]=[],formats?:RepaymentFormatPort):RepaymentMethod[]{
  let methods:Map<string,RepaymentMethod>=new Map(initial.map(method=>{validateRepaymentMethod(method,formats);return [method.method,method] as const;}));
  for(const entry of methodHistory(state,initial,formats))methods=entry.methods;
  return [...methods.values()].map(snapshotFact);
}
/** Reserve all previously observed revisions for this method, including the
 * trusted initial configuration and historical snapshots. Do not rewrite or
 * reject existing historical facts: this guard applies only to new writes. */
export function repaymentRevisionUsed(state:CoreState,configuration:RepaymentMethod,initial:readonly RepaymentMethod[]=[]):boolean{
  const matches=(value:RepaymentMethod)=>value.method===configuration.method&&value.revision===configuration.revision;
  return initial.some(matches)||state.events.some(record=>{
    const proof=record.proof;
    return proof?.kind==='repayment_method'?(matches(proof.configuration)||proof.configuration.method===configuration.method&&proof.previousRevision===configuration.revision):proof?.kind==='repayment'&&
      (Boolean(proof.initialMethods?.some(matches))||Boolean(proof.instruction&&matches(proof.instruction.configuration)));
  });
}
export function repaymentInstructions(state:CoreState,requestId:string,formats?:RepaymentFormatPort):RepaymentInstruction[]{
  const request=repaymentById(state,requestId);
  const instructions:RepaymentInstruction[]=[];
  for(const {record,methods,initialized} of methodHistory(state,[],formats)){
    if(record.type!=='operation:agree_repayment'||record.proof?.kind!=='repayment'||record.proof.request.id!==requestId||!record.proof.instruction)continue;
    const instruction=record.proof.instruction,agreed=record.proof.request;validateRepaymentMethod(instruction.configuration,formats);
    requireThat(instruction.requestId===requestId&&instruction.masterId===request.masterId&&instruction.agreementId===agreed.agreementId&&instruction.amount===agreed.agreedAmount&&instruction.currency==='THB'&&instruction.configuration.method===agreed.method,'InvalidRepayment');
    const source=methods.get(instruction.configuration.method);
    requireThat(source?sameFact(source,instruction.configuration):!initialized,'InvalidRepayment');
    instructions.push(snapshotFact(instruction));
  }
  return instructions;
}
// Gregorian UTC year from an explicit Unix timestamp (not the wall clock).
// March-based 400-year cycles handle century and leap-day boundaries exactly.
export function receiptUtcYear(at:number):number{
  requireThat(Number.isSafeInteger(at)&&Math.abs(at)<=8640000000000,'InvalidReference');
  const days=Math.floor(at/86400)+719468;
  const era=Math.floor(days/146097),day=days-era*146097;
  const year=Math.floor((day-Math.floor(day/1460)+Math.floor(day/36524)-Math.floor(day/146096))/365);
  const dayOfYear=day-(365*year+Math.floor(year/4)-Math.floor(year/100));
  return era*400+year+(dayOfYear>=306?1:0);
}
export function receiptNumbers(state:CoreState):Map<string,string>{
  const result=new Map<string,string>(),used=new Set<string>(),counters=new Map<string,number>();
  for(const record of state.events)if(record.type==='operation:receipt_number'){
    const id=record.facts.receiptId,number=record.facts.publicNumber;requireThat(typeof id==='string'&&typeof number==='string'&&/^HP-\d{2}-\d{8}$/.test(number)&&!result.has(id)&&!used.has(number),'InvalidReference');
    const receipt=state.receipts[id];requireThat(receipt&&record.context.kind==='repayment'&&record.context.requestId===receipt.requestId&&record.context.masterId===receipt.masterId,'InvalidReference');
    const year=String(receiptUtcYear(receipt.receivedAt)%100).padStart(2,'0'),serial=Number(number.slice(-8));
    requireThat(number.slice(3,5)===year&&serial>(counters.get(year)??0),'InvalidReference');counters.set(year,serial);used.add(number);result.set(id,number);
  }
  return result;
}
// A batch creates at most 16 numbering events and their retention records.
// Keep the same receive-event order used by the original numbering mechanism.
export const HISTORICAL_RECEIPT_BATCH_SIZE=16;
function orderedReceipts(state:CoreState){
  const sources=new Map(state.events.flatMap((record,index)=>record.type==='operation:receive_repayment'&&record.proof?.kind==='repayment'&&record.proof.receipt?[[record.proof.receipt.id,index] as const]:[]));
  const receipts=Object.values(state.receipts).sort((a,b)=>(sources.get(a.id)??-1)-(sources.get(b.id)??-1)||(a.id<b.id?-1:1));
  return {sources,receipts};
}
export function historicalReceiptBatch(state:CoreState):string[]{
  const known=receiptNumbers(state);
  return orderedReceipts(state).receipts.filter(receipt=>!known.has(receipt.id)).slice(0,HISTORICAL_RECEIPT_BATCH_SIZE).map(receipt=>receipt.id);
}
export function assignReceiptNumbers(state:CoreState,clock:Clock,operationId:string,actor:Principal,receiptIds:readonly string[]):void{
  const known=receiptNumbers(state),counters=new Map<string,number>();for(const number of known.values())counters.set(number.slice(3,5),Math.max(counters.get(number.slice(3,5))??0,Number(number.slice(-8))));
  const {sources,receipts}=orderedReceipts(state);
  for(const receipt of receipts){
    if(!receiptIds.includes(receipt.id))continue;
    if(known.has(receipt.id))continue;repaymentById(state,receipt.requestId);requireThat(sources.has(receipt.id),'InvalidReference');
    const year=String(receiptUtcYear(receipt.receivedAt)%100).padStart(2,'0'),next=(counters.get(year)??0)+1;requireThat(next<=99999999,'InvalidConfiguration');
    const number=`HP-${year}-${String(next).padStart(8,'0')}`,now=clock.now(),policy=effectivePolicy(state.policies,now,state.events);
    const record=event({actor,now,operationId},'operation:receipt_number',receipt.id,[],{receiptId:receipt.id,publicNumber:number});
    const id=`audit:${record.id}`,fact=retentionFact('audit',now,'recorded',policy,clock);registerRetention(state,id,fact);
    state.events.push({...record,context:{kind:'repayment',requestId:receipt.requestId,masterId:receipt.masterId},policyVersion:policy.version,retentions:[{id,fact}]});counters.set(year,next);
  }
}
// Server preparation only, deliberately absent from the user command/query API.
// Restoration preserves this journal; incomplete legacy numbering is visible as
// unavailable until the trusted runner has atomically prepared it.
export function prepareHistoricalReceiptNumbers(repository:Pick<AtomicRepository,'transact'>,clock:Clock,operationId:string,receiptIds?:readonly string[]){
  const ids=receiptIds===undefined?undefined:[...receiptIds];
  // Bind the discovered batch to its replay identity. The optional direct
  // server call is also bounded, including older internal test callers.
  return repository.transact(operationId,'server:receipt-number-preparation',JSON.stringify(['receipt-number-preparation-v2',ids??null]),'return',state=>checked(()=>{
    const batch=ids??historicalReceiptBatch(state);
    requireThat(batch.length<=HISTORICAL_RECEIPT_BATCH_SIZE&&new Set(batch).size===batch.length,'InvalidConfiguration');
    assignReceiptNumbers(state,clock,operationId,{userId:'server:receipt-number-preparation',role:'admin',permissions:[]},batch);
    return 'applied' as const;
  }));
}
export function validateRepaymentMetadata(state:CoreState,formats?:RepaymentFormatPort):void{repaymentMethods(state,[],formats);receiptNumbers(state);for(const request of Object.values(state.repayments))repaymentInstructions(state,request.id,formats);}
export async function validateRepaymentImages(state:CoreState,formats:RepaymentFormatPort):Promise<boolean>{
  const images=new Set<string>();
  for(const record of state.events){const proof=record.proof,qr=proof?.kind==='repayment_method'?proof.configuration.qrPng:proof?.kind==='repayment'?proof.instruction?.configuration.qrPng:undefined;if(qr)images.add(qr);if(proof?.kind==='repayment')for(const method of proof.initialMethods??[])if(method.qrPng)images.add(method.qrPng);}
  for(const image of images)if(await formats.validQr(image)!==true)return false;
  return true;
}
