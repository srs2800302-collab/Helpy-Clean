import type {ApiQueryValue,UiKey} from '@helpy/contracts';
import {ApiClientFailure,type AdminApi} from './catalog-workspace.ts';

const localDate=(at:number)=>{const date=new Date(at);return new Date(at-date.getTimezoneOffset()*60000).toISOString().slice(0,19);};
export class AuditWorkspace {
  mode:'audit'|'diagnostics'='audit';
  audit:Extract<ApiQueryValue,{type:'admin_audit'}>|null=null;
  diagnostics:Extract<ApiQueryValue,{type:'admin_diagnostics'}>|null=null;
  readonly filter={from:localDate(Date.now()-86400000),to:localDate(Date.now()),operation:'',status:'',identifier:''};
  busy=false;
  dirty=false;
  status:UiKey|null=null;
  related=false;
  disclosureRevision=0;
  private previousFilter:{filter:AuditWorkspace['filter'];count:number}|null=null;
  private readonly api:AdminApi;
  private generation=0;
  private customPeriod=false;
  private applied:{mode:AuditWorkspace['mode'];filter:string}|null=null;
  private readScope:string|null=null;
  private reloadRequested=false;
  private readonly listeners=new Set<()=>void>();
  constructor(api:AdminApi){this.api=api;}
  subscribe(listener:()=>void){this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  get appliedPeriod(){if(!this.applied)return null;const filter=JSON.parse(this.applied.filter) as AuditWorkspace['filter'];return {from:Date.parse(filter.from)/1000,to:Date.parse(filter.to)/1000};}
  private changed(){for(const listener of this.listeners)listener();}
  clear(){this.generation++;this.applied=null;this.readScope=null;this.reloadRequested=false;this.audit=null;this.diagnostics=null;this.busy=false;this.dirty=false;this.status=null;this.customPeriod=false;this.filter.operation='';this.filter.status='';this.filter.identifier='';this.related=false;this.previousFilter=null;}
  edit(field:keyof AuditWorkspace['filter'],value:string){this.filter[field]=value;this.dirty=true;if(field==='from'||field==='to')this.customPeriod=true;}
  async showRelated(identifier:string){
    if(this.busy)return;
    const filter=this.applied?.mode===this.mode?JSON.parse(this.applied.filter) as AuditWorkspace['filter']:{...this.filter};
    const previous={filter:{...filter},count:this.mode==='audit'?this.audit?.rows.length??0:this.diagnostics?.entries.length??0};
    Object.assign(this.filter,filter,{identifier});this.customPeriod=true;this.dirty=true;
    await this.load();
    if(!this.status&&!this.dirty&&this.filter.identifier===identifier){this.previousFilter??=previous;this.related=true;this.disclosureRevision++;this.changed();}
  }
  async clearRelated(){
    const previous=this.previousFilter;if(this.busy||!previous)return;
    Object.assign(this.filter,previous.filter);this.customPeriod=true;this.dirty=true;await this.load();
    if(this.status||this.dirty)return;
    while(!this.status&&!this.dirty&&(this.mode==='audit'?this.audit?.rows.length??0:this.diagnostics?.entries.length??0)<previous.count&&(this.mode==='audit'?this.audit?.nextCursor:this.diagnostics?.nextCursor)!=null)await this.load(true);
    if(!this.status&&!this.dirty){this.related=false;this.previousFilter=null;this.disclosureRevision++;this.changed();}
  }
  async load(more=false):Promise<void>{
    if(more&&(this.dirty||this.applied?.mode!==this.mode||this.applied.filter!==JSON.stringify(this.filter)))return;
    if(this.busy){if(!more&&this.readScope!==JSON.stringify([this.mode,this.filter]))this.reloadRequested=true;return;}if(!more&&!this.customPeriod){this.filter.from=localDate(Date.now()-86400000);this.filter.to=localDate(Date.now());}const generation=this.generation,mode=this.mode,form=JSON.stringify(this.filter),from=Date.parse(this.filter.from)/1000,to=Date.parse(this.filter.to)/1000;
    if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from){this.status='invalidInput';this.changed();return;}
    const filter={...this.filter};this.readScope=JSON.stringify([mode,filter]);this.busy=true;this.status=null;this.changed();
    try{
      const session=await this.api.query({type:'session'});if(generation!==this.generation)return;
      if(session.type!=='session'||session.role!=='admin'||!session.capabilities.audit)throw new ApiClientFailure('api','Unauthorized');
      const common={from,to,identifier:filter.identifier.trim()||null,limit:20},view=await this.api.query(mode==='audit'?{type:'admin_audit',...common,operation:filter.operation||null,status:filter.status||null,cursor:more?this.audit?.nextCursor??null:null}:{type:'admin_diagnostics',...common,category:filter.operation||null,outcome:filter.status||null,cursor:more?this.diagnostics?.nextCursor??null:null});
      if(generation!==this.generation||mode!==this.mode||form!==JSON.stringify(this.filter))return;
      if(view.type==='admin_audit')this.audit=more&&this.audit?{...view,rows:[...this.audit.rows,...view.rows]}:view;
      else if(view.type==='admin_diagnostics')this.diagnostics=more&&this.diagnostics?{...view,entries:[...this.diagnostics.entries,...view.entries]}:view;
      else throw new ApiClientFailure('invalid');this.dirty=false;this.applied={mode,filter:form};
    }catch(error){if(generation!==this.generation)return;if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.status='accessDenied';this.changed();}else this.status='loadFailed';}
    finally{if(generation===this.generation){this.busy=false;this.readScope=null;this.changed();if(this.reloadRequested){this.reloadRequested=false;void this.load();}}}
  }
  select(mode:AuditWorkspace['mode']){if(this.busy)return;this.mode=mode;this.applied=null;this.audit=null;this.diagnostics=null;this.filter.operation='';this.filter.status='';this.filter.identifier='';this.dirty=false;void this.load();}
}
