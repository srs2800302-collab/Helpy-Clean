import { authorize, checked, failure, notificationTypes, own, put, requireThat, success, visibleNotification } from '../domain/core.js';
import type { DomainEvent, NotificationType, Principal, Result } from '../domain/core.js';
import { requireActive } from '../domain/accounts.js';
import { cycle, feed } from '../domain/marketplace.js';
import type { CorePorts } from './domain-core.js';
import { notificationPreference } from './invariants.js';
import { notificationApplicable, notificationResource } from './notification-resource.js';
import { operationalAudit } from './operational-audit.js';
import { pushChannel } from './ports.js';
import type { CoreState, Delivery, DispatchOutcome, PushBinding, PushOutcome, PushIdentityPort } from './ports.js';
import { currentRecipientLocale } from './background-translations.js';
import * as Validate from './validation.js';

const retrySeconds = 120, maxAttempts = 2;
// Longer than the bounded FCM HTTP request; expiration never authorizes a resend.
const claimSeconds = 300;
type RetryPolicy = {safeRetry:boolean;maxAttempts:number;retrySeconds:number};
const noRetry:RetryPolicy={safeRetry:false,maxAttempts:1,retrySeconds:0};
function boundPolicy(state:CoreState,id:string):RetryPolicy {
  const facts=state.events.find(record=>record.type==='operation:notification_bound'&&record.subjectId===id)?.facts;
  return facts?.safeRetry===true&&facts.maxAttempts===maxAttempts&&typeof facts.retrySeconds==='number'&&Number.isSafeInteger(facts.retrySeconds)&&facts.retrySeconds>=retrySeconds&&facts.retrySeconds<=86400?
    {safeRetry:true,maxAttempts,retrySeconds:facts.retrySeconds}:noRetry;
}
async function livePolicy(ports:CorePorts):Promise<RetryPolicy|null> {
  const push=ports.notifications.push;
  if(!push||!ports.repository.transactWithPushRetirement||!ports.notifications.capability)return null;
  let result:Awaited<ReturnType<NonNullable<CorePorts['notifications']['capability']>>>;
  try { result=await ports.notifications.capability(pushChannel); } catch { return null; }
  if(!result.ok)return null;
  const value=result.value;
  if(value.providerId!==push.provider.providerId||value.channel!==pushChannel||value.kind!=='push'||value.available!==true||value.authenticatedOutcomes!==true||value.idempotentDelivery!==false||value.reconciliation!==false||typeof value.safeRetry!=='boolean'||!Number.isSafeInteger(value.maxAttempts)||value.maxAttempts<1||value.maxAttempts>5||!Number.isSafeInteger(value.retrySeconds)||value.retrySeconds<0||value.retrySeconds>86400)return null;
  return value.safeRetry&&value.maxAttempts>=2?{safeRetry:true,maxAttempts,retrySeconds:Math.max(retrySeconds,value.retrySeconds)}:noRetry;
}
function retryAllowed(bound:RetryPolicy,live:RetryPolicy|null,attempt:number):boolean {
  return bound.safeRetry&&live?.safeRetry===true&&attempt<Math.min(bound.maxAttempts,live.maxAttempts);
}
const targetStates = ['accepted', 'failed', 'invalid', 'unknown', 'retryable', 'skipped'] as const;

