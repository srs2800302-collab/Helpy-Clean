import assert from 'node:assert/strict';
import test from 'node:test';
import {AddressedUpdates} from '../src/presentation/addressed-updates.ts';
import {NotificationSound} from '../src/presentation/notification-sound.ts';
const token=(generation,sequence=10)=>`g1.${generation}.${sequence}`;
const a='a'.repeat(32),b='b'.repeat(32),c='c'.repeat(32);
const deferred=()=>{let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};};
function fixture(){
 const calls=[],applied=[];let cursor=token(a),events=[],hold=null,fail=false;
 const api={async query(input){calls.push(input.after);const result={type:'addressed_updates',after:cursor,events};if(hold){const pending=hold;hold=null;await pending.promise;}return result;}};
 const state=new AddressedUpdates({hidden:false},api);state.setActive(true,'one');
 const apply=async(changes,reconcile,replaced)=>{applied.push({changes,reconcile,replaced,pending:state.reconcilingGeneration});return !fail;};
 return {state,apply,calls,applied,set(next,changes=[]){cursor=next;events=changes;},fail(value){fail=value;},hold(){return hold=deferred();}};
}
test('P01 identical sequence with new generation forces one reconciliation and refuses to advance on failure',async()=>{
 const f=fixture();assert.equal(await f.state.poll(f.apply),null);assert.deepEqual(f.calls,['g1']);
 assert.equal(await f.state.poll(f.apply),'10');
 f.set(token(b),[{id:'old'}]);f.fail(true);assert.equal(await f.state.poll(f.apply),null);
 assert.deepEqual(f.applied.at(-1),{changes:[],reconcile:true,replaced:true,pending:true});
 assert.equal(f.state.reconcilingGeneration,true);
 f.fail(false);assert.equal(await f.state.poll(f.apply),null);assert.equal(f.calls.at(-1),token(a));
 assert.deepEqual(f.applied.at(-1),{changes:[],reconcile:true,replaced:false,pending:true});
 assert.equal(f.state.reconcilingGeneration,false);f.set(token(b));assert.equal(await f.state.poll(f.apply),'10');assert.equal(f.calls.at(-1),token(b));
});
test('P01 repeated replacement during failed reconciliation and downgrade cannot accept obsolete events',async()=>{
 const f=fixture();await f.state.poll(f.apply);f.fail(true);f.set(token(b));await f.state.poll(f.apply);
 f.set(token(c));await f.state.poll(f.apply);assert.equal(f.applied.at(-1).replaced,true);
 f.set(token(a));await f.state.poll(f.apply);assert.equal(f.applied.at(-1).replaced,true);
 f.fail(false);f.set('10',[{id:'obsolete'}]);await f.state.poll(f.apply);assert.deepEqual(f.applied.at(-1),{changes:[],reconcile:true,replaced:true,pending:true});
 f.set('10');assert.equal(await f.state.poll(f.apply),'10');
});
test('P01 previous session flight cannot mutate the newly admitted generation',async()=>{
 const f=fixture();await f.state.poll(f.apply);f.set(token(b));const hold=f.hold(),old=f.state.poll(f.apply);
 f.state.setActive(true,'two');f.set(token(c));await f.state.poll(f.apply);hold.resolve();assert.equal(await old,null);
 assert.equal(f.state.reconcilingGeneration,false);assert.equal(await f.state.poll(f.apply),'10');assert.equal(f.calls.at(-1),token(c));
});
test('P01 sound generation invalidation retires old pending response and restarts the independent cursor',async()=>{
 const calls=[];let hold=null,after='10';const doc={hidden:false,addEventListener(){},removeEventListener(){},hasFocus(){return true;}};
 const sound=new NotificationSound(doc,{async query(input){calls.push(input.after);const result={type:'notification_updates',after,events:[]};if(hold){const pending=hold;hold=null;await pending.promise;}return result;}},()=>null);
 try{sound.setActive(true,'one');await new Promise(resolve=>setImmediate(resolve));
 after='11';hold=deferred();const pending=hold,old=sound.poll();sound.invalidateCursor();after='10';await sound.poll();pending.resolve();await old;
 await sound.poll('10');assert.deepEqual(calls,[null,'10',null]);
 }finally{sound.dispose();}
});
