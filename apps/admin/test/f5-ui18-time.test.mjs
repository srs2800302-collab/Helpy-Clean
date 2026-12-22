import assert from 'node:assert/strict';
import test from 'node:test';
import {JSDOM} from 'jsdom';
import {uiText} from '@helpy/contracts';
import {compactTime,compactTimeElement} from '../src/presentation/view-format.ts';
import {ActivityWorkspace} from '../src/application/activity-workspace.ts';
import {AdministrationWorkspace} from '../src/application/administration-workspace.ts';
import {SystemSettings} from '../src/application/system-settings.ts';
import {renderFinance} from '../src/presentation/finance-page.ts';
import {renderAdministration} from '../src/presentation/administration-page.ts';
import {renderSystemSettings} from '../src/presentation/system-settings-page.ts';
import {AuditWorkspace} from '../src/application/audit-workspace.ts';
import {renderAudit} from '../src/presentation/audit-page.ts';

const epoch=(...args)=>new Date(...args).getTime()/1000;
const cases=[['UTC','31.12.2026/21:05'],['Europe/Moscow','01.01.2027/0:05'],['Asia/Bangkok','01.01.2027/4:05'],['America/New_York','31.12.2026/16:05']];
test('UI-18 UTC instant in four local timezones and year rollover',()=>{
  const previous=process.env.TZ;
  try{for(const [zone,expected] of cases){process.env.TZ=zone;assert.equal(compactTime(Date.UTC(2026,11,31,21,5,59)/1000),expected);}}
  finally{if(previous===undefined)delete process.env.TZ;else process.env.TZ=previous;}
  assert.equal(compactTime(epoch(2026,11,6,7,5,59)),'06.12.2026/7:05');
  assert.equal(compactTime(epoch(2027,0,1,0,0)),'01.01.2027/0:00');
});
for(const language of ['ru','en','th'])test(`UI-18 rendered receipt and administrative dates (${language})`,t=>{
  const dom=new JSDOM('<main/>'),host=dom.window.document.querySelector('main');t.after(()=>dom.window.close());
  const at=epoch(2026,11,6,7,5,59),future=epoch(2090,0,2,0,7,42),step=future+60;
  const verify=(element,instant,expected)=>{assert.ok(element);assert.equal(element.textContent,expected);assert.equal(element.dateTime,new Date(instant*1000).toISOString());assert.equal(element.title,element.dateTime);};
  verify(compactTimeElement(dom.window.document,at),at,'06.12.2026/7:05');
  const state=new ActivityWorkspace({});
  const request={id:'r',masterId:'m',masterName:'Master',amount:'100',agreedAmount:'100',agreementId:'a',status:'received',method:'promptpay',requestedAt:at,supportChatId:'s',receiptId:'receipt'};
  state.requests.set(request.id,request);state.selectedRequestId=request.id;
  state.finance={type:'financial_overview',masterId:null,masterName:null,debt:null,nextCursor:null,repaymentRoutes:['promptpay'],records:[{id:'repayment:r',kind:'repayment',at,amount:'100',beneficiaryId:'m',state:'received',repayment:request,attempts:[],receipt:{id:'receipt',amount:'100',method:'promptpay',at:at+60,evidence:'evidence',actorId:'super'}}]};
  renderFinance(host,state,language,false);
  const times=host.querySelector('[data-financial-record]').querySelectorAll('time');
  assert.equal(times[0].textContent,'06.12.2026/7:05');verify(times[1],at+60,'06.12.2026/7:06');
  assert.ok(host.querySelector('[data-financial-history-heading]').textContent.startsWith('06.12.2026/7:05'));
  assert.ok(host.querySelector('[data-financial-history-record]').textContent.includes('06.12.2026/7:06'));
  host.replaceChildren();
  const admin=new AdministrationWorkspace({});admin.view={level:'administrator',canManage:true,admitted:true,scope:['finance'],expiresAt:future,stepUpUntil:step,seats:3,staff:[],email:null};
  renderAdministration(host,admin,language);const adminTimes=host.querySelectorAll('time');verify(adminTimes[0],future,'02.01.2090/0:07');verify(adminTimes[1],step,'02.01.2090/0:08');
  host.replaceChildren();admin.view={...admin.view,expiresAt:null,admitted:false};renderAdministration(host,admin,language);assert.ok(host.textContent.includes(uiText(language,'untilRevoked')));assert.equal(host.querySelectorAll('time').length,0);
  host.replaceChildren();const settings=new SystemSettings({});const current={version:'v1',effectiveAt:at,repeatDurations:[3600],locales:['ru','en','th']};
  settings.view={type:'admin_policy',current,latestVersion:'v2',revisions:[{version:'v1',effectiveAt:at},{version:'v2',effectiveAt:future}]};settings.draft={...current,effectiveAt:future};renderSystemSettings(host,settings,language);
  verify(host.querySelector('.settings-toolbar time'),future,'02.01.2090/0:07');
  const input=host.querySelector('[data-policy-field=effectiveAt]');assert.equal(input.type,'datetime-local');assert.equal(input.step,'1');assert.equal(new Date(input.value).getTime()/1000,future);
  host.replaceChildren();const audit=new AuditWorkspace({});
  audit.audit={operations:[],summary:{negotiationTotalSeconds:0,negotiationSamples:0,cancellationTotalSeconds:0,cancellationSamples:0},rows:[{sequence:1,id:'event',operationId:'op',subjectId:'subject',at,type:'repayment',status:'recorded',role:'master',actorId:'m',changes:[],details:[]}],nextCursor:null};
  renderAudit(host,audit,language);
  assert.ok(host.querySelector('[data-audit-record] > summary').textContent.startsWith('06.12.2026/7:05'));
  assert.ok(host.querySelector('[data-technical-data] time').textContent.includes(new Date(at*1000).toISOString()));
});
