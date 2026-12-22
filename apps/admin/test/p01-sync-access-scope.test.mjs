import assert from 'node:assert/strict';
import test from 'node:test';
import { CatalogWorkspace } from '../src/application/catalog-workspace.ts';
import { ConversationReadState } from '../src/application/conversation-read-state.ts';
import { AddressedUpdates } from '../src/presentation/addressed-updates.ts';
import { NotificationSound } from '../src/presentation/notification-sound.ts';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise(resolve => setImmediate(resolve));
const readView = ids => ({ type:'read_state', dialogs:ids.length?[{chatId:'chat',unreadCount:ids.length,firstUnreadMessageId:ids[0]}]:[], chatMessages:ids.map(id=>({id,read:false})), events:[], inboxMessages:[], unreadCount:ids.length });
const event = id => ({id,type:'chat_message',at:2,resource:{kind:'support',id:'chat'}});

test('P01 A3 same connected session emits a new access scope only for changed admission', async()=>{
  let accessGeneration='one', userId='admin-one', support=true, work={support:0,finance:0,inbox:0};
  const calls=[], changes=[];
  const api={open(){},async query(input){calls.push(input.type);if(input.type==='session')return {type:'session',userId,role:'admin',accessGeneration,administrativeLevel:'administrator',capabilities:{catalog:true,support},work};assert.equal(input.type,'admin_catalog');return {type:'admin_catalog',current:null,drafts:[]};}};
  const state=new CatalogWorkspace(api,true);
  state.subscribe(()=>changes.push(state.synchronizationScope));
  await state.connect('credential');const initial=state.synchronizationScope;const draft=state.candidate();
  calls.length=0;changes.length=0;await state.refresh(true,true);
  assert.deepEqual(calls,['session']);assert.equal(changes.length,0);assert.equal(state.synchronizationScope,initial);
  work={support:1,finance:0,inbox:0};await state.refresh(true,true);assert.equal(state.synchronizationScope,initial);assert.deepEqual(changes,[initial]);
  changes.length=0;calls.length=0;accessGeneration='two';await state.refresh(true,true);
  const changed=state.synchronizationScope;assert.notEqual(changed,initial);assert.deepEqual(changes,[changed]);assert.deepEqual(calls,['session','admin_catalog']);assert.ok(state.previewable(draft));
  changes.length=0;calls.length=0;support=false;await state.refresh(true,true);assert.notEqual(state.synchronizationScope,changed);assert.equal(changes.length,1);
  const permissionScope=state.synchronizationScope;userId='admin-two';await state.refresh(true,true);assert.notEqual(state.synchronizationScope,permissionScope);
  assert.ok(state.connected);
});

test('P01 A3 addressed cursor reconciles even with the same sequence after admission change; old reply is ignored',async()=>{
  const calls=[], applied=[];let hold=null,events=[];
  const api={async query(input){calls.push(input.after);const result={type:'addressed_updates',after:'10',events:input.after==='g1'?[]:events};if(hold){const pending=hold;hold=null;await pending.promise;}return result;}};
  const state=new AddressedUpdates({hidden:false},api),apply=async (changes,reconcile)=>{applied.push([changes.map(e=>e.id),reconcile]);return true;};
  state.setActive(true,'one');await state.poll(apply);assert.deepEqual(calls,['g1']);assert.deepEqual(applied,[[[],true]]);
  state.setActive(true,'one');assert.equal(await state.poll(apply),'10');assert.equal(calls.at(-1),'10');
  events=[event('old')];const pending=deferred();hold=pending;const old=state.poll(apply);
  state.setActive(true,'two');events=[];assert.equal(await state.poll(apply),null);assert.equal(calls.at(-1),'g1');assert.deepEqual(applied.at(-1),[[],true]);
  pending.resolve();assert.equal(await old,null);assert.ok(applied.every(([ids])=>!ids.includes('old')));
  assert.equal(await state.poll(apply),'10');assert.equal(calls.at(-1),'10');
});

test('P01 A3 read snapshot cannot retain or publish counts from the previous admission on the same chat',async()=>{
  let view=readView(['old']),hold=null;const commands=[];
  const api={async query(){const result=structuredClone(view);if(hold){const pending=hold;hold=null;await pending.promise;}return result;},async acknowledgeRead(command){commands.push(command);}};
  const state=new ConversationReadState(api,()=>{});assert.ok(state.select(true,'chat','one'));await state.refresh();assert.equal(state.count,1);
  const pending=deferred();hold=pending;const old=state.refresh();
  assert.ok(state.select(true,'chat','two'));assert.equal(state.snapshot,null);assert.equal(state.count,0);
  await state.acknowledge('chat',['old']);assert.deepEqual(commands,[]);
  view=readView(['new','another']);await state.refresh();pending.resolve();await old;
  assert.equal(state.count,2);assert.deepEqual(state.snapshot.unreadMessageIds,['new','another']);assert.equal(state.select(true,'chat','two'),false);
  assert.ok(state.select(true,'another-chat','two'));assert.equal(state.count,2);assert.equal(state.snapshot,null);
  state.select(false,null);assert.equal(state.count,0);
});

test('P01 A3 previous read receipt completion cannot refresh or clear the new scope',async()=>{
  let view=readView(['old']),queries=0;const receipt=deferred();
  const state=new ConversationReadState({async query(){queries++;return structuredClone(view);},async acknowledgeRead(){await receipt.promise;}},()=>{});
  state.select(true,'chat','one');await state.refresh();const old=state.acknowledge('chat',['old']);
  state.select(true,'chat','two');view=readView(['new']);await state.refresh();const count=queries;receipt.resolve();await old;
  assert.equal(queries,count);assert.deepEqual(state.snapshot.unreadMessageIds,['new']);
});

test('P01 A3 sound resets admission without replaying previous notifications or trusting an old cursor',async()=>{
  const calls=[];let cursor='10',hold=null;
  const api={async query(input){calls.push(input.after);const result={type:'notification_updates',after:cursor,events:[]};if(hold){const pending=hold;hold=null;await pending.promise;}return result;}};
  const document={hidden:false,addEventListener(){},removeEventListener(){},hasFocus(){return true;}};
  const state=new NotificationSound(document,api,()=>null);
  try{
    state.setActive(true,'one');await settle();assert.deepEqual(calls,[null]);
    state.setActive(true,'one');await state.poll('10');assert.deepEqual(calls,[null]);
    cursor='11';const pending=deferred();hold=pending;const old=state.poll();
    cursor='10';state.setActive(true,'two');await settle();assert.deepEqual(calls,[null,'10',null]);
    pending.resolve();await old;await state.poll('10');assert.deepEqual(calls,[null,'10',null]);
    await state.poll();assert.equal(calls.at(-1),'10');
  }finally{state.dispose();}
});
