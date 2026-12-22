import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { uiText, languages, codeText, languageName } from '@helpy/contracts';
import { renderConversations } from '../src/presentation/conversation-page.ts';
import { ConversationWorkspace } from '../src/application/conversation-workspace.ts';
import { renderRequestCard } from '../src/presentation/request-card.ts';
import { originalTextLabel } from '../src/presentation/view-format.ts';

test('D02 own outgoing is not translated and never renders a cached translation or retry', async () => {
  const dialog = {id:'chat',context:'support',basis:'repayment',userRole:'master',mode:'closed',canClose:false,canSend:false};
  const messages = [
    {id:'incoming',chatId:'chat',sender:'user',original:'Incoming Russian',originalLanguage:'ru',photoIds:[],at:1},
    {id:'own',chatId:'chat',sender:'helpy',original:'My original',originalLanguage:'ru',photoIds:[],at:2},
    {id:'unknown',chatId:'chat',sender:'helpy',original:'My mixed оригинал',originalLanguage:null,photoIds:[],at:3},
  ];
  const calls = [];
  const api = {
    async query(value) {
      if(value.type==='dialogs')return {type:'dialogs',dialogs:[dialog]};
      if(value.type==='support_requests')return {type:'support_requests',requests:[]};
      return {type:'chat_history',messages};
    },
    async messageTranslation(id,locale) {
      calls.push([id,locale]);
      return {original:messages.find(m=>m.id===id).original,translated:'Translated '+locale,locale};
    },
  };
  const state=new ConversationWorkspace(api);
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  await state.load(); await state.open('chat'); await flush();
  assert.deepEqual(calls,[['incoming','en']]);
  assert.equal(state.translations.get('incoming'),'Translated en');
  assert.equal(state.translations.has('own'),false);
  assert.equal(state.translations.has('unknown'),false);
  state.setLanguage('th'); await flush();
  assert.deepEqual(calls,[['incoming','en'],['incoming','th']]);
  const dom=new JSDOM('<main/>');
  try {
    const host=dom.window.document.querySelector('main');
    state.translations.set('own','WRONG CACHED TRANSLATION');
    state.translationFailures.add('own');
    renderConversations(host,state,'th');
    const own=host.querySelector('[data-message=own]');
    assert.equal(own.querySelector('p').textContent,'My original');
    assert.equal(own.querySelector('details'),null);
    assert.equal(own.querySelector('button'),null);
    assert.equal(host.querySelector('[data-message=unknown] p').textContent,'My mixed оригинал');
    assert.equal(host.querySelector('[data-message=incoming] p').textContent,'Translated th');
    assert.ok(host.querySelector('[data-message=incoming] details'));
  } finally {dom.window.close();}
});

const labels = { th: ['กำลังดำเนินการ', 'เสร็จสิ้น', 'ตัวกรองคำขอ'], ru: ['Активные', 'Завершённые', 'Фильтр обращений'], en: ['Active', 'Completed', 'Request filter'] };
for (const language of languages) {
  test(`UI-11 filter selection, counts, empty lists and exact dialogue navigation (${language})`, () => {
    const dom = new JSDOM('<main/>');
    try {
      const host = dom.window.document.querySelector('main');
      const opened = [];
      const dialog = (id, mode, closedAt = null) => ({ id, mode, userRole: 'client', counterpartName: '<name>', counterpartId: id, basis: 'contact', closedAt, lastMessageAt: 1796700000 });
      const state = { readErrors: new Map(), photos: new Map(), pending: null, status: null, loading: false, loaded: true, busy: false, selected: null, requests: [], repaymentRequests: [], closedView: false, dialogs: [dialog('active1', 'support'), dialog('older', 'closed', 1), dialog('newer', 'closed', 2)], selectClosed(value) { this.closedView = value; render(); }, open(id) { opened.push(id); } };
      const render = () => { host.replaceChildren(); renderConversations(host, state, language); };
      const filter = value => host.querySelector(`[data-dialog-filter="${value}"]`);
      const rows = () => Array.from(host.querySelectorAll('[data-dialog]'), row => row.dataset.dialog);
      render();
      assert.equal(host.querySelector('.support-dialog-filter h3').textContent, labels[language][2]);
      assert.equal(filter('active').textContent, `${labels[language][0]} (1)`);
      assert.equal(filter('closed').textContent, `${labels[language][1]} (2)`);
      assert.equal(filter('active').getAttribute('aria-pressed'), 'true');
      assert.equal(filter('closed').getAttribute('aria-pressed'), 'false');
      assert.deepEqual(rows(), ['active1']);
      const row = host.querySelector('[data-dialog=active1]');
      assert.ok(row.classList.contains('support-dialog-row'));
      assert.ok(row.textContent.includes('<name>') && row.textContent.includes('ID: active1'));
      assert.equal(row.querySelector('name'), null);
      assert.equal(row.querySelector('.support-dialog-arrow').getAttribute('aria-hidden'), 'true');
      assert.equal(row.closest('[data-dialog-list]').querySelectorAll('button').length, 1);
      filter('closed').click(); assert.equal(opened.length, 0); assert.deepEqual(rows(), ['newer', 'older']);
      assert.equal(filter('closed').getAttribute('aria-pressed'), 'true');
      assert.equal(filter('active').getAttribute('aria-pressed'), 'false');
      host.querySelector('[data-dialog=older]').click(); assert.deepEqual(opened, ['older']);
      filter('active').click(); assert.deepEqual(rows(), ['active1']);
      state.dialogs = []; render();
      assert.equal(filter('active').textContent, `${labels[language][0]} (0)`);
      assert.equal(filter('closed').textContent, `${labels[language][1]} (0)`);
      assert.equal(host.querySelector('[data-dialog-list]').textContent, uiText(language, 'noDialogs'));
      state.loaded = false; state.loading = true; render();
      assert.equal(filter('active').textContent, labels[language][0]); assert.equal(filter('closed').disabled, true);
      assert.equal(host.querySelector('[data-dialog-list]').textContent, '');
    } finally { dom.window.close(); }
  });
}


