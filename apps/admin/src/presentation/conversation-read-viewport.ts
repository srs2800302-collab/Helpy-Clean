import type { ConversationReadSnapshot } from '../application/conversation-read-state.ts';
import type { Language } from '@helpy/contracts';

export const unreadLabel=(language:Language):string=>({ru:'Непрочитанные сообщения',en:'Unread messages',th:'ข้อความที่ยังไม่ได้อ่าน'})[language];
export const latestLabel=(language:Language):string=>({ru:'К последнему сообщению',en:'Go to latest message',th:'ไปที่ข้อความล่าสุด'})[language];
const firstUnreadLabel=(language:Language):string=>({ru:'К первому непрочитанному',en:'Go to first unread message',th:'ไปที่ข้อความแรกที่ยังไม่ได้อ่าน'})[language];
export function syncHistoryJump(history:HTMLElement,button:HTMLButtonElement,snapshot:ConversationReadSnapshot|null,language:Language,count:number):void{
  const end=history.scrollHeight-history.clientHeight-history.scrollTop<=2;
  const first=snapshot?.unreadMessageIds[0];
  const row=first?Array.from(history.querySelectorAll<HTMLElement>(':scope > [data-message]')).find(value=>value.dataset.message===first):undefined;
  const above=!!row&&row.getBoundingClientRect().top<history.getBoundingClientRect().top-1;
  const target=end?(above?'unread':null):'latest';
  button.dataset.jumpTarget=target??'';
  button.setAttribute('aria-hidden',String(target===null));
  button.disabled=target===null;
  const label=`${target==='unread'?'↑ '+firstUnreadLabel(language):'↓ '+latestLabel(language)}${count>0?` · ${unreadLabel(language)}: ${count}`:''}`;
  if(button.textContent!==label)button.textContent=label;
  button.onclick=()=>{
    if(target==='latest')history.scrollTop=history.scrollHeight;
    else if(target==='unread'&&row)history.scrollTop+=row.getBoundingClientRect().top-history.getBoundingClientRect().top;
  };
}

/** Clip a message to the history and actual browser viewport, not merely the DOM. */
export function visibleMessageIds(history:HTMLElement,unread:readonly string[]):string[]{
  const doc=history.ownerDocument,win=doc.defaultView;
  if(!win||doc.hidden||!doc.hasFocus()||doc.querySelector('dialog[open]')||!history.isConnected)return [];
  const bounds=history.getBoundingClientRect();
  const composer=history.parentElement?.querySelector<HTMLElement>('.support-composer')?.getBoundingClientRect();
  const clip={top:Math.max(0,bounds.top),bottom:Math.min(win.innerHeight,bounds.bottom,composer&&composer.top>bounds.top?composer.top:win.innerHeight),left:Math.max(0,bounds.left),right:Math.min(win.innerWidth,bounds.right)};
  if(clip.bottom<=clip.top||clip.right<=clip.left)return [];
  const ids=new Set(unread),result:string[]=[];
  for(const row of history.querySelectorAll<HTMLElement>(':scope > [data-message]')){
    const id=row.dataset.message;if(!id||!ids.has(id))continue;
    const rect=row.getBoundingClientRect();
    if(rect.height<=0||rect.width<=0)continue;
    const vertical=Math.max(0,Math.min(rect.bottom,clip.bottom)-Math.max(rect.top,clip.top));
    const horizontal=Math.max(0,Math.min(rect.right,clip.right)-Math.max(rect.left,clip.left));
    // A tall message becomes readable from its visible start; otherwise require its whole card.
    const minimum=rect.height<=clip.bottom-clip.top?rect.height:(clip.bottom-clip.top)*0.6;
    if(vertical+1<minimum||horizontal+1<rect.width||rect.top<clip.top-1)continue;
    const photos=Array.from(row.querySelectorAll<HTMLElement>('[data-photo]'));
    if(photos.some(photo=>{const img=photo.querySelector('img');return !img||!img.complete||img.naturalWidth===0;}))continue;
    // Reject covered or hidden cards, including a modal or an overlay outside the history.
    const hit=doc.elementFromPoint((Math.max(rect.left,clip.left)+Math.min(rect.right,clip.right))/2, Math.max(rect.top,clip.top)+Math.min(vertical/2,24));
    if(!hit||!row.contains(hit))continue;
    result.push(id);
  }
  return result;
}

export class ConversationReadViewport {
  private chatId:string|null=null;
  private positioned=false;
  private visibleSince=new Map<string,number>();
  reset(chatId:string|null):void{if(chatId===this.chatId)return;this.chatId=chatId;this.positioned=false;this.visibleSince.clear();}
  position(history:HTMLElement,chatId:string,snapshot:ConversationReadSnapshot|null,ready:boolean):boolean{
    this.reset(chatId);
    if(this.positioned||!ready||snapshot?.chatId!==chatId)return this.positioned;
    // Resolve layout before positioning: a late font swap can move the unread row.
    const bounds=history.getBoundingClientRect();
    if(history.ownerDocument.fonts?.status==='loading'||bounds.height<=0)return false;
    const first=snapshot.dialogs.find(value=>value.chatId===chatId)?.firstUnreadMessageId;
    if(first){
      const row=Array.from(history.querySelectorAll<HTMLElement>(':scope > [data-message]')).find(value=>value.dataset.message===first);
      if(!row)return false;
      history.scrollTop+=row.getBoundingClientRect().top-bounds.top;
    }else history.scrollTop=history.scrollHeight;
    history.dataset.followEnd=String(history.scrollHeight-history.clientHeight-history.scrollTop<32);
    this.positioned=true;return true;
  }
  sample(history:HTMLElement,snapshot:ConversationReadSnapshot|null,now:number):string[]{
    if(!this.positioned||!snapshot||snapshot.chatId!==this.chatId||!snapshot.unreadMessageIds.length){this.visibleSince.clear();return [];}
    const visible=visibleMessageIds(history,snapshot.unreadMessageIds),ids=new Set(visible);
    for(const id of this.visibleSince.keys())if(!ids.has(id))this.visibleSince.delete(id);
    for(const id of visible)if(!this.visibleSince.has(id))this.visibleSince.set(id,now);
    return visible.filter(id=>now-(this.visibleSince.get(id)??now)>=350);
  }
  clearObservation():void{this.visibleSince.clear();}
}
