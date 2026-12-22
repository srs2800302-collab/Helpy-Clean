import {codeText,languageName,modelFields,uiText,type Language,type UiKey} from '@helpy/contracts';
import type {AuditWorkspace} from '../application/audit-workspace.ts';
import {policyFieldDefinitions} from './system-settings-page.ts';
import {durationUnit,exactFraction,parseExact,retentionUnit} from './policy-format.ts';
import {compactTime,pagination} from './view-format.ts';
import {liveControl} from './stable-controls.ts';
import {appendActionStatus} from './action-status.ts';

export function renderAudit(root:HTMLElement,state:AuditWorkspace,language:Language):void{
  const document=root.ownerDocument,t=(key:UiKey)=>uiText(language,key),node=<K extends keyof HTMLElementTagNameMap>(tag:K,text='')=>{const value=document.createElement(tag);value.textContent=text;return value;};
  const exactTime=(at:number)=>`${new Date(at*1000).toLocaleString(language)} · ${new Date(at*1000).toISOString()}`;
  const rowTime=(at:number,sequence:number,precise=false)=>{
    const stamp=node('span');stamp.className='record-timestamp';
    const time=node('time',compactTime(at)+(precise?`:${String(new Date(at*1000).getSeconds()).padStart(2,'0')}`:''));
    time.dateTime=new Date(at*1000).toISOString();time.title=exactTime(at);
    stamp.append(time,node('small',`#${sequence}`));return stamp;
  };
  const button=(key:UiKey,action:()=>void,parent=root)=>{const control=node('button',t(key));control.type='button';control.disabled=state.busy;control.dataset.auditAction=key;control.onclick=action;parent.append(control);return control;};
  const notice=appendActionStatus(root,language,state.busy?'loading':state.status??(state.dirty?'applyFilters':null),['loading','applyFilters','invalidInput','loadFailed','accessDenied']);
  if(!state.busy&&!state.status)notice.dataset.state='neutral';
  button('auditLog',()=>state.select('audit')).setAttribute('aria-current',state.mode==='audit'?'page':'false');button('technicalDiagnostics',()=>state.select('diagnostics')).setAttribute('aria-current',state.mode==='diagnostics'?'page':'false');
  const edited=(field:keyof AuditWorkspace['filter'],value:string)=>{state.edit(field,value);liveControl(notice).textContent=t(state.busy?'loading':'applyFilters');liveControl(notice).dataset.state='neutral';for(const button of root.querySelectorAll<HTMLButtonElement>('[data-audit-action="loadMore"]'))button.disabled=true;};
  const form=node('form');form.dataset.auditFilter='';
  const input=(field:keyof AuditWorkspace['filter'],label:UiKey,type='text')=>{const wrapper=node('label',field==='identifier'?'':t(label)),control=node('input');control.type=type;if(type==='datetime-local')control.step='1';control.value=state.filter[field];control.dataset.auditField=field;control.oninput=()=>edited(field,liveControl(control).value);control.onchange=()=>{void state.load();};if(field==='identifier'){
    control.placeholder=t('searchById');control.setAttribute('aria-label',t(label));control.title=t(state.mode==='audit'?'auditIdentifierHelp':'diagnosticIdentifierHelp');
  }wrapper.append(control);if(field==='identifier'&&state.related){const clear=button('cancel',()=>{void state.clearRelated();},wrapper);clear.textContent='×';clear.setAttribute('aria-label',t('cancel'));}form.append(wrapper);};
  input('from','periodFrom','datetime-local');input('to','periodTo','datetime-local');input('identifier',state.mode==='audit'?'auditIdentifier':'diagnosticIdentifier','search');
  const select=(field:'operation'|'status',label:UiKey,values:readonly string[])=>{const wrapper=node('label',t(label)),control=node('select');control.dataset.auditField=field;const all=node('option',t('all'));all.value='';control.append(all);for(const value of new Set([...values,...(state.filter[field]?[state.filter[field]]:[])])){const option=node('option',codeText(language,value));option.value=value;control.append(option);}control.value=state.filter[field];control.onchange=()=>{edited(field,liveControl(control).value);void state.load();};wrapper.append(control);form.append(wrapper);};
  select('operation',state.mode==='audit'?'operationType':'systemComponent',state.mode==='audit'?state.audit?.operations??[]:modelFields.DiagnosticEntryView.category.slice(5).split('|'));select('status','resultStatus',(state.mode==='audit'?modelFields.AuditRecordView.status:modelFields.DiagnosticEntryView.outcome).slice(5).split('|'));
  form.onsubmit=event=>{event.preventDefault();void state.load();};root.append(form);
  const copy=(value:string,parent:HTMLElement)=>{const feedback=node('span');feedback.className='copy-feedback';feedback.setAttribute('role','status');const control=button('copyIdentifier',()=>{void(async()=>{try{if(!document.defaultView!.navigator.clipboard)throw new Error();await document.defaultView!.navigator.clipboard.writeText(value);feedback.dataset.state='success';feedback.textContent=t('copied');}catch{feedback.dataset.state='error';feedback.textContent=t('copyFailed');}})();},parent);control.textContent='⧉';control.className='copy-icon';control.setAttribute('aria-label',t('copyIdentifier'));control.dataset.copyIdentifier=value;parent.append(feedback);};
  const valueText=(field:string,value:string|null):string=>{
    if(value===null)return t('noSamples');const kind=modelFields.PolicyConfiguration[field as keyof typeof modelFields.PolicyConfiguration]?.replace('optional:','');
    if(kind==='@ExactRate'){const ratio=parseExact(value);return ratio?exactFraction(ratio.numerator*100n,ratio.denominator)+' %':value;}
    if(kind==='@RetentionPeriod'){const match=/^(\d+) (seconds|days|years)$/.exec(value);if(match){const unit=match[2]==='years'?'years':'days',count=match[2]==='seconds'?exactFraction(BigInt(match[1]!),86400n):match[1]!;return count+' '+retentionUnit(language,unit,count);}}
    if(kind==='boolean'||['Active','SettingsEnabled','initialAutoClose'].includes(field))return t(value==='true'?'yes':'no');
    if(field==='effectiveAt'&&/^\d+$/.test(value))return compactTime(Number(value));
    if(field==='thresholdSource')return t(value==='individual'?'individualSource':'globalSource');
    if(field==='locales')return value.split(',').map(locale=>{const code=locale.trim();return code==='th'||code==='ru'||code==='en'?languageName(code):code;}).join(', ');
    const durationFields=['initialDuration','repeatDurations','repeatFloor','negotiationFirstReminder','negotiationRepeatReminder','paymentSelectionTimeout','providerConfirmation','cancellationResponse','cancellationReminder','inactivityFirstReminder','inactivityRepeatReminder','inactivityThreshold'];
    if(durationFields.includes(field)&&/^\d+(?:,\s*\d+)*$/.test(value))return value.split(',').map(raw=>{const seconds=BigInt(raw.trim()),unit=seconds%3600n===0n?'hours':'minutes',amount=exactFraction(seconds,unit==='hours'?3600n:60n);return amount+' '+durationUnit(language,unit,amount);}).join(' / ');
    if(['clientPaymentRoutes','masterPayoutRoutes','repaymentRoutes','Permissions'].includes(field))return value.split(',').map(value=>codeText(language,value.trim())).join(', ');
    if(kind==='money'||field==='individualDebtThreshold')return value+' THB';return value;
  };
  if(state.mode==='audit'){
    if(state.audit){const summary=state.audit.summary,panel=node('details');panel.className='audit-summary';panel.append(node('summary',t('periodMetrics')));const metric=(key:UiKey,total:number,samples:number)=>`${t(key)}: ${samples?new Intl.NumberFormat(language,{maximumFractionDigits:2}).format(total/samples)+' '+t('seconds')+' · '+t('sampleCount')+': '+samples:t('noSamples')}`;if(state.appliedPeriod)panel.append(node('p',`${t('metricsPeriod')}: ${compactTime(state.appliedPeriod.from)} / ${compactTime(state.appliedPeriod.to)}`));panel.append(node('p',metric('negotiationTime',summary.negotiationTotalSeconds,summary.negotiationSamples)),node('p',metric('cancellationTime',summary.cancellationTotalSeconds,summary.cancellationSamples)));root.append(panel);}
    if(state.related)root.append(node('h2',t('relatedRecords').replace('{count}',String(state.audit?.rows.length??0))));
    for(const row of state.audit?.rows??[]){
      const item=node('details');item.dataset.auditRecord=String(row.sequence);item.dataset.disclosureRevision=String(state.disclosureRevision);const summary=node('summary');summary.className='record-heading';summary.append(rowTime(row.at,row.sequence),node('span',codeText(language,row.type)),node('strong',codeText(language,row.status)));item.append(summary);
      const facts=new Map(row.details?.map(fact=>[fact.field,fact.value])??[]),amounts=node('p');amounts.className='audit-amounts';
      if(facts.has('requestedAmount')){amounts.textContent=[`${t('requestedAmount')}: ${facts.get('requestedAmount')} THB`,`${t('agreedAmount')}: ${facts.has('agreedAmount')?facts.get('agreedAmount')+' THB':'-'}`,`${t('receivedAmount')}: ${facts.has('receivedAmount')?facts.get('receivedAmount')+' THB':t('no')}`].join(' · ');item.append(amounts);}
      const columns=node('div'),subject=node('div'),actor=node('div');columns.className='audit-columns';columns.append(subject,actor);item.append(columns);
      const subjectId=facts.get('professional');if(subjectId)subject.append(node('p',`${t('professional')} · ${facts.get('counterpartName')??''} · ID: ${subjectId}`));
      actor.append(node('p',`${t('actor')}: ${row.role?codeText(language,row.role):t('systemEvent')} · ID: ${row.actorId}`));
      if(row.level)actor.append(node('p',t(row.level==='superadmin'?'superadmin':'administrator')));
      if(facts.has('policyRepaymentRoutes'))subject.append(node('p',`${t('policyRepaymentRoutes')}: ${codeText(language,facts.get('policyRepaymentRoutes')!)}`));
      if(facts.has('receivingBasis'))subject.append(node('p',`${t('receivingBasis')}: ${codeText(language,facts.get('receivingBasis')!)}`));
      for(const field of ['receipt','receivingReference'] as const)if(facts.has(field))actor.append(node('p',`${t(field)}: ${facts.get(field)}`));
      const technical=node('details');technical.dataset.technicalData='';technical.append(node('summary',t('technicalData')));
      for(const [key,value]of [['eventIdentifier',row.id],['operationIdentifier',row.operationId],['subjectIdentifier',row.subjectId],['version',row.policyVersion??'']] as const)if(value)technical.append(node('p',`${t(key)}: ${value}`));technical.append(node('time',exactTime(row.at)));
      const used=new Set(['professional','counterpartName','policyRepaymentRoutes','receivingBasis','receipt','receivingReference','requestedAmount','agreedAmount','receivedAmount','fundsNotReceived','actor']);
      for(const [field,value] of facts)if(!used.has(field))technical.append(node('p',`${t(field as UiKey)}: ${field==='processedAt'?exactTime(Number(value)):value}`));
      if(row.reason)item.append(node('p',`${t('reasonClose')}: ${row.type.includes('repayment')?row.reason:codeText(language,row.reason)}`));
      if(row.changes.length){const table=node('table'),head=node('tr');for(const key of ['parameter','previousValue','newValue'] as const)head.append(node('th',key==='parameter'?t('name'):t(key)));table.append(head);
        for(const change of row.changes){const definition=policyFieldDefinitions[change.field as keyof typeof policyFieldDefinitions];if(change.field==='version'){technical.append(node('p',`${t('version')}: ${change.before??t('noSamples')} / ${change.after??t('noSamples')}`));continue;}
          const label=definition?t(definition.label):change.field==='effectiveAt'?t('effectiveFrom'):change.field==='individualDebtThreshold'?t('individualDebtThreshold'):change.field==='thresholdSource'?t('effectiveDebtThreshold'):codeText(language,change.field),line=node('tr');line.append(node('td',label),node('td',valueText(change.field,change.before)),node('td',valueText(change.field,change.after)));table.append(line);}item.append(table);}
      const footer=node('div');footer.className='record-pagination';footer.append(technical);button('showRelated',()=>{void state.showRelated(row.operationId);},footer);item.append(footer);root.append(item);
    }
    if(state.audit?.rows.length===0)root.append(node('p',t('noRecords')));if(state.audit)pagination(root,language,state.audit.rows.length,state.audit.nextCursor!=null?()=>{void state.load(true);}:null,state.busy||state.dirty);
  }else{
    if(state.diagnostics){const ready=state.diagnostics.readiness,panel=node('section');panel.className='readiness-panel';panel.title=t('capabilityNotice');for(const value of [`${codeText(language,'database')}: ${codeText(language,'read_available')}`,`${t('technicalDiagnostics')}: ${codeText(language,ready.diagnosticSink==='ready'?'read_available':'unavailable')}`,`${codeText(language,'payment')}: ${codeText(language,ready.paymentAdapter)}`,`${codeText(language,'notification_channels')}: ${ready.notificationChannels}`])panel.append(node('span',value));root.append(panel,node('p',`${t('diagnosticsCapacity')}: ${state.diagnostics.capacity??t('accessUnavailable')} · ${t('diagnosticsDropped')}: ${state.diagnostics.dropped}`));}
    for(const {sequence,entry}of state.diagnostics?.entries??[]){const item=node('details');item.dataset.diagnosticRecord=String(sequence);const summary=node('summary');summary.className='record-heading';summary.append(rowTime(entry.at,sequence,true),node('span',codeText(language,entry.category)),node('span',codeText(language,entry.operation)),node('strong',codeText(language,entry.outcome)));item.append(summary);const line=node('p');line.className='diagnostic-identity';line.append(node('span',`${t('correlationId')}: ${entry.correlationId}`));copy(entry.correlationId,line);line.append(node('span',`${t('latencyMs')}: ${entry.durationMs}`));item.append(line);const time=node('time',exactTime(entry.at));time.title=exactTime(entry.at);item.append(time);if(entry.code)item.append(node('p',`${codeText(language,entry.code)} · ${entry.code}`));for(const [key,ref]of [['operationIdentifier',entry.operationRef],['eventIdentifier',entry.eventRef],['attemptIdentifier',entry.attemptRef]] as const)if(ref){const line=node('p',`${t(key)}: ${ref}`);copy(ref,line);item.append(line);}root.append(item);}
    if(state.diagnostics?.entries.length===0)root.append(node('p',t('noRecords')));if(state.diagnostics)pagination(root,language,state.diagnostics.entries.length,state.diagnostics.nextCursor!=null?()=>{void state.load(true);}:null,state.busy||state.dirty);
  }
}