const requestFixture = (id, status='pending', photoIds=['photo-'+id]) => ({id, status, userRole:'client', userId:'client', displayName:'Client', reason:'Original '+id, originalLanguage:'en', photoIds, createdAt:1796700000});
const requestState = () => ({
  readErrors:new Map(),
  photos:new Map(), photoFailures:new Set(), loadingPhotos:new Set(), api:{},
  pending:null, status:null, loading:false, loaded:true, busy:false, selected:null,
  requests:[requestFixture('first'),requestFixture('withdrawn','withdrawn'),requestFixture('second')],
  repaymentRequests:[{id:'repay',masterName:'Master',masterId:'master',requestedAt:1796700000,amount:'100'}],
  dialogs:[], closedView:false, translations:new Map([['request:first','Translated first'],['request:second','Translated second']]),
  requestLanguages:new Map(), translationFailures:new Set(), attachments:[], messages:[],
});
function assertOriginalBeforePhotos(card, text, photoId) {
  const content=card.querySelector(':scope > .support-request-action-row > .support-request-content')??card;
  const original=content.querySelector(':scope > details');
  assert.ok(original); assert.equal(original.previousElementSibling.tagName,'P');
  assert.equal(original.previousElementSibling.textContent,text);
  assert.equal(original.nextElementSibling.dataset.photo,photoId);
}
for (const language of languages) {
  test(`UI-11 R3 numbered pending cards and exact routing (${language})`, () => {
    const dom=new JSDOM('<main/>');
    try {
      const host=dom.window.document.querySelector('main'), state=requestState(), calls=[];
      state.requests=state.requests.map(request=>({...request,originalLanguage:language==='en'?'ru':'en'}));
      state.openSupport=id=>calls.push(['support',id]);state.openRepayment=id=>calls.push(['repayment',id]);
      const render=()=>{host.replaceChildren();renderConversations(host,state,language);};
      render();
      assert.equal(host.querySelector('h2'),null);
      assert.deepEqual(Array.from(host.querySelectorAll('fieldset.support-request-card > legend'),el=>el.textContent),[`${codeText(language,'contact')}: 1`,`${codeText(language,'contact')}: 2`,`${codeText(language,'repayment')}: 3`]);
      const first=host.querySelector('[data-support-request=first]');
      assertOriginalBeforePhotos(first,'Translated first','photo-first');
      const original=first.querySelector('details');original.open=true;assert.equal(original.querySelector('p').textContent,'Original first');
      assert.equal(first.querySelector('[data-open-support-request]').dataset.openSupportRequest,'first');
      const row=first.querySelector(':scope > .support-request-action-row');
      assert.equal(row.children.length,2);
      assert.ok(row.firstElementChild.classList.contains('support-request-content'));
      assert.ok(row.lastElementChild.classList.contains('support-request-actions'));
      assert.equal(row.lastElementChild.querySelector('[data-open-support-request]').dataset.openSupportRequest,'first');
      assert.ok(host.querySelector('[data-repayment-request=repay] .support-request-actions > button'));
      host.querySelector('[data-open-support-request=second]').click();host.querySelector('[data-repayment-request=repay] button').click();
      assert.deepEqual(calls,[['support','second'],['repayment','repay']]);
      state.requests=state.requests.filter(r=>r.id!=='first');render();
      assert.deepEqual(Array.from(host.querySelectorAll('fieldset.support-request-card > legend'),el=>el.textContent),[`${codeText(language,'contact')}: 1`,`${codeText(language,'repayment')}: 2`]);
      state.requests=[];state.repaymentRequests=[];render();
      assert.equal(host.querySelector('fieldset.support-request-card'),null);assert.ok(host.textContent.includes(uiText(language,'noNewRequests')));
      state.loaded=false;state.loading=true;render();assert.ok(host.textContent.includes(uiText(language,'loading')));
    }finally{dom.window.close();}
  });
  test(`UI-11 R3 shared request and conversation originals precede attachments (${language})`,()=>{
    const dom=new JSDOM('<main/>');
    try{
      const host=dom.window.document.querySelector('main'),state=requestState();
      state.requests=state.requests.map(request=>({...request,originalLanguage:language==='en'?'ru':'en'}));
      // Same shared renderer used by the inbox detail and selected conversation.
      renderRequestCard(host,host,state.requests[0],state,language);
      const standalone=host.querySelector('[data-support-request=first]');
      assert.equal(standalone.tagName,'ARTICLE');assert.equal(standalone.querySelector('legend'),null);
      assertOriginalBeforePhotos(standalone,'Translated first','photo-first');
      assert.equal(standalone.querySelector('.record-pagination'),null);
      host.replaceChildren();renderRequestCard(host,host,requestFixture('withdrawn','withdrawn'),state,language);
      assert.equal(host.querySelector('[data-photo]'),null);assert.equal(host.querySelector('details'),null);assert.equal(host.querySelector('[data-support-request=withdrawn] p').textContent,'Original withdrawn');
      host.replaceChildren();state.selected={id:'chat',basis:'contact',basisId:'first',userRole:'client',counterpartName:'Client',counterpartId:'client',mode:'closed',canClose:false,canSend:false};
      state.messages=[{id:'message',at:1796700000,sender:'user',original:'Original message',originalLanguage:language==='en'?'ru':'en',photoIds:['message-photo']}];
      state.translations.set('message','Translated message');renderConversations(host,state,language);
      assertOriginalBeforePhotos(host.querySelector('[data-support-request=first]'),'Translated first','photo-first');
      assertOriginalBeforePhotos(host.querySelector('[data-message=message]'),'Translated message','message-photo');
      assert.equal(host.querySelector('[data-support-request=first] legend'),null);
    }finally{dom.window.close();}
  });
}

