import assert from 'node:assert/strict';
import test from 'node:test';
import {policy} from '../../backend/test/f2-fixtures.mjs';
import {AdministrationWorkspace} from '../src/application/administration-workspace.ts';
import {SystemSettings} from '../src/application/system-settings.ts';
import {ActivityWorkspace} from '../src/application/activity-workspace.ts';
import {ApiClientFailure} from '../src/application/catalog-workspace.ts';

const employee={userId:'employee',active:true,permissions:['catalog'],settingsConfigured:true,delegation:{permissions:['support'],expiresAt:null,expiredAt:null}};
const adminView={level:'superadmin',canManage:true,admitted:true,scope:['catalog','support','finance'],expiresAt:null,stepUpUntil:0,seats:3,staff:[employee],email:null};
test('R54 M02: each group returns to clean state independently, pending command is retained',async()=>{
  const state=new AdministrationWorkspace({async administration(){throw new ApiClientFailure('timeout',undefined,true);}});
  state.view=structuredClone(adminView);state.select('employee');
  state.permissions.add('support');state.editGroup('permissions');state.seats='4';state.editGroup('seats');
  state.permissions.delete('support');state.editGroup('permissions');assert.deepEqual([...state.dirtyGroups],['seats']);
  state.delegatedPermissions.add('finance');state.editGroup('delegation');state.delegatedPermissions.delete('finance');state.editGroup('delegation');assert.deepEqual([...state.dirtyGroups],['seats']);
  state.secret='new-key';state.editGroup('key');state.secret='';state.editGroup('key');assert.deepEqual([...state.dirtyGroups],['seats']);
  state.seats='3';state.editGroup('seats');assert.equal(state.dirtyGroups.size,0);
  state.permissions.add('support');state.editGroup('permissions');await state.perform({action:'assign',userId:'employee',permissions:[...state.permissions]});
  const pending=state.pending;state.editGroup('permissions');assert.equal(state.pending,pending);assert.equal(state.groupStatus.permissions,'mutationUncertain');
});

function wirePolicy(){return JSON.parse(JSON.stringify(policy({providerConfirmation:900,repaymentRoutes:['cash','bank_transfer']}),(_,v)=>typeof v==='bigint'?String(v):v));}
function fixture(){const current=wirePolicy(),view={type:'admin_policy',current,latestVersion:current.version,revisions:[{version:current.version,effectiveAt:current.effectiveAt}]};return {view,commit(envelope){const next=envelope.command.policy;if(!view.revisions.some(r=>r.version===next.version)){view.current=structuredClone(next);view.latestVersion=next.version;view.revisions.push({version:next.version,effectiveAt:next.effectiveAt});}}};}
test('R54 M05: executing, confirmed, known refusal and unknown response keep distinct states',async()=>{
  const f=fixture(),ids=[];let release,mode='delay';
  const state=new SystemSettings({async query(){return structuredClone(f.view);},async command(envelope){ids.push(envelope.operationId);if(mode==='delay')await new Promise(yes=>{release=yes;});if(mode==='reject')throw new ApiClientFailure('api','Conflict');f.commit(envelope);if(mode==='unknown')throw new ApiClientFailure('api','RepositoryOutcomeUnknown',true);return {kind:'policy',id:null};}});
  await state.load();state.edit('historyLimit',50);const work=state.publish();assert.equal(state.busy,true);assert.ok(state.pending);assert.equal(state.status,null);release();await work;assert.equal(state.status,'saved');assert.equal(state.pending,null);assert.equal(state.view.current.historyLimit,50);
  mode='reject';state.edit('historyLimit',51);await state.publish();assert.equal(state.status,'conflict');assert.equal(state.pending,null);assert.equal(state.draft.historyLimit,51);
  mode='unknown';await state.publish();assert.equal(state.status,'mutationUncertain');const original=state.pending;assert.ok(original);mode='ok';await state.retry();assert.equal(ids.at(-1),original.operationId);assert.equal(state.status,'saved');assert.equal(state.pending,null);assert.equal(f.view.revisions.length,3);
});
test('R54 M05: acknowledged command with failed projection keeps exact retry envelope',async()=>{
  const f=fixture(),ids=[];let failRead=false;
  const state=new SystemSettings({async query(){if(failRead)throw Error('projection unavailable');return structuredClone(f.view);},async command(envelope){ids.push(envelope.operationId);f.commit(envelope);return {kind:'policy',id:null};}});
  await state.load();state.edit('historyLimit',50);failRead=true;await state.publish();assert.equal(state.status,'mutationUncertain');const original=state.pending;assert.ok(original);assert.equal(state.draft.historyLimit,50);failRead=false;await state.retry();assert.equal(ids[0],ids[1]);assert.equal(state.pending,null);assert.equal(state.status,'saved');assert.equal(f.view.revisions.length,2);
});


