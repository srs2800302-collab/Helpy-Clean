import {uiText,codeText} from '@helpy/contracts';
import {ActivityWorkspace} from '../src/application/activity-workspace.ts';
import {CatalogWorkspace,ApiClientFailure} from '../src/application/catalog-workspace.ts';
import {LanguageSettings} from '../src/application/language-settings.ts';
import {renderFinance} from '../src/presentation/finance-page.ts';
import {mountAdmin} from '../src/presentation/mount-admin.ts';

const check=(condition,message)=>{if(!condition)throw new Error(message);};
const equal=(actual,expected,message)=>check(actual===expected,`${message}: ${String(actual)} !== ${String(expected)}`);
const wait=async(predicate,message)=>{for(let index=0;index<200;index++){if(predicate())return;await new Promise(resolve=>setTimeout(resolve,5));}throw new Error(message);};
const debt={outstandingDebt:'300',effectiveMasterDebtThreshold:'1000',individualThreshold:null,thresholdSource:'global',cashAvailable:true,mode:'cash_and_noncash',currency:'THB'};
const masterA='master-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',masterB='master-bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const request=(id,masterId,chatId,status='requested')=>({id,masterId,masterName:'Same name',amount:'100',agreedAmount:null,agreementId:null,status,method:null,requestedAt:1796700000,supportChatId:chatId,receiptId:null});
const requests=[request('request-a1',masterA,'chat-a1'),request('request-a2',masterA,'chat-a2'),request('request-b1',masterB,'chat-b1'),request('request-a3',masterA,'chat-a3','closed')];
const record=value=>({id:`repayment:${value.id}`,kind:'repayment',jobId:null,amount:value.amount,at:value.requestedAt,beneficiaryId:value.masterId,repayment:value,state:value.status,attempts:[],receipt:null});
const dialog=value=>({id:value.supportChatId,context:'support',mode:value.status==='closed'?'closed':'support',jobId:null,masterId:null,basis:'repayment',basisId:value.id,userRole:'master',counterpartId:value.masterId,counterpartName:value.masterName,canSend:value.status!=='closed',canPhoto:false,canClose:value.status!=='closed',canTerminate:false,closedAt:value.status==='closed'?1796700001:null,lastMessageAt:null,deadline:null,reminderAt:null,languageNotice:null});
const fixture=(role='superadmin',permissions={})=>{
  const controls={capabilities:{catalog:false,policy:false,support:true,finance:true,settingsAdmitted:false,audit:false,administration:false,resolution:false,...permissions},override:null,overviewOverride:null,omit:null,hold:null,queries:[],commands:[],checkpoints:[]};
  const api={open(){},async query(input){controls.queries.push(input);
    if(input.type==='session')return {type:'session',userId:'employee',role:'admin',administrativeLevel:role,capabilities:{...controls.capabilities}};
    if(input.type==='dialogs')return {type:'dialogs',dialogs:[...requests.map(dialog),{...dialog(requests[0]),id:'contact-chat',basis:'contact',basisId:'contact-request',userRole:'client'}]};
    if(input.type==='support_requests')return {type:'support_requests',requests:[]};
    if(input.type==='chat_history')return {type:'chat_history',messages:[]};
    if(input.type==='repayment'){
      if(controls.hold)await controls.hold;
      if(!controls.capabilities.finance)throw new ApiClientFailure('api','Forbidden');
      const value=requests.find(value=>value.id===input.requestId);if(!value)throw new ApiClientFailure('api','NotFound');
      if(controls.override instanceof Error)throw controls.override;
      return {type:'repayment',request:controls.override??value};
    }
    if(input.type==='financial_overview'){
      if(!controls.capabilities.finance)throw new ApiClientFailure('api','Forbidden');
      return {type:'financial_overview',masterId:input.masterId,masterName:input.masterId?'Same name':null,debt:input.masterId?debt:null,records:requests.filter(value=>(!input.masterId||value.masterId===input.masterId)&&value.id!==controls.omit).map(value=>record(controls.overviewOverride?.id===value.id?controls.overviewOverride:value)),repaymentRoutes:['cash','bank_transfer'],nextCursor:null};
    }
    if(input.type==='administrative_resource'){
      const value=requests.find(value=>value.id===input.id);return {type:'administrative_resource',resource:{kind:'repayment',id:value.id,subjectId:value.masterId,financialRecord:record(value)}};
    }
    throw new Error(`Unexpected query ${input.type}`);
  },async command(value){controls.commands.push(value);throw new Error('Navigation must not execute a command');},async checkpointChat(id,text){controls.checkpoints.push([id,text]);}};
  return {api,controls};
};
const event=(host,type)=>new host.ownerDocument.defaultView.Event(type,{bubbles:true});
const input=(host,selector,value)=>{const field=host.querySelector(selector);check(field,`Missing ${selector}`);field.value=value;field.dispatchEvent(event(host,'input'));};
const click=(host,selector)=>{const control=host.querySelector(selector);check(control&&!control.disabled,`Unavailable ${selector}`);control.click();};
const card=(host,id)=>host.querySelector(`[data-financial-record="repayment:${id}"]`);
const menu=host=>host.querySelector('[data-repayment-select]');
const choices=host=>[...host.querySelectorAll('[data-repayment-choice]')].filter(button=>button.dataset.repaymentChoice);
const selected=host=>host.querySelector('[data-repayment-choice][aria-pressed=true]')?.dataset.repaymentChoice;
const summary=host=>host.querySelector('[data-repayment-summary]');
const available=host=>summary(host)?.getAttribute('aria-disabled')==='false';
const choose=async(host,id)=>{await wait(()=>available(host),'Repayment selector is unavailable');if(!menu(host).open)summary(host).click();const button=choices(host).find(value=>value.dataset.repaymentChoice===id);check(button&&!button.disabled,'Missing exact option');button.click();await wait(()=>card(host,id)&&available(host),`Card ${id} not opened`);};
const openDialog=async(host,id)=>{await wait(()=>host.querySelector(`[data-dialog="${id}"]`),`Missing dialog ${id}`);click(host,`[data-dialog="${id}"]`);await wait(()=>host.querySelector('.conversation-heading')&&!host.querySelector('.conversation-heading button').disabled,`Dialog ${id} not opened`);};
const openFromFinance=async(host,language,id)=>{const value=card(host,id);check(value,'Missing financial card');const control=[...value.querySelectorAll('button')].find(button=>button.textContent===uiText(language,'openSupportChat'));check(control&&!control.disabled,'Missing authorized forward route');control.click();await wait(()=>host.querySelector('[data-go-repayment]')&&!host.querySelector('[data-go-repayment]').disabled,'Missing authorized return route');};
const withMount=async(host,language,role,permissions,run)=>{const {api,controls}=fixture(role,permissions),workspace=new CatalogWorkspace(api,true);const dispose=mountAdmin(host,new LanguageSettings({read:()=>language,write(){}}),workspace);try{await workspace.connect('fixture');await run({controls,workspace});equal(controls.commands.length,0,'Navigation executed a mutation');}finally{dispose();}};

