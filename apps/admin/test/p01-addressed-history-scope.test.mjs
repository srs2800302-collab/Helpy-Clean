import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationWorkspace } from '../src/application/conversation-workspace.ts';
import { ApiClientFailure } from '../src/application/catalog-workspace.ts';

const dialog = (id, at=1) => ({id, context:'support', mode:'support', basis:'contact', basisId:`request-${id}`, userRole:'client', canSend:true, lastMessageAt:at});
const message = (chatId, at=1) => ({id:`${chatId}-${at}`,chatId,original:'text',originalLanguage:'en',photoIds:[],sender:'user',authorId:'client',at});
const change = (id,type='chat_message',kind='support') => ({id:`event-${id}`,type,at:2,resource:{kind,id}});
function fixture(){
  const calls=[];
  const data={dialogs:[dialog('a'),dialog('b')],history:[message('a')],fail:null,hold:null};
  const state=new ConversationWorkspace({async query(q){
    calls.push(q.type);
    if(q.type==='dialogs'){
      if(data.hold)await data.hold;
      if(data.fail==='dialogs')throw new ApiClientFailure('network');
      return {type:'dialogs',dialogs:structuredClone(data.dialogs)};
    }
    if(q.type==='support_requests')return {type:q.type,requests:[]};
    if(q.type==='chat_history'){
      if(data.fail==='history')throw new ApiClientFailure('network');
      return {type:q.type,messages:structuredClone(data.history.filter(m=>m.chatId===q.chatId))};
    }
    throw Error(q.type);
  }});
  return {state,data,calls};
}
async function opened(){const f=fixture();await f.state.load();await f.state.open('a');f.state.edit('draft');f.calls.length=0;return f;}

test('P01 A3 unrelated exact support message does not reload unchanged open history',async()=>{
  const f=await opened();f.data.dialogs[1]=dialog('b',2);
  assert.equal(await f.state.refreshAddressed([change('b')],false),true);
  assert.deepEqual(f.calls.sort(),['dialogs','support_requests']);
  assert.equal(f.state.dialogs[1].lastMessageAt,2);
  assert.deepEqual(f.state.messages,[message('a')]);assert.equal(f.state.draft,'draft');
});
test('P01 A3 another employee reply in another support chat also uses exact resource',async()=>{
  const f=await opened();assert.equal(await f.state.refreshAddressed([change('b','operation:message')],false),true);
  assert.ok(!f.calls.includes('chat_history'));
});
test('P01 A3 own chat, mixed batch, reconciliation and unknown resource always reload history',async()=>{
  const f=await opened();
  for(const [events,reconcile] of [[[change('a')],false],[[change('b'),change('b','operation:close_support')],false],[[change('b')],true],[[change('b','chat_message','chat')],false],[[],false]]){
    f.calls.length=0;assert.equal(await f.state.refreshAddressed(events,reconcile),true);assert.ok(f.calls.includes('chat_history'));
  }
});
test('P01 A3 changed selected projection forces history read even for unrelated signal',async()=>{
  const f=await opened();f.data.dialogs[0]=dialog('a',2);f.data.history.push(message('a',2));
  assert.equal(await f.state.refreshAddressed([change('b')],false),true);assert.ok(f.calls.includes('chat_history'));assert.equal(f.state.messages.length,2);
});
test('P01 A3 prior failed history cannot be skipped',async()=>{
  const f=await opened();f.data.fail='history';assert.equal(await f.state.refreshAddressed(),false);
  f.data.fail=null;f.calls.length=0;assert.equal(await f.state.refreshAddressed([change('b')],false),true);assert.ok(f.calls.includes('chat_history'));
});
test('P01 A3 dialog admission loss clears selected history and refuses cursor',async()=>{
  const f=await opened();f.data.dialogs=[dialog('b')];
  assert.equal(await f.state.refreshAddressed([change('b')],false),false);assert.equal(f.state.selected,null);assert.deepEqual(f.state.messages,[]);
});
test('P01 A3 failed dialog read is not acknowledged and history is not trusted as unchanged',async()=>{
  const f=await opened();f.data.fail='dialogs';assert.equal(await f.state.refreshAddressed([change('b')],false),false);assert.ok(f.calls.includes('chat_history'));
});
test('P01 A3 navigation while addressed refresh is pending cannot apply old history',async()=>{
  const f=await opened();let release;f.data.hold=new Promise(resolve=>{release=resolve;});
  const previous=f.state.refreshAddressed([change('b')],false);f.state.leave();f.data.hold=null;release();
  assert.equal(await previous,false);assert.equal(f.state.selected,null);assert.deepEqual(f.state.messages,[]);
});
test('P01 A3 manual refresh and missing timestamp always fetch open history',async()=>{
  const f=await opened();await f.state.load();assert.ok(f.calls.includes('chat_history'));
  f.data.dialogs[0]={...f.data.dialogs[0],lastMessageAt:null};await f.state.load();f.calls.length=0;
  await f.state.refreshAddressed([change('b')],false);assert.ok(f.calls.includes('chat_history'));
});
