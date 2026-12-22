import assert from 'node:assert/strict';
import test from 'node:test';
import {syncHistoryJump} from '../src/presentation/conversation-read-viewport.ts';
for(const lang of ['ru','en','th'])test(`D04 history navigation ${lang}`,()=>{
  const history={scrollTop:0,scrollHeight:1000,clientHeight:250,getBoundingClientRect:()=>({top:100}),querySelectorAll:()=>[row]};
  const row={dataset:{message:'unread'},getBoundingClientRect:()=>({top:100+400-history.scrollTop})};
  const attrs={},button={dataset:{},setAttribute:(k,v)=>attrs[k]=v};
  const state={chatId:'chat',dialogs:[],unreadMessageIds:['unread']};
  const sync=(snapshot=state,count=1)=>syncHistoryJump(history,button,snapshot,lang,count);
  sync();assert.equal(button.dataset.jumpTarget,'latest');assert.equal(button.disabled,false);
  button.onclick();history.scrollTop=750;sync();assert.equal(button.dataset.jumpTarget,'unread');assert.equal(button.disabled,false);
  button.onclick();assert.equal(history.scrollTop,400);sync();assert.equal(button.dataset.jumpTarget,'latest');
  history.scrollTop=750;sync({...state,unreadMessageIds:[]},0);assert.equal(button.disabled,true);assert.equal(attrs['aria-hidden'],'true');
});
for(const lang of ['ru','en','th'])test(`R5 short Admin history has no unnecessary jump (${lang})`,()=>{
  const row={dataset:{message:'unread'},getBoundingClientRect:()=>({top:100})};
  const history={scrollTop:0,scrollHeight:250,clientHeight:250,getBoundingClientRect:()=>({top:100}),querySelectorAll:()=>[row]};
  const attrs={},button={dataset:{},setAttribute:(k,v)=>attrs[k]=v};
  syncHistoryJump(history,button,{chatId:'chat',dialogs:[],unreadMessageIds:['unread']},lang,1);
  assert.equal(button.dataset.jumpTarget,'');assert.equal(button.disabled,true);assert.equal(attrs['aria-hidden'],'true');
});