export const scenarios=[];
for(const language of ['ru','en','th']){
  scenarios.push({name:`UI-12 explicit identities, exact selection, empty and one request (${language})`,async run(host){
    const {api,controls}=fixture(),state=new ActivityWorkspace(api);const render=()=>{host.replaceChildren();renderFinance(host,state,language,false);};
    render();equal(available(host),false,'Empty list must be inactive');equal(summary(host).textContent,uiText(language,'noRepaymentRequests'),'Empty label');
    state.requests.set(requests[0].id,requests[0]);render();equal(choices(host).length,1,'One request');equal(summary(host).textContent,uiText(language,'selectRequest'),'Single visible choice label');
    for(const value of requests)state.requests.set(value.id,value);render();equal(choices(host).length,requests.length,'All exact options');
    equal(summary(host).getAttribute('aria-label'),uiText(language,'selectRequest'),'Accessible field label');
    for(const value of requests){const option=choices(host).find(option=>option.dataset.repaymentChoice===value.id);check(option,`Missing ${value.id}`);for(const text of [`${uiText(language,'repaymentMasterName')}: ${value.masterName}`,`${uiText(language,'repaymentMasterId')}: ${value.masterId}`,`${uiText(language,'repaymentRequestId')}: ${value.id}`,`${value.amount} THB`,codeText(language,value.status)])check(option.textContent.includes(text),`Missing ${text}`);}
    summary(host).click();choices(host).find(option=>option.dataset.repaymentChoice==='request-a2').click();await wait(()=>state.finance&&state.selectedRequestId==='request-a2'&&!state.busy,'Exact request selection failed');render();equal(selected(host),'request-a2','Selected request');check(card(host,'request-a2'),'Correct card');check(!card(host,'request-a1'),'Same master request was substituted');
    summary(host).click();click(host,'[data-repayment-choice=""]');await wait(()=>!state.selectedRequestId&&!state.busy,'Clear selection failed');render();check(!host.querySelector('[data-financial-record]'),'Cleared card remained');equal(controls.commands.length,0,'UI-12 mutation');
  }});
  for(const role of ['superadmin','administrator'])scenarios.push({name:`UI-13 bidirectional exact routes, independent drafts and closed history (${language}, ${role})`,async run(host){
    await withMount(host,language,role,{},async({controls})=>{
      click(host,'[data-action=finance]');await wait(()=>choices(host).length===requests.length,'Finance list not loaded');await choose(host,'request-a2');
      input(host,'[data-activity-field=repaymentAmount]','137');await openFromFinance(host,language,'request-a2');equal(host.querySelector('[data-go-repayment]').textContent,uiText(language,'goRepayment'),'Localized return action');
      input(host,'[data-conversation-text]','Unsent independent draft');click(host,'[data-go-repayment]');await wait(()=>card(host,'request-a2'),'Return did not open exact request');equal(selected(host),'request-a2','Return selection');equal(host.querySelector('[data-activity-field=repaymentAmount]').value,'137','Financial draft lost');
      await openFromFinance(host,language,'request-a2');equal(host.querySelector('[data-conversation-text]').value,'Unsent independent draft','Chat draft lost');click(host,'[data-go-repayment]');await wait(()=>card(host,'request-a2'),'Repeated return failed');
      await choose(host,'request-a3');await openFromFinance(host,language,'request-a3');check(!host.querySelector('[data-conversation-text]'),'Closed chat unexpectedly editable');controls.omit='request-a3';click(host,'[data-go-repayment]');await wait(()=>card(host,'request-a3'),'Closed request not restored from direct resource');equal(selected(host),'request-a3','Closed exact selection');check(controls.queries.some(q=>q.type==='administrative_resource'&&q.id==='request-a3'),'Missing direct historical resource read');check(!host.querySelector('[data-financial-record] form'),'Closed request became editable');
      equal(controls.queries.filter(q=>q.type==='repayment').at(-1).requestId,'request-a3','Wrong direct request identity');
    });
  }});
}
scenarios.push({name:'UI-13 permission boundaries: support-only and finance-only, unrelated chat',async run(host){
  await withMount(host,'ru','administrator',{finance:false},async({controls})=>{await openDialog(host,'chat-a2');check(!host.querySelector('[data-go-repayment]'),'Support-only role can navigate to finance');check(!host.querySelector('[data-action=finance]'),'Finance menu exposed');equal(controls.queries.filter(q=>q.type==='repayment').length,0,'Finance request for support-only role');});
  await withMount(host,'ru','administrator',{support:false},async()=>{click(host,'[data-action=finance]');await wait(()=>choices(host).length>1,'No finance options');await choose(host,'request-a2');check(![...card(host,'request-a2').querySelectorAll('button')].some(button=>button.textContent===uiText('ru','openSupportChat')),'Finance-only role can open support');check(!host.querySelector('[data-action=dialogs]'),'Support menu exposed');});
  await withMount(host,'ru','administrator',{},async()=>{await openDialog(host,'contact-chat');check(!host.querySelector('[data-go-repayment]'),'Unrelated support chat has repayment action');});
}});
scenarios.push({name:'UI-13 rejects wrong link, stale authority and failed read without leaving chat',async run(host){
  await withMount(host,'en','administrator',{},async({controls})=>{
    await openDialog(host,'chat-a2');input(host,'[data-conversation-text]','Retain on failed route');
    const denied=async()=>{click(host,'[data-go-repayment]');await wait(()=>host.querySelector('[data-repayment-navigation-status]')?.textContent===uiText('en','accessDenied'),'Missing explicit denial');check(!host.querySelector('[data-financial-record]'),'Denied route opened finance');equal(host.querySelector('[data-conversation-text]').value,'Retain on failed route','Draft lost on denial');};
    controls.override={...requests[1],supportChatId:'chat-a1'};await denied();
    controls.override={...requests[1],masterId:masterB};await denied();
    controls.override=new ApiClientFailure('api','Forbidden');await denied();
    controls.override=null;controls.overviewOverride={...requests[1],supportChatId:'chat-a1'};await denied();controls.overviewOverride=null;
    controls.capabilities.finance=false;await denied();controls.capabilities.finance=true;
    controls.capabilities.support=false;await denied();controls.capabilities.support=true;
    click(host,'[data-go-repayment]');await wait(()=>card(host,'request-a2'),'Recovery failed');
  });
}});
scenarios.push({name:'UI-13 late response cannot change explicitly selected chat or execute mutations',async run(host){
  await withMount(host,'en','administrator',{},async({controls})=>{
    await openDialog(host,'chat-a2');let release;controls.hold=new Promise(resolve=>{release=resolve;});const count=controls.queries.filter(q=>q.type==='repayment').length;
    try{click(host,'[data-go-repayment]');await wait(()=>controls.queries.filter(q=>q.type==='repayment').length===count+1,'Linked request not issued');check(host.querySelector('[data-go-repayment]').disabled,'Duplicate request is not blocked');host.querySelector('[data-go-repayment]').click();equal(controls.queries.filter(q=>q.type==='repayment').length,count+1,'Duplicate query');
      click(host,'.conversation-heading button');await openDialog(host,'chat-b1');release();controls.hold=null;await wait(()=>host.querySelector('[data-go-repayment]')&&!host.querySelector('[data-go-repayment]').disabled,'Previous request did not settle');check(!host.querySelector('[data-financial-record]'),'Late response forced navigation');click(host,'[data-go-repayment]');await wait(()=>card(host,'request-b1'),'Wrong target after late response');
    }finally{release();controls.hold=null;}
  });
}});
scenarios.push({name:'UI-13 cross-master navigation retains independent threshold draft by exact master identity',async run(){
  const {api,controls}=fixture(),state=new ActivityWorkspace(api);
  await state.chooseRequest('request-a2');state.threshold='777';state.thresholdDirty=true;
  equal(await state.chooseRequest('request-b1',{chatId:'chat-b1',masterId:masterB}),true,'Linked second master');equal(state.confirmedMasterId,masterB,'Wrong master');equal(state.thresholdDirty,false,'Other master received first master draft');
  state.threshold='888';state.thresholdDirty=true;
  equal(await state.chooseRequest('request-a1',{chatId:'chat-a1',masterId:masterA}),true,'Linked first master');equal(state.threshold,'777','First draft lost');equal(state.thresholdDirty,true,'First draft became clean');
  await state.chooseRequest('request-b1');equal(state.threshold,'888','Second draft lost');equal(state.confirmedMasterId,masterB,'Second draft assigned to wrong master');
  equal(controls.commands.length,0,'Threshold changed during navigation');state.clear();await state.chooseRequest('request-a2');equal(state.thresholdDirty,false,'Draft survived identity clear');
}});
scenarios.push({name:'UI-12 dropdown geometry and keyboard dismissal in a real browser',async run(host){
  const {api}=fixture(),state=new ActivityWorkspace(api);for(const value of requests)state.requests.set(value.id,value);host.replaceChildren();renderFinance(host,state,'ru',false);
  const root=host.querySelector('.finance-selection'),columns=host.querySelector('.finance-columns'),before=columns.getBoundingClientRect().top;summary(host).click();equal(menu(host).open,true,'Disclosure did not open');
  if(root.getBoundingClientRect().width>0){const box=menu(host).getBoundingClientRect(),list=host.querySelector('.repayment-options').getBoundingClientRect();check(list.left>=box.left-1&&list.right<=box.right+1,'Picker exceeds its column');check(columns.getBoundingClientRect().top===before,'Picker moved finance content');for(const choice of choices(host))check(choice.scrollWidth<=choice.clientWidth+1,'Long identity clipped horizontally');}
  summary(host).dispatchEvent(new host.ownerDocument.defaultView.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));equal(menu(host).open,false,'Escape did not close the list');
  const search=host.querySelector('[data-master-search]'),toggle=search.querySelector('summary');toggle.click();
  const field=search.querySelector('input');
  if(root.getBoundingClientRect().width>0){
    const picker=summary(host).getBoundingClientRect(),panel=search.querySelector('.finance-master-panel').getBoundingClientRect(),form=field.closest('form').getBoundingClientRect(),input=field.getBoundingClientRect(),button=search.querySelector('button[type=submit]').getBoundingClientRect(),label=toggle.getBoundingClientRect(),center=r=>(r.top+r.bottom)/2;
    check(input.width>0&&button.width>0&&input.height>0&&button.height>0,'Master search controls not visible');
    check(label.bottom<=input.top+1,'Master search heading overlaps the input');
    check(columns.getBoundingClientRect().top>=Math.max(picker.bottom,panel.bottom)-1,'Master search overlaps finance content');
    if(menu(host).getBoundingClientRect().left<search.getBoundingClientRect().left){
      check(Math.abs(input.top-picker.top)<=2,'Finance fields are not aligned');
      if(panel.bottom<=picker.bottom+1)equal(columns.getBoundingClientRect().top,before,'Master search unnecessarily moved finance content');
    }
    if(input.width+button.width+8<=form.width+1){
      check(button.left>=input.right+6&&Math.abs(center(button)-center(input))<=2,'Search button must be to the right on the same row');
    }else check(button.top>=input.bottom-1||(button.left>=input.right+6&&Math.abs(center(button)-center(input))<=2),'Search button overlaps input');
    check(input.left>=form.left-1&&button.right<=form.right+1,'Master search controls exceed their container');
  }
  field.dispatchEvent(new host.ownerDocument.defaultView.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));equal(search.open,false,'Escape did not close master search');
}});