export function pushTargetViews(delivery: Delivery, events: readonly DomainEvent[]) {
  const targets = new Map<string, { id: string; attempt: number; status: PushOutcome | 'pending'; at: number }>();
  const bound=events.find(record=>record.type==='operation:notification_bound'&&record.subjectId===delivery.id)?.facts;
  // Old audit facts did not record safeRetry. Validate historical attempts,
  // but boundPolicy never grants a new retry from such legacy facts.
  const limit=bound?.safeRetry===false?1:maxAttempts;
  const delay=typeof bound?.retrySeconds==='number'?Math.max(retrySeconds,bound.retrySeconds):retrySeconds;
  for (const event of events) {
    if (event.subjectId !== delivery.id || event.type !== 'operation:push_claim' && event.type !== 'operation:push_result') continue;
    const { targetId, attempt, status } = event.facts;
    requireThat(typeof targetId === 'string' && /^[a-f0-9]{64}$/.test(targetId) && typeof attempt === 'number' &&
      Number.isSafeInteger(attempt) && attempt >= 1 && attempt <= limit && event.actorRole === 'admin' &&
      event.facts.eventId === delivery.eventId && event.facts.recipientId === delivery.recipientId, 'InvalidReference');
    const previous = targets.get(targetId);
    if (event.type === 'operation:push_claim') {
      requireThat(!previous && attempt === 1 || previous?.status === 'retryable' && attempt === previous.attempt + 1 && event.at >= previous.at + delay, 'InvalidReference');
      targets.set(targetId, { id: targetId, attempt, status: 'pending', at: event.at });
    } else {
      requireThat(previous?.attempt === attempt && previous.status === 'pending' && targetStates.some(value => value === status), 'InvalidReference');
      targets.set(targetId, { id: targetId, attempt, status: status as PushOutcome, at: event.at });
    }
  }
  return targets;
}

function admitted(state: CoreState, event: DomainEvent, userId: string, role: PushBinding['role'], notBefore: number, now: number): boolean {
  const type = event.type as NotificationType;
  if (event.at <= notBefore || !notificationTypes.includes(type) || !visibleNotification(type, role) ||
      !event.recipients.includes(userId) || own(event.recipientRoles, userId) !== role ||
      type === 'chat_message' && event.actorId === userId || !notificationApplicable(state, event, userId, now)) return false;
  const recipient = own(state.users, userId);
  if (!recipient || !(role === 'client' ? recipient.clientActive : recipient.masterActive)) return false;
  if (type === 'job_published') {
    const job = event.context.kind === 'job' ? own(state.jobs, event.context.jobId) : undefined;
    if (!job || role !== 'master' || cycle(job).publishedAt !== event.at || !feed(state, userId, recipient.specialization, now).some(value => value.id === job.id)) return false;
  }
  const preference = notificationPreference(state, userId, role, [pushChannel]);
  if (!preference?.channels.includes(pushChannel) || !preference.eventTypes.includes(type)) return false;
  // An event must be eligible throughout its lifetime, not just at send time.
  const index = state.events.indexOf(event);
  let eventEnabled=true,channelEnabled=true;
  for(let i=0;i<state.events.length;i++){
    if(i===index&&(!eventEnabled||!channelEnabled))return false;
    const record=state.events[i]!;
    if(record.type!=='operation:preferences'||record.actorId!==userId||record.actorRole!==role||record.proof?.kind!=='preferences')continue;
    eventEnabled=record.proof.preference.eventTypes.includes(type);
    if(record.facts.pushAvailable===true)channelEnabled=record.proof.preference.channels.includes(pushChannel);
    if(i>index&&(!eventEnabled||!channelEnabled))return false;
  }
  return true;
}

// Legacy D03 could persist an invalid result but fail to retire its binding.
// Recover only the exact still-existing generation, never infer a raw token
// from portable audit data or invalidate an unrelated replacement.
async function legacyInvalid(state:Pick<CoreState,'events'|'deliveries'>,providerId:string,binding:PushBinding,identity:PushIdentityPort):Promise<DomainEvent|null>{
  for(const record of state.events){
    if(record.type!=='operation:push_result'||record.facts.status!=='invalid'||record.facts.retiredAtomically===true||record.facts.recipientId!==binding.userId)continue;
    const row=own(state.deliveries,record.subjectId);
    if(!row||row.channel!==pushChannel||row.recipientRole!==binding.role)continue;
    if(!state.events.some(event=>event.type==='operation:notification_bound'&&event.subjectId===row.id&&event.facts.providerId===providerId))continue;
    if(record.facts.targetId===await identity.digest(JSON.stringify([row.id,binding.id])))return record;
  }
  return null;
}
async function retireLegacy(ports:CorePorts,binding:PushBinding,proof:DomainEvent):Promise<Result<boolean>>{
  const push=ports.notifications.push,repository=ports.repository;
  if(!push||!repository.transactWithPushRetirement)return failure('RouteUnavailable');
  const retirement={providerId:push.provider.providerId,tokenDigest:await push.identity.digest(binding.token)};
  // The original durable invalid result is the proof for this local repair.
  return repository.transactWithPushRetirement(`push-legacy-retire:${proof.facts.targetId}:${proof.facts.attempt}`,'helpy-push-retirement','invalid',state=>checked(()=>{
    requireThat(state.events.some(event=>event.id===proof.id&&event.type==='operation:push_result'&&event.facts.status==='invalid'),'InvalidReference');
    return true;
  }),retirement);
}

