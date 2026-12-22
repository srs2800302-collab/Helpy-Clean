import assert from 'node:assert/strict';
import test from 'node:test';
import {AdministrationWorkspace} from '../src/application/administration-workspace.ts';
import {RepaymentSettings} from '../src/application/repayment-settings.ts';
import {ConversationWorkspace} from '../src/application/conversation-workspace.ts';
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};

test('M16 repayment explicit read waits for existing request',async()=>{
 const gate=deferred();let count=0;
 const state=new RepaymentSettings({async query(){count++;return gate.promise;}});
 const background=state.load(true);let done=false;const explicit=state.load().then(()=>{done=true;});
 try{await new Promise(r=>setImmediate(r));assert.equal(count,1);assert.equal(done,false,'explicit refresh completed before the actual response');}
 finally{gate.resolve({type:'repayment_methods',methods:[]});await Promise.all([background,explicit]);}
 assert.equal(state.admitted,true);
});
test('M16 conversation explicit read waits for existing poll and reports loading',async()=>{
 const gate=deferred();let count=0;
 const state=new ConversationWorkspace({async query(input){if(input.type==='dialogs'){count++;return gate.promise;}if(input.type==='support_requests')return {type:'support_requests',requests:[]};throw Error(input.type);}});
 const background=state.load(true);let done=false;const explicit=state.load().then(()=>{done=true;});
 try{await new Promise(r=>setImmediate(r));assert.equal(count,1);assert.equal(done,false,'explicit refresh completed before the actual response');assert.equal(state.loading,true);}
 finally{gate.resolve({type:'dialogs',dialogs:[]});await Promise.all([background,explicit]);}
 assert.equal(state.loading,false);assert.equal(state.loaded,true);
});

test('M16 employee access explicit refresh joins an existing poll',async()=>{
 const gate=deferred();let count=0;
 const state=new AdministrationWorkspace({async administration(){count++;return gate.promise;}});
 const view={level:'superadmin',canManage:true,admitted:true,scope:[],expiresAt:null,stepUpUntil:0,seats:3,staff:[],email:null};
 state.groupStatus.seats='saved';
 const background=state.load(true);let done=false;const explicit=state.load().then(()=>{done=true;});
 try{await new Promise(r=>setImmediate(r));assert.equal(count,1);assert.equal(done,false);assert.equal(state.readStatus,'loading');}
 finally{gate.resolve(view);await Promise.all([background,explicit]);}
 assert.equal(state.readStatus,null);assert.equal(state.groupStatus.seats,undefined);assert.equal(state.view,view);
});