scenarios.push({name:'UI-12 visual refinement: compact receipt and independent left history',async run(host){
  for(const language of ['ru','en','th']){
    const {api,controls}=fixture(),state=new ActivityWorkspace(api);
    const value={...requests[0],id:'support-repayment',masterId:'master',masterName:'master',status:'received',agreedAmount:'100',method:'promptpay',agreementId:'agreement',receiptId:'b7829002-9890-440d-878b-398e750ff336'};
    const receipt={id:value.receiptId,publicNumber:'HP-26-00000001',amount:'100',method:'promptpay',at:1796606820,requestId:value.id,masterId:value.masterId,actorId:'super',agreementId:'0bbbb721-74a1-43c3-a0a0-caa41d225618',basisKind:'manual',evidence:'TEST-REPAYMENT-100',channel:'promptpay',reference:'TEST-REPAYMENT-100'};
    const financialRecord={...record(value),receipt};
    const other=record({...value,id:'long-request-'.repeat(8),status:'closed',receiptId:null});
    state.requests.set(value.id,value);state.selectedRequestId=value.id;state.masterId=value.masterId;state.confirmedMasterId=value.masterId;
    state.finance={type:'financial_overview',masterId:value.masterId,masterName:value.masterName,debt:{...debt,outstandingDebt:'200'},records:[financialRecord,other],nextCursor:null,repaymentRoutes:['promptpay']};
    host.replaceChildren();renderFinance(host,state,language,true,()=>{});
    const columns=host.querySelector('.finance-columns'),left=columns.firstElementChild,right=columns.lastElementChild,history=host.querySelector('[data-financial-history]'),form=left.querySelector('[data-threshold]'),item=card(host,value.id),heading=item.querySelector('h3'),amount=heading.nextElementSibling;
    equal(history.parentElement,left,'History must belong to left column');equal(history.previousElementSibling,form,'History must follow threshold form');equal(history.open,false,'History initially collapsed');equal(heading.textContent,`${uiText(language,'receipt')}: ${receipt.publicNumber}`,'Receipt identity');check(history.querySelector(`[data-financial-history-record="${financialRecord.id}"] [data-financial-history-technical]`).textContent.includes(receipt.id),'Internal receipt identity lost');equal(amount.textContent,`${uiText(language,'receivedAmount')}: 100 THB · ${codeText(language,'promptpay')}`,'Receipt amount');
    const before=right.getBoundingClientRect();history.querySelector('summary').click();equal(history.open,true,'History opens');equal(history.querySelectorAll('[data-financial-history-record]').length,2,'History records preserved');
    if(columns.getBoundingClientRect().width>0){
      const style=host.ownerDocument.defaultView.getComputedStyle(heading),gap=parseFloat(style.marginBlockEnd),size=parseFloat(style.fontSize);check(Math.abs(gap-size/2)<.1,'Receipt heading bottom margin is not half an em');
      check(history.scrollWidth<=history.clientWidth+1,'History text overflows its column');
      if(left.getBoundingClientRect().top===right.getBoundingClientRect().top)equal(right.getBoundingClientRect().top,before.top,'Opening history moved right column');
    }
    history.querySelector('summary').click();equal(history.open,false,'History closes');equal(controls.commands.length,0,'Visual controls executed financial command');
    host.replaceChildren();renderFinance(host,state,language,false);check(!host.querySelector('[data-threshold]'),'Threshold permission changed');equal(host.querySelector('[data-financial-history]').parentElement,host.querySelector('.finance-columns').firstElementChild,'History absent without threshold permission');
    state.finance.records=[{...financialRecord,receipt:{...receipt,publicNumber:undefined}}];
    host.replaceChildren();renderFinance(host,state,language,false);
    equal(card(host,value.id).querySelector('h3').textContent,`${uiText(language,'receipt')}: ${uiText(language,'receiptNumberPending')}`,'Missing number implies no access on the selected request');
    equal(host.querySelector('[data-financial-fact=receipt] td').textContent,uiText(language,'receiptNumberPending'),'Missing number implies no access in history');
  }
}});

