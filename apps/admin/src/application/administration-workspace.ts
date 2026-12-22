import type {Models,UiKey} from '@helpy/contracts';
import {ApiClientFailure,type AdminApi} from './catalog-workspace.ts';

export type EmployeeGroup='permissions'|'delegation'|'key'|'seats';
const employeeGroups=['permissions','delegation','key'] as const;
function actionGroup(action:Models['AdministrativeAction']):EmployeeGroup|null{
  switch(action.action){
    case 'assign':case 'revoke':return 'permissions';
    case 'delegate':return 'delegation';
    case 'settings_secret':case 'settings_revoke':return 'key';
    case 'seats':return 'seats';
    default:return null;
  }
}

export class AdministrationWorkspace {
  view:Models['AdministrationView']|null=null;
  pending:Models['AdministrativeEnvelope']|null=null;
  busy=false;status:UiKey|null=null;readStatus:UiKey|null=null;emailDirty=false;
  target='';permissions=new Set<string>();delegatedPermissions=new Set<string>();expiry='';seats='';proof='';secret='';emailAddress='';emailEnabled=false;
  creating=false;
  readonly dirtyGroups=new Set<EmployeeGroup>();
  readonly groupStatus:Partial<Record<EmployeeGroup,UiKey>>={};
  get pendingGroup():EmployeeGroup|null{return this.pending?actionGroup(this.pending.action):null;}
  private clearEmployeeGroups(){for(const group of employeeGroups){this.dirtyGroups.delete(group);delete this.groupStatus[group];}}
  get admitted(){return this.view?.level==='superadmin'||this.view?.admitted===true&&this.view.stepUpUntil>Date.now()/1000;}
  editGroup(group:EmployeeGroup){
    if(this.busy||this.pending)return;
    const employee=this.view?.staff.find(employee=>employee.userId===this.target);
    const sameSet=(draft:ReadonlySet<string>,saved:readonly string[])=>draft.size===saved.length&&saved.every(permission=>draft.has(permission));
    let dirty:boolean;
    switch(group){
      case 'permissions':dirty=!sameSet(this.permissions,employee?.permissions??[]);break;
      case 'delegation':{
        const delegation=employee?.delegation,active=delegation&&delegation.expiredAt===null&&(delegation.expiresAt===null||delegation.expiresAt>Date.now()/1000);
        const savedExpiry=active?delegation.expiresAt:null;
        const draftExpiry=this.expiry?Date.parse(this.expiry)/1000:null;
        dirty=!sameSet(this.delegatedPermissions,active?delegation.permissions:[])||draftExpiry!==savedExpiry;break;
      }
      case 'key':dirty=Boolean(this.secret.trim());break;
      case 'seats':dirty=this.seats!==String(this.view?.seats??'');break;
    }
    if(dirty)this.dirtyGroups.add(group);else this.dirtyGroups.delete(group);
    delete this.groupStatus[group];this.changed();
  }
  newEmployee(){if(this.busy||this.pending||!this.admitted)return;this.select('');this.creating=true;this.changed();}
  newTarget(userId:string){if(!this.creating||this.pending||this.busy)return;this.target=userId;this.secret='';this.permissions.clear();this.delegatedPermissions.clear();this.expiry='';this.clearEmployeeGroups();this.changed();}
  private syncGroup(group:EmployeeGroup){
    const employee=this.view?.staff.find(employee=>employee.userId===this.target);
    if(group==='permissions')this.permissions=new Set(employee?.permissions??[]);
    if(group==='delegation'){
      const delegation=employee?.delegation,active=delegation&&delegation.expiredAt===null&&(delegation.expiresAt===null||delegation.expiresAt>Date.now()/1000);
      this.delegatedPermissions=new Set(active?delegation.permissions:[]);
      const at=active?delegation.expiresAt:null;
      if(at){const date=new Date(at*1000);this.expiry=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);}else this.expiry='';
    }
    if(group==='key')this.secret='';
    if(group==='seats')this.seats=String(this.view?.seats??'');
    this.dirtyGroups.delete(group);
  }
  private epoch=0;private revision=0;private reading:{completion:Promise<void>;revision:number;foreground:boolean}|null=null;private readonly listeners=new Set<()=>void>();
  readonly api:AdminApi;
  constructor(api:AdminApi){this.api=api;}
  subscribe(listener:()=>void){this.listeners.add(listener);return()=>this.listeners.delete(listener);}
  private changed(){for(const listener of this.listeners)listener();}
  refreshView(){this.changed();}
  acceptsCredential(value:string):boolean{return Boolean(value.trim())&&value.length<=1024&&!this.api.isSessionCredential?.(value);}
  private canVerifyEmailWith(proof:string):boolean{const email=this.view?.email;return Boolean(email&&!email.verified&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.address??'')&&email.address===this.emailAddress.trim()&&this.acceptsCredential(proof));}
  get canVerifyEmail():boolean{return this.canVerifyEmailWith(this.proof);}
  clear(){this.epoch++;this.view=null;this.pending=null;this.busy=false;this.reading=null;this.status=null;this.readStatus=null;this.target='';this.permissions.clear();this.delegatedPermissions.clear();this.expiry='';this.seats='';this.proof='';this.secret='';this.emailAddress='';this.emailEnabled=false;this.emailDirty=false;this.creating=false;this.dirtyGroups.clear();for(const key of Object.keys(this.groupStatus))delete this.groupStatus[key as keyof typeof this.groupStatus];}
  async load(background=false){if(!this.api.administration||this.busy)return;
    if(this.reading){
      if(background)return;
      const reading=this.reading,epoch=this.epoch;
      if(reading.revision===this.revision){reading.foreground=true;this.readStatus='loading';this.changed();}
      await reading.completion;
      if(epoch===this.epoch&&reading.revision!==this.revision&&!this.busy)await this.load();
      return;
    }
    const epoch=this.epoch,revision=this.revision;
    let finish!:()=>void;const completion=new Promise<void>(resolve=>{finish=resolve;});
    const reading={completion,revision,foreground:!background};this.reading=reading;
    if(!background){this.readStatus='loading';this.changed();}
    try{const value=await this.api.administration({operationId:crypto.randomUUID(),action:{action:'inspect'}});if(epoch!==this.epoch||revision!==this.revision)return;this.view=value;if(!this.pending&&this.api.pendingAdministrative){const saved=await this.api.pendingAdministrative();if(epoch!==this.epoch||revision!==this.revision)return;if(saved[0])this.restoreAdministrative(saved[0]);}if(this.pending?.action.action==='email'){this.emailAddress=this.pending.action.address??'';this.emailEnabled=this.pending.action.enabled??false;this.emailDirty=true;}else if(!this.emailDirty){this.emailAddress=value.email?.address??'';this.emailEnabled=value.email?.enabled??false;}if(!this.seats)this.seats=String(value.seats);this.readStatus=null;
      if(reading.foreground)for(const group of Object.keys(this.groupStatus) as EmployeeGroup[])if(this.groupStatus[group]==='saved')delete this.groupStatus[group];
      if(!this.admitted){this.target='';this.creating=false;this.permissions.clear();this.delegatedPermissions.clear();this.secret='';this.expiry='';this.dirtyGroups.clear();for(const key of Object.keys(this.groupStatus))delete this.groupStatus[key as EmployeeGroup];}
       else if(!this.pending){for(const group of ['permissions','delegation','key','seats'] as const)if(!this.dirtyGroups.has(group))this.syncGroup(group);}}
    catch(error){if(epoch!==this.epoch||revision!==this.revision)return;if(error instanceof ApiClientFailure&&error.code==='Unauthorized'){this.clear();this.readStatus='accessDenied';this.changed();}else this.readStatus='loadFailed';}
    finally{if(this.reading===reading)this.reading=null;finish();if(epoch===this.epoch)this.changed();}
  }
  private restoreAdministrative(envelope:Models['AdministrativeEnvelope']):void{
    this.pending=envelope;
    const action=envelope.action,group=this.pendingGroup;
    if(!group){this.status='mutationUncertain';return;}
    if(this.admitted){
      if(group==='seats'&&action.seats!==undefined)this.seats=String(action.seats);
      if(group!=='seats'&&action.userId){
        this.target=action.userId;
        this.creating=action.action==='assign'&&!this.view?.staff.some(employee=>employee.userId===action.userId);
        this.clearEmployeeGroups();
        for(const item of employeeGroups)this.syncGroup(item);
        if(action.action==='assign')this.permissions=new Set(action.permissions??[]);
        if(action.action==='delegate'){
          this.delegatedPermissions=new Set(action.permissions??[]);
          const at=action.expiresAt;
          if(at){const date=new Date(at*1000);this.expiry=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);}else this.expiry='';
        }
        // Never re-populate a password field from a recovered command.
      }
      this.dirtyGroups.add(group);
    }
    this.groupStatus[group]='mutationUncertain';
  }
  async perform(action:Models['AdministrativeAction']){
    if(this.busy||this.pending||!this.api.administration)return;
    if(action.action==='settings_secret'&&!this.acceptsCredential(action.secret??'')||action.action==='management_step_up'&&!this.acceptsCredential(action.proof??'')||action.action==='email_verify'&&!this.canVerifyEmailWith(action.proof??'')){this.status='invalidInput';this.changed();return;}
    this.pending={operationId:crypto.randomUUID(),action:structuredClone(action)};await this.retry();
  }
  async retry(){if(this.busy||!this.pending||!this.api.administration)return;const epoch=this.epoch,pending=this.pending,group=actionGroup(pending.action);this.revision++;if(this.readStatus==='loading')this.readStatus=null;this.busy=true;if(group)this.groupStatus[group]='loading';else this.status=null;this.changed();
    try{const value=await this.api.administration(pending);if(epoch!==this.epoch)return;this.view=value;this.pending=null;this.proof='';
      const action=pending.action.action;
      if(group){this.syncGroup(group);this.groupStatus[group]='saved';if(action==='assign')this.creating=false;}
       else this.status='saved';
       if(action==='email')this.emailDirty=false;}
    catch(error){if(epoch!==this.epoch)return;const failure:UiKey=error instanceof ApiClientFailure&&error.outcomeUnknown?'mutationUncertain':error instanceof ApiClientFailure&&['Unauthorized','Forbidden'].includes(error.code??'')?'accessDenied':'loadFailed';if(group)this.groupStatus[group]=failure==='loadFailed'?'authFailed':failure;else this.status=failure;if(error instanceof ApiClientFailure&&error.kind==='api'&&!error.outcomeUnknown)this.pending=null;}
    finally{if(epoch===this.epoch){this.busy=false;this.changed();}}
  }
  select(userId:string){
    if(this.busy||this.pending)return;this.target=userId;this.creating=false;this.secret='';this.proof='';this.clearEmployeeGroups();
    for(const group of employeeGroups)this.syncGroup(group);
    this.changed();
  }
  async saveEmail(){
     if(this.busy||this.pending)return;
    await this.perform({action:'email',address:this.emailAddress.trim(),enabled:this.emailEnabled});
  }
}