function eligibleBinding(state: CoreState, event: DomainEvent, binding: PushBinding) {
  if (binding.boundary === null) return true;
  const index = state.events.findIndex(record => record.id === binding.boundary);
  return index >= 0 && state.events.indexOf(event) > index;
}

export function discoverPush(ports: CorePorts, state: CoreState, event: DomainEvent, userId: string, existing?: Delivery): boolean {
  const push = ports.notifications.push, role = own(event.recipientRoles, userId);
  return !!push && (role === 'client' || role === 'master') &&
    (existing === undefined || existing.status === 'requested' || existing.status === 'pending') &&
    admitted(state, event, userId, role, push.provider.notBefore, ports.clock.now());
}

export async function registerPush(ports: CorePorts, session: string, device: string, token: string | null): Promise<Result<{bindingId:string|null}>> {
  const push = ports.notifications.push;
  if (!push) return failure('RouteUnavailable');
  if (!/^[a-f0-9]{64}$/.test(device) || token !== null && !/^[A-Za-z0-9:_-]{16,4096}$/.test(token) || session.length > 4096) return failure('InvalidIdentity');
  const identity = await Validate.callPort(() => push.auth.authenticate(session), Validate.principal, 'Unauthorized');
  if (!identity.ok) return identity;
  const { userId, role } = identity.value;
  if (role !== 'client' && role !== 'master') return failure('Unauthorized');
  try {
    if (token === null) {
      await push.bindings.unbind(device, userId, role, session);
      return success({bindingId:null});
    }
    if (!await push.provider.ready()) return failure('RouteUnavailable');
    const fresh = await push.auth.authenticate(session);
    if (!fresh.ok || fresh.value.userId !== userId || fresh.value.role !== role) return failure('Unauthorized');
    const previous=await push.bindings.byDevice(device);
    const state = ports.repository.readPushRegistration
      ? await ports.repository.readPushRegistration(userId,previous??undefined)
      : await ports.repository.read();
    const active = checked(() => requireActive(own(state.users, userId), fresh.value, role));
    if (!active.ok) return active;
    const invalid=previous&&await legacyInvalid(state,push.provider.providerId,previous,push.identity);
    if(previous&&invalid){
      const retired=await retireLegacy(ports,previous,invalid);
      if(!retired.ok)return retired;
      if(previous.token===token)return failure('Conflict');
    }
    const binding = { id: await push.identity.newBindingId(), device, userId, role, boundary: state.events.at(-1)?.id ?? null, token, session };
    const bindingId=await push.bindings.set(binding);
    return bindingId ? success({bindingId}) : failure('Conflict');
  } catch { return failure('RepositoryOutcomeUnknown'); }
}

