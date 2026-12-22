import {uiText} from '@helpy/contracts';
import {CatalogWorkspace} from '../src/application/catalog-workspace.ts';
import {LanguageSettings} from '../src/application/language-settings.ts';
import {mountAdmin} from '../src/presentation/mount-admin.ts';

const check=(condition,message)=>{if(!condition)throw new Error(message);};
const wait=async(predicate,message)=>{for(let i=0;i<200;i++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error(message);};
const image=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg=='),value=>value.charCodeAt(0));
const query=(host,selector)=>{const item=host.querySelector(selector);check(item,`Missing ${selector}`);return item;};
const event=(host,type)=>new host.ownerDocument.defaultView.Event(type,{bubbles:true});
const near=(a,b,message)=>check(Math.abs(a-b)<=2,`${message}: ${a} / ${b}`);
const center=rect=>(rect.left+rect.right)/2;

export async function conversationLayoutScenario(host,language,role,geometry=false){
  const dialog={id:'chat',context:'support',mode:'support',basis:'contact',basisId:'request',userRole:'client',counterpartId:'client',counterpartName:'Client',canSend:true,canPhoto:true,canClose:true};
  const reason={id:'request',userRole:'client',userId:'client',displayName:'Client',status:'opened',chatId:'chat',reason:'Reason '.repeat(60),originalLanguage:language==='en'?'ru':'en',photoIds:Array.from({length:5},(_,i)=>`reason-photo-${i}`),createdAt:1796700000};
  const messages=Array.from({length:18},(_,i)=>({id:`msg-${i}`,chatId:dialog.id,sender:i%2?'helpy':'user',original:i<16?`Message ${i}`:'',originalLanguage:language,photoIds:i>=16?[`message-photo-${i}`]:[],at:1796700000+i}));
  const media={photos:[],drafts:[]},commands=[];
  const api={open(){},async query(input){
    if(input.type==='session')return {type:'session',userId:'employee',role:'admin',administrativeLevel:role,capabilities:{catalog:false,policy:role==='superadmin',support:true,finance:false,settingsAdmitted:false,audit:false,administration:false,resolution:false}};
    if(input.type==='admin_catalog')return {type:'admin_catalog',current:null,drafts:[]};
    if(input.type==='dialogs')return {type:'dialogs',dialogs:[dialog]};
    if(input.type==='support_requests')return {type:'support_requests',requests:[reason]};
    if(input.type==='chat_history')return {type:'chat_history',messages:[...messages]};
    throw new Error(`Unexpected query ${input.type}`);
  },async supportRequestTranslation(){return {original:reason.reason,translated:'Translated '+reason.reason,locale:language,originalLanguage:reason.originalLanguage};},
  async pendingMedia(){return structuredClone(media);},async checkpointChat(chatId,text){media.drafts=[{chatId,text}];},
  async photo(){return image;},async uploadPhoto(id,operationId,reference){media.photos.push({id,operationId,chatId:reference.id,registered:true});return {id,ownerId:'admin',format:'image/webp',businessRef:reference,present:true};},
  async discardPhoto(id){media.photos=media.photos.filter(value=>value.id!==id);},
  async command(envelope){commands.push(envelope);const value=envelope.command;check(value.type==='message','Unexpected mutation');messages.push({id:value.id,chatId:dialog.id,sender:'helpy',original:value.original,originalLanguage:language,photoIds:value.photoIds,at:1796700100});media.photos=[];media.drafts=[];return {kind:'message',id:value.id};}};
  const workspace=new CatalogWorkspace(api,true),dispose=mountAdmin(host,new LanguageSettings({read:()=>language,write(){} }),workspace);
  const doc=host.ownerDocument,win=doc.defaultView;
  if(!geometry){win.URL.createObjectURL=()=>`blob:fixture`;win.URL.revokeObjectURL=()=>{};}
  try{
    await workspace.connect('fixture');
    const nav=query(host,'[data-action=dialogs]');nav.click();
    await wait(()=>host.querySelector('[data-dialog=chat]')&&!host.querySelector('[data-dialog=chat]').disabled,'Dialog list not ready');query(host,'[data-dialog=chat]').click();
    await wait(()=>host.querySelector('[data-message=msg-17] img')&&host.querySelector('[data-message=msg-16] img')&&host.querySelector('[data-conversation-reason] summary')?.textContent.includes('Translated')&&!host.querySelector('[data-conversation-text]').disabled,'Dialog not ready');
    const reasonPanel=()=>query(host,'[data-conversation-reason=request]'),history=()=>query(host,'[data-conversation-history]'),composer=()=>query(host,'.support-composer'),form=()=>query(host,'.support-composer form'),draft=()=>query(host,'[data-conversation-text]');
    const footer=()=>form().getBoundingClientRect();
    const visible=()=>{const r=footer();check(r.top>=-1&&r.bottom<=win.innerHeight+1,`Composer outside viewport: ${r.top}..${r.bottom}/${win.innerHeight}`);check(doc.documentElement.scrollWidth<=win.innerWidth+1,'Horizontal overflow');if(win.innerWidth>=761&&win.innerHeight>=600){check(doc.documentElement.scrollHeight<=win.innerHeight+1,`Document scroll: ${doc.documentElement.scrollHeight}/${win.innerHeight}`);check(history().getBoundingClientRect().height>0,'History collapsed');check(query(host,'.workspace-header').getBoundingClientRect().top>=0,'Navigation offscreen');}};
    check(!reasonPanel().open,'Reason must initially be collapsed');check(reasonPanel().querySelector('summary').textContent.includes(uiText(language,'supportReason')),'Missing reason title');check(reasonPanel().querySelector('summary').textContent.includes(`${uiText(language,'photoAttachments')}: 5`),'Wrong attachment count');
    check(reasonPanel().querySelector('[data-support-request=request] p').textContent.startsWith('Translated'),'Translated reason lost');check(reasonPanel().querySelector('[data-support-request=request] details p').textContent===reason.reason,'Original reason lost');
    if(geometry){visible();for(const id of ['msg-16','msg-17']){const item=query(host,`[data-message=${id}]`),name=query(item,'strong').getBoundingClientRect(),photo=query(item,'.photo-thumbnail').getBoundingClientRect();check(name.bottom<=photo.top+1,`Sender overlaps photo: ${id}`);}check(reasonPanel().getBoundingClientRect().width<=history().getBoundingClientRect().width+1,'Reason exceeds history width');}
    const bottom=geometry&&win.innerWidth>=761?footer().bottom:null;
    reasonPanel().querySelector('summary').click();check(reasonPanel().open,'Reason did not expand');
    await wait(()=>reasonPanel().querySelectorAll('[data-photo] img').length===5,'Reason photos not loaded');
    if(geometry){visible();if(bottom!==null)near(footer().bottom,bottom,'Expanding reason moves footer');const body=query(reasonPanel(),'.conversation-reason-content');check(body.scrollHeight>body.clientHeight,'Long reason must scroll internally');}
    reasonPanel().querySelector('summary').click();check(!reasonPanel().open,'Reason did not collapse');
    draft().value='Retained draft';draft().dispatchEvent(event(host,'input'));
    const picker=query(host,'[data-photo-picker]');const file=new File([image],'one.png',{type:'image/png'});Object.defineProperty(picker,'files',{configurable:true,value:[file]});picker.dispatchEvent(event(host,'change'));
    await wait(()=>host.querySelector('[data-attachment] img')&&!query(host,'[data-send-message]').disabled,'Attachment not ready');
    check(draft().value==='Retained draft','Draft lost attaching photo');check(query(composer(),'.support-attachment-strip [data-attachment]'),'Attachment outside preview strip');
    if(geometry){visible();if(bottom!==null)near(footer().bottom,bottom,'Attaching photo moves footer');const preview=query(composer(),'[data-attachment]').getBoundingClientRect(),strip=query(composer(),'.support-attachment-strip').getBoundingClientRect();near(center(preview),center(strip),'Attachment is not centered');check(preview.bottom<=footer().top+1,'Preview covers input row');}
    const secondPicker=query(host,'[data-photo-picker]');Object.defineProperty(secondPicker,'files',{configurable:true,value:[new File([image],'two.png',{type:'image/png'})]});secondPicker.dispatchEvent(event(host,'change'));
    await wait(()=>host.querySelectorAll('[data-attachment] img').length===2&&!query(host,'[data-send-message]').disabled,'Multiple attachments not ready');
    if(geometry){visible();const previews=[...composer().querySelectorAll('[data-attachment]')].map(value=>value.getBoundingClientRect());const strip=query(composer(),'.support-attachment-strip').getBoundingClientRect();near((previews[0].left+previews[1].right)/2,center(strip),'Multiple attachments are not centered');if(bottom!==null)near(footer().bottom,bottom,'Multiple attachments move footer');}
    query(host,'[data-discard-upload]').click();await wait(()=>host.querySelectorAll('[data-attachment] img').length===1&&!query(host,'[data-send-message]').disabled,'Attachment removal did not settle');check(draft().value==='Retained draft','Draft lost removing photo');
    reasonPanel().querySelector('summary').click();check(reasonPanel().open,'Reason did not reopen');
    const original=query(reasonPanel(),'[data-support-request] details');original.open=true;
    const refresh=query(host,'[data-action=refresh]');refresh.click();await wait(()=>!query(host,'[data-conversation-text]').disabled&&!query(host,'[data-action=refresh]').disabled&&host.querySelector('[data-attachment] img'),'Refresh did not settle');
    check(reasonPanel().open&&query(reasonPanel(),'[data-support-request] details').open,'Disclosure lost on refresh');check(draft().value==='Retained draft','Draft lost on refresh');check(commands.length===0,'Read operations caused mutation');
    reasonPanel().querySelector('summary').click();query(host,'[data-send-message]').click();await wait(()=>commands.length===1&&!host.querySelector('[data-attachment]')&&host.querySelector('[data-message="'+commands[0].command.id+'"] img')&&!draft().disabled,'Photo send did not settle');
    check(draft().value==='','Draft not cleared after send');if(geometry){visible();if(bottom!==null)near(footer().bottom,bottom,'Sending photo moves footer');}
    messages.push({id:'after-photo',chatId:dialog.id,sender:'user',original:'After photo',originalLanguage:language,photoIds:[],at:1796700101});query(host,'[data-action=refresh]').click();await wait(()=>host.querySelector('[data-message=after-photo]'),'After-photo message missing');check(commands.length===1,'Unexpected additional mutation');if(geometry)visible();
  }finally{dispose();}
}
