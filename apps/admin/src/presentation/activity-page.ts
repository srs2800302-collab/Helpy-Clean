import {codeText,uiText,type Language,type UiKey} from '@helpy/contracts';
import type {ActivityWorkspace} from '../application/activity-workspace.ts';
import type {AdministrationWorkspace} from '../application/administration-workspace.ts';
import {renderAdministration} from './administration-page.ts';
import {renderFinance} from './finance-page.ts';
import type {ConversationWorkspace} from '../application/conversation-workspace.ts';
import {renderRequestCard} from './request-card.ts';
import {compactTime,pagination} from './view-format.ts';
import {renderPrivatePhoto,synchronizePrivatePhotos} from './private-photo.ts';
import {appendActionStatus} from './action-status.ts';
import {liveControl} from './stable-controls.ts';

export function renderActivity(root:HTMLElement,state:ActivityWorkspace,language:Language,page:'finance'|'inbox',canThreshold:boolean,openSupport?:((id:string)=>void),options?:{administration?:AdministrationWorkspace;conversations?:ConversationWorkspace;supervisor:boolean;finance:boolean;support:boolean;resolution:boolean;goFinance:(id:string)=>void}):void{
  const document=root.ownerDocument,t=(key:UiKey)=>uiText(language,key),node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='')=>{const value=document.createElement(tag);value.textContent=text;return value;};
  options?.conversations?.presentInspection(page==='inbox'?state.resource?.inspection:undefined);
  if(options?.conversations)synchronizePrivatePhotos(root,options.conversations.photos);
  const button=(key:UiKey,action:()=>void,parent=root)=>{const control=node('button',t(key));control.type='button';control.disabled=state.busy||Boolean(state.pending);control.dataset.activityAction=key;control.onclick=action;parent.append(control);return control;};
  appendActionStatus(root,language,state.busy?'loading':state.status??(page==='inbox'&&!state.inbox&&!state.readErrors.has('platform_inbox')?'loading':null),['loading','saved','unsaved','conflict','mutationUncertain','loadFailed','accessDenied','invalidInput']);
  if(state.pending){root.append(node('p',t('mutationUncertain')));button('retry',()=>{void state.retry();}).disabled=state.busy;}
  for(const [operation,error] of state.readErrors){const status=appendActionStatus(root,language,error.status);status.dataset.readOperation=operation;status.dataset.errorCode=error.code;status.append(document.createTextNode(` · ${operation}: ${codeText(language,error.code)}`));}
  if(page==='finance'){renderFinance(root,state,language,canThreshold,openSupport);return;}
  const layout=node('section');layout.className='inbox-columns';const feed=node('section'),personal=node('aside');layout.append(feed,personal);root.append(layout);
  if(options?.supervisor){const filters=node('form');filters.className='inbox-filters';
    for(const mode of ['mine','staff']){const control=button(mode==='mine'?'mineInbox':'staffInbox',()=>state.setInboxFilter({audience:mode,employeeId:null}),filters);control.disabled=Boolean(state.pending);if(state.inboxFilter.audience===mode)control.setAttribute('aria-current','page');}
    if(state.inboxFilter.audience==='staff'){const label=node('label',t('employees')),select=node('select');select.dataset.inboxField='employeeId';const all=node('option',t('all'));all.value='';select.append(all);for(const employee of new Set([...(state.inbox?.employees??[]),...(state.inboxFilter.employeeId?[state.inboxFilter.employeeId]:[])])){const option=node('option',employee);option.value=employee;select.append(option);}select.value=state.inboxFilter.employeeId??'';select.onchange=()=>state.setInboxFilter({employeeId:liveControl(select).value||null});label.append(select);filters.append(label);}
    const typeLabel=node('label',t('operationType')),types=node('select');typeLabel.className='inbox-operation-type';types.dataset.inboxField='eventType';const all=node('option',t('all'));all.value='';types.append(all);for(const type of state.inboxEventTypes){const option=node('option',codeText(language,type));option.value=type;types.append(option);}types.value=state.inboxFilter.eventType??'';types.onchange=()=>state.setInboxFilter({eventType:liveControl(types).value||null});typeLabel.append(types);filters.append(typeLabel);
    const period=node('div');period.className='inbox-period';filters.append(period);
    for(const key of ['from','to'] as const){const label=node('label',t(key==='from'?'periodFrom':'periodTo')),input=node('input');input.type='datetime-local';input.dataset.inboxField=key;input.step='1';input.value=state.inboxFilter[key]===undefined?'':(()=>{const date=new Date(state.inboxFilter[key]!*1000);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,19);})();input.onchange=()=>{const raw=liveControl(input).value,value=raw?Date.parse(raw)/1000:undefined;if(value===undefined||Number.isSafeInteger(value))state.setInboxFilter({[key]:value});};label.append(input);period.append(label);}
    const label=node('label',t('needsAction')),action=node('input');action.type='checkbox';action.checked=state.inboxFilter.needsAction;action.dataset.inboxField='needsAction';action.onchange=()=>state.setInboxFilter({needsAction:liveControl(action).checked});label.prepend(action);period.append(label);feed.append(filters);
  }
  if(state.inbox&&!state.inbox.events.length&&!state.inbox.messages.length)feed.append(node('p',t('noRecords')));
  const timeline=[...(state.inbox?.events??[]).map(event=>({key:`event:${event.id}`,at:event.at,event})),
    ...(state.inbox?.messages??[]).map(message=>({key:`message:${message.id}`,at:message.at,message}))]
    .sort((a,b)=>b.at-a.at||(a.key<b.key?1:a.key>b.key?-1:0));
  const localTime=compactTime;
  const detail=(parent:HTMLElement)=>{const value=state.resource;if(!value)return;const card=node('section');card.dataset.inboxResource=value.id;parent.append(card);
    const canOpen=Boolean(value.chatId&&openSupport)||Boolean(options?.support&&!value.chatId&&['contact','repayment'].includes(value.kind)&&['pending','requested','agreed'].includes(value.state));
    const open=()=>{if(value.chatId&&openSupport)openSupport(value.chatId);else if(canOpen)void state.execute({type:'support',id:crypto.randomUUID(),userId:value.subjectId,userRole:value.userRole==='master'?'master':'client',basis:value.kind==='contact'?'contact':'repayment',basisId:value.id});};
    if(value.supportRequest&&options?.conversations){options.conversations.presentRequest(value.supportRequest);renderRequestCard(root,card,value.supportRequest,options.conversations,language,canOpen?open:undefined);}
    else if(value.repaymentRequest){const request=value.repaymentRequest,financial=value.financialRecord?.repayment;const header=node('header');header.className='record-heading';header.append(node('strong',`${t('professional')} · ${request.masterName??''} · ID: ${request.masterId}`),node('time',compactTime(request.requestedAt)));card.append(header,node('p',`${t('repayment')} · ${codeText(language,request.status)}`),node('p',`${t('requestedAmount')}: ${request.amount} THB`));if(financial?.agreedAmount!=null)card.append(node('p',`${t('agreedAmount')}: ${financial.agreedAmount} THB · ${codeText(language,financial.method??'')}`));const receipt=value.financialRecord?.receipt;if(receipt)card.append(node('p',`${t('receivedAmount')}: ${receipt.amount} THB · ${t('receipt')}: ${receipt.id}`));if(canOpen)button('openSupportChat',open,card);}
    else if(value.feedback){card.append(node('strong',`${codeText(language,'feedback')} · ID: ${value.feedback.authorId}`),node('time',compactTime(value.feedback.at)),node('p',value.feedback.original));}
    else if(value.inspection){const source=value.inspection;card.dataset.resolutionInspection=source.caseId;
       card.append(node('strong',`${t('inspectCase')} · ID: ${source.caseId}`),node('p',`${t('jobIdentifier')}: ${source.jobId} · ${t('amount')}: ${source.financial.fap} THB`),node('p',source.snapshot.publicAddress),node('p',source.snapshot.address));
       const financial=node('section');financial.dataset.inspectionFinancial='';
       financial.append(node('p',`${t('paymentMethod')}: ${source.payment.method?codeText(language,source.payment.method):t('noSamples')} · ${t('fundsState')}: ${codeText(language,source.funds)}`));
       for(const [key,label] of [['commission','policyCommission'],['mutualCancellationFee','policyMutualCancellationFee'],['falseCallFee','policyFalseCallFee'],['falseCallMasterShare','policyFalseCallMasterShare']] as const){const rate=source.financial[key];financial.append(node('p',`${t(label)}: ${rate.numerator}/${rate.denominator}`));}
       if(source.payment.operationId)financial.append(node('p',`${t('operationIdentifier')}: ${source.payment.operationId} · ${source.payment.amount} THB · ${codeText(language,source.payment.status??'')}`));card.append(financial);
       const cancellation=source.cancellation;
       if(cancellation){const section=node('section');section.dataset.inspectionCancellation=cancellation.id;
         section.append(node('p',`${t('cancellationClassification')}: ${codeText(language,cancellation.classification)}`),node('p',`${t('remainingWork')}: ID: ${cancellation.initiator} · ${cancellation.remainingWork||t('noSamples')}`));
         const response=cancellation.response;
          if(response){const answer=(value:boolean|null)=>value===null?t('noSamples'):t(value?'yes':'no');section.append(node('p',`${t('remainingWork')}: ID: ${response.actorId} · ${response.remainingWork||t('noSamples')}`),node('p',`${t('workStopped')}: ${answer(response.workStopped)} · ${t('financialConsent')}: ${answer(response.financialConsent)}`),node('p',`${t('relatedRecords').replace('{count}',String(response.evidence.length))}: ${response.evidence.join(', ')||t('noSamples')}`));}
         else section.append(node('p',t('noCancellationResponse')));card.append(section);
       }
      const scope=node('details');scope.append(node('summary',t('technicalData')));for(const item of source.snapshot.items){scope.append(node('p',`ID: ${item.entityId} · ${item.scenarioId}`));for(const [key,answer]of Object.entries(item.answers))scope.append(node('p',`ID: ${key}: ${Array.isArray(answer)?answer.join(' × '):answer}`));}card.append(scope);
      for(const material of source.materials)card.append(node('p',`${compactTime(material.at)} · ID: ${material.actorId}`),node('p',[material.reason,material.explanation].filter(Boolean).join(' · ')));
       for(const message of source.messages)card.append(node('p',`${compactTime(message.at)} · ID: ${message.authorId}`),node('p',message.original));
        for(const evidence of source.evidence){const material=node('section');material.dataset.inspectionEvidence=evidence.id;material.append(node('p',`${t('relatedRecords').replace('{count}','1')}: ${evidence.id} · ${codeText(language,evidence.actorRole)} · ID: ${evidence.actorId} · ${compactTime(evidence.at)}`),node('p',evidence.explanation));card.append(material);}
       if(options?.conversations)for(const id of new Set([...source.snapshot.photoIds,...source.materials.flatMap(material=>material.photoIds),...source.messages.flatMap(message=>message.photoIds),...source.evidence.flatMap(material=>material.photoIds)]))renderPrivatePhoto(root,card,id,options.conversations,language);
      const technical=node('details');technical.append(node('summary',t('technicalData')),node('p',`${t('version')}: ${source.snapshot.catalogKey} · ${source.financial.policyVersion}`),node('p',`${t('operationIdentifier')}: ${source.inspectionId}`));card.append(technical);
    }
    else {card.append(node('p',`${codeText(language,value.kind)} · ${value.subjectId} · ${codeText(language,value.state)}`));if(canOpen)button('openSupportChat',open,card);}
    if(value.deadline!==null){const deadline=node('p');deadline.dataset.deadline=String(value.deadline);deadline.append(node('span',t('deadlineRemaining')+': '),node('time',compactTime(value.deadline)));card.append(deadline);}
    if(value.kind==='repayment'&&options?.finance)button('finance',()=>options.goFinance(value.id),card);
    if(value.caseId&&options?.resolution)button('inspectCase',()=>{void state.execute({type:'inspect_resolution',caseId:value.caseId!});},card);
  };
  for(const entry of timeline){
    if('message'in entry){const message=entry.message,row=node('article');row.dataset.inboxMessage=message.id;
      row.append(node('h3',t('supportTeam')),node('time',localTime(message.at)),node('p',message.original));feed.append(row);continue;}
    const event=entry.event;const row=node('article');row.dataset.inboxEvent=event.id;const header=node('header');header.className='record-heading';header.append(node('h3',codeText(language,event.type)),node('time',compactTime(event.at)));row.append(header);
    if(event.status)row.append(node('p',codeText(language,event.status)));
    const directChat=event.resource?.kind==='support'&&event.resource.available!==false&&Boolean(openSupport);
    const contactChat=event.resource?.kind==='contact'&&event.resource.available!==false&&Boolean(openSupport);
    const openedContact=contactChat&&state.resourceEventId===event.id&&state.resource?.state==='opened'&&Boolean(state.resource.chatId);
    const technicalContact=contactChat&&!event.actionRequired;
    if(event.resource){const resource=event.resource;if(resource.authorId)row.append(node('p',`${resource.authorRole?codeText(language,resource.authorRole):''} · ${resource.authorName??''} · ID: ${resource.authorId}`));if(resource.amount)row.append(node('p',`${t('requestedAmount')}: ${resource.amount} THB`));const label=resource.jobLabels?.find(label=>label.locale===language)?.text;if(label)row.append(node('p',label));if(resource.available===false)row.append(node('p',t('accessUnavailable')));else{
      const open=button(event.actionRequired?'reviewRequest':'openRequest',()=>{
        if(contactChat&&event.actionRequired&&state.resourceEventId===event.id&&!openedContact){state.clearResource();state.refreshView();}
        else if(directChat||contactChat){
          void state.openResource(resource.kind,resource.id,event.id).then(value=>{
            if(state.resourceEventId!==event.id||!value?.chatId)return;
            if(directChat?value.chatId===resource.id:value.state==='opened')openSupport?.(value.chatId);
          });
        }else if(state.resourceEventId===event.id){state.clearResource();state.refreshView();}
        else void state.openResource(resource.kind,resource.id,event.id);
      },row);if(!directChat&&!technicalContact)open.setAttribute('aria-expanded',String(state.resourceEventId===event.id));
    }}
    if(event.deliveries.length||options?.supervisor||directChat||technicalContact||openedContact){const technical=node('details');technical.dataset.inboxTechnical=event.id;const summary=node('summary',t('technicalData'));technical.append(summary);for(const delivery of event.deliveries){const status=node('p',`${t('recipient')}: ${delivery.recipientId??''} · ${codeText(language,delivery.channel)} · ${codeText(language,delivery.status)} · ${delivery.attempt}${delivery.resultAt?' · '+compactTime(delivery.resultAt):''}`);status.dataset.delivery=delivery.id;technical.append(status);}if(options?.supervisor){technical.append(node('p',`${t('recipient')}: ${event.recipients?.join(', ')??''}`));if(event.processedBy)technical.append(node('p',`${t('processedBy')}: ${event.processedBy} · ${event.processedAt?compactTime(event.processedAt):''}`));}
      if((directChat||technicalContact||openedContact)&&event.resource){const resource=event.resource;summary.onclick=click=>{if(!technical.open&&state.resourceEventId!==event.id){click.preventDefault();technical.open=true;void state.openResource(resource.kind,resource.id,event.id);}};if(state.resourceEventId===event.id&&(directChat||openedContact))detail(technical);}
      row.append(technical);}
    if(!directChat&&!openedContact&&state.resourceEventId===event.id)detail(row);
    feed.append(row);
  }
  if(state.inbox)pagination(feed,language,timeline.length,state.inbox.nextCursor?()=>{void state.load('inbox',true);}:null,state.busy);
  if(state.resource&&!state.resourceEventId)detail(feed);
  if(options?.administration)renderAdministration(personal,options.administration,language,true);
}
