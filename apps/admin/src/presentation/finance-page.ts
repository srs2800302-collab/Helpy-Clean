import {decimalMoney,codeText,uiText,type Language,type UiKey} from '@helpy/contracts';
import type {ActivityWorkspace} from '../application/activity-workspace.ts';
import {compactTime,compactTimeElement,pagination} from './view-format.ts';
import {liveControl} from './stable-controls.ts';

export function renderFinance(root:HTMLElement,state:ActivityWorkspace,language:Language,canThreshold:boolean,openSupport?:((id:string)=>void)){
  const document=root.ownerDocument,t=(key:UiKey)=>uiText(language,key),node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='')=>{const value=document.createElement(tag);value.textContent=text;return value;};
  const blocked=()=>state.busy||state.pending!==null;
  const button=(key:UiKey,action:()=>void,parent:HTMLElement)=>{const control=node('button',t(key));control.type='button';control.dataset.control=key;control.disabled=blocked();control.onclick=action;parent.append(control);return control;};
  const field=(parent:HTMLElement,key:UiKey,value:string,edit:(value:string)=>void)=>{const label=node('label',t(key)),input=node('input');input.type='text';input.value=value;input.dataset.activityField=key;input.disabled=Boolean(state.pending);input.oninput=()=>edit(liveControl(input).value);if(key==='individualDebtThreshold'){const amount=node('span');amount.className='money-input';amount.append(input,node('span','THB'));label.append(amount);}else label.append(input);parent.append(label);return input;};
  const selection=node('section');selection.className='finance-selection';root.append(selection);
  const picker=node('details');picker.dataset.repaymentSelect='';picker.className='repayment-picker';
  const summary=node('summary');summary.dataset.repaymentSummary='';
  const selectedRequest=state.selectedRequestId?state.requests.get(state.selectedRequestId):undefined;
  const shortDescription=(request:NonNullable<typeof selectedRequest>)=>[request.masterName?`${t('repaymentMasterName')}: ${request.masterName}`:null,`${request.agreedAmount??request.amount} THB`,codeText(language,request.status)].filter(Boolean).join(' · ');
  const identities=(request:NonNullable<typeof selectedRequest>)=>`${t('repaymentMasterId')}: ${request.masterId} · ${t('repaymentRequestId')}: ${request.id}`;
  summary.textContent=selectedRequest?`${shortDescription(selectedRequest)} · ${t('repaymentRequestId')}: ${selectedRequest.id}`:state.requests.size?t('selectRequest'):t('noRepaymentRequests');
  summary.setAttribute('aria-label',selectedRequest?`${t('selectRequest')}: ${summary.textContent}`:t('selectRequest'));
  summary.setAttribute('aria-disabled',String(blocked()||!state.requests.size));summary.onclick=event=>{if(blocked()||!state.requests.size)event.preventDefault();};
  picker.onkeydown=event=>{if(event.key==='Escape'&&liveControl(picker).open){event.preventDefault();liveControl(picker).open=false;liveControl(summary).focus({preventScroll:true});}};picker.append(summary);
  if(state.requests.size){
    const list=node('div');list.className='repayment-options';list.setAttribute('role','group');list.setAttribute('aria-label',t('selectRequest'));
    const choose=(id:string)=>{if(blocked())return;liveControl(picker).open=false;liveControl(summary).focus({preventScroll:true});void state.chooseRequest(id);};
    if(selectedRequest){const clear=button('clearRepaymentSelection',()=>choose(''),list);clear.dataset.repaymentChoice='';}
    for(const request of state.requests.values()){
      const option=node('button');option.type='button';option.dataset.repaymentChoice=request.id;option.disabled=blocked();option.setAttribute('aria-pressed',String(request.id===state.selectedRequestId));
      option.append(node('strong',shortDescription(request)),node('span',identities(request)));option.onclick=()=>choose(request.id);list.append(option);
    }
    picker.append(list);
  }
  selection.append(picker);
  const search=node('details'),searchSummary=node('summary',t('searchMaster')),searchPanel=node('div'),searchForm=node('form');search.dataset.masterSearch='';searchPanel.className='finance-master-panel';search.append(searchSummary,searchPanel);searchPanel.append(searchForm);
  const searchInput=node('input');searchInput.type='search';searchInput.placeholder=t('searchById');searchInput.setAttribute('aria-label',t('searchMaster'));searchInput.value=state.searchText;searchInput.dataset.activityField='searchMaster';searchInput.oninput=()=>{state.searchText=liveControl(searchInput).value;};searchForm.append(searchInput);
  const searchButton=node('button',t('searchMaster'));searchButton.type='submit';searchButton.dataset.control='searchMaster';searchButton.disabled=blocked();searchForm.append(searchButton);
  searchForm.onsubmit=event=>{event.preventDefault();if(!blocked())void state.findMaster();};
  search.onkeydown=event=>{if(event.key==='Escape'&&liveControl(search).open){event.preventDefault();liveControl(search).open=false;liveControl(searchSummary).focus({preventScroll:true});}};
  for(const master of state.masters){const row=node('button',`${master.displayName} · ${master.id}`);row.type='button';row.disabled=blocked();row.dataset.masterChoice=master.id;row.onclick=()=>{state.thresholdDirty=false;state.selectMaster(master.id);liveControl(search).open=false;liveControl(searchSummary).focus({preventScroll:true});void state.load('finance');};searchPanel.append(row);}selection.append(search);
  const columns=node('section');columns.className='finance-columns';root.append(columns);const master=node('section'),requestHost=node('section');columns.append(master,requestHost);
  if(state.finance?.debt&&state.confirmedMasterId){
    const debt=state.finance.debt,id=state.confirmedMasterId;master.append(node('h2',`${t('professional')} · ${state.finance.masterName??''} · ID: ${id}`),node('p',`${t('outstandingDebt')}: ${debt.outstandingDebt} THB`),node('p',`${t('effectiveDebtThreshold')}: ${debt.effectiveMasterDebtThreshold} THB`),node('p',t(debt.thresholdSource==='individual'?'individualSource':debt.thresholdSource==='global'?'globalSource':'accessUnavailable')),node('p',t(debt.cashAvailable?'cashAvailable':'noncashOnly')));
    if(canThreshold){const form=node('form');form.dataset.threshold=id;const save=node('button',t('saveChanges'));
      const valid=()=>!blocked()&&state.thresholdDirty&&state.threshold!==state.finance?.debt?.individualThreshold&&/^(?:0|[1-9][0-9]*)$/.test(state.threshold)&&state.masterId.trim()===id&&state.confirmedMasterId===id;
      field(form,'individualDebtThreshold',state.threshold,value=>{state.threshold=value;state.thresholdDirty=true;liveControl(save).disabled=!valid();}).inputMode='numeric';save.disabled=!valid();save.dataset.control='saveThreshold';form.append(save);form.onsubmit=event=>{event.preventDefault();if(valid())void state.execute({type:'threshold',masterId:id,amount:decimalMoney(state.threshold)});};const inherit=button('useGlobalThreshold',()=>{void state.execute({type:'threshold',masterId:id,amount:null});},form);inherit.disabled ||= debt.individualThreshold===null||debt.individualThreshold===undefined;master.append(form);
    }
  }
  const record=state.finance?.records.find(record=>record.repayment?.id===state.selectedRequestId),request=record?.repayment;
  if(record&&request){
     const item=node('article'),facts=node('div'),actions=node('div');item.dataset.financialRecord=record.id;facts.className='repayment-facts';actions.className='repayment-actions';requestHost.append(item);item.append(node('h2',`${t('repaymentRequestId')}: ${request.id}`),facts);
     const overview=node('p');overview.append(compactTimeElement(document,request.requestedAt),document.createTextNode(` · ${t(request.agreedAmount?'agreedAmount':'requestedAmount')}: ${request.agreedAmount??request.amount} THB`));if(request.method)overview.append(document.createTextNode(` · ${codeText(language,request.method)}`));
     facts.append(overview,node('p',[request.masterName?`${t('repaymentMasterName')}: ${request.masterName}`:null,`${t('repaymentMasterId')}: ${request.masterId}`].filter(Boolean).join(' · ')),node('p',codeText(language,request.status)));
     if(request.agreedAmount)facts.append(node('p',`${t('requestedAmount')}: ${request.amount} THB`));
    if(record.instruction){const instruction=record.instruction,method=instruction.configuration,section=node('section'),copy=node('div');section.dataset.repaymentInstruction=instruction.agreementId;section.append(copy);copy.append(node('h3',t('paymentInstruction')),node('p',`${instruction.amount} ${instruction.currency}`));for(const value of [method.recipient,method.bank,method.account,method.promptPayId,method.instruction].filter(Boolean))copy.append(node('p',value));if(method.qrPng){const image=node('img');image.src=method.qrPng;image.alt=t('paymentQr');image.width=180;section.append(image);}item.append(section);}
    if(request.supportChatId&&openSupport)button('openSupportChat',()=>openSupport(request.supportChatId!),actions);
    const previous=state.drafts.get(record.id),draft=previous?.agreementId===request.agreementId?previous:{amount:request.agreedAmount??request.amount,evidence:'',reason:'',received:false,method:request.method??state.finance?.repaymentRoutes?.[0]??'bank_transfer',agreementId:request.agreementId,channel:request.method??'bank_transfer',closing:false,renegotiating:false};state.drafts.set(record.id,draft);
    if(request.status==='requested'||request.status==='agreed'){
      const form=node('form');form.className='repayment-form';form.dataset.repaymentFormScope=JSON.stringify([request.id,request.status,request.agreementId,request.supportChatId,request.method,request.amount,request.agreedAmount]);item.append(form);
      if(request.status==='requested'||draft.renegotiating){
        const agree=node('button',t('agreeRepayment')),routes=state.finance?.repaymentRoutes??['cash','bank_transfer'];const valid=()=>!blocked()&&Boolean(request.supportChatId)&&/^[1-9][0-9]*$/.test(draft.amount)&&routes.includes(draft.method);
        field(form,'repaymentAmount',draft.amount,value=>{draft.amount=value;liveControl(agree).disabled=!valid();}).inputMode='numeric';const method=node('select');method.dataset.activityField='repaymentMethod';for(const route of routes){const option=node('option',codeText(language,route));option.value=route;method.append(option);}method.value=draft.method;method.disabled=Boolean(state.pending);method.onchange=()=>{draft.method=liveControl(method).value;liveControl(agree).disabled=!valid();};agree.dataset.control='agreeRepayment';form.append(method,agree);agree.disabled=!valid();form.onsubmit=event=>{event.preventDefault();if(valid())void state.execute({type:'agree_repayment',requestId:request.id,amount:decimalMoney(draft.amount),method:draft.method,agreementId:crypto.randomUUID()});};
      }else{
        form.classList.add('repayment-receipt-form');
        const cash=request.method==='cash',receive=node('button',t('receiveRepayment')),valid=()=>!blocked()&&state.canReceive(request)&&Boolean(request.agreementId&&request.agreedAmount&&draft.received&&(cash||draft.channel.trim()&&draft.evidence.trim()));
        if(!cash){field(form,'receivingChannel',draft.channel,value=>{draft.channel=value;liveControl(receive).disabled=!valid();});field(form,'financeEvidence',draft.evidence,value=>{draft.evidence=value;liveControl(receive).disabled=!valid();});}
        const label=node('label',t(cash?'acceptCash':'actuallyReceived')),confirm=node('input');confirm.type='checkbox';confirm.checked=draft.received;confirm.dataset.activityField='received';confirm.disabled=blocked();confirm.onchange=()=>{draft.received=liveControl(confirm).checked;liveControl(receive).disabled=!valid();};receive.dataset.control='receiveRepayment';label.prepend(confirm);form.append(label,receive);receive.disabled=!valid();form.onsubmit=event=>{event.preventDefault();if(valid()&&request.agreedAmount&&request.agreementId)void state.execute({type:'receive_repayment',requestId:request.id,masterId:request.masterId,amount:decimalMoney(request.agreedAmount),receiptId:crypto.randomUUID(),agreementId:request.agreementId,actuallyReceived:true,evidence:cash?'':draft.evidence,...(!cash?{incoming:{channel:draft.channel.trim(),reference:draft.evidence.trim()}}:{})});};
        button('agreeRepayment',()=>{draft.renegotiating=true;state.refreshView();},actions);
      }
      const close=node('details');close.dataset.repaymentClose=request.id;close.open=draft.closing;close.ontoggle=()=>{draft.closing=close.open;};close.append(node('summary',t('closeRepayment')));const closing=node('form'),end=node('button',t('closeRepayment'));field(closing,'reasonClose',draft.reason,value=>{draft.reason=value;end.disabled=blocked()||!value.trim();});end.disabled=blocked()||!draft.reason.trim();closing.append(end);closing.onsubmit=event=>{event.preventDefault();if(!end.disabled)void state.execute({type:'close_repayment',requestId:request.id,reason:draft.reason});};close.append(closing);actions.append(close);
    }
    if(actions.childElementCount)item.append(actions);
    if(record.receipt){const receipt=record.receipt;item.append(node('h3',`${t('receipt')}: ${receipt.publicNumber??t('receiptNumberPending')}`),node('p',`${t('receivedAmount')}: ${receipt.amount} THB · ${codeText(language,receipt.method)}`),node('p',`${receipt.requestId??request.id} · ${receipt.masterId??request.masterId} · ${receipt.actorId??''} · ${receipt.agreementId??request.agreementId??''}`),compactTimeElement(document,receipt.at),node('p',`${t('receivingBasis')}: ${codeText(language,receipt.basisKind??'manual')}`),node('p',`${t('financeEvidence')}: ${receipt.evidence}`),node('p',`${t('receivingChannel')}: ${receipt.channel??''}`),node('p',`${t('receivingReference')}: ${receipt.reference??''}`));}
  }
  const history=node('details');history.dataset.financialHistory='';history.append(node('summary',t('financialHistory')));
  // The API cursor remains ID-based. Order only the loaded projection by operation time.
  const records=[...(state.finance?.records??[])].sort((a,b)=>a.at-b.at||(a.id<b.id?-1:a.id>b.id?1:0));
  for(const row of records){
    const item=node('details');item.dataset.financialHistoryRecord=row.id;
    const request=row.repayment,receipt=row.receipt;
    const amountKey:UiKey=receipt?'receivedAmount':request?(request.agreedAmount!==null?'agreedAmount':'requestedAmount'):'amount';
    const amount=receipt?.amount??request?.agreedAmount??request?.amount??row.amount;
    const heading=node('summary');heading.dataset.financialHistoryHeading='';
    heading.append(node('span',`${compactTime(row.at)} · ${codeText(language,row.kind)} · ${t(amountKey)}: ${amount} THB · `),node('strong',codeText(language,row.state)));
    item.append(heading);
    const details=node('div');details.className='financial-history-details';item.append(details);
    const factTable=()=>{const table=node('table');table.className='financial-history-facts';const body=node('tbody');table.append(body);return {table,body};};
    const primary=factTable(),technical=factTable();
    const fact=(body:HTMLTableSectionElement,key:UiKey,value:string|null|undefined)=>{
      if(value===null||value===undefined||value==='')return;
      const line=node('tr'),label=node('th',t(key));label.scope='row';
      line.dataset.financialFact=key;line.append(label,node('td',value));body.append(line);
    };
    fact(technical.body,'operationIdentifier',row.id);
    if(row.jobId)fact(primary.body,'jobIdentifier',row.jobId);
    if(request){
      fact(primary.body,'repaymentMasterName',request.masterName);
      fact(primary.body,'repaymentMasterId',request.masterId);
      fact(primary.body,'repaymentRequestId',request.id);
      if(amountKey!=='requestedAmount')fact(primary.body,'requestedAmount',`${request.amount} THB`);
      if(request.agreedAmount!==null&&amountKey!=='agreedAmount')fact(primary.body,'agreedAmount',`${request.agreedAmount} THB`);
      if(request.method&&!receipt)fact(primary.body,'paymentMethod',codeText(language,request.method));
      if(request.status==='closed'&&!receipt)fact(primary.body,'receivedAmount',t('no'));
      fact(technical.body,'agreementIdentifier',request.agreementId);
    }else fact(primary.body,'subjectIdentifier',row.beneficiaryId);
    if(receipt){
      fact(primary.body,'paymentMethod',codeText(language,receipt.method));
      fact(primary.body,'receipt',receipt.publicNumber??t('receiptNumberPending'));
      fact(technical.body,'operationIdentifier',receipt.id);
      fact(primary.body,'receivedAt',compactTime(receipt.at));
      fact(primary.body,'actor',receipt.actorId);
      if(receipt.agreementId!==request?.agreementId)fact(technical.body,'agreementIdentifier',receipt.agreementId);
      fact(technical.body,'receivingBasis',receipt.basisKind?codeText(language,receipt.basisKind):null);
      fact(technical.body,'financeEvidence',receipt.evidence);
      fact(technical.body,'receivingChannel',receipt.channel);
      fact(technical.body,'receivingReference',receipt.reference);
    }
    if(primary.body.rows.length)details.append(primary.table);
    if(technical.body.rows.length){
      const disclosure=node('details');disclosure.dataset.financialHistoryTechnical='';
      disclosure.append(node('summary',t('technicalData')),technical.table);details.append(disclosure);
    }
    history.append(item);
  }
  master.append(history);if(state.finance)pagination(history,language,records.length,state.finance.nextCursor?()=>{void state.load('finance',true);}:null,blocked());
}