for(const language of ['ru','en','th']){
  scenarios.push({name:`UI-17 independent financial disclosures, exact phase amounts and pagination (${language})`,async run(host){
    const {api,controls}=fixture(),state=new ActivityWorkspace(api),base={...requests[0],masterId:masterA};
    const requested=record({...base,id:'requested',requestedAt:1796700000,amount:'100'});
    const agreed=record({...base,id:'agreed',requestedAt:1796700001,amount:'100',agreedAmount:'80',status:'agreed',method:'promptpay',agreementId:'agreement'});
    const received={...record({...base,id:'received',requestedAt:1796700002,amount:'100',agreedAmount:'80',status:'received',method:'promptpay',agreementId:'agreement',receiptId:'receipt-id'}),receipt:{id:'receipt-id',publicNumber:'HP-26-00000002',amount:'80',method:'promptpay',at:1796700010,evidence:'evidence',actorId:'super',basisKind:'manual',channel:'promptpay',reference:'R'.repeat(1024),agreementId:'agreement'}};
    const closed=record({...base,id:'closed',requestedAt:1796700003,amount:'100',agreedAmount:'70',status:'closed',method:'cash',agreementId:'closed-agreement'});
    const closedEarly=record({...base,id:'closed-early',requestedAt:1796700004,status:'closed',amount:'90'});
    const transfer={id:'payout:job',kind:'payout',jobId:'job-1',beneficiaryId:masterA,amount:'50',at:1796700005,state:'settled',repayment:null,receipt:null,attempts:[]};
    const all=[transfer,closed,received,requested,closedEarly,agreed];
    state.finance={type:'financial_overview',masterId:null,masterName:null,debt:null,records:all,nextCursor:'next',repaymentRoutes:['promptpay']};
    let loadArgs=null;state.load=async(...args)=>{loadArgs=args;};
    host.replaceChildren();renderFinance(host,state,language,false);
    const history=host.querySelector('[data-financial-history]');history.querySelector('summary').click();
    const entries=[...history.querySelectorAll('[data-financial-history-record]')];
    equal(entries.map(entry=>entry.dataset.financialHistoryRecord).join('|'),[requested,agreed,received,closed,closedEarly,transfer].map(row=>row.id).join('|'),'Chronology of loaded records');
    equal(state.finance.records,all,'Source projection was mutated');
    const row=(id)=>entries.find(entry=>entry.dataset.financialHistoryRecord===id);
    const assertHeading=(entry,key,amount,status)=>{const head=entry.querySelector('summary');check(head.textContent.includes(`${uiText(language,key)}: ${amount} THB`),'Wrong phase amount');check(head.textContent.includes(codeText(language,status)),'Wrong phase status');check(!head.textContent.includes('receipt-id'),'Technical receipt in summary');};
    check(entries.every(entry=>entry.tagName==='DETAILS'&&!entry.open),'Entries must be independently collapsed');
    assertHeading(row(requested.id),'requestedAmount','100','requested');assertHeading(row(agreed.id),'agreedAmount','80','agreed');assertHeading(row(received.id),'receivedAmount','80','received');assertHeading(row(closed.id),'agreedAmount','70','closed');assertHeading(row(closedEarly.id),'requestedAmount','90','closed');assertHeading(row(transfer.id),'amount','50','settled');
    const fact=(entry,key)=>entry.querySelector(`[data-financial-fact="${key}"] td`)?.textContent;
    const technical=entry=>entry.querySelector('[data-financial-history-technical]');
    row(received.id).querySelector('summary').click();equal(row(received.id).open,true,'Receipt disclosure');
    const receivedEntry=row(received.id),receivedTechnical=technical(receivedEntry),primary=receivedEntry.querySelector('.financial-history-details > table');
    check(primary&&[...primary.rows].every(line=>line.cells.length===2&&line.cells[0].tagName==='TH'&&line.cells[0].scope==='row'&&line.cells[1].tagName==='TD'),'Accessible compact fact table');
    equal(receivedTechnical.open,false,'Technical data initially collapsed');equal(receivedTechnical.querySelector('summary').textContent,uiText(language,'technicalData'),'Technical title locale');
    equal(fact(receivedEntry,'requestedAmount'),'100 THB','Original request amount lost');equal(fact(receivedEntry,'agreedAmount'),'80 THB','Agreed amount lost');equal(fact(receivedEntry,'receipt'),received.receipt.publicNumber,'Receipt lost');check(receivedTechnical.textContent.includes(received.receipt.id),'Internal receipt identity lost');equal(fact(receivedEntry,'actor'),'super','Actor lost');
    check(!primary.querySelector('[data-financial-fact="receivingReference"]'),'Technical reference in primary table');
    receivedTechnical.querySelector('summary').click();equal(receivedTechnical.open,true,'Technical disclosure');
    equal(fact(receivedEntry,'operationIdentifier'),received.id,'Operation identity');equal(fact(receivedEntry,'agreementIdentifier'),'agreement','Agreement identity');equal(fact(receivedEntry,'receivingReference'),received.receipt.reference,'Complete reference');equal(fact(receivedEntry,'financeEvidence'),'evidence','Evidence lost');equal(fact(receivedEntry,'receivingChannel'),'promptpay','Channel lost');equal(fact(receivedEntry,'receivingBasis'),codeText(language,'manual'),'Basis lost');
    row(closed.id).querySelector('summary').click();check(row(received.id).open&&row(closed.id).open&&!row(requested.id).open,'Disclosure independence');equal(fact(row(closed.id),'receivedAmount'),uiText(language,'no'),'Closure implies receipt');check(!row(closed.id).querySelector('[data-financial-fact="receipt"]'),'Fake receipt');check(!technical(row(closed.id)).open,'Technical disclosure shared across rows');
    if(history.getBoundingClientRect().width>0){check(history.scrollWidth<=history.clientWidth+1,'Expanded reference overflows history');for(const table of receivedEntry.querySelectorAll('table'))check(table.scrollWidth<=table.clientWidth+1,'Fact table overflow');}
    receivedTechnical.querySelector('summary').click();check(!receivedTechnical.open&&receivedEntry.open&&row(closed.id).open,'Technical close changed outer disclosures');
    row(received.id).querySelector('summary').click();check(!row(received.id).open&&row(closed.id).open,'Independent closing');
    const more=history.querySelector('[data-audit-action=loadMore]');check(more&&!more.disabled,'Missing pagination');more.click();equal(loadArgs?.join('|'),'finance|true','Pagination changed');equal(controls.commands.length,0,'History mutated finance');
  }});
}
scenarios.push({name:'UI-17 stable disclosure and focus after refreshed record order',async run(host){
  await withMount(host,'ru','administrator',{},async({controls})=>{
    click(host,'[data-action=finance]');await wait(()=>host.querySelectorAll('[data-financial-history-record]').length===requests.length&&!host.querySelector('[data-repayment-summary]')?.getAttribute('aria-disabled')?.includes('true'),'Finance history not loaded');
    const history=()=>host.querySelector('[data-financial-history]'),first=()=>host.querySelector('[data-financial-history-record="repayment:request-a1"]'),other=()=>host.querySelector('[data-financial-history-record="repayment:request-a2"]');
    history().querySelector('summary').click();first().querySelector('summary').click();first().querySelector('[data-financial-history-technical] > summary').click();first().querySelector('[data-financial-history-technical] > summary').focus({preventScroll:true});
    controls.overviewOverride={...requests[0],requestedAt:requests[0].requestedAt+120,amount:'125'};
    click(host,'[data-action=refresh]');await wait(()=>first()?.querySelector('summary')?.textContent.includes('125 THB'),'Refresh did not update record');
    check(history().open&&first().open&&!other().open,'Open record identity lost during refresh');check(first().querySelector('[data-financial-history-technical]').open&&!other().querySelector('[data-financial-history-technical]').open,'Technical disclosure identity lost during refresh');equal(host.ownerDocument.activeElement,first().querySelector('[data-financial-history-technical] > summary'),'Focused technical disclosure lost on refresh');equal([...history().querySelectorAll('[data-financial-history-record]')].at(-1),first(),'Refreshed chronology');
  });
}});
