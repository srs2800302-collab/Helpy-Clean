import type { ApiCommand, ApiQueryValue, CommandEnvelope, UiKey,Models } from '@helpy/contracts';
import { ApiClientFailure, type AdminApi } from './catalog-workspace.ts';

export type FinancialAction=Extract<ApiCommand,{type:'agree_repayment'|'receive_repayment'|'close_repayment'|'threshold'}>;
export type RepaymentSupportLink={readonly chatId:string;readonly masterId:string;readonly signal?:AbortSignal};
export class ActivityWorkspace {
  finance:Extract<ApiQueryValue,{type:'financial_overview'}>|null=null;
  inbox:Extract<ApiQueryValue,{type:'platform_inbox'}>|null=null;
  pending:CommandEnvelope|null=null;
  busy=false;
  private writeStatus:UiKey|null=null;
  readonly readErrors=new Map<string,{status:UiKey;code:string}>();
  get status():UiKey|null{return this.writeStatus&&this.writeStatus!=='saved'?this.writeStatus:this.readErrors.values().next().value?.status??this.writeStatus;}
  set status(value:UiKey|null){this.writeStatus=value;}
  masterId='';
  threshold='';
  confirmedMasterId:string|null=null;
  selectedRequestId:string|null=null;searchText='';masters:readonly Models['MasterSearchEntry'][]=[];
  readonly requests=new Map<string,Models['RepaymentProjection']>();
  readonly inboxFilter={audience:'mine',employeeId:null as string|null,eventType:null as string|null,needsAction:false,from:undefined as number|undefined,to:undefined as number|undefined};
  readonly inboxEventTypes=new Set(['contact_requested','debt_repayment_requested','resolution_opened','inactivity_threshold_reached']);
  resource:Models['AdministrativeResource']|null=null;
  resourceEventId:string|null=null;
  openedSupport:string|null=null;
  private resourceRevision=0;
  private explicitResourceRead:Promise<void>|null=null;
  private resourceSelection:{kind:string;id:string}|null=null;
  thresholdDirty=false;
  private readonly retainedThresholdDrafts=new Map<string,string>();
  readonly drafts=new Map<string,{amount:string;evidence:string;reason:string;received:boolean;method:string;agreementId:string|null;channel:string;closing:boolean;renegotiating:boolean}>();
  private reading:Promise<void>|null=null;
  private readingContext:{page:'finance'|'inbox';generation:number;more:boolean;requireSupport:boolean}|null=null;
  private generation=0;
  private readonly pages={finance:1,inbox:1};
  private readonly listeners=new Set<()=>void>();
  private readonly api:AdminApi;
  constructor(api:AdminApi){this.api=api;}
  subscribe(listener:()=>void){this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  private changed(){for(const listener of this.listeners)listener();}
  refreshView(){this.changed();}
  clear(){this.generation++;this.pages.finance=1;this.pages.inbox=1;this.finance=null;this.inbox=null;this.pending=null;this.status=null;this.readErrors.clear();this.busy=false;this.masterId='';this.confirmedMasterId=null;this.selectedRequestId=null;this.clearResource();this.requests.clear();this.masters=[];this.searchText='';this.inboxFilter.audience='mine';this.inboxFilter.employeeId=null;this.inboxFilter.eventType=null;this.inboxFilter.from=undefined;this.inboxFilter.to=undefined;this.inboxFilter.needsAction=false;this.thresholdDirty=false;this.threshold='';this.retainedThresholdDrafts.clear();this.drafts.clear();}
  selectMaster(value:string){if(value===this.masterId&&!this.selectedRequestId)return;this.generation++;this.pages.finance=1;this.masterId=value;this.confirmedMasterId=null;this.finance=null;this.threshold='';this.thresholdDirty=false;this.selectedRequestId=null;this.restoreThresholdDraft(value);this.busy=false;this.changed();}
  private restoreThresholdDraft(masterId:string){const draft=this.retainedThresholdDrafts.get(masterId);if(draft!==undefined){this.threshold=draft;this.thresholdDirty=true;this.retainedThresholdDrafts.delete(masterId);}}
  setInboxFilter(filter:Partial<ActivityWorkspace['inboxFilter']>){if(this.pending)return;Object.assign(this.inboxFilter,filter);if(filter.eventType)this.inboxEventTypes.add(filter.eventType);this.generation++;this.pages.inbox=1;this.inbox=null;this.clearResource();this.readErrors.delete('platform_inbox');if(this.writeStatus==='saved')this.writeStatus=null;this.busy=false;if(this.reading){this.changed();void this.reading.then(()=>this.load('inbox'));}else void this.load('inbox');}
  async findMaster(){const generation=this.generation,text=this.searchText.trim();if(!text)return;try{const result=await this.api.query({type:'master_search',text,limit:20});if(generation!==this.generation||text!==this.searchText.trim())return;if(result.type!=='master_search')throw new ApiClientFailure('invalid');this.masters=result.masters;this.readErrors.delete('master_search');this.changed();}catch(error){if(generation!==this.generation||text!==this.searchText.trim())return;if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.status='accessDenied';}else{if(error instanceof ApiClientFailure&&error.code==='Forbidden')this.masters=[];this.readErrors.set('master_search',{status:error instanceof ApiClientFailure&&error.code==='Forbidden'?'accessDenied':'loadFailed',code:error instanceof ApiClientFailure?error.code??error.kind:'invalid'});}this.changed();}}
  async chooseRequest(id:string,link?:RepaymentSupportLink):Promise<boolean>{
    if(this.pending||this.busy||link?.signal?.aborted)return false;
    if(!id){if(link)return false;this.selectMaster('');this.selectedRequestId=null;this.confirmedMasterId=null;this.threshold='';this.thresholdDirty=false;await this.reading;await this.load('finance');return false;}
    const matchesLink=(request:Models['RepaymentProjection'])=>!link||request.masterId===link.masterId&&request.supportChatId===link.chatId;
    const thresholdDraft={masterId:this.confirmedMasterId??(link&&this.thresholdDirty?this.masterId:null),value:this.threshold,dirty:this.thresholdDirty};
    const generation=++this.generation;this.busy=true;this.changed();
    try{
      if(link){
        const identity=await this.api.query({type:'session'});if(generation!==this.generation||link.signal?.aborted)return false;
        if(identity.type!=='session'||identity.role!=='admin'||!identity.capabilities.support||!identity.capabilities.finance)throw new ApiClientFailure('api','Forbidden');
      }
      const result=await this.api.query({type:'repayment',requestId:id});if(generation!==this.generation||link?.signal?.aborted)return false;
      if(result.type!=='repayment'||result.request.id!==id)throw new ApiClientFailure('invalid');
      if(!matchesLink(result.request))throw new ApiClientFailure('api','Forbidden');
      this.readErrors.delete('repayment');
      if(link&&thresholdDraft.dirty&&thresholdDraft.masterId&&thresholdDraft.masterId!==result.request.masterId)this.retainedThresholdDrafts.set(thresholdDraft.masterId,thresholdDraft.value);
      this.masterId=result.request.masterId;this.selectedRequestId=id;this.pages.finance=1;
      this.finance=null;this.confirmedMasterId=null;this.threshold='';this.thresholdDirty=false;
      if(thresholdDraft.dirty&&thresholdDraft.masterId===this.masterId){this.threshold=thresholdDraft.value;this.thresholdDirty=true;}else this.restoreThresholdDraft(this.masterId);
    }catch(error){if(generation===this.generation&&!link?.signal?.aborted){if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.status='accessDenied';this.changed();}else this.readErrors.set('repayment',{status:error instanceof ApiClientFailure&&error.code==='Forbidden'?'accessDenied':'loadFailed',code:error instanceof ApiClientFailure?error.code??error.kind:'invalid'});}return false;}
    finally{if(generation===this.generation){this.busy=false;this.changed();}}
    if(generation===this.generation&&this.selectedRequestId===id){await this.reading;if(generation===this.generation&&!link?.signal?.aborted)await this.load('finance',false,false,Boolean(link));}
    if(generation!==this.generation||link?.signal?.aborted||this.selectedRequestId!==id||this.readErrors.has('financial_overview')||this.readErrors.has('repayment'))return false;
    const selected=this.repaymentRecord(id);
    if(!selected||!matchesLink(selected)||this.confirmedMasterId!==selected.masterId){this.status='accessDenied';this.changed();return false;}
    return true;
  }
  private repaymentRecord(id:string){return this.finance?.records.find(record=>record.repayment?.id===id)?.repayment;}
  clearResource(){this.resourceRevision++;this.explicitResourceRead=null;this.resourceSelection=null;this.resource=null;this.resourceEventId=null;this.readErrors.delete('administrative_resource');}
  invalidateInbox(active:boolean){
    this.clearResource();this.inbox=null;this.pages.inbox=1;
    if(active){
      this.generation++;this.busy=false;this.changed();
      if(this.reading)void this.reading.then(()=>this.load('inbox'));else void this.load('inbox');
    }
  }
  async openResource(kind:string,id:string,eventId?:string):Promise<Models['AdministrativeResource']|null>{
    this.resourceEventId=eventId??null;
    const selection={kind,id};this.resourceSelection=selection;this.resource=null;this.readErrors.delete('administrative_resource');
    this.changed();const reading=this.refreshResource();this.explicitResourceRead=reading;
    try{await reading;return this.resourceSelection===selection?this.resource:null;}finally{if(this.explicitResourceRead===reading)this.explicitResourceRead=null;}
  }
  private async refreshResource(){
    const selection=this.resourceSelection;if(!selection)return;
    const generation=this.generation,revision=++this.resourceRevision;
    const current=()=>generation===this.generation&&revision===this.resourceRevision&&this.resourceSelection===selection;
    try{
      const value=await this.api.query({type:'administrative_resource',...selection});
      if(!current())return;
      if(value.type!=='administrative_resource'||value.resource.kind!==selection.kind||value.resource.id!==selection.id)throw new ApiClientFailure('invalid');
      this.resource=value.resource;
      this.readErrors.delete('administrative_resource');
    }catch(error){
      if(!current())return;
      if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.status='accessDenied';this.changed();return;}
      const denied=error instanceof ApiClientFailure&&['Unauthorized','Forbidden'].includes(error.code??'');
      if(denied)this.clearResource();
      this.readErrors.set('administrative_resource',{status:denied?'accessDenied':'loadFailed',code:error instanceof ApiClientFailure?error.code??error.kind:'invalid'});
    }finally{if(generation===this.generation)this.changed();}
  }
  canReceive(request:Models['RepaymentProjection']):boolean{
    const debt=this.finance?.debt;
    return Boolean(debt&&this.confirmedMasterId===request.masterId&&this.selectedRequestId===request.id&&
      request.status==='agreed'&&request.agreedAmount&&BigInt(request.agreedAmount)>0n&&BigInt(request.agreedAmount)<=BigInt(debt.outstandingDebt));
  }
  async refreshAddressed(page: 'finance' | 'inbox'): Promise<boolean> {
    if (this.busy || this.reading || page === 'inbox' && this.explicitResourceRead) return false;
    const generation = this.generation;
    await this.load(page, false, true);
    return generation === this.generation && !this.readErrors.has(page === 'finance' ? 'financial_overview' : 'platform_inbox') &&
      (page !== 'inbox' || !this.explicitResourceRead && !this.readErrors.has('administrative_resource'));
  }
  async load(page:'finance'|'inbox',more=false,background=false,requireSupport=false):Promise<void>{
    if(this.busy)return;
    if(this.reading){
      if(background)return;
      const reading=this.reading,context=this.readingContext,generation=this.generation;
      // A manual refresh can join a compatible poll, but a different page,
      // pagination or stronger authorization requires its own read.
      const compatible=context?.page===page&&context.generation===generation&&context.more===more&&(!requireSupport||context.requireSupport);
      this.busy=true;this.changed();await reading;
      if(generation!==this.generation)return;
      if(compatible)return;
      this.busy=false;await this.load(page,more,false,requireSupport);return;
    }
    const scope=this.masterId.trim()||null;
    if(more&&(page==='finance'?this.finance?.nextCursor:this.inbox?.nextCursor)==null)return;
    if(page==='finance'&&more&&(!this.finance||scope!==this.confirmedMasterId))return;
    let finish!:()=>void;const reading=new Promise<void>(resolve=>{finish=resolve;});this.reading=reading;
    const generation=this.generation,inboxScope=JSON.stringify(this.inboxFilter),operation=page==='finance'?'financial_overview':'platform_inbox';this.readingContext={page,generation,more,requireSupport};if(!background){this.busy=true;this.changed();}
    try{
      const identity=await this.api.query({type:'session'});if(generation!==this.generation)return;
      if(identity.type!=='session'||identity.role!=='admin'||page==='finance'&&!identity.capabilities.finance)throw new ApiClientFailure('api','Unauthorized');
      if(requireSupport&&!identity.capabilities.support)throw new ApiClientFailure('api','Forbidden');
      let value:ApiQueryValue|undefined,cursor=more?(page==='finance'?this.finance?.nextCursor:this.inbox?.nextCursor)??null:null;
      const records:Extract<ApiQueryValue,{type:'financial_overview'}>['records'][number][]=[],events:Extract<ApiQueryValue,{type:'platform_inbox'}>['events'][number][]=[],messages:Extract<ApiQueryValue,{type:'platform_inbox'}>['messages'][number][]=[];
      const financeEnd=this.finance?.nextCursor??this.finance?.records.filter(record=>record.repayment?.id!==this.selectedRequestId).at(-1)?.id;
      const inboxOrder=(row:{at:number;key:string},other:{at:number;key:string})=>other.at-row.at||(row.key<other.key?1:row.key>other.key?-1:0);
      const inboxRows=(eventRows:ReadonlyArray<(typeof events)[number]>,messageRows:ReadonlyArray<(typeof messages)[number]>)=>[
        ...eventRows.map(row=>({at:row.at,key:`event:${row.id}`})),...messageRows.map(row=>({at:row.at,key:`message:${row.id}`}))].sort(inboxOrder);
      const inboxEnd=inboxRows(this.inbox?.events??[],this.inbox?.messages??[]).at(-1);
      const seen=new Set<string>();
      for(let index=0;;index++){
        value=await this.api.query(page==='finance'?{type:'financial_overview',masterId:scope,cursor,limit:20}:{type:'platform_inbox',cursor,limit:20,...this.inboxFilter});
        if(generation!==this.generation||page==='finance'&&scope!==(this.masterId.trim()||null)||page==='inbox'&&inboxScope!==JSON.stringify(this.inboxFilter))return;
        if(value.type==='financial_overview'&&page==='finance')records.push(...value.records);
        else if(value.type==='platform_inbox'&&page==='inbox'){events.push(...value.events);messages.push(...value.messages);}
        else throw new ApiClientFailure('invalid');
        cursor=value.nextCursor;if(cursor===null||more)break;
        const rangeComplete=page==='finance'?(!financeEnd||records.some(record=>record.id>=financeEnd)):
          (!inboxEnd||inboxRows(events,messages).some(row=>inboxOrder(row,inboxEnd)>=0));
        if(index+1>=this.pages[page]&&rangeComplete)break;
        if(seen.has(cursor))throw new ApiClientFailure('invalid');seen.add(cursor);
      }
      if(value?.type==='financial_overview'){
        if(this.selectedRequestId&&!records.some(record=>record.repayment?.id===this.selectedRequestId)){
          const detail=await this.api.query({type:'administrative_resource',kind:'repayment',id:this.selectedRequestId});
          if(generation!==this.generation)return;
          if(detail.type!=='administrative_resource'||detail.resource.financialRecord?.repayment?.id!==this.selectedRequestId||detail.resource.subjectId!==scope)throw new ApiClientFailure('invalid');
          records.push(detail.resource.financialRecord);
        }
        value={...value,records};
      }
      else if(value?.type==='platform_inbox')value={...value,events,messages};
      if(more)this.pages[page]++;
      if(page==='finance'&&value?.type==='financial_overview'){
        if(value.masterId!==undefined&&value.masterId!==scope)throw new ApiClientFailure('invalid');
        this.finance=more&&this.finance?{...value,records:[...new Map([...this.finance.records,...value.records].map(record=>[record.id,record])).values()]}:value;
        this.confirmedMasterId=scope;
         if(!more&&!this.thresholdDirty)this.threshold=value.debt?.individualThreshold??'';
        for(const record of value.records)if(record.repayment)this.requests.set(record.repayment.id,record.repayment);
      }
      else if(page==='inbox'&&value?.type==='platform_inbox'){this.inbox=more&&this.inbox?{...value,events:[...new Map([...this.inbox.events,...value.events].map(event=>[event.id,event])).values()],messages:[...new Map([...this.inbox.messages,...value.messages].map(message=>[message.id,message])).values()]}:value;for(const event of value.events)this.inboxEventTypes.add(event.type);if(!this.explicitResourceRead)await this.refreshResource();}
      else throw new ApiClientFailure('invalid');
      this.readErrors.delete(operation);
    }catch(error){if(generation!==this.generation)return;
      if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.status='accessDenied';this.changed();}
      else if(error instanceof ApiClientFailure&&error.code==='Forbidden'){
        if(page==='finance'){this.finance=null;this.confirmedMasterId=null;this.threshold='';this.thresholdDirty=false;this.requests.clear();this.selectedRequestId=null;this.retainedThresholdDrafts.clear();}
         else {this.inbox=null;this.clearResource();}this.readErrors.set(operation,{status:'accessDenied',code:'Forbidden'});
       }else this.readErrors.set(operation,{status:'loadFailed',code:error instanceof ApiClientFailure?error.code??error.kind:'invalid'});
    }
    finally{if(this.reading===reading){this.reading=null;this.readingContext=null;}finish();if(generation===this.generation){this.busy=false;this.changed();}}
  }
  async execute(command:FinancialAction|Extract<ApiCommand,{type:'support'|'inspect_resolution'}>):Promise<void>{if(this.busy||this.pending)return;if(command.type==='threshold'&&(!this.finance?.debt||!this.confirmedMasterId||command.masterId!==this.confirmedMasterId||this.masterId.trim()!==this.confirmedMasterId))return;if(command.type==='receive_repayment'){
      const request=this.finance?.records.find(record=>record.repayment?.id===command.requestId)?.repayment;
      const valid=(value:Models['RepaymentProjection']|null|undefined)=>Boolean(value&&this.canReceive(value)&&value.masterId===command.masterId&&value.agreementId===command.agreementId&&value.agreedAmount===command.amount);
      if(!valid(request))return;
      const generation=this.generation;
      await this.reading;
      if(generation!==this.generation||this.busy||this.pending)return;
      await this.load('finance');
      if(generation!==this.generation||this.busy||this.pending||!valid(this.finance?.records.find(record=>record.repayment?.id===command.requestId)?.repayment)){
        if(generation===this.generation&&!this.status){this.status='invalidInput';this.changed();}
        return;
      }
    }this.pending={operationId:crypto.randomUUID(),command};await this.retry();}
  async retry(envelope=this.pending):Promise<void>{
    if(this.busy||!envelope||!['agree_repayment','receive_repayment','close_repayment','threshold','support','inspect_resolution'].includes(envelope.command.type))return;
    this.pending=structuredClone(envelope);this.busy=true;this.status=null;const generation=++this.generation;this.changed();
    let inspectionSelection:{kind:string;id:string}|null=null;
    try{
      await this.reading;if(generation!==this.generation)return;
      const result=await this.api.command(envelope);if(generation!==this.generation)return;
      if(envelope.command.type==='support'){
        if(result.id!==envelope.command.id)throw new ApiClientFailure('invalid');
        const view=await this.api.query({type:'administrative_resource',kind:'support',id:result.id});if(generation!==this.generation)return;
        if(view.type!=='administrative_resource'||view.resource.kind!=='support'||view.resource.chatId!==result.id||view.resource.subjectId!==envelope.command.userId)throw new ApiClientFailure('invalid');
        this.openedSupport=result.id;
      }
      if(envelope.command.type==='inspect_resolution'){
        if(result.kind!=='resolution_evidence'||result.id!==envelope.command.caseId)throw new ApiClientFailure('invalid');
        inspectionSelection={kind:'resolution',id:envelope.command.caseId};
        this.resourceSelection=inspectionSelection;this.resource=null;
      }
      this.pending=null;if(envelope.command.type==='threshold')this.thresholdDirty=false;if(!inspectionSelection)this.status='saved';
      if('requestId'in envelope.command){const requestId=envelope.command.requestId;for(const [id,draft] of this.drafts)if(this.finance?.records.some(record=>record.id===id&&record.repayment?.id===requestId))draft.received=false;}
    }
    catch(error){if(generation!==this.generation)return;this.status=error instanceof ApiClientFailure&&error.outcomeUnknown?'mutationUncertain':error instanceof ApiClientFailure&&error.code==='Unauthorized'?'accessDenied':'loadFailed';if(error instanceof ApiClientFailure&&!error.outcomeUnknown&&error.kind==='api')this.pending=null;}
    finally{if(generation===this.generation){this.busy=false;this.changed();}}
    if(generation===this.generation&&!this.pending){const status=this.status,command=envelope.command;
      if('requestId'in command&&['agree_repayment','receive_repayment','close_repayment'].includes(command.type)&&!this.selectedRequestId){await this.chooseRequest(command.requestId);if(this.status===null)this.status=status;this.changed();return;}
      const inbox=command.type==='support'||command.type==='inspect_resolution';await this.load(inbox?'inbox':'finance');
      if(generation===this.generation&&this.status===null){
        if(!inspectionSelection)this.status=status;
        else if(this.resourceSelection===inspectionSelection&&this.resource?.kind===inspectionSelection.kind&&this.resource.id===inspectionSelection.id)this.status='saved';
        this.changed();
      }
    }
  }
}
