import { apiFailureCodes } from '@helpy/contracts';
import type { Result } from '../domain/core.js';

export const diagnosticCategories=['http','database','translation','geocoding','payment','notification','media','cleanup','background','text_safety'] as const;
export const diagnosticOperations=['command','query','access','read','write','claim','verify','dispatch','reconcile','translate','detect','reverse','image','erase','tick'] as const;
export const diagnosticOutcomes=['ok','denied','conflict','failed','unknown','unavailable','duplicate'] as const;
export interface DiagnosticEntry {
  readonly correlationId:string;readonly at:number;readonly category:typeof diagnosticCategories[number];readonly operation:typeof diagnosticOperations[number];
  readonly outcome:typeof diagnosticOutcomes[number];readonly code:string|null;readonly durationMs:number;
  readonly operationRef:string|null;readonly eventRef:string|null;readonly attemptRef:string|null;
}
export interface DiagnosticFilter {readonly from:number;readonly to:number;readonly category:string|null;readonly outcome:string|null;readonly identifier:string|null;readonly cursor:number|null;readonly limit:number}
export interface DiagnosticSink {
  readonly capacity?:number;
  write(entry:DiagnosticEntry):Promise<Result<void>>;
  read(filter:DiagnosticFilter):Promise<Result<{readonly entries:readonly {readonly sequence:number;readonly entry:DiagnosticEntry}[];readonly nextCursor:number|null}>>;
}
export function validDiagnosticEntry(value:unknown):value is DiagnosticEntry{
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype||Object.values(Object.getOwnPropertyDescriptors(value)).some(field=>field.get||field.set))return false;const entry=value as DiagnosticEntry;
  return Object.keys(entry).length===10&&Object.keys(entry).every(key=>['correlationId','at','category','operation','outcome','code','durationMs','operationRef','eventRef','attemptRef'].includes(key))&&
    typeof entry.correlationId==='string'&&/^[a-f0-9]{32}$/.test(entry.correlationId)&&Number.isSafeInteger(entry.at)&&entry.at>=0&&diagnosticCategories.includes(entry.category)&&diagnosticOperations.includes(entry.operation)&&diagnosticOutcomes.includes(entry.outcome)&&
    (entry.code===null||apiFailureCodes.some(code=>code===entry.code))&&
    Number.isSafeInteger(entry.durationMs)&&entry.durationMs>=0&&entry.durationMs<=86400000&&[entry.operationRef,entry.eventRef,entry.attemptRef].every(value=>value===null||typeof value==='string'&&/^[a-f0-9]{64}$/.test(value));
}
export interface DiagnosticTrace {
  readonly id:string|null;
  link(kind:'operation'|'event'|'attempt',identifier:string):void;
  finish(outcome:DiagnosticEntry['outcome'],code?:string|null):void;
}
export interface DiagnosticContext {current():string|undefined;run<T>(id:string,operation:()=>T):T}
export class Diagnostics {
  private readonly pending=new Set<Promise<void>>();
  private dropped=0;
  constructor(readonly sink:DiagnosticSink,private readonly now:()=>number,private readonly newId:()=>string,private readonly digest:(value:string)=>Promise<string>,private readonly concurrency=16,private readonly context?:DiagnosticContext){}
  within<T>(trace:DiagnosticTrace|undefined,operation:()=>T):T{return trace?.id&&this.context?this.context.run(trace.id,operation):operation();}
  status(){return {pending:this.pending.size,dropped:this.dropped};}
  private drop(){this.dropped=Math.min(Number.MAX_SAFE_INTEGER,this.dropped+1);}
  start(category:DiagnosticEntry['category'],operation:DiagnosticEntry['operation'],correlation?:string):DiagnosticTrace{
    let id:string|null=null,started=0,finished=false;
    const links:{operation:string|null;event:string|null;attempt:string|null}={operation:null,event:null,attempt:null};
    try{const inherited=correlation??this.context?.current();id=inherited&&/^[a-f0-9]{32}$/.test(inherited)?inherited:this.newId();started=this.now();if(!/^[a-f0-9]{32}$/.test(id)||!Number.isSafeInteger(started)||started<0)id=null;}catch{id=null;}
    if(id===null)this.drop();
    return {id,link(kind,value){if(typeof value==='string'&&value.length<=4096)links[kind]=value;},finish:(outcome,code=null)=>{
      if(finished||id===null)return;finished=true;
      if(outcome==='ok'&&code===null&&((category==='http'&&(operation==='query'||operation==='read'))||(category==='database'&&operation==='read')))return;
      if(!Number.isSafeInteger(this.concurrency)||this.concurrency<1||this.concurrency>128||this.pending.size>=this.concurrency){this.drop();return;}
      const correlationId=id;
      const write=(async()=>{
        try{
          const end=this.now(),refs=await Promise.all([links.operation,links.event,links.attempt].map(value=>value===null?null:this.digest(value)));
          const entry:DiagnosticEntry={correlationId,at:Math.floor(started/1000),category,operation,outcome,code,durationMs:Math.min(86400000,Math.max(0,end-started)),operationRef:refs[0]!,eventRef:refs[1]!,attemptRef:refs[2]!};
          if(!validDiagnosticEntry(entry)){this.drop();return;}const saved=await this.sink.write(entry);if(!saved.ok)this.drop();
        }catch{this.drop();}
      })();
      this.pending.add(write);void write.finally(()=>this.pending.delete(write));
    }};
  }
  async result<R extends {readonly ok:true;readonly value:unknown}|{readonly ok:false;readonly error:{readonly code:string}}>(category:DiagnosticEntry['category'],operation:DiagnosticEntry['operation'],run:()=>Promise<R>,links:{operation?:string;event?:string;attempt?:string}={},classify?:(value:Extract<R,{ok:true}>['value'])=>DiagnosticEntry['outcome']):Promise<R>{
    const trace=this.start(category,operation);for(const [kind,id]of Object.entries(links))trace.link(kind as 'operation'|'event'|'attempt',id);
    try{const result=await run();const code=result.ok?null:result.error.code;trace.finish(result.ok?classify?.(result.value as Extract<R,{ok:true}>['value'])??'ok':code==='Unauthorized'?'denied':code==='Conflict'||code==='StaleRevision'?'conflict':code==='RepositoryOutcomeUnknown'||code==='PaymentOutcomeUnknown'?'unknown':'unavailable',code);return result;}
    catch(error){trace.finish('unavailable','InfrastructureUnavailable');throw error;}
  }
  async settled():Promise<void>{await Promise.all(this.pending);}
}
