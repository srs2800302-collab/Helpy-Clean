import {CatalogWorkspace} from '../src/application/catalog-workspace.ts';
import {LanguageSettings} from '../src/application/language-settings.ts';
import {mountAdmin} from '../src/presentation/mount-admin.ts';
import {ConversationReadViewport,visibleMessageIds} from '../src/presentation/conversation-read-viewport.ts';

const check=(condition,message)=>{if(!condition)throw Error(message);};
const wait=async(predicate,message,timeout=8000)=>{const end=Date.now()+timeout;while(Date.now()<end){if(predicate())return;await new Promise(r=>setTimeout(r,25));}throw Error(message);};
export async function readBrowserScenario(host,language,role){
  const messages=Array.from({length:28},(_,i)=>({id:`m${i}`,chatId:'chat',sender:i%2?'user':'helpy',original:`Message ${i} `+'context '.repeat(12),originalLanguage:language,photoIds:[],at:1796700000+i}));
  const dialog={id:'chat',context:'support',mode:'support',basis:'contact',basisId:'request',userRole:'client',counterpartId:'client',counterpartName:'Client',canSend:true,canPhoto:true,canClose:true};
  const other={...dialog,id:'other',basisId:'request-other'};
  const unread=new Set(['m5','m19','m27']),commands=[];
  let otherUnread=1;
  const api={open(){},async query(input){switch(input.type){
    case 'session':return {type:'session',userId:'employee',role:'admin',administrativeLevel:role,capabilities:{catalog:true,policy:false,support:true,finance:false,settingsAdmitted:false,audit:false,administration:false,resolution:false},work:{support:4,finance:0,inbox:0}};
    case 'admin_catalog':return {type:'admin_catalog',current:null,drafts:[]};
    case 'dialogs':return {type:'dialogs',dialogs:[dialog,other]};
    case 'support_requests':return {type:'support_requests',requests:[]};
    case 'chat_history':return {type:'chat_history',messages:input.chatId==='chat'?messages:[]};
    case 'read_state':return {type:'read_state',unreadCount:unread.size+otherUnread,dialogs:[...(unread.size?[{chatId:'chat',unreadCount:unread.size,firstUnreadMessageId:messages.find(m=>unread.has(m.id)).id}]:[]),...(otherUnread?[{chatId:'other',unreadCount:otherUnread,firstUnreadMessageId:'other-1'}]:[])],chatMessages:input.chatId==='chat'?messages.filter(m=>m.sender==='user').map(m=>({id:m.id,read:!unread.has(m.id)})):[],events:[],inboxMessages:[]};
    default:throw Error(`Unexpected ${input.type}`);
  }},async translate(){return '';},async acknowledgeRead(envelope){commands.push(structuredClone(envelope));check(envelope.command.chatId==='chat','Wrong resource');for(const id of envelope.command.messageIds)unread.delete(id);return {kind:'read_receipt',id:null};},async command(){throw Error('Unexpected business mutation');}};
  const workspace=new CatalogWorkspace(api,true),dispose=mountAdmin(host,new LanguageSettings({read:()=>language,write(){}}),workspace),doc=host.ownerDocument;
  const q=(selector)=>host.querySelector(selector),history=()=>q('[data-conversation-history]');
  try{
    await workspace.connect('fixture');
    await wait(()=>q('[data-unread-dialogs]')?.textContent==='4','Global count not rendered outside chat');
    check(q('[data-action=dialogs] .work-badge')?.textContent==='4','Needs-action badge lost');
    q('[data-action=dialogs]').click();await wait(()=>q('[data-dialog=chat]:not(:disabled)'),'Dialog list not ready');
    check(q('[data-dialog=chat] [data-unread-chat]')?.textContent==='3','Wrong chat count');
    check(q('[data-dialog=other] [data-unread-chat]')?.textContent==='1','Different dialog merged');
    check(commands.length===0,'Listing dialogs marked messages read');
    q('[data-dialog=chat]').click();await wait(()=>{const row=q('[data-message=m5]'),h=history();return row&&h&&Math.abs(row.getBoundingClientRect().top-h.getBoundingClientRect().top)<3;},'First unread not positioned');
    const first=q('[data-message=m5]').getBoundingClientRect(),clip=history().getBoundingClientRect();check(Math.abs(first.top-clip.top)<3,'First unread not anchored to viewport');
    check(q('[data-jump-latest]'),'Missing jump to latest');
    await wait(()=>commands.length===1,'Visible receipt not sent');
    check(JSON.stringify(commands[0].command.messageIds)===JSON.stringify(['m5']),'Offscreen message marked as read');
    await wait(()=>q('[data-unread-dialogs]')?.textContent==='3','Count not reconciled');check(q('[data-action=dialogs] .work-badge')?.textContent==='4','Read reset needs-action');
    const before=history(),draft=q('[data-conversation-text]');draft.value='Retained draft';draft.dispatchEvent(new doc.defaultView.Event('input',{bubbles:true}));
    const offset=history().scrollTop;otherUnread=2;
    await wait(()=>q('[data-unread-dialogs]')?.textContent==='4','Global refresh did not reflect other conversation');
    check(history()===before&&q('[data-conversation-text]')===draft,'Count refresh rebuilt chat');check(draft.value==='Retained draft'&&Math.abs(history().scrollTop-offset)<2,'Draft or scroll lost on count update');
    q('[data-jump-latest]').click();await wait(()=>commands.some(e=>e.command.messageIds.includes('m27')),'Latest visible message not acknowledged');check(unread.has('m19'),'Skipped unread message falsely acknowledged');
    await wait(()=>q('[data-jump-latest]')?.dataset.jumpTarget==='unread','Missing jump to first unread above');
    q('[data-jump-latest]').click();await wait(()=>commands.some(e=>e.command.messageIds.includes('m19')),'Skipped unread not reachable');
    history().scrollTop=history().scrollHeight;await wait(()=>q('[data-jump-latest]')?.disabled&&q('[data-jump-latest]')?.getAttribute('aria-hidden')==='true','Jump retained at completed end');
    check(doc.documentElement.scrollHeight<=doc.defaultView.innerHeight+2,'Desktop document scrolled');
  }finally{dispose();}
}

export async function viewportGeometryScenario(host){
  host.innerHTML='<div style="height:180px;width:300px;overflow:auto" id="history"><div style="height:200px"></div><article data-message="photo" style="height:100px"><span data-photo="a">loading</span></article><article data-message="text" style="height:100px">Text</article><article data-message="hidden" style="height:100px">Hidden</article></div>';
  const history=host.querySelector('#history'),snapshot={chatId:'chat',dialogs:[{chatId:'chat',unreadCount:3,firstUnreadMessageId:'photo'}],unreadMessageIds:['photo','text','hidden']};const view=new ConversationReadViewport();
  history.getBoundingClientRect();await host.ownerDocument.fonts.ready;view.position(history,'chat',snapshot,true);check(!visibleMessageIds(history,snapshot.unreadMessageIds).includes('photo'),'Photo placeholder was read');check(!visibleMessageIds(history,snapshot.unreadMessageIds).includes('hidden'),'Offscreen row was read');
  history.scrollTop=300;check(view.sample(history,snapshot,0).length===0,'Read confirmed before visible dwell');check(view.sample(history,snapshot,400).includes('text'),'Text card not confirmed');
  const modal=host.ownerDocument.createElement('dialog');host.append(modal);modal.showModal();check(visibleMessageIds(history,snapshot.unreadMessageIds).length===0,'Modal-obscured history was read');modal.close();host.replaceChildren();
}