for (const language of languages) {
  test(`UI-11 R4 compact request actions with and without photos (${language})`,()=>{
    const dom=new JSDOM('<main/>');
    try {
      const host=dom.window.document.querySelector('main'),state=requestState(),calls=[];
      state.requests=state.requests.map(request=>({...request,originalLanguage:language==='en'?'ru':'en'}));
      state.retryTranslation=key=>calls.push(key);
      state.translationFailures.add('request:first');
      for(const photos of [[],['photo-first'],['p1','p2','p3','p4','p5']]) {
        host.replaceChildren();
        renderRequestCard(host,host,{...requestFixture('first','pending',photos),originalLanguage:language==='en'?'ru':'en'},state,language,()=>calls.push('open'));
        const card=host.querySelector('[data-support-request=first]');
        const content=card.querySelector('.support-request-content'),actions=card.querySelector('.support-request-actions');
        assert.equal(content.querySelectorAll('[data-photo]').length,photos.length);
        assert.equal(content.querySelector('details').previousElementSibling.textContent,'Translated first');
        assert.equal(content.lastElementChild.tagName,photos.length?'SPAN':'DETAILS');
        assert.equal(actions.children.length,2);
        assert.equal(card.querySelector('.record-pagination'),null);
        actions.firstElementChild.click();actions.lastElementChild.click();
      }
      assert.deepEqual(calls,['request:first','open','request:first','open','request:first','open']);
      host.replaceChildren();state.busy=true;
      renderRequestCard(host,host,state.requests[0],state,language,()=>calls.push('blocked'));
      const disabled=host.querySelector('[data-open-support-request]');assert.equal(disabled.disabled,true);disabled.click();
      assert.equal(calls.includes('blocked'),false);
      host.replaceChildren();renderRequestCard(host,host,state.requests[0],state,language);
      assert.equal(host.querySelector('.support-request-action-row'),null);
      assert.equal(host.querySelector('.record-pagination button').textContent,uiText(language,'translationFailed')+' · '+uiText(language,'retry'));
    }finally{dom.window.close();}
  });
}

