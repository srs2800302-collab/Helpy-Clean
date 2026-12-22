import {codeText,uiText,type Language,type Models,type UiKey} from '@helpy/contracts';
import type {RepaymentSettings} from '../application/repayment-settings.ts';
import {appendActionStatus} from './action-status.ts';
import {liveControl} from './stable-controls.ts';

export function renderRepaymentSettings(host:HTMLElement,state:RepaymentSettings,language:Language):void{
  const document=host.ownerDocument,t=(key:UiKey)=>uiText(language,key),section=document.createElement('section');section.dataset.repaymentSettings='';const heading=document.createElement('h2');heading.textContent=t('paymentMethods');section.append(heading);host.append(section);
  if(state.readStatus)appendActionStatus(section,language,state.readStatus);
  if(state.readErrorCode){const diagnostic=document.createElement('small');diagnostic.textContent=`repayment_methods: ${state.readErrorCode}`;section.append(diagnostic);}
  if(!state.admitted)return;
  const headings=document.createElement('div');headings.className='repayment-column-headings';for(const key of ['paymentMethods','repaymentDetails','paymentInstruction'] as const){const cell=document.createElement('strong');cell.textContent=t(key);headings.append(cell);}section.append(headings);
  for(const method of ['bank_transfer','promptpay','cash','wallet','card'] as const){
    const form=document.createElement('form'),title=document.createElement('h3');form.dataset.repaymentMethod=method;title.textContent=codeText(language,method);const card=document.createElement('div');card.dataset.control='fields';card.append(title);form.setAttribute('aria-label',title.textContent);form.append(card);section.append(form);
    const details=document.createElement('div');details.className='repayment-settings-details';if(method!=='cash')card.append(details);
    const fields:readonly [keyof Models['RepaymentMethod'],UiKey][]=method==='bank_transfer'?[['recipient','paymentRecipient'],['bank','paymentBank'],['account','paymentAccount'],['instruction','paymentInstruction']]:method==='promptpay'?[['recipient','paymentRecipient'],['promptPayId','paymentPromptPayId'],['qrPng','paymentQr'],['instruction','paymentInstruction']]:method==='cash'?[['instruction','paymentInstruction']]:[['actionUrl','paymentAction'],['instruction','paymentInstruction']];
    const draft=state.drafts.get(method)??{};
    const pending=state.pendingByMethod.get(method),blocked=()=>state.busyMethods.has(method)||state.pendingByMethod.has(method);
    for(const [field,key] of fields){const label=document.createElement('label');label.textContent=t(key);const input=document.createElement(field==='instruction'?'textarea':'input');input.dataset.repaymentSetting=field;input.value=String(draft[field]??'');input.disabled=blocked();input.required=true;
      if(field==='qrPng'){
        const picker=input as HTMLInputElement;picker.type='file';picker.accept='image/png';picker.value='';picker.required=!draft.qrPng;picker.dataset.qrPickerRevision=String(state.qrPickerRevision);
        picker.onchange=()=>{
          const file=liveControl(picker).files?.[0],token=state.beginQrRead(method);
          if(token===null)return;
          if(!file||file.type!=='image/png'||file.size===0||file.size>196608){state.finishQrRead(method,token,null);return;}
          const reader=new FileReader();
          reader.onload=()=>state.finishQrRead(method,token,typeof reader.result==='string'?reader.result:null);
          reader.onerror=reader.onabort=()=>state.finishQrRead(method,token,null);
          try{reader.readAsDataURL(file);}catch{state.finishQrRead(method,token,null);}
        };
      }
      else input.oninput=()=>{state.edit(method,field,liveControl(input).value);liveControl(save).disabled=blocked()||state.qrStatus(method)!==null||!state.dirty.has(method);};
      if(field==='instruction'){
        label.className='repayment-settings-instruction';
        const sizing=document.createElement('span'),mirror=document.createElement('span');
        sizing.className='repayment-instruction-sizing';mirror.dataset.control='instruction-size';mirror.setAttribute('aria-hidden','true');
        mirror.textContent=`${input.value}\n `;input.setAttribute('aria-label',t(key));
        const edit=input.oninput!;input.oninput=event=>{edit.call(input,event);liveControl(mirror).textContent=`${liveControl(input).value}\n `;};
        sizing.append(mirror,input);label.append(sizing);card.append(label);
      }else{label.append(input);details.append(label);}
    }
    const save=document.createElement('button');save.type='submit';save.dataset.control='save';save.textContent=t('saveChanges');save.disabled=blocked()||state.qrStatus(method)!==null||!state.dirty.has(method);card.append(save);
    if(pending){const retry=document.createElement('button');retry.type='button';retry.dataset.control='retry';retry.textContent=t('retry');retry.disabled=state.busyMethods.has(method);retry.onclick=()=>{void state.retry(method);};card.append(retry);}
    if(state.statuses.get(method)==='conflict'||state.qrStatus(method)==='failed'){const reload=document.createElement('button');reload.type='button';reload.dataset.control='reload';reload.textContent=t('reloadServer');reload.disabled=blocked();reload.onclick=()=>{if(!blocked()&&document.defaultView!.confirm(t('confirmReload')))void state.discard(method);};card.append(reload);}
    const qrStatus=state.qrStatus(method);
    appendActionStatus(card,language,qrStatus==='reading'?'loading':qrStatus==='failed'?'invalidInput':state.statuses.get(method));form.onsubmit=event=>{event.preventDefault();void state.save(method);};
    const code=state.errorCodes.get(method);if(code){const diagnostic=document.createElement('small');diagnostic.textContent=`configure_repayment_method/${method}: ${code}`;card.append(diagnostic);}
  }
}
