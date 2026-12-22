import type { ApiQueryValue, CommandEnvelope, Models } from '@helpy/contracts';
import type { AdminApi } from './catalog-workspace.ts';
import { ApiClientFailure } from './catalog-workspace.ts';

type ReadView = Extract<ApiQueryValue, {type:'read_state'}>;
export interface ConversationReadSnapshot {
  readonly chatId: string|null;
  readonly dialogs: readonly Models['UnreadDialogView'][];
  readonly unreadMessageIds: readonly string[];
}

/** Server-confirmed projections. A list of history messages is not a read receipt. */
export class ConversationReadState {
  private epoch=0;
  private enabled=false;
  private accessScope='';
  private chatId:string|null=null;
  private reading:object|null=null;
  private writing:object|null=null;
  private pending:CommandEnvelope|null=null;
  private nextAckAt=0;
  snapshot:ConversationReadSnapshot|null=null;
  private readonly api:AdminApi;
  private readonly changed:()=>void;
  private readonly clock:()=>number;
  constructor(api:AdminApi,changed:()=>void,clock:()=>number=Date.now) {this.api=api;this.changed=changed;this.clock=clock;}

  select(enabled:boolean,chatId:string|null,accessScope=''):boolean {
    enabled=enabled&&this.api.acknowledgeRead!==undefined;
    if(!enabled){chatId=null;accessScope='';}
    if(this.enabled===enabled&&this.chatId===chatId&&this.accessScope===accessScope)return false;
    const keep=enabled&&this.enabled&&this.accessScope===accessScope?this.groups:undefined;
    this.epoch++;this.enabled=enabled;this.chatId=chatId;this.accessScope=accessScope;this.reading=null;this.writing=null;this.pending=null;this.nextAckAt=0;
    // Do not retain statuses of a different dialogue while its query is pending.
    this.snapshot=null;
    this.groups=keep??[];
    return true;
  }
  groups:readonly Models['UnreadDialogView'][]=[];
  get count():number {return this.groups.reduce((sum,item)=>sum+item.unreadCount,0);}
  private set(value:ReadView,chatId:string|null):void {
    const next={chatId,dialogs:value.dialogs,unreadMessageIds:value.chatMessages.filter(item=>!item.read).map(item=>item.id)};
    const previous=JSON.stringify([this.groups,this.snapshot]);
    this.groups=value.dialogs;this.snapshot=next;
    if(previous!==JSON.stringify([this.groups,this.snapshot]))this.changed();
  }
  async refresh():Promise<void>{
    if(!this.enabled||this.reading||this.writing)return;
    const epoch=this.epoch,chatId=this.chatId,flight={};this.reading=flight;
    try{
      const value=await this.api.query({type:'read_state',eventIds:[],inboxIds:[],...(chatId===null?{}:{chatId})});
      if(epoch!==this.epoch)return;
      if(value.type!=='read_state')throw new ApiClientFailure('invalid');
      this.set(value,chatId);
      if(this.pending?.command.type==='mark_chat_read'&&this.pending.command.messageIds.every(id=>!this.snapshot?.unreadMessageIds.includes(id)))this.pending=null;
    }catch(error){
      if(epoch!==this.epoch)return;
      if(error instanceof ApiClientFailure&&['Unauthorized','Forbidden'].includes(error.code??'')){
        this.groups=[];this.snapshot=null;this.pending=null;this.changed();
      }
      // A transport failure must not manufacture a successful read receipt.
    }finally{if(this.reading===flight)this.reading=null;}
  }
  async acknowledge(chatId:string,visibleIds:readonly string[]):Promise<void>{
    if(!this.enabled||!this.api.acknowledgeRead||this.reading||this.writing||this.snapshot?.chatId!==chatId||this.clock()<this.nextAckAt)return;
    const visible=new Set(visibleIds),ids=this.snapshot.unreadMessageIds.filter(id=>visible.has(id)).slice(0,50);
    if(!ids.length)return;
    const old=this.pending;
    // Replay the exact uncertain batch only if all of its messages are still visible.
    const envelope=old?.command.type==='mark_chat_read'&&old.command.chatId===chatId&&old.command.messageIds.every(id=>ids.includes(id))?old:
      {operationId:crypto.randomUUID(),command:{type:'mark_chat_read' as const,chatId,messageIds:ids}};
    const epoch=this.epoch,flight={};this.writing=flight;this.pending=envelope;this.nextAckAt=this.clock()+5000;
    try{
      await this.api.acknowledgeRead(envelope);
      if(epoch===this.epoch)this.pending=null;
    }catch(error){
      if(epoch===this.epoch&&error instanceof ApiClientFailure&&['Unauthorized','Forbidden'].includes(error.code??'')){
        this.groups=[];this.snapshot=null;this.pending=null;this.changed();
      }
    }finally{if(this.writing===flight)this.writing=null;}
    if(epoch===this.epoch)await this.refresh();
  }
}