export async function dispatchPush(ports: CorePorts, session: string, actor: Principal, eventId: string, recipientId: string, id: string): Promise<Result<DispatchOutcome>> {
  const push = ports.notifications.push;
  const { repository:atomic, clock } = ports;
  const scope={kind:'delivery' as const,actorId:recipientId,eventId,channel:pushChannel,deliveryId:id};
  let repository:import('./ports.js').OperationTransaction;
  try {repository=await atomic.operationTransaction?.(scope)??atomic;}catch{return failure('RepositoryUnavailable');}
  const scheduler = async () => {
    const current = await Validate.callPort(() => ports.auth.authenticate(session), Validate.principal, 'Unauthorized');
    return current.ok && checked(() => { authorize(current.value, 'scheduler'); requireThat(current.value.userId === actor.userId && current.value.role === actor.role, 'Unauthorized'); }).ok;
  };
  const before = await Validate.readRepository(repository);
  if (!before.ok) return before;
  const event = before.value.events.find(record => record.id === eventId);
  const role = event && own(event.recipientRoles, recipientId);
  if (!event || !event.recipients.includes(recipientId) || (role !== 'client' && role !== 'master')) return failure('Unauthorized');
  const access = (state: CoreState) => {
    const source = state.events.find(record => record.id === eventId);
    return !!push && source && admitted(state, source, recipientId, role, push.provider.notBefore, clock.now());
  };
  const existing = (state: CoreState) => Object.values(state.deliveries).find(row => row.eventId === eventId && row.recipientId === recipientId && row.channel === pushChannel);
  const result = (delivery: Delivery): DispatchOutcome => delivery.status === 'pending' ? 'requested' : delivery.status;
  const found = existing(before.value);
  const boundProvider=found?before.value.events.find(record=>record.type==='operation:notification_bound'&&record.subjectId===id)?.facts.providerId:push?.provider.providerId;
  if (found && found.id !== id) return failure('Conflict');
  if(typeof boundProvider!=='string'||!boundProvider)return failure('RouteUnavailable');
  const signature = JSON.stringify([eventId, recipientId, role, boundProvider]);
  if (found && ['accepted', 'failed', 'unknown'].includes(found.status)) return success(result(found));
  if (!found && !access(before.value)) return failure('RouteUnavailable');
  try {
    // Never recover by re-sending a durable pending target. Only resolve an
    // expired claim as unknown, using the same result key as the active sender.
    if(found?.status==='pending'){
      if(!await scheduler())return failure('Unauthorized');
      for(const entry of pushTargetViews(found,before.value.events).values())if(entry.status==='pending'&&clock.now()>=entry.at+claimSeconds){
        const resultId=`push-result:${entry.id}:${entry.attempt}`;
        const recovered=await repository.transact(resultId,actor.userId,'unknown','return',state=>checked(()=>{
          const row=own(state.deliveries,id);requireThat(row?.status==='pending','Conflict');
          const latest=pushTargetViews(row,state.events).get(entry.id);
          requireThat(latest?.status==='pending'&&latest.attempt===entry.attempt&&clock.now()>=latest.at+claimSeconds,'Conflict');
          operationalAudit(state,clock,resultId,'push_result',id,{eventId,recipientId,targetId:entry.id,attempt:entry.attempt,status:'unknown'},clock.now(),actor.userId);
          return true;
        }));
        if(!recovered.ok&&recovered.error.code!=='Conflict')return recovered;
      }
    }
    const sameProvider=!!push&&push.provider.providerId===boundProvider;
    const active=!!(sameProvider&&access(before.value));
    const bindings:PushBinding[]=[];
    const listed=active&&push?await push.bindings.list(recipientId,role):[];
    const boundaries=listed.flatMap(binding=>binding.boundary===null?[]:[binding.boundary]);
    if(boundaries.length)repository=await atomic.operationTransaction?.({...scope,bindingBoundaries:boundaries})??atomic;
    const context=boundaries.length?await repository.read():before.value;
    const currentSource=context.events.find(value=>value.id===eventId);
    if(!currentSource)return failure('InvalidReference');
    if(push)for(const binding of listed){
      const invalid=await legacyInvalid(before.value,push.provider.providerId,binding,push.identity);
      if(invalid){
        // Even a failed local repair must not authorize the known-invalid target;
        // other bindings continue independently.
        try{await retireLegacy(ports,binding,invalid);}catch{ /* retry repair on later discovery */ }
        continue;
      }
      if(eligibleBinding(context,currentSource,binding))bindings.push(binding);
    }
    const live=active&&bindings.length?await livePolicy(ports):null;
    if(!found&&(!bindings.length||!live||!push))return failure('RouteUnavailable');
    if (!found) {
      const prepared = await repository.transact(`delivery:${id}`, actor.userId, signature, 'return', state => checked(() => {
        requireThat(!existing(state) && !own(state.deliveries, id), 'Conflict');
        put(state.deliveries, id, { id,eventId,recipientId,recipientRole:role,channel:pushChannel,attempt:1,status:'requested' });
        operationalAudit(state, clock, `push-bound:${id}`, 'notification_bound', id,
          { channel: pushChannel, providerId: boundProvider, idempotentDelivery: false, reconciliation: false, ...live! }, clock.now(), actor.userId);
        return true;
      }), state => checked(() => requireThat(access(state), 'RouteUnavailable')));
      if (!prepared.ok) return prepared;
    }
    const claimed = await atomic.claimDelivery(id);
    if (!claimed.ok) return claimed;
    const targetIds = push ? await Promise.all(bindings.map(async binding => ({ binding, targetId: await push.identity.digest(JSON.stringify([id, binding.id])) }))) : [];
    type Target = ReturnType<typeof pushTargetViews> extends Map<string, infer T> ? T : never;
    const due = (previous:Target|undefined,bound:RetryPolicy,current:RetryPolicy|null) => current!==null&&
      (!previous||previous.status==='retryable'&&retryAllowed(bound,current,previous.attempt)&&clock.now()>=previous.at+Math.max(bound.retrySeconds,current.retrySeconds));
    if(push&&live)for (const { binding, targetId } of targetIds) {
      if (!await scheduler()) return failure('Unauthorized');
      const current = await repository.read(), delivery = own(current.deliveries, id);
      if (!delivery || delivery.status !== 'pending') return delivery ? success(result(delivery)) : failure('InvalidReference');
      if (!current.events.some(record => record.type === 'operation:notification_bound' && record.subjectId === id && record.facts.providerId === push.provider.providerId)) return failure('RouteUnavailable');
      if (!access(current)) break;
      const previous = pushTargetViews(delivery, current.events).get(targetId);
      const currentPolicy=await livePolicy(ports),bound=boundPolicy(current,id);
      if (!due(previous,bound,currentPolicy)) continue;
      const attempt = (previous?.attempt ?? 0) + 1, claimId = `push-claim:${targetId}:${attempt}`;
      const facts = { eventId, recipientId, targetId, attempt };
      const claim = await repository.transact(claimId, actor.userId, signature, 'reject', state => checked(() => {
        const row = own(state.deliveries, id), source = state.events.find(record => record.id === eventId);
        requireThat(row?.status === 'pending' && source && access(state) && eligibleBinding(state, source, binding), 'RouteUnavailable');
        const entry = pushTargetViews(row, state.events).get(targetId);
        requireThat(due(entry,boundPolicy(state,id),currentPolicy) && (entry?.attempt ?? 0) === attempt - 1, 'Conflict');
        operationalAudit(state, clock, claimId, 'push_claim', id, facts, clock.now(), actor.userId);
        return true;
      }));
      if (!claim.ok) { if (claim.error.code === 'Conflict' || claim.error.code === 'RouteUnavailable') continue; return claim; }
      let status:PushOutcome;
      try { status = await push.provider.send({ id:event.id, type:event.type as NotificationType, at:event.at, recipientId, recipientRole:role,
        locale:'en',sender:'helpy',soundRequested:false,resource:notificationResource(event,true) }, async () => {
        if (!await scheduler()) return null;
        const match = (await push.bindings.list(recipientId, role)).find(value => value.id === binding.id);
        if (!match) return null;
        const live = await push.auth.authenticate(match.session);
        if (!live.ok || live.value.userId !== recipientId || live.value.role !== role) return null;
        const locale = await currentRecipientLocale(current, recipientId, role, ports.recipientLocales);
        if(!locale.ok)return null;
        const currentPolicy=await livePolicy(ports);
        const latest = await repository.read(), source = latest.events.find(record => record.id === eventId),row=own(latest.deliveries,id);
        if (!currentPolicy||!row||row.status!=='pending'||!source||!access(latest)||!eligibleBinding(latest,source,match)) return null;
        const entry=pushTargetViews(row,latest.events).get(targetId),bound=boundPolicy(latest,id);
        if(entry?.status!=='pending'||entry.attempt!==attempt||clock.now()>=entry.at+claimSeconds||
          attempt>1&&(!previous||!retryAllowed(bound,currentPolicy,attempt-1)||clock.now()<previous.at+Math.max(bound.retrySeconds,currentPolicy.retrySeconds)))return null;
        const soundRequested = notificationPreference(latest, recipientId, role, [pushChannel]).soundRequested;
        // Fence the binding and the claim at the last asynchronous boundary.
        const stillBound=(await push.bindings.list(recipientId, role)).some(value => value.id === match.id);
        return stillBound&&clock.now()<entry.at+claimSeconds ?
          {token:match.token,bindingId:match.id,locale:locale.value??'en',soundRequested} : null;
      }); } catch { status='unknown'; }
      if(status==='retryable'&&!retryAllowed(bound,currentPolicy,attempt))status='failed';
      const resultId = `push-result:${targetId}:${attempt}`;
      const update = (state:CoreState) => checked(() => {
        const row = own(state.deliveries, id);
        requireThat(row?.status === 'pending', 'InvalidTransition');
        const entry=pushTargetViews(row,state.events).get(targetId);
        requireThat(entry?.status==='pending'&&entry.attempt===attempt,'InvalidTransition');
        operationalAudit(state, clock, resultId, 'push_result', id, { ...facts, status }, clock.now(), actor.userId);
        return true;
      });
      let saved:Result<boolean>;
      if(status==='invalid'){
        if(!repository.transactWithPushRetirement)return failure('RouteUnavailable');
        const retire=repository.transactWithPushRetirement.bind(repository);
        const retirement={providerId:push.provider.providerId,tokenDigest:await push.identity.digest(binding.token)};
        // A late UNREGISTERED still retires the token, but cannot rewrite a
        // previously resolved unknown outcome. Use a distinct local commit key.
        const retireId=`push-invalid:${targetId}:${attempt}`;
        const persist=()=>retire(retireId,actor.userId,status,state=>checked(()=>{
          const row=own(state.deliveries,id),entry=row&&pushTargetViews(row,state.events).get(targetId);
          if(entry?.attempt===attempt&&entry.status==='unknown')return true;
          requireThat(row?.status==='pending'&&entry?.attempt===attempt&&entry.status==='pending','InvalidTransition');
          operationalAudit(state,clock,resultId,'push_result',id,{...facts,status,retiredAtomically:true},clock.now(),actor.userId);
          return true;
        }),retirement);
        saved=await persist();
        // Retry only the atomic local transaction, never the provider request.
        if(!saved.ok&&(saved.error.code==='RepositoryUnavailable'||saved.error.code==='RepositoryOutcomeUnknown'))saved=await persist();
      }else saved=await repository.transact(resultId,actor.userId,status,'return',update);
      if (!saved.ok) {
        if(saved.error.code!=='Conflict'&&saved.error.code!=='InvalidTransition')return saved;
        const latest=await repository.read(),row=own(latest.deliveries,id);
        const entry=row&&pushTargetViews(row,latest.events).get(targetId);
        if(!entry||entry.status==='pending')return saved;
      }
    }
    const finalPolicy=active&&bindings.length?await livePolicy(ports):null;
    return await repository.transact(`push-summary:${id}`, actor.userId, signature, 'return', state => checked(() => {
      const row = own(state.deliveries, id);
      requireThat(row, 'InvalidReference');
      if (row.status !== 'pending') return result(row);
      const entries = pushTargetViews(row, state.events), stillActive = sameProvider&&access(state),bound=boundPolicy(state,id);
      requireThat(![...entries.values()].some(entry => entry.status === 'pending') &&
        (!stillActive || targetIds.every(({targetId}) => {
          const entry = entries.get(targetId);
          return !!entry && !(entry.status==='retryable'&&bound.safeRetry&&entry.attempt<bound.maxAttempts&&(!finalPolicy||retryAllowed(bound,finalPolicy,entry.attempt)));
        })), 'Conflict');
      row.status = [...entries.values()].some(entry => entry.status === 'unknown') ? 'unknown' :
        [...entries.values()].some(entry => entry.status === 'accepted') ? 'accepted' : 'failed';
      operationalAudit(state, clock, `push-summary:${id}`, 'notification_result', id, { eventId, channel:pushChannel, attempt:1, status:row.status }, clock.now(), actor.userId);
      return result(row);
    })).then(value => !value.ok && value.error.code === 'Conflict' ? success('requested') : value);
  } catch { return failure('RepositoryOutcomeUnknown'); }
}