test('R54 M05 background poll remains invisible and stale read cannot replace publication',async()=>{
  const f=fixture();let deferred=null,mode='normal',reads=0,commands=0;
  const state=new SystemSettings({async query(){reads++;const snapshot=structuredClone(f.view);if(mode==='delay')return new Promise((resolve,reject)=>{deferred={resolve:()=>resolve(snapshot),reject};});if(mode==='error')throw Error('offline');if(mode==='denied')throw new ApiClientFailure('api','Forbidden');return snapshot;},async command(envelope){commands++;f.commit(envelope);return {kind:'policy',id:null};}});
  await state.load();let redraws=0;state.subscribe(()=>redraws++);
  mode='delay';const poll=state.load(true);assert.equal(state.loading,false);assert.equal(redraws,0);
  const count=reads;await state.load(true);assert.equal(reads,count);
  deferred.resolve();await poll;assert.equal(state.loading,false);assert.equal(redraws,0);
  mode='delay';const stale=state.load(true);const old=deferred;state.edit('historyLimit',50);mode='normal';await state.publish();assert.equal(commands,1);assert.equal(state.status,'saved');assert.equal(state.view.current.historyLimit,50);
  old.resolve();await stale;assert.equal(state.view.current.historyLimit,50);assert.equal(state.status,'saved');assert.equal(state.loading,false);
  f.view.current.historyLimit=52;f.view.current.version='other';f.view.latestVersion='other';await state.load(true);assert.equal(state.view.current.historyLimit,52);assert.equal(state.draft.historyLimit,52);
  mode='error';await state.load(true);assert.equal(state.status,'loadFailed');assert.equal(state.loading,false);assert.ok(state.view);
  mode='normal';await state.load(true);assert.equal(state.status,null);
  mode='delay';const explicit=state.load();assert.equal(state.loading,true);deferred.resolve();await explicit;assert.equal(state.loading,false);
  mode='denied';await state.load(true);assert.equal(state.status,'accessDenied');assert.equal(state.view,null);assert.equal(state.loading,false);
});


test('R54 owner acceptance: policy publication requires a changed draft and restoration is clean',async()=>{
  const f=fixture();let commands=0;
  const state=new SystemSettings({async query(){return structuredClone(f.view);},async command(envelope){commands++;f.commit(envelope);return {kind:'policy',id:null};}});
  await state.load();assert.equal(state.canPublish,false);await state.publish();assert.equal(commands,0);
  const duration=state.draft.initialDuration,history=state.draft.historyLimit,at=state.draft.effectiveAt;
  state.edit('initialDuration',duration);assert.equal(state.canPublish,false);
  state.edit('historyLimit',Number(history)+1);assert.equal(state.canPublish,true);
  state.edit('initialDuration',Number(duration)+3600);state.edit('historyLimit',history);assert.equal(state.canPublish,true);
  state.edit('initialDuration',duration);assert.equal(state.dirty,false);assert.equal(state.canPublish,false);
  state.edit('effectiveAt',Number(at)+60);assert.equal(state.canPublish,true);state.edit('effectiveAt',at);assert.equal(state.canPublish,false);
  const routes=structuredClone(state.draft.clientPaymentRoutes),rate=structuredClone(state.draft.commission);
  state.edit('clientPaymentRoutes',routes.slice(1));assert.equal(state.canPublish,true);
  state.edit('clientPaymentRoutes',[...routes.slice(1),routes[0]]);assert.equal(state.canPublish,false);assert.deepEqual(state.draft.clientPaymentRoutes,routes);
  state.edit('commission',{numerator:String(BigInt(rate.numerator)*10n),denominator:String(BigInt(rate.denominator)*10n)});assert.equal(state.canPublish,false);assert.deepEqual(state.draft.commission,rate);
  await state.publish();assert.equal(commands,0);
  state.edit('historyLimit',Number(history)+1);await state.publish();assert.equal(commands,1);assert.equal(state.canPublish,false);assert.equal(state.status,'saved');
});


