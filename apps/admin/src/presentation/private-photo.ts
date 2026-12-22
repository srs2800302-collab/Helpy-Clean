import {uiText,type Language} from '@helpy/contracts';
import type {ConversationWorkspace} from '../application/conversation-workspace.ts';

const media=new WeakMap<HTMLElement,Map<string,{bytes:Uint8Array;url:string}>>();
const viewers=new WeakMap<HTMLElement,Map<string,HTMLDialogElement>>();
function labelPhotoZoom(button:HTMLButtonElement,language:Language):void{
  const label=uiText(language,button.dataset.photoZoom==='out'?'zoomPhotoOut':'zoomPhotoIn');
  button.setAttribute('aria-label',label);button.title=label;
}
export function synchronizePrivatePhotos(host:HTMLElement,photos:ReadonlyMap<string,Uint8Array>):void{
  for(const [id,value]of media.get(host)??[])if(photos.get(id)!==value.bytes){host.ownerDocument.defaultView!.URL.revokeObjectURL(value.url);media.get(host)!.delete(id);viewers.get(host)?.get(id)?.close();}
}
export function releaseConversationMedia(host:HTMLElement):void{
  for(const dialog of viewers.get(host)?.values()??[])dialog.close();viewers.delete(host);
  for(const value of media.get(host)?.values()??[])host.ownerDocument.defaultView!.URL.revokeObjectURL(value.url);
  media.delete(host);
}
export function renderPrivatePhoto(root:HTMLElement,host:HTMLElement,id:string,state:ConversationWorkspace,language:Language,remove?:(()=>Promise<void>)):void{
  const document=host.ownerDocument,t=(key:Parameters<typeof uiText>[1])=>uiText(language,key),bytes=state.photos.get(id),urls=media.get(root)??new Map<string,{bytes:Uint8Array;url:string}>();media.set(root,urls);
  synchronizePrivatePhotos(root,state.photos);
  const viewer=viewers.get(root)?.get(id);if(viewer){viewer.querySelector<HTMLElement>('[data-photo-close]')!.textContent=t('back');const remove=viewer.querySelector<HTMLElement>('[data-photo-remove]');if(remove)remove.textContent=t('remove');for(const image of viewer.querySelectorAll('img'))image.alt=t('photoAttachments');for(const zoom of viewer.querySelectorAll<HTMLButtonElement>('[data-photo-zoom]'))labelPhotoZoom(zoom,language);}
  if(!bytes){const pending=document.createElement(state.photoFailures.has(id)?'button':'span');pending.textContent=t(state.photoFailures.has(id)?'retry':'loading');pending.dataset.photo=id;if(pending instanceof document.defaultView!.HTMLButtonElement){pending.type='button';pending.onclick=()=>{void state.loadPhoto(id);};}else if(!state.loadingPhotos.has(id)&&state.api.photo)queueMicrotask(()=>{void state.loadPhoto(id);});host.append(pending);return;}
  let value=urls.get(id);if(!value){value={bytes,url:document.defaultView!.URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer],{type:'image/webp'}))};urls.set(id,value);}
  const image=document.createElement('img'),open=document.createElement('button');image.src=value.url;image.alt=t('photoAttachments');open.type='button';open.className='photo-thumbnail';open.dataset.photo=id;open.append(image);host.append(open);
  image.onload=()=>{const history=image.closest<HTMLElement>('[data-conversation-history]');if(history?.dataset.followEnd==='true')history.scrollTop=history.scrollHeight;};
  open.onclick=async()=>{
    if(!await state.loadPhoto(id)||!root.isConnected)return;
    const bytes=state.photos.get(id);if(!bytes)return;
    const urls=media.get(root)??new Map<string,{bytes:Uint8Array;url:string}>();media.set(root,urls);let value=urls.get(id);
    if(value?.bytes!==bytes){if(value)document.defaultView!.URL.revokeObjectURL(value.url);value={bytes,url:document.defaultView!.URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer],{type:'image/webp'}))};urls.set(id,value);}
    const dialog=document.createElement('dialog'),toolbar=document.createElement('div'),area=document.createElement('div'),full=document.createElement('img');dialog.className='photo-viewer';toolbar.className='photo-viewer-toolbar';area.className='photo-viewer-area';full.src=value!.url;full.alt=t('photoAttachments');let scale=1;
    const close=document.createElement('button');close.type='button';close.dataset.photoClose='';close.textContent=t('back');close.onclick=()=>dialog.close();toolbar.append(close);
    for(const delta of [-1,1]){const zoom=document.createElement('button');zoom.type='button';zoom.dataset.photoZoom=delta<0?'out':'in';zoom.innerHTML=`<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5.5 5.5M7.5 10.5h6"/>${delta>0?'<path d="M10.5 7.5v6"/>':''}</svg>`;labelPhotoZoom(zoom,language);zoom.onclick=()=>{scale=Math.min(4,Math.max(1,scale+delta*0.5));const factor=Math.min(area.clientWidth/full.naturalWidth,area.clientHeight/full.naturalHeight)*scale;full.style.maxWidth=scale===1?'100%':'none';full.style.maxHeight=scale===1?'100%':'none';full.style.width=scale===1?'100%':`${full.naturalWidth*factor}px`;full.style.height=scale===1?'100%':`${full.naturalHeight*factor}px`;};toolbar.append(zoom);}
    if(remove){const discard=document.createElement('button');discard.type='button';discard.dataset.photoRemove='';discard.textContent=t('remove');discard.onclick=()=>{discard.disabled=true;void remove().then(()=>dialog.close()).catch(()=>{discard.disabled=false;});};toolbar.append(discard);}
    area.append(full);dialog.append(toolbar,area);const active=viewers.get(root)??new Map<string,HTMLDialogElement>();viewers.set(root,active);active.set(id,dialog);dialog.onclose=()=>{active.delete(id);dialog.remove();};(root.parentElement??root).append(dialog);dialog.showModal();close.focus();
  };
}
