import { authorize, own, requireThat } from '../domain/core.js';
import type { Principal } from '../domain/core.js';
import { accountById } from '../domain/accounts.js';
import { repaymentView, transferView } from '../domain/finance.js';
import type { TransferAttempt } from '../domain/finance.js';
import type { Policy } from '../domain/policy.js';
import type { CoreState,RepaymentFormatPort } from './ports.js';
import * as Integrity from './invariants.js';
import {receiptNumbers,repaymentInstructions} from './repayment-instructions.js';
import type {RepaymentInstruction} from './repayment-instructions.js';

export interface FinancialRecordView {
  readonly id:string; readonly kind:'payout'|'refund'|'compensation'|'repayment'; readonly jobId:string|null; readonly beneficiaryId:string;
  readonly amount:bigint; readonly at:number; readonly state:'ready'|'needsResolution'|'settled'|'requested'|'agreed'|'received'|'closed';
  readonly attempts:readonly {id:string;amount:bigint;status:TransferAttempt['status'];at:number;deadline:number;reason:string|null}[];
  readonly repayment:(CoreState['repayments'][string]&{readonly masterName?:string})|null;
  readonly receipt:{id:string;publicNumber?:string;amount:bigint;method:import('../domain/policy.js').PaymentRoute;at:number;evidence:string;requestId:string;masterId:string;actorId?:string;agreementId:string|null;basisKind:string|null;channel?:string|null;reference?:string|null}|null;
  readonly instruction?:RepaymentInstruction|null;readonly instructionHistory?:readonly RepaymentInstruction[];
}
export function financialOverview(state:CoreState,actor:Principal,input:{masterId:string|null;cursor:string|null;limit:number;requestId?:string},policy:Policy,formats?:RepaymentFormatPort){
  if(actor.role==='admin')authorize(actor,'finance');
  else requireThat(input.masterId===null||actor.role==='master'&&input.masterId===actor.userId,'Unauthorized');
  const masterId=actor.role==='master'?actor.userId:actor.role==='admin'?input.masterId:null;
  if(masterId!==null){requireThat(own(state.users,masterId)?.masterActive,'NotFound');accountById(state,masterId);}
  const allowed=(beneficiaryId:string)=>actor.role==='admin'?masterId===null||beneficiaryId===masterId:beneficiaryId===actor.userId;
  const attempts=(values:readonly TransferAttempt[])=>values.map(value=>({id:value.id,amount:value.amount,status:value.status,at:value.initiatedAt,deadline:value.providerDeadline,reason:value.reason}));
  const records:FinancialRecordView[]=[];
  const numbers=receiptNumbers(state);
  for(const payout of Object.values(state.payouts))if((actor.role==='admin'||actor.role==='master')&&allowed(payout.masterId)){
    Integrity.jobById(state,payout.jobId);
    records.push({id:`payout:${payout.id}`,kind:'payout',jobId:payout.jobId,beneficiaryId:payout.masterId,amount:payout.amount,at:payout.createdAt,state:transferView(payout).state,attempts:attempts(payout.attempts),repayment:null,receipt:null});
  }
  for(const value of Object.values(state.obligations))if(allowed(value.beneficiaryId)){
    const obligation=Integrity.settlementById(state,value.id),job=Integrity.jobById(state,obligation.jobId);
    if(actor.role!=='admin'&&!(obligation.kind==='refund'?actor.role==='client'&&job.clientId===actor.userId:actor.role==='master'&&job.selectedMasterId===actor.userId))continue;
    records.push({id:`${obligation.kind}:${obligation.id}`,kind:obligation.kind,jobId:obligation.jobId,beneficiaryId:obligation.beneficiaryId,amount:obligation.amount,at:obligation.createdAt,state:transferView(obligation).state,attempts:attempts(obligation.attempts),repayment:null,receipt:null});
  }
  for(const value of Object.values(state.repayments))if((actor.role==='admin'||actor.role==='master')&&allowed(value.masterId)){
    const request=repaymentView(Integrity.repaymentById(state,value.id),actor),receipt=request.receiptId?own(state.receipts,request.receiptId):null;
    requireThat(!request.receiptId||receipt,'InvalidReference');
    const instructions=repaymentInstructions(state,request.id,formats);
    records.push({id:`repayment:${request.id}`,kind:'repayment',jobId:null,beneficiaryId:request.masterId,amount:request.amount,at:request.requestedAt,state:request.status,attempts:[],repayment:{...request,masterName:state.users[request.masterId]?.displayName??request.masterId},instruction:request.status==='agreed'?instructions.findLast(value=>value.agreementId===request.agreementId)??null:null,instructionHistory:instructions,
      receipt:receipt?{id:receipt.id,...(numbers.has(receipt.id)?{publicNumber:numbers.get(receipt.id)!}:{}),amount:receipt.amount,method:receipt.method,at:receipt.receivedAt,evidence:actor.role==='admin'?receipt.evidence:'',requestId:receipt.requestId,masterId:receipt.masterId,...(actor.role==='admin'?{actorId:receipt.actorId,channel:receipt.basis?.channel??null,reference:receipt.basis?.reference??null}:{}),agreementId:receipt.basis?.agreementId??request.agreementId,basisKind:receipt.basis?.kind??null}:null});
  }
  records.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const activeRepaymentId=masterId===null?null:records.find(value=>value.repayment&&(value.state==='requested'||value.state==='agreed'))?.repayment?.id??null;
  const remaining=records.filter(value=>(!input.requestId||value.repayment?.id===input.requestId)&&(input.cursor===null||value.id>input.cursor)),page=remaining.slice(0,input.limit);
  return {masterId,activeRepaymentId,masterName:masterId===null?null:state.users[masterId]!.displayName,debt:masterId===null?null:{...Integrity.debtView(state,masterId,policy),thresholdSource:Object.hasOwn(state.thresholds,masterId)?'individual':'global',individualThreshold:state.thresholds[masterId]??null},repaymentRoutes:policy.repaymentRoutes??['cash','bank_transfer'],records:page,nextCursor:remaining.length>input.limit?page.at(-1)!.id:null};
}
