import type {CommandEnvelope,Models,UiKey} from '@helpy/contracts';
import {ApiClientFailure,type AdminApi} from './catalog-workspace.ts';

type Method=Models['RepaymentMethod']['method'];
export class RepaymentSettings {
  methods:readonly Models['RepaymentMethod'][]=[];
  readonly drafts=new Map<string,Partial<Models['RepaymentMethod']>>();
  readonly dirty=new Set<string>();readonly statuses=new Map<string,UiKey>();
  readonly pendingByMethod=new Map<string,CommandEnvelope>();
  readonly busyMethods=new Set<string>();readonly errorCodes=new Map<string,string>();
  private readonly qrReads=new Map<string,{token:symbol;status:'reading'|'failed'}>();
  private qrReset=0;
  get qrPickerRevision(){return this.qrReset;}
  qrStatus(method:string){return this.qrReads.get(method)?.status??null;}
  private readonly bases=new Map<string,string|null>();
  admitted=false;readStatus:UiKey|null=null;readErrorCode:string|null=null;
  private generation=0;private readGeneration=0;private writeRevision=0;
  private reading:{completion:Promise<void>;writeRevision:number}|null=null;private readonly listeners=new Set<()=>void>();
  readonly api:AdminApi;
  constructor(api:AdminApi){this.api=api;}
  get epoch(){return this.generation;}
  get pending(){return this.pendingByMethod.values().next().value??null;}
  get busy(){return this.busyMethods.size>0;}
  subscribe(listener:()=>void){this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  private changed(){for(const listener of this.listeners)listener();}
  clear(){this.generation++;this.readGeneration++;this.writeRevision++;this.methods=[];this.drafts.clear();this.bases.clear();this.dirty.clear();this.statuses.clear();this.pendingByMethod.clear();this.busyMethods.clear();this.errorCodes.clear();this.qrReads.clear();this.qrReset=0;this.admitted=false;this.reading=null;this.readStatus=null;this.readErrorCode=null;}
  edit(method:string,field:keyof Models['RepaymentMethod'],value:string){
    if(!this.admitted||this.pendingByMethod.has(method)||this.busyMethods.has(method))return;
    this.drafts.set(method,{...this.drafts.get(method),[field]:value});this.dirty.add(method);this.statuses.set(method,'unsaved');this.errorCodes.delete(method);this.changed();
  }
  // Reload only the selected draft; the read is independent of ordinary refresh.
  async discard(method:Method):Promise<void>{
    if(!this.admitted||this.pendingByMethod.has(method)||this.busyMethods.has(method))return;
    const generation=this.generation;
    const qr=this.qrReads.get(method);
    if(qr)this.qrReads.set(method,{token:Symbol(),status:'failed'});
    this.busyMethods.add(method);this.changed();
    try{
      const value=await this.api.query({type:'repayment_methods'});
      if(generation!==this.generation)return;
      if(value.type!=='repayment_methods')throw new ApiClientFailure('invalid');
      const current=value.methods.find(value=>value.method===method);
      // Fence any older ordinary read, without replacing unrelated method data.
      this.writeRevision++;
      this.methods=[...this.methods.filter(value=>value.method!==method),...(current?[structuredClone(current)]:[])];
      this.drafts.set(method,{...current,method});this.bases.set(method,current?.revision??null);
      this.dirty.delete(method);this.statuses.delete(method);this.errorCodes.delete(method);
      this.qrReads.delete(method);if(method==='promptpay')this.qrReset++;
    }catch(error){
      if(generation!==this.generation)return;
      const code=error instanceof ApiClientFailure?error.code??error.kind:'InfrastructureUnavailable';
      if(['Unauthorized','Forbidden'].includes(code)){this.clear();this.readStatus='accessDenied';this.readErrorCode=code;this.changed();return;}
      // The failed reload does not resolve a conflict or discard a draft.
      this.errorCodes.set(method,code);
      if(this.statuses.get(method)!=='conflict')this.statuses.set(method,'loadFailed');
    }finally{if(generation===this.generation){this.busyMethods.delete(method);this.changed();}}
  }
  beginQrRead(method:Method):symbol|null{
    if(method!=='promptpay'||!this.admitted||this.pendingByMethod.has(method)||this.busyMethods.has(method))return null;
    const token=Symbol();this.qrReads.set(method,{token,status:'reading'});this.changed();return token;
  }
  finishQrRead(method:Method,token:symbol,value:string|null):void{
    const current=this.qrReads.get(method);
    if(!this.admitted||current?.token!==token||current.status!=='reading'||this.pendingByMethod.has(method)||this.busyMethods.has(method))return;
    if(value===null){this.qrReads.set(method,{token,status:'failed'});this.changed();return;}
    this.qrReads.delete(method);this.edit(method,'qrPng',value);
  }
  async load(background=false):Promise<boolean>{
    if(this.reading){
      if(background)return false;
      const reading=this.reading,generation=this.generation;
      await reading.completion;
      if(generation===this.generation&&reading.writeRevision!==this.writeRevision)return this.load();
      return generation===this.generation&&this.admitted&&!this.readStatus;
    }
    let finish!:()=>void;const completion=new Promise<void>(resolve=>{finish=resolve;});
    const reading={completion,writeRevision:this.writeRevision};this.reading=reading;
    const generation=this.generation,read=++this.readGeneration,write=this.writeRevision;
    try{
      const value=await this.api.query({type:'repayment_methods'});
      if(generation!==this.generation||read!==this.readGeneration||write!==this.writeRevision)return false;
      if(value.type!=='repayment_methods')throw new ApiClientFailure('invalid');
      this.methods=structuredClone(value.methods);this.admitted=true;this.readStatus=null;this.readErrorCode=null;
      for(const method of ['cash','bank_transfer','promptpay','wallet','card'] as const)if(!this.dirty.has(method)&&!this.pendingByMethod.has(method)&&!this.qrReads.has(method)&&!this.busyMethods.has(method)){
        const current=value.methods.find(value=>value.method===method);
        this.drafts.set(method,{...current,method});this.bases.set(method,current?.revision??null);
      }
      return true;
    }catch(error){
      if(generation!==this.generation||read!==this.readGeneration)return false;
      const code=error instanceof ApiClientFailure?error.code??error.kind:'InfrastructureUnavailable';
      if(['Unauthorized','Forbidden'].includes(code)){this.clear();this.readStatus='accessDenied';this.readErrorCode=code;this.changed();}
      else{this.readStatus='loadFailed';this.readErrorCode=code;}
      return false;
    }finally{if(this.reading===reading)this.reading=null;finish();if(generation===this.generation&&read===this.readGeneration)this.changed();}
  }
  restorePending(envelope:CommandEnvelope){
    if(!this.admitted||envelope.command.type!=='configure_repayment_method')return false;
    const method=envelope.command.configuration.method,current=this.pendingByMethod.get(method);
    if(this.busyMethods.has(method)||this.qrReads.has(method)||current&&current.operationId!==envelope.operationId||this.dirty.has(method)&&!current)return false;
    this.pendingByMethod.set(method,structuredClone(envelope));this.drafts.set(method,{...envelope.command.configuration});this.bases.set(method,envelope.command.expectedRevision);this.dirty.add(method);this.statuses.set(method,'mutationUncertain');this.changed();return true;
  }
  async save(method:Method){
    if(!this.admitted||this.pendingByMethod.has(method)||this.busyMethods.has(method)||this.qrReads.has(method)||!this.dirty.has(method)||!this.bases.has(method))return;
    const draft=this.drafts.get(method)??{};
    const configuration=Object.fromEntries(Object.entries({...draft,method,revision:crypto.randomUUID()}).filter(([,value])=>value!=='')) as Models['RepaymentMethod'];
    this.pendingByMethod.set(method,{operationId:crypto.randomUUID(),command:{type:'configure_repayment_method',configuration,expectedRevision:this.bases.get(method)!}});
    await this.retry(method);
  }
  async retry(method:string=this.pending?.command.type==='configure_repayment_method'?this.pending.command.configuration.method:''){
    const pending=this.pendingByMethod.get(method);
    if(!this.admitted||this.busyMethods.has(method)||pending?.command.type!=='configure_repayment_method')return;
    const generation=this.generation,configuration=structuredClone(pending.command.configuration);
    this.busyMethods.add(method);this.statuses.set(method,'loading');this.errorCodes.delete(method);this.changed();
    try{
      await this.api.command(structuredClone(pending));if(generation!==this.generation)return;
      this.writeRevision++;this.methods=[...this.methods.filter(value=>value.method!==method),configuration];
      this.pendingByMethod.delete(method);this.drafts.set(method,configuration);this.bases.set(method,configuration.revision);this.dirty.delete(method);this.statuses.set(method,'saved');
    }catch(error){
      if(generation!==this.generation)return;
      const failure=error instanceof ApiClientFailure?error:null,code=failure?.code??failure?.kind??'InfrastructureUnavailable';
      if(['Unauthorized','Forbidden'].includes(code)){this.clear();this.readStatus='accessDenied';this.readErrorCode=code;this.changed();return;}
      const unknown=!failure||failure.outcomeUnknown||failure.kind!=='api'||['RepositoryUnavailable','RepositoryOutcomeUnknown','InfrastructureUnavailable'].includes(code);
      this.errorCodes.set(method,code);this.statuses.set(method,unknown?'mutationUncertain':['Conflict','StaleRevision'].includes(code)?'conflict':'loadFailed');
      if(!unknown)this.pendingByMethod.delete(method);
    }finally{if(generation===this.generation){this.busyMethods.delete(method);this.changed();}}
  }
}