// D02/1: presentation labels only. The visibility/translation policy is a separate correction.
const sourceNames = {
  th: {th:'ภาษาไทย',ru:'ภาษารัสเซีย',en:'ภาษาอังกฤษ'},
  ru: {th:'Тайский',ru:'Русский',en:'Английский'},
  en: {th:'Thai',ru:'Russian',en:'English'},
};
for(const locale of languages) {
  test(`D02 localized original language labels (${locale})`,()=>{
    const dom=new JSDOM('<main/>');
    try {
      const host=dom.window.document.querySelector('main'), state=requestState();
      for(const source of [...languages,null,undefined,'und','']) {
        const heading={th:'ข้อความต้นฉบับ',ru:'Исходный текст',en:'Original text'}[locale];
        const name=sourceNames[locale][source];
        const expected=name===undefined?heading:`${heading} · ${name}`;
        assert.equal(originalTextLabel(locale,source),expected);
        host.replaceChildren();
        const request={...requestFixture('first'),originalLanguage:source};
        state.requests=[request]; state.selected=null; state.requestLanguages.clear();
        renderRequestCard(host,host,request,state,locale);
        const detail=host.querySelector('details');
        if(source===locale){assert.equal(detail,null);assert.equal(host.querySelector('[data-support-request=first] p').textContent,request.reason);}
        else{
          assert.equal(detail.querySelector('summary').textContent,expected);
          detail.open=true;
          assert.equal(detail.querySelector('p').textContent,request.reason);
          assert.equal(detail.nextElementSibling.dataset.photo,'photo-first');
        }
        host.replaceChildren();
        state.selected={id:'chat',basis:'contact',basisId:'first',userRole:'client',counterpartName:'Client',counterpartId:'client',mode:'closed',canClose:false,canSend:false};
        state.messages=[{id:'message',at:1796700000,sender:'user',original:'Original message',originalLanguage:source,photoIds:['message-photo']}];
        state.translations.set('message','Translated message');
        renderConversations(host,state,locale);
        const messageDetail=host.querySelector('[data-message=message] details');
        if(source===locale){assert.equal(messageDetail,null);assert.equal(host.querySelector('[data-message=message] p').textContent,'Original message');}
        else{
          assert.equal(messageDetail.querySelector('summary').textContent,expected);
          messageDetail.open=true;
          assert.equal(messageDetail.querySelector('p').textContent,'Original message');
          messageDetail.open=false;
          assertOriginalBeforePhotos(host.querySelector('[data-message=message]'),'Translated message','message-photo');
        }
      }
      assert.deepEqual(languages.map(languageName),['ไทย','Русский','English']);
    } finally { dom.window.close(); }
  });
}

for(const locale of languages) {
  test(`D02 incoming language runs and independent support reasons (${locale})`,()=>{
    const dom=new JSDOM('<main/>');
    try {
      const host=dom.window.document.querySelector('main'), state=requestState();
      const [foreign,other]=languages.filter(value=>value!==locale);
      state.selected={id:'chat',basis:'repayment',userRole:'master',mode:'closed',canClose:false,canSend:false};
      const rows=[
        ['a',foreign,'user'],['own',other,'helpy'],['b',foreign,'user'],
        ['photo',null,'user'],['c',foreign,'user'],['d',other,'user'],
        ['u1',null,'user'],['u2',null,'user'],['e',other,'user'],
        ['same',locale,'user'],['f',other,'user'],['pending',foreign,'user'],['g',foreign,'user'],
      ];
      state.messages=rows.map(([id,originalLanguage,sender],i)=>({id,originalLanguage,sender,at:i+1,original:id==='photo'?'':`original ${id}`,photoIds:id==='photo'?['photo-only']:[]}));
      for(const row of state.messages)if(!['photo','pending'].includes(row.id))state.translations.set(row.id,`translated ${row.id}`);
      const render=()=>{host.replaceChildren();renderConversations(host,state,locale);};
      const headings=()=>Array.from(host.querySelectorAll('[data-message] details'),detail=>detail.closest('[data-message]').dataset.message);
      render(); assert.deepEqual(headings(),['a','d','u1','u2','e','f','g']);
      for(const id of ['own','same','pending'])assert.equal(host.querySelector(`[data-message=${id}] p`).textContent,`original ${id}`);
      for(const id of ['b','c'])assert.equal(host.querySelector(`[data-message=${id}] p`).textContent,`translated ${id}`);
      for(const id of ['u1','u2'])assert.equal(host.querySelector(`[data-message=${id}] summary`).textContent,uiText(locale,'original'));
      state.translations.set('pending','translated pending'); render();assert.deepEqual(headings(),['a','d','u1','u2','e','f','pending']);
      render();assert.deepEqual(headings(),['a','d','u1','u2','e','f','pending']);
      for(const source of [locale,foreign,null]){
        host.replaceChildren();state.requestLanguages.clear();
        const request={...requestFixture('first'),originalLanguage:source};
        state.translations.delete('request:first');renderRequestCard(host,host,request,state,locale);
        assert.equal(host.querySelector('details'),null);
        state.translations.set('request:first','Translated first');host.replaceChildren();renderRequestCard(host,host,request,state,locale);
        assert.equal(Boolean(host.querySelector('details')),source!==locale);
      }
    } finally {dom.window.close();}
  });
}
