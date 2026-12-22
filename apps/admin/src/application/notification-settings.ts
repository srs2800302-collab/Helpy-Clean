import type { ApiQueryValue, CommandEnvelope, Models, UiKey } from '@helpy/contracts';
import { ApiClientFailure, type AdminApi } from './catalog-workspace.ts';
import {personalPreferencePrefix} from './command-journal.ts';

type Settings = Extract<ApiQueryValue,{type:'notification_settings'}>;
export class NotificationSettings {
  value: Settings | null = null;
  draft: Models['NotificationPreference'] | null = null;
  pending: CommandEnvelope | null = null;
  status: UiKey | null = null;
  busy = false;
  private epoch = 0;
  private readonly api: AdminApi;
  private readonly changed: () => void;
  constructor(api: AdminApi, changed: () => void) {
    this.api = api;
    this.changed = changed;
  }
  clear() { this.epoch++; this.value=null; this.draft=null; this.pending=null; this.status=null; this.busy=false; }
  async load(preserveDraft = false): Promise<boolean> {
    if(this.busy)return false;
    if(this.pending&&!preserveDraft)return false;
    const draft = preserveDraft && this.draft && (this.pending || this.status === 'unsaved' || this.status === 'loadFailed' && JSON.stringify(this.draft) !== JSON.stringify(this.value?.preference)) ? structuredClone(this.draft) : null;
    const originalStatus = this.status;
    const epoch=this.epoch;this.busy=true;this.status='loading';this.changed();
    try{
      const value=await this.api.query({type:'notification_settings'});
      if(epoch!==this.epoch)return false;
      if(value.type!=='notification_settings'||value.preference?.role!=='admin')throw new ApiClientFailure('invalid');
      this.value=value;this.draft=draft??structuredClone(value.preference);this.status=draft?originalStatus:null;
      const restored=this.pending??(await this.api.pendingCommands?.())?.find(entry=>entry.command.type==='preferences'&&entry.operationId.startsWith(personalPreferencePrefix));
      if(epoch!==this.epoch)return false;
      if(!draft&&restored?.command.type==='preferences'){
        this.pending=restored;this.draft=structuredClone(restored.command.preference);this.status='mutationUncertain';
      }
      return true;
    }catch{if(epoch===this.epoch)this.status=draft?originalStatus:'loadFailed';return false;}
    finally{if(epoch===this.epoch){this.busy=false;this.changed();}}
  }
  edit(field:'channels'|'eventTypes'|'soundRequested',key:string,enabled:boolean) {
    if(!this.draft||this.busy||this.pending)return;
    if(field==='soundRequested')this.draft={...this.draft,soundRequested:enabled};
    else {
      const values=new Set(this.draft[field]);if(enabled)values.add(key);else values.delete(key);
      this.draft={...this.draft,[field]:[...values]};
    }
    this.status='unsaved';this.changed();
  }
  async save() {
    if(this.busy||!this.draft||!this.pending&&this.status!=='unsaved')return;
    const epoch=this.epoch,pending=this.pending??={operationId:personalPreferencePrefix+crypto.randomUUID(),command:{type:'preferences',preference:structuredClone(this.draft)}};
    this.busy=true;this.status='loading';this.changed();
    try{
      await this.api.command(pending);if(epoch!==this.epoch)return;
      this.pending=null;this.status='saved';
    }catch(error){
      if(epoch!==this.epoch)return;
      const uncertain=error instanceof ApiClientFailure&&error.outcomeUnknown;
      this.status=uncertain?'mutationUncertain':'loadFailed';if(!uncertain)this.pending=null;
    }finally{if(epoch===this.epoch){this.busy=false;this.changed();}}
  }
}
