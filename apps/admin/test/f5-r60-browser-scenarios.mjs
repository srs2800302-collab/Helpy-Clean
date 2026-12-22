// Served only by the isolated Chrome acceptance harness.
export async function qualifyR60({api,journal,token,check,wait,host,workspace,capture,phase,expected,owner,observed}) {
  const click=key=>{const value=host.querySelector('[data-action="'+key+'"]');check(value,'Missing navigation '+key);value.click();};
  const locale=language=>{const menu=host.querySelector('#interface-language');menu.value=language;menu.dispatchEvent(new Event('change'));};
  const input=(selector,value)=>{const control=host.querySelector(selector);check(control,'Missing field '+selector);control.value=value;control.dispatchEvent(new Event('input',{bubbles:true}));return control;};
  const retryPreference=()=>host.querySelector('[data-notification-settings] [data-notification-action=retry]:not(:disabled)');
  if(phase===15){
    click('systemSettings');await wait(retryPreference);
    const saved=await api.pendingCommands();check(saved.some(value=>value.operationId===expected.operationId&&value.command.type==='preferences'),'Second-stage preference intent was not restored');
    check(!observed.commands.some(value=>value.command.type==='preferences'),'Settings restore sent a preference mutation');
    retryPreference().click();await wait(async()=>!(await api.pendingCommands()).length&&!(await api.query({type:'notification_settings'})).preference?.channels.includes('test-email'));
    check(observed.commands.some(value=>value.operationId===expected.operationId),'Preference retry changed operation ID');await capture('preferences-recovered-en');return {ok:true,phase};
  }
  if(phase===14){
    click('platformInbox');await wait(()=>host.querySelector('[data-admin-action=retry]'));
    const saved=await api.pendingAdministrative();check(saved.length===1&&saved[0].operationId===expected.operationId,'Administrative intent was not restored');
    check(!observed.administrative.some(value=>value.action.action==='email'),'Restore submitted an email mutation');
    host.querySelector('[data-admin-action=retry]').click();await wait(async()=>!(await api.pendingAdministrative()).length&&(await api.query({type:'notification_settings'})).preference?.channels.includes('test-email'));
    check(observed.administrative.some(value=>value.operationId===expected.operationId),'Retry changed the administrative operation');
    await capture('email-recovered-en');
    await api.administration({operationId:crypto.randomUUID(),action:{action:'email',address:'r60-owner@example.invalid',enabled:false}});
    click('systemSettings');const email=()=>host.querySelector('[data-notification-field="channels:test-email"]');await wait(()=>email()&&!email().disabled&&email().checked);email().click();
    const save=()=>host.querySelector('[data-notification-action=saveChanges]:not(:disabled)');await wait(save);
    await fetch('/api/v1/test/drop-next-response',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});save().click();await wait(retryPreference);
    const sent=observed.commands.filter(value=>value.command.type==='preferences'),pending=await api.pendingCommands();check(sent.length===1&&pending.some(value=>value.operationId===sent[0].operationId&&value.command.type==='preferences'),'Second stage did not retain the exact preference intent');
    return {phase,ok:true,operationId:sent[0].operationId};
  }
  check(host.querySelector('[data-access-level]').textContent.includes('Superadmin'),'Header is not confirmed Superadmin');
  const policy=await api.query({type:'admin_policy'}),at=Math.floor(Date.now()/1000),revision=crypto.randomUUID();
  await api.command({operationId:revision,command:{type:'publish_policy',expectedVersion:policy.latestVersion,policy:{...policy.current,version:revision,effectiveAt:at,repaymentRoutes:['cash','bank_transfer','promptpay','wallet','card']}}});
  const master=await token('master'),requestId='r60-visual',chatId='r60-visual-support';
  const userApi=new api.constructor((url,options)=>fetch(url,options));userApi.open(master);
  // Earlier recovery phases require this chat to stay open. Retire it before the new contact.
  await api.command({operationId:crypto.randomUUID(),command:{type:'close_support',chatId:'fixture-support'}});
  const contactId='r79-photo-contact',setId=crypto.randomUUID(),photoId=crypto.randomUUID();
  await userApi.command({operationId:crypto.randomUUID(),command:{type:'prepare_support_attachments',id:setId}});
  const image=await (await fetch('/__f5_test/image')).json(),bytes=Uint8Array.from(atob(image.base64),character=>character.charCodeAt(0));
  await userApi.uploadPhoto(photoId,crypto.randomUUID(),{kind:'support_draft',id:setId},'image/png',bytes);
  await userApi.command({operationId:crypto.randomUUID(),command:{type:'request_support',id:contactId,reason:'SYNTHETIC photo contact for R79',photoIds:[photoId],attachmentSetId:setId}});
  const created=await fetch('/api/v1/commands',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+master},body:JSON.stringify({operationId:crypto.randomUUID(),command:{type:'request_repayment',id:requestId,amount:'50',confirmed:true}})});check((await created.json()).ok,'Master request was not created');
  await api.command({operationId:crypto.randomUUID(),command:{type:'support',id:chatId,userId:'master',userRole:'master',basis:'repayment',basisId:requestId}});
  await api.command({operationId:crypto.randomUUID(),command:{type:'agree_repayment',requestId,amount:'40',method:'promptpay',agreementId:crypto.randomUUID()}});
  for(let i=0;i<18;i++)await api.command({operationId:crypto.randomUUID(),command:{type:'message',id:crypto.randomUUID(),chatId,original:'SYNTHETIC visual history '+i,photoIds:[],sender:'helpy'}});
  // Every implemented administrative page and all three locales, at normal zoom.
  const pages=[['catalogTitle','[data-action=createDraft]'],['systemSettings','[data-policy-field=effectiveAt]'],['finance','[data-repayment-select]'],['platformInbox','[data-inbox-event]'],['auditDiagnostics','[data-audit-filter]'],['administration','[data-admin-action=addEmployee]']];
  for(const [page,ready]of pages){
    click(page);await wait(()=>{const control=host.querySelector(page==='auditDiagnostics'?'[data-audit-action=technicalDiagnostics]':ready);return control&&!control.disabled&&(page!=='finance'||control.querySelector('summary')?.getAttribute('aria-disabled')==='false');});
    if(page==='finance'){const choice=()=>[...host.querySelectorAll('[data-repayment-choice]')].find(button=>button.dataset.repaymentChoice===requestId&&!button.disabled);if(!choice()){host.querySelector('[data-financial-history] [data-audit-action=loadMore]')?.click();await wait(choice);}const picker=host.querySelector('[data-repayment-select]');if(!picker.open)picker.querySelector('summary').click();choice().click();await wait(()=>host.querySelector('[data-financial-record="repayment:'+requestId+'"]')).catch(error=>{throw new Error('Finance selection '+host.querySelector('[data-repayment-summary]')?.textContent+' '+host.textContent.slice(-2000)+' '+error.message);});}
    if(page==='platformInbox'){host.querySelector('[data-activity-action=staffInbox]').click();await wait(()=>host.querySelector('[data-inbox-field=employeeId]')&&host.querySelector('[data-inbox-event]')&&!host.querySelector('[data-activity-action=staffInbox]').disabled);}
    const commands=observed.commands.length;
    for(const language of ['th','ru','en']){locale(language);await new Promise(resolve=>setTimeout(resolve,30));check(!host.querySelector('[data-action="'+page+'"]').disabled,'Navigation blocked');check(document.documentElement.scrollWidth<=innerWidth,'Horizontal overflow '+page+' '+language);check(host.querySelector('[data-action="'+page+'"]').getAttribute('aria-current')==='page','Active navigation missing');
      if(page==='systemSettings'){
        check(host.querySelector('[data-publish-policy]')?.disabled===true,'Clean policy can publish');
        check(host.querySelectorAll('[data-policy-setting]').length===29,'Lost Policy field');
        for(const row of host.querySelectorAll('.policy-control-row:has(select)')){
          const number=row.querySelector('input'),unit=row.querySelector('select');
          if(number&&unit){const a=number.getBoundingClientRect(),b=unit.getBoundingClientRect();check(Math.abs((a.top+a.bottom)-(b.top+b.bottom))<=4,'Number and unit split across rows');}
        }
        const repeats=host.querySelector('[data-policy-setting=repeatDurations]'),row=repeats.querySelector('.policy-control-row'),add=row.querySelector('[data-add-policy-period]'),periods=[...row.querySelectorAll('.policy-repeat-period')];
        check(periods.length>0&&row.lastElementChild===add,'Repeat add control must follow all existing periods');
        const bounds=row.getBoundingClientRect(),rects=periods.map(period=>period.getBoundingClientRect()),plus=add.getBoundingClientRect(),center=r=>(r.top+r.bottom)/2;
        for(const [index,period] of periods.entries()){
          const controls=[...period.querySelectorAll('input,select,button')],boxes=controls.map(control=>control.getBoundingClientRect());
          check(controls.length===3&&boxes.every(box=>box.width>0&&box.height>0),'Repeat period controls missing');
          check(boxes.every((box,i)=>Math.abs(center(box)-center(boxes[0]))<=2&&(i===0||box.left>=boxes[i-1].right-1)),'Repeat period controls overlap or split');
          if(index>0){const prev=rects[index-1],next=rects[index];check(next.top>=prev.bottom-1||(Math.abs(center(next)-center(prev))<=2&&next.left>=prev.right-1),'Repeat periods overlap or reverse order');}
        }
        const last=rects.at(-1);
        check(plus.width>0&&plus.height>0&&plus.left>=bounds.left-1&&plus.right<=bounds.right+1,'Repeat add control exceeds row');
        check(plus.top>=last.bottom-1||(Math.abs(center(plus)-center(last))<=2&&plus.left>=last.right-1),'Repeat add overlaps or precedes final period');
        if(rects.reduce((width,rect)=>width+rect.width,plus.width)+6*periods.length<=bounds.width+1)check(rects.every(rect=>Math.abs(center(rect)-center(plus))<=2)&&plus.left>=last.right-1,'Repeat durations must share one horizontal row when they fit');
      }
      if(page==='finance'){await capture('finance-precheck-'+language);const record=host.querySelector('[data-financial-record="repayment:'+requestId+'"]');check(record.textContent.includes('50 THB')&&record.textContent.includes('40 THB'),'Amounts are conflated');check(!record.querySelector('[data-activity-field=repaymentAmount]'),'Agreed amount is editable in receipt phase');check(host.querySelector('.finance-columns').getBoundingClientRect().bottom<=innerHeight,'Finance work form requires scrolling at 1600x900: '+host.querySelector('.finance-columns').getBoundingClientRect().bottom+' / '+innerHeight);}
      await capture(page.toLowerCase()+'-'+language);
    }check(observed.commands.length===commands,'Locale redisplay sent a command');
    if(page==='auditDiagnostics'){
      const filter=host.querySelector('[data-audit-field=operation]');filter.value='operation:publish_policy';filter.dispatchEvent(new Event('change'));
      await wait(()=>host.querySelector('[data-audit-record]')&&!host.querySelector('[data-audit-field=operation]').disabled);
      host.querySelector('[data-audit-record]').open=true;
      for(const language of ['th','ru','en']){locale(language);await capture('audit-policy-expanded-'+language);}
      host.querySelector('[data-audit-action=showRelated]').click();await wait(()=>host.querySelector('[data-audit-field=identifier]').value!==''&&!host.querySelector('[data-audit-record][open]'));
      const clear=()=>host.querySelector('[data-audit-filter] [data-audit-action=cancel]');await wait(()=>clear()&&!clear().disabled);await capture('audit-related-en');clear().click();await wait(()=>host.querySelector('[data-audit-field=identifier]').value===''&&!host.querySelector('[data-audit-action=technicalDiagnostics]').disabled);
      host.querySelector('[data-audit-action=technicalDiagnostics]').click();await wait(()=>host.querySelector('.readiness-panel')&&host.querySelector('[data-diagnostic-record]')&&!host.querySelector('[data-audit-action=auditLog]').disabled);host.querySelector('[data-diagnostic-record]').open=true;
      for(const language of ['th','ru','en']){locale(language);await capture('diagnostics-'+language);}
    }
    if(page==='administration'){
      const existing=host.querySelector('[data-employee=employee-catalog]');if(existing)existing.click();else {host.querySelector('[data-admin-action=addEmployee]').click();input('[data-admin-field=identifier]','employee-catalog');}
      for(const permission of ['catalog','policy','support','finance','audit']){const checkbox=host.querySelector('[data-admin-permission='+permission+']');if(!checkbox.checked)checkbox.click();}
      const oldConfirm=window.confirm;window.confirm=()=>true;
      host.querySelector('[data-employee-group=permissions] [data-admin-action=saveChanges]').click();await wait(()=>host.querySelectorAll('[data-employee-group]').length===3&&!host.querySelector('[data-admin-action=addEmployee]').disabled);window.confirm=oldConfirm;
      const delegation=host.querySelector('[data-admin-delegation=catalog]');if(!delegation.checked)delegation.click();host.querySelector('[data-admin-action=grantDelegation]').click();await wait(()=>host.querySelector('[data-admin-action=revokeDelegation]')&&!host.querySelector('[data-admin-action=revokeDelegation]').disabled);
      input('[data-admin-field=individualKey]','Synthetic settings key R79');host.querySelector('[data-employee-group=key] .password-toggle').click();check(host.querySelector('[data-admin-field=individualKey]').type==='text','Entered key toggle failed');host.querySelector('[data-employee-group=key] [data-admin-action=confirmAccess]').click();await wait(()=>host.querySelector('[data-admin-action=revokeKey]')&&!host.querySelector('[data-admin-action=revokeKey]').disabled);check(host.querySelector('[data-admin-field=individualKey]').value==='','Confirmed key redisplayed');
      for(const language of ['th','ru','en']){locale(language);await capture('employee-expanded-'+language);}
    }
  }
  click('platformInbox');await wait(()=>host.querySelector('[data-activity-action=staffInbox]')&&!host.querySelector('[data-activity-action=staffInbox]').disabled);
  host.querySelector('[data-activity-action=staffInbox]').click();await wait(()=>host.querySelector('[data-inbox-field=employeeId]'));
  const inbox=await api.query({type:'platform_inbox',audience:'staff',cursor:null,limit:20}),event=inbox.events.find(value=>value.resource?.id===contactId);check(event,'Contact event absent');
  await wait(()=>host.querySelector('[data-inbox-event="'+event.id+'"] [data-activity-action=reviewRequest]'));
  host.querySelector('[data-inbox-event="'+event.id+'"] [data-activity-action=reviewRequest]').click();
  await wait(()=>host.querySelector('[data-inbox-resource="'+contactId+'"] .photo-thumbnail img'));
  host.querySelector('[data-inbox-resource="'+contactId+'"] .photo-thumbnail').click();
  await wait(()=>host.querySelector('dialog.photo-viewer')?.open);
  const viewer=host.querySelector('dialog.photo-viewer');check(viewer?.open,'Inbox photo viewer did not open');
  locale('ru');await workspace.refresh(true);check(viewer.open,'Allowed rerender closed Inbox viewer');await capture('inbox-photo-viewer-ru');
  click('refresh');await new Promise(resolve=>setTimeout(resolve,300));check(viewer.open,'Allowed refresh closed Inbox viewer');
  await userApi.command({operationId:crypto.randomUUID(),command:{type:'withdraw_support_request',requestId:contactId}});
  click('refresh');await wait(()=>!viewer.open);check(!host.querySelector('[data-inbox-resource="'+contactId+'"] .photo-thumbnail'),'Withdrawn photo remained visible');
  click('dialogs');await wait(()=>host.querySelector('[data-dialog="'+chatId+'"]'));for(const language of ['th','ru','en']){locale(language);await capture('support-list-'+language);}
  host.querySelector('[data-dialog="'+chatId+'"]').click();await wait(()=>host.querySelectorAll('[data-message]').length>=18);
  await wait(()=>host.querySelector('[data-photo-picker]')&&!host.querySelector('[data-photo-picker]').disabled);await workspace.refresh(true);
  let draft=input('[data-conversation-text]','Retained long draft สวัสดี / Черновик');draft.focus();draft.setSelectionRange(2,7);
  const history=host.querySelector('[data-conversation-history]');history.scrollTop=history.scrollHeight;const top=history.scrollTop;
  for(let cycle=0;cycle<3;cycle++){await new Promise(resolve=>setTimeout(resolve,5100));check(host.querySelector('[data-conversation-text]')===draft,'Unchanged polling replaced composer');check(document.activeElement===draft&&draft.selectionStart===2&&draft.selectionEnd===7,'Polling lost focus or selection');check(history.scrollTop===top,'Polling moved chat history');}
  for(const language of ['th','ru','en']){locale(language);await wait(()=>host.querySelector('[data-conversation-text]'));draft=host.querySelector('[data-conversation-text]');check(draft.value.includes('Черновик')&&draft.selectionStart===2,'Locale lost draft or caret');await capture('support-chat-'+language);}
  const before=observed.commands.length;await api.command({operationId:crypto.randomUUID(),command:{type:'message',id:crypto.randomUUID(),chatId,original:'SYNTHETIC new background message',photoIds:[],sender:'helpy'}});await wait(()=>host.querySelector('[data-conversation-history]').textContent.includes('SYNTHETIC new background message'));check(observed.commands.length===before+1,'Duplicate command');check(host.querySelector('[data-conversation-text]').value.includes('Черновик'),'New message overwrote draft');
  // Persist one real unknown administrative result for explicit recovery by a
  // fresh Chrome process and a newly issued session of the same principal.
  const envelope={operationId:crypto.randomUUID(),action:{action:'email',address:'r60-owner@example.invalid',enabled:true}};
  await fetch('/api/v1/test/drop-next-response',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});
  let unknown=false;try{await api.administration(envelope);}catch(error){unknown=error.outcomeUnknown===true;}check(unknown,'Administrative result was not uncertain');check((await journal.loadAdministrative(owner)).some(value=>value.operationId===envelope.operationId),'Administrative intent was not saved');
  return {phase,ok:true,operationId:envelope.operationId};
}
