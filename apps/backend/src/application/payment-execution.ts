import { checked, failure, requireThat, success } from '../domain/core.js';
import type { Clock, Result } from '../domain/core.js';
import { failureReason, requireOperation } from '../domain/finance.js';
import type { PaymentOperation, TransferAttempt } from '../domain/finance.js';
import { effectivePolicy } from '../domain/policy.js';
import type { AtomicRepository, CoreState, PaymentCapabilities, PaymentProviderPort, ProviderObservation } from './ports.js';
import type { Command, Execution } from './domain-core.js';
import * as Integrity from './invariants.js';
import * as Validate from './validation.js';

export type FinancialCommand = Extract<Command,{type:'start_payout'|'start_settlement'|'payment_outcome'|'payout_outcome'|'settlement_outcome'}>;
export type FinancialTask = {type:'payout';id:string;index:number}|{type:'settlement';id:string;index:number}|{type:'operation';id:string};
export interface FinancialDispatch { readonly id:string;readonly providerId:string;readonly fingerprint:string;readonly revision:number;readonly claimId:string;readonly until:number;readonly reference:string|null;readonly blocked:boolean }
export function validFinancialDispatch(value:unknown):value is FinancialDispatch{
  if(!value||typeof value!=='object'||Array.isArray(value))return false;const item=value as FinancialDispatch;
  return Object.keys(item).length===8&&typeof item.id==='string'&&!!item.id.trim()&&typeof item.providerId==='string'&&!!item.providerId.trim()&&/^[a-f0-9]{64}$/.test(item.fingerprint)&&Number.isSafeInteger(item.revision)&&item.revision>=1&&typeof item.claimId==='string'&&!!item.claimId.trim()&&Number.isSafeInteger(item.until)&&item.until>=0&&typeof item.blocked==='boolean'&&(item.reference===null||typeof item.reference==='string'&&!!item.reference.trim());
}
export interface FinancialDispatchPort {
  claim(id:string,providerId:string,fingerprint:string,claimId:string,now:number,until:number):Promise<Result<FinancialDispatch>>;
  read(id:string):Promise<Result<FinancialDispatch|null>>;
  observe(record:FinancialDispatch,reference:string|null,blocked:boolean):Promise<Result<FinancialDispatch>>;
}
export interface FinancialRetryLimits { readonly maxAttempts:number; readonly backoffSeconds:number }
export const backgroundFinancialRetry:FinancialRetryLimits={maxAttempts:3,backoffSeconds:60};
type Operation=PaymentOperation|TransferAttempt;
export function financialTasks(state:CoreState):readonly FinancialTask[]{
  const tasks:FinancialTask[]=[];
  for(const payout of Object.values(state.payouts))if(!payout.settled&&payout.amount>0n&&!payout.attempts.some(attempt=>attempt.status==='pending'||attempt.status==='unknown'))tasks.push({type:'payout',id:payout.jobId,index:payout.attempts.length});
  for(const obligation of Object.values(state.obligations))if(!obligation.settled&&obligation.amount>0n&&!obligation.attempts.some(attempt=>attempt.status==='pending'||attempt.status==='unknown'))tasks.push({type:'settlement',id:obligation.id,index:obligation.attempts.length});
  for(const operation of [...Object.values(state.jobs).flatMap(job=>job.reservation?.operations??[]),...Object.values(state.payouts).flatMap(value=>value.attempts),...Object.values(state.obligations).flatMap(value=>value.attempts)])if(operation.status==='pending'||operation.status==='unknown')tasks.push({type:'operation',id:operation.id});
  return tasks;
}
const identity=(operation:Operation)=>JSON.stringify([operation.id,operation.binding.kind,operation.binding.jobId,operation.binding.obligationId,operation.binding.beneficiaryId,operation.binding.destinationId,operation.amount.toString(),operation.currency,operation.route,operation.initiatedAt,operation.providerDeadline,operation.providerTimer]);
const observation:Validate.Shape=value=>{
  requireThat(value&&typeof value==='object','ProviderConflict');const item=value as ProviderObservation;
  requireThat(['absent','found','blocked'].includes(item.state)&&(item.reference===null||typeof item.reference==='string'&&item.reference.trim())&&(item.proof===null||typeof item.proof==='string'&&item.proof.trim())&&
    (item.state==='blocked'?['unexpected_receipt','reversal','chargeback'].includes(item.anomaly!):item.anomaly===null)&&
    (item.state==='absent'?item.reference===null&&item.proof===null:item.state==='found'?item.reference!==null:true),'ProviderConflict');
};