test('R54 M12: manual Inbox refresh joins a compatible background read and shows loading until completion',async()=>{
  let release,reads=0,held=false;
  const inbox={type:'platform_inbox',events:[],messages:[],employees:[],nextCursor:null};
  const state=new ActivityWorkspace({async query(input){if(input.type==='session')return {type:'session',role:'admin',capabilities:{finance:true}};if(input.type==='platform_inbox'){reads++;if(held)await new Promise(resolve=>{release=resolve;});return structuredClone(inbox);}throw Error(input.type);}});
  await state.load('inbox');held=true;const poll=state.load('inbox',false,true);await Promise.resolve();assert.equal(state.busy,false);assert.equal(reads,2);
  let complete=false;const manual=state.load('inbox').then(()=>{complete=true;});assert.equal(state.busy,true);await Promise.resolve();assert.equal(complete,false);
  release();await Promise.all([poll,manual]);assert.equal(state.busy,false);assert.equal(reads,2);assert.equal(state.status,null);
});
test('R54 M12: a different page waits for a preceding background read and performs its own authorized read',async()=>{
  let release,financeReads=0;const inbox={type:'platform_inbox',events:[],messages:[],employees:[],nextCursor:null};
  const finance={type:'financial_overview',masterId:null,records:[],nextCursor:null,debt:null};
  const state=new ActivityWorkspace({async query(input){if(input.type==='session')return {type:'session',role:'admin',capabilities:{finance:true}};if(input.type==='platform_inbox'){await new Promise(resolve=>{release=resolve;});return inbox;}if(input.type==='financial_overview'){financeReads++;return finance;}throw Error(input.type);}});
  const poll=state.load('inbox',false,true);await Promise.resolve();const manual=state.load('finance');assert.equal(state.busy,true);assert.equal(financeReads,0);release();await Promise.all([poll,manual]);assert.equal(financeReads,1);assert.deepEqual(state.finance,finance);assert.equal(state.busy,false);
});
test('R54 M12: changing a filter during a poll invalidates the old read and presents the new scope immediately',async()=>{
  let release,reads=0;const seen=[];const state=new ActivityWorkspace({async query(input){if(input.type==='session')return {type:'session',role:'admin',capabilities:{finance:true}};if(input.type==='platform_inbox'){reads++;if(reads===2)await new Promise(resolve=>{release=resolve;});return {type:'platform_inbox',events:[{id:String(input.eventType??'all'),type:'contact_requested',at:10}],messages:[],employees:[],nextCursor:null};}throw Error(input.type);}});
  await state.load('inbox');state.status='saved';state.subscribe(()=>seen.push({type:state.inboxFilter.eventType,inbox:state.inbox,busy:state.busy}));const poll=state.load('inbox',false,true);await Promise.resolve();state.setInboxFilter({eventType:'contact_requested'});assert.equal(seen.at(-1).type,'contact_requested');assert.equal(seen.at(-1).inbox,null);assert.equal(state.status,null);release();await poll;for(let i=0;i<20&&state.busy;i++)await Promise.resolve();assert.equal(reads,3);assert.equal(state.inbox.events[0].id,'contact_requested');assert.equal(state.busy,false);
});
