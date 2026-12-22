import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { query } from '../dist/application/queries.js';
import { LocalTextSafety } from '../dist/infrastructure/text-safety/local-text-safety.js';

const read = async (h, actor, input) => {
  const result = await query(h.repository, h.ports.auth, h.clock, actor, input, h.ports);
  assert.equal(result.ok, true, result.error?.code); return result.value;
};
const terminate = { type: 'terminate_negotiation', jobId: 'job', masterId: 'master', confirmed: true, reason: 'Reviewed negotiations' };
for (const actor of ['client:client', 'master:master', 'admin']) test(`R3 expired unprotected negotiation cannot be terminated before scheduler: ${actor}`, async () => {
  const h = harness(); await h.published(); await h.offer();
  h.clock.value = h.repository.state.jobs.job.cycles[0].countdown.deadline;
  for (const role of ['client:client', 'master:master']) {
    const view = await read(h, role, { type: 'dialogs' });
    const chat = view.dialogs.find(x => x.id === 'chat:job:master');
    assert.equal(chat.canSend, false); assert.equal(chat.canTerminate, false);
  }
  await h.reject(actor, terminate, 'PublicationExpired');
  assert.equal(h.repository.state.refusalStreak.master, undefined);
  await h.ok('admin', { type: 'publication_deadline', jobId: 'job', cycleIndex: 0 });
  assert.equal(h.repository.state.threads['chat:job:master'].mode, 'closed');
});
test('R3 protected negotiation retains reminder and explicit administrative close after deadline', async () => {
  const h = harness(); await h.published(); await h.offer(); await h.bilateral();
  const thread = h.repository.state.threads['chat:job:master'];
  const reminder = structuredClone(thread.reminder);
  assert.ok(reminder); h.clock.value = h.repository.state.jobs.job.cycles[0].countdown.deadline;
  await h.ok('admin', { type: 'publication_deadline', jobId: 'job', cycleIndex: 0 });
  assert.deepEqual(h.repository.state.threads[thread.id].reminder, reminder);
  for (const role of ['client:client', 'master:master']) {
    const view = await read(h, role, { type: 'dialogs' }); const chat = view.dialogs.find(x => x.id === thread.id);
    assert.equal(chat.canSend, true); assert.equal(chat.canTerminate, true);
  }
  await h.ok('admin', terminate); assert.equal(h.repository.state.threads[thread.id].mode, 'closed');
});
const request = id => ({type:'request_support', id, reason:'Synthetic request', photoIds:[], attachmentSetId:null});
for(const role of ['client','master']) test(`R3 voluntary support ${role}: concurrent pending, replay, open, close and withdrawal`, async()=>{
  const h=harness(), actor=`${role}:${role}`;
  const results=await Promise.all([h.execute(actor,request('a'),'request-a'),h.execute(actor,request('b'),'request-b')]);
  assert.equal(results.filter(x=>x.ok).length,1); assert.equal(results.find(x=>!x.ok).error.code,'Conflict');
  const id=Object.keys(h.repository.state.supportRequests)[0];
  await h.ok(actor,request(id),`request-${id}`);
  await h.reject(actor,request('pending'), 'Conflict');
  await h.ok('admin',{type:'support',id:'chat',userId:role,userRole:role,basis:'contact',basisId:id});
  await h.reject(actor,request('active'),'Conflict');
  await h.ok(actor,{type:'close_support',chatId:'chat'});
  await h.ok(actor,request('next')); await h.ok(actor,{type:'withdraw_support_request',requestId:'next'});
  await h.ok(actor,request('final'));
});
test('R3 unread filter is evaluated before pagination and cursors are bound to filter and role',async()=>{
  const h=harness(), actor='client:client';
  await h.ok(actor,request('request'));
  await h.ok('admin',{type:'support',id:'chat',userId:'client',userRole:'client',basis:'contact',basisId:'request'});
  const ids=[];
  for(let i=0;i<7;i++){const id=`message-${i}`;ids.push(id);h.clock.value++;await h.ok('admin',{type:'message',id,chatId:'chat',original:'Synthetic message',photoIds:[],sender:'helpy'});}
  await h.ok(actor,{type:'mark_chat_read',chatId:'chat',messageIds:ids.slice(3)});
  const input={type:'platform_inbox',cursor:null,limit:2};
  const all=await read(h,actor,input), first=await read(h,actor,{...input,unreadOnly:true});
  const eventIds=ids=>h.repository.state.events.filter(x=>x.type==='chat_message'&&ids.includes(x.subjectId)).map(x=>x.id);
  assert.deepEqual(new Set(first.events.map(x=>x.id)),new Set(eventIds(ids.slice(1,3))));
  assert.ok(first.nextCursor);assert.notDeepEqual(first.events,all.events);
  const second=await read(h,actor,{...input,unreadOnly:true,cursor:first.nextCursor});
  assert.deepEqual(second.events.map(x=>x.id),eventIds(ids.slice(0,1)));assert.equal(second.nextCursor,null);
  for(const [who,filter] of [[actor,{...input,cursor:first.nextCursor}],['master:master',{...input,unreadOnly:true,cursor:first.nextCursor}]]){
    const result=await query(h.repository,h.ports.auth,h.clock,who,filter,h.ports);assert.equal(result.ok,false);
  }
});
for(const mode of ['temporary','working']) test(`R3 actual text safety rejects contact before persistence and translation in ${mode}`,async()=>{
  const h=harness();await h.published();await h.offer();if(mode==='working')await h.assigned();
  h.ports.textSafety=new LocalTextSafety();let detected=0;h.ports.translation.detect=async()=>{detected++;throw Error('Detection must not run');};
  for(const role of ['client','master'])await h.reject(`${role}:${role}`,{type:'message',id:`phone-${role}`,chatId:'chat:job:master',original:'โทรศัพท์ +66 000 000 000',photoIds:[],sender:'user'},'TextRejected');
  assert.equal(detected,0);
});