/** Executes transport work only. Financial transitions and amounts stay in F2. */
export class PaymentExecution {
  constructor(private readonly repository:AtomicRepository,private readonly provider:PaymentProviderPort,private readonly progress:FinancialDispatchPort,
    private readonly clock:Clock,private readonly identify:(text:string)=>Promise<string>,private readonly newId:()=>string,
    private readonly execute:(id:string,command:FinancialCommand)=>Promise<Result<Execution>>,private readonly claimSeconds=60,
    private readonly retry:FinancialRetryLimits=backgroundFinancialRetry){this.clock=Validate.guardedClock(clock);}
  private digest(scope:string):Promise<Result<string>>{
    return Validate.callPort(async()=>success(await this.identify(scope)),value=>requireThat(typeof value==='string'&&/^[a-f0-9]{64}$/.test(value),'InvalidConfiguration'),'InvalidConfiguration');
  }
  private async capabilities(route:Operation['route'],kind:Operation['binding']['kind']):Promise<Result<PaymentCapabilities>>{
    if(!this.provider.capabilities||!this.provider.dispatch||!this.provider.reconcile)return failure('RouteUnavailable');
    return Validate.callPort(()=>this.provider.capabilities!(route),value=>{const cap=value as PaymentCapabilities;requireThat(cap&&typeof cap.providerId==='string'&&cap.providerId.trim()&&cap.providerId.length<=256&&cap.route===route&&Array.isArray(cap.kinds)&&cap.kinds.includes(kind)&&cap.kinds.every(value=>['payment','payout','refund','compensation'].includes(value))&&cap.idempotentCreate===true&&cap.lookupByKey===true&&cap.authenticatedOutcomes===true&&Number.isSafeInteger(cap.requestSeconds)&&cap.requestSeconds>0&&cap.requestSeconds<this.claimSeconds,'RouteUnavailable');},'RouteUnavailable');
  }
  private source(state:CoreState,id:string):Result<Operation>{return checked(()=>{
    for(const job of Object.values(state.jobs)){const operation=job.reservation?.operations.find(value=>value.id===id);if(operation){Integrity.jobById(state,job.id);return operation;}}
    for(const payout of Object.values(state.payouts)){const operation=payout.attempts.find(value=>value.id===id);if(operation){Integrity.jobById(state,payout.jobId);return operation;}}
    for(const obligation of Object.values(state.obligations)){const operation=obligation.attempts.find(value=>value.id===id);if(operation){Integrity.settlementById(state,obligation.id);return operation;}}
    requireThat(false,'NotFound');
  });}
  private async read(task:FinancialTask):Promise<Result<CoreState>>{
    try{
      const {type,id}=task,scope={kind:'financial' as const,...(type==='payout'?{jobId:id}:type==='settlement'?{obligationId:id}:{operationId:id})};
      return Validate.readRepository(await this.repository.operationTransaction?.(scope)??this.repository);
    }catch{return failure('RepositoryUnavailable');}
  }
  private async destination(operation:Operation):Promise<Result<void>>{
    if(operation.binding.kind==='payment')return success(undefined);
    if(operation.binding.kind==='payout'){
      const result=await Validate.callPort(()=>this.provider.payoutDestination(operation.binding.beneficiaryId),Validate.payoutDestination,'DestinationUnverified');if(!result.ok)return result;
      return checked(()=>requireThat(result.value?.verified===true&&result.value.available===true&&result.value.id===operation.binding.destinationId&&result.value.masterId===operation.binding.beneficiaryId&&result.value.route===operation.route,'DestinationUnverified'));
    }
    const state=await this.read({type:'settlement',id:operation.binding.obligationId,index:0});if(!state.ok)return state;
    const found=checked(()=>Integrity.settlementById(state.value,operation.binding.obligationId));if(!found.ok)return found;
    const result=await Validate.callPort(()=>this.provider.settlementDestination(found.value),Validate.settlementDestination,'DestinationUnverified');if(!result.ok)return result;
    return checked(()=>requireThat(result.value.verified===true&&result.value.available===true&&result.value.id===operation.binding.destinationId&&result.value.beneficiaryId===operation.binding.beneficiaryId&&result.value.route===operation.route&&
      (operation.binding.kind!=='refund'||result.value.sourcePaymentId===found.value.sourcePaymentId),'DestinationUnverified'));
  }
  async run(task:FinancialTask):Promise<Result<'applied'|'pending'>>{
    if(!Number.isSafeInteger(this.claimSeconds)||this.claimSeconds<2||this.claimSeconds>3600||!Number.isSafeInteger(this.retry.maxAttempts)||this.retry.maxAttempts<1||this.retry.maxAttempts>10||!Number.isSafeInteger(this.retry.backoffSeconds)||this.retry.backoffSeconds<0||this.retry.backoffSeconds>86400)return failure('InvalidConfiguration');
    const loaded=await this.read(task);if(!loaded.ok)return loaded;
    if(task.type!=='operation'){
      const prepared=checked(()=>{if(task.type==='payout'){const job=Integrity.jobById(loaded.value,task.id),payout=loaded.value.payouts[task.id];requireThat(job.state==='completed'&&payout&&payout.amount>0n&&!payout.settled&&payout.attempts.length===task.index&&!payout.attempts.some(value=>value.status==='pending'||value.status==='unknown'),'InvalidTransition');return payout;}
        const obligation=Integrity.settlementById(loaded.value,task.id);requireThat(!obligation.settled&&obligation.amount>0n&&obligation.attempts.length===task.index&&!obligation.attempts.some(value=>value.status==='pending'||value.status==='unknown'),'InvalidTransition');return obligation;});if(!prepared.ok)return prepared;
      for(const attempt of prepared.value.attempts){const dispatch=await this.progress.read(attempt.id);if(!dispatch.ok)return dispatch;if(dispatch.value?.blocked)return failure('ProviderConflict');}
      if(prepared.value.attempts.length>=this.retry.maxAttempts)return failure('RouteUnavailable');
      const last=prepared.value.attempts.at(-1);
      if(last){
        const confirmed=loaded.value.events.findLast(event=>event.proof?.kind==='provider'&&event.proof.outcome.operationId===last.id&&event.proof.outcome.status==='failed');
        if(!confirmed)return failure('ProviderConflict');
        if(this.clock.now()<confirmed.at+this.retry.backoffSeconds)return success('pending');
      }
      let route:Operation['route'];
      if(task.type==='payout'){const payout=loaded.value.payouts[task.id]!,destination=await Validate.callPort(()=>this.provider.payoutDestination(payout.masterId),Validate.payoutDestination,'DestinationUnverified');if(!destination.ok)return destination;if(!destination.value?.verified||!destination.value.available)return failure('DestinationUnverified');route=destination.value.route;}
      else{const obligation=loaded.value.obligations[task.id]!,destination=await Validate.callPort(()=>this.provider.settlementDestination(obligation),Validate.settlementDestination,'DestinationUnverified');if(!destination.ok)return destination;if(!destination.value.verified||!destination.value.available)return failure('DestinationUnverified');route=destination.value.route;}
      const cap=await this.capabilities(route,task.type==='payout'?'payout':loaded.value.obligations[task.id]!.kind);if(!cap.ok)return cap;
      const digest=await this.digest(JSON.stringify([task.type,prepared.value.id,task.index]));if(!digest.ok)return digest;const attemptId=`financial:${digest.value}`;
      const result=await this.execute(`prepare:${attemptId}`,task.type==='payout'?{type:'start_payout',jobId:task.id,attemptId}:{type:'start_settlement',obligationId:task.id,attemptId});return result.ok?success('applied'):result;
    }
    const source=this.source(loaded.value,task.id);if(!source.ok)return source;const operation=source.value,cap=await this.capabilities(operation.route,operation.binding.kind);if(!cap.ok)return cap;
    const fingerprint=await this.digest(identity(operation));if(!fingerprint.ok)return fingerprint;
    const claimId=this.newId(),now=this.clock.now();
    const claimed=await this.progress.claim(operation.id,cap.value.providerId,fingerprint.value,claimId,now,now+this.claimSeconds);if(!claimed.ok)return claimed;if(claimed.value.blocked)return failure('ProviderConflict');
    const reconciled=await Validate.callPort(()=>this.provider.reconcile!(operation,claimed.value.reference),observation,'PaymentOutcomeUnknown');if(!reconciled.ok)return reconciled;
    let result=reconciled.value;
    if(result.state==='absent'){
      if(claimed.value.reference!==null){await this.progress.observe(claimed.value,null,true);return failure('ProviderConflict');}
      if(operation.status==='success'||operation.status==='failed')return failure('ProviderConflict');
      if(claimed.value.claimId!==claimId)return success('pending');
      const destination=await this.destination(operation);if(!destination.ok)return destination;
      const currentCap=await this.capabilities(operation.route,operation.binding.kind);if(!currentCap.ok)return currentCap;if(currentCap.value.providerId!==cap.value.providerId)return failure('ProviderConflict');
      const current=await this.read(task);if(!current.ok)return current;const currentSource=this.source(current.value,operation.id);if(!currentSource.ok)return currentSource;
      if(identity(currentSource.value)!==identity(operation)||!['pending','unknown'].includes(currentSource.value.status))return failure('ProviderConflict');
      const allowed=checked(()=>{const policy=effectivePolicy(current.value.policies,this.clock.now(),current.value.events);
        requireThat(operation.binding.kind==='refund'||(operation.binding.kind==='payment'?policy.clientPaymentRoutes:policy.masterPayoutRoutes).includes(operation.route),'RouteUnavailable');});if(!allowed.ok)return allowed;
      // The final durable observation is after all awaited state/destination checks.
      // A concurrent reconciliation may have discovered a provider binding or anomaly.
      const ownership=await this.progress.read(operation.id);if(!ownership.ok)return ownership;
      if(!ownership.value||ownership.value.claimId!==claimId)return success('pending');
      if(ownership.value.blocked||ownership.value.reference!==null||ownership.value.fingerprint!==fingerprint.value||
        ownership.value.providerId!==currentCap.value.providerId)return failure('ProviderConflict');
      if(ownership.value.until<=this.clock.now()+currentCap.value.requestSeconds)return success('pending');
      const sent=await Validate.callPort(()=>this.provider.dispatch!(currentSource.value),observation,'PaymentOutcomeUnknown');if(!sent.ok)return sent;result=sent.value;
    }
    const observed=await this.progress.observe(claimed.value,result.reference,result.state==='blocked');if(!observed.ok)return observed;
    if(observed.value.blocked||result.state==='absent')return failure('ProviderConflict');if(!result.proof)return success('pending');
    const verified=await Validate.callPort(()=>this.provider.verifyOutcome(result.proof!),Validate.providerOutcome,'ProviderConflict');if(!verified.ok){await this.progress.observe(observed.value,result.reference,true);return verified;}
    const matches=checked(()=>{requireOperation(operation,verified.value.amount,verified.value.binding);requireThat(verified.value.operationId===operation.id&&verified.value.amount===operation.amount&&verified.value.currency==='THB'&&['pending','unknown','success','failed'].includes(verified.value.status),'ProviderConflict');});if(!matches.ok){await this.progress.observe(observed.value,result.reference,true);return matches;}
    const outcomeId=await this.digest(JSON.stringify([operation.id,identity(operation),verified.value.status,failureReason(verified.value.status,verified.value.reason)]));if(!outcomeId.ok)return outcomeId;
    const final=await this.progress.read(operation.id);if(!final.ok)return final;if(!final.value||final.value.blocked||final.value.claimId!==claimed.value.claimId)return failure('ProviderConflict');
    const command:FinancialCommand=operation.binding.kind==='payment'?{type:'payment_outcome',jobId:operation.binding.jobId,proof:result.proof}:operation.binding.kind==='payout'?{type:'payout_outcome',jobId:operation.binding.jobId,proof:result.proof}:{type:'settlement_outcome',obligationId:operation.binding.obligationId,proof:result.proof};
    const applied=await this.execute(`provider-outcome:${outcomeId.value}`,command);return applied.ok?success(verified.value.status==='pending'||verified.value.status==='unknown'?'pending':'applied'):applied;
  }
}
