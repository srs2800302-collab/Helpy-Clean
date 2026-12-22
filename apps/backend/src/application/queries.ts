import { authorize, checked, notificationTypes, visibleNotification, own, requireThat } from '../domain/core.js';
import type { Clock, Principal, Result } from '../domain/core.js';
import { accountById, accountList, requireActive, privateContacts } from '../domain/accounts.js';
import { information, publishedText, resolveRoute } from '../domain/catalog.js';
import type { CatalogRevision } from '../domain/catalog.js';
import type { CatalogProjection, JobCard, LocalizedStrings } from '@helpy/contracts';
import { catalogDisplayProjection, notificationPriority, addressedCursorStart, anchoredAddressedCursorStart, parseAddressedCursor, formatAddressedCursor, formatAnchoredAddressedCursor } from '@helpy/contracts';
import type { Models } from '@helpy/contracts';
import { administrativeNotificationPermissions,notificationResource,notificationApplicable } from './notification-resource.js';
import { addressedLifecycleResource } from './addressed-lifecycle.js';
import type { RouteTarget, ScopeItem } from '../domain/catalog.js';
import { paymentView, repaymentView, transferView } from '../domain/finance.js';
import { debtView } from './invariants.js';
import type { TransferView } from '../domain/finance.js';
import { acceptingOffers, cycle, feed, publicBuilding } from '../domain/marketplace.js';
import type { GeoPoint, Job, PrivateAddressDetails } from '../domain/marketplace.js';
import { discardedChat, history, participant } from '../domain/messaging.js';
import type { ChatMessage } from '../domain/messaging.js';
import { effectivePolicy } from '../domain/policy.js';
import { orderHistory, reputation } from '../domain/reputation.js';
import type { AtomicRepository, AuthenticationPort, CoreState, NotificationPort, SupportAttachmentPolicyPort,PaymentProviderPort,RepaymentFormatPort,ReferenceReadState,AdminWorkCounts } from './ports.js';
import type { Policy } from '../domain/policy.js';
import { requireSystemSettings, jobForParticipant as authorizedJob } from './authorization.js';
import type { MapConfiguration, ReverseGeocodingPort } from './geocoding.js';
import { checkedGeocodingResult, checkedSearchGeocodingResult } from './geocoding.js';
import { validateAddressLocation } from '../domain/marketplace.js';
import * as Integrity from './invariants.js';
import * as Validate from './validation.js';
import { sameFact, snapshotFact } from '../domain/provenance.js';
import type { SupportRequest, SupportAttachmentSet } from '../domain/support-requests.js';
import { financialOverview } from './financial-overview.js';
import {auditProjection,auditReadProjection} from './audit-projection.js';
import type {AuditFilter} from './audit-projection.js';
import {validDiagnosticEntry} from './diagnostics.js';
import type {Diagnostics,DiagnosticFilter,DiagnosticEntry} from './diagnostics.js';
import {platformInbox,jobNotificationLabels,feedbackForRecipient} from './platform-inbox.js';
import type {InboxFilter} from './platform-inbox.js';
import {resolutionThreads,messageById} from '../domain/messaging.js';
import {resolutionEvidence} from '../domain/work.js';

import { notificationReadState } from './notification-read.js';
import type { ReadQuery } from './notification-read.js';
import {repaymentMethods,requireRepaymentSettings} from './repayment-instructions.js';
import type {RepaymentMethod} from './repayment-instructions.js';

export type Query = {type:'repayment_methods'} | ({type: 'read_state'} & ReadQuery) | { type: 'public_catalog' } | { type: 'public_jobs' } | { type: 'admin_catalog' } |
  { type: 'session' } | { type: 'configuration' } | { type: 'admin_policy' } | { type: 'dialogs' } |
  { type:'notification_target';eventId:string } | { type:'notification_updates';after:string|null } | { type:'addressed_updates';after:string|null } |
  { type:'financial_overview';masterId:string|null;cursor:string|null;limit:number } | ({ type:'platform_inbox' }&InboxFilter) | { type:'notification_settings' } |
   {type:'administrative_resource';kind:string;id:string}|{type:'master_search';text:string;limit:number}|{type:'repayment_reference';requestId:string;proof:string}|
  ({type:'admin_audit'}&AuditFilter)|({type:'admin_diagnostics'}&DiagnosticFilter)|
   { type: 'reverse_geocode'; jobId: string; point: GeoPoint; locale: string } | {type:'search_place';jobId:string;text:string;locale:string}|
  { type: 'feed' } | { type: 'job'; jobId: string } | { type: 'payment'; jobId: string } |
  { type: 'debt'; masterId: string } | { type: 'cash_availability'; masterId: string } |
  { type: 'information'; catalogKey: string; targets: readonly RouteTarget[]; locale: string; jobId?: string } |
  { type: 'published_text'; catalogKey: string; textId: string; locale: string; corrected?: boolean; jobId?: string } |
  { type: 'chat_history'; chatId: string } | { type: 'history' } | { type: 'reputation'; masterId: string } |
  { type: 'contacts'; userId: string } | { type: 'role_counts' } | { type: 'repayment'; requestId: string } |
  { type: 'payout'; jobId: string } | { type: 'inbox' } | { type: 'support_requests' } | { type: 'support_attachment_set'; setId: string };
export interface JobView {
  readonly id: string; readonly state: Job['state']; readonly items: readonly ScopeItem[]; readonly cep: bigint;
  readonly fap: bigint | null; readonly publicAddress: string; readonly address: string | null; readonly chatId: string | null;
  readonly completedAt: number | null; readonly acceptedAt: number | null;
  readonly point?: GeoPoint; readonly building?:string;readonly details?: PrivateAddressDetails;
  readonly draftRevision?: string;
}
export interface DialogView {
  readonly id: string; readonly context: 'job' | 'support'; readonly mode: 'temporary' | 'working' | 'support' | 'closed';
  readonly jobId: string | null; readonly masterId: string | null; readonly basis: string | null; readonly basisId: string | null;
  readonly userRole: 'client' | 'master' | null; readonly canSend: boolean; readonly canPhoto: boolean;
  readonly canTerminate: boolean; readonly canClose: boolean; readonly deadline: number | null;
  readonly reminderAt: number | null; readonly languageNotice: { readonly language: string; readonly pending: boolean } | null;
  readonly lastMessageAt: number | null;
  readonly publishedAt?: number | null;
  readonly publicationProtected?: boolean;
  readonly closedByExpiry?: boolean;
}
export type QueryValue = {type:'repayment_methods';methods:readonly RepaymentMethod[]} | ({type: 'read_state'} & ReturnType<typeof notificationReadState>) | { type: 'feed'; jobs: ReturnType<typeof feed> } | { type: 'job'; job: JobView } |
  { type: 'reverse_geocode'; point: GeoPoint; publicAddress: string;building?:string } |
  {type:'search_place';point:GeoPoint;publicAddress:string;building?:string;verifiedInput?:import('./geocoding.js').SearchInputMatch}|
  { type: 'session'; userId: string; role: Principal['role']; displayName: string; capabilities: { catalog: boolean; support: boolean; policy: boolean; settingsAdmitted: boolean; audit: boolean;finance:boolean } } |
  ({ type:'financial_overview' } & ReturnType<typeof financialOverview>) |
  ({type:'platform_inbox'}&ReturnType<typeof platformInbox>)|
  {type:'administrative_resource';resource:{kind:string;id:string;state:string;subjectId:string;userRole:string|null;chatId:string|null;amount:bigint|null;deadline:number|null;caseId:string|null;financialRecord?:import('./financial-overview.js').FinancialRecordView|null}}|
  {type:'master_search';masters:readonly {id:string;displayName:string}[]}|
  {type:'repayment_reference';reference:import('../domain/finance.js').VerifiedRepayment}|
  { type:'notification_settings';preference:CoreState['preferences'][string]|null;channels:readonly string[];eventTypes:readonly string[];emailChannels:readonly string[] } |
  { type:'notification_target';target:Models['NotificationTarget']|null } |
  { type:'notification_updates';after:string|null;events:readonly Models['NotificationUpdate'][] } |
  { type:'addressed_updates';after:string|null;events:readonly Models['AddressedUpdate'][] } |
  ({type:'admin_audit'}&ReturnType<typeof auditProjection>)|
  {type:'admin_diagnostics';entries:readonly {sequence:number;entry:DiagnosticEntry}[];nextCursor:number|null;readiness:{database:'ready';diagnosticSink:'ready';paymentAdapter:'configured'|'unavailable';notificationChannels:number};dropped:number;capacity:number|null}|
  { type: 'configuration'; version: string; effectiveAt: number; supportRequestPhotoLimit: number; locales: readonly string[]; map: MapConfiguration | null } |
  { type: 'admin_policy'; current: Policy; latestVersion: string; revisions: readonly { version: string; effectiveAt: number }[] } |
  { type: 'dialogs'; dialogs: readonly DialogView[] } |
  { type: 'support_requests'; requests: readonly SupportRequest[] } | { type: 'support_attachment_set'; set: SupportAttachmentSet } |
  { type: 'public_catalog'; catalog: CatalogProjection | null } |
  { type: 'public_jobs'; jobs: readonly (Omit<JobCard, 'cep'> & { readonly cep: bigint })[] } |
  { type: 'admin_catalog'; current: CatalogRevision | null; drafts: readonly CatalogRevision[] } |
  { type: 'payment'; view: ReturnType<typeof paymentView> } | { type: 'debt'; view: ReturnType<typeof debtView> } |
  { type: 'cash_availability'; mode: 'cash_and_noncash' | 'noncash_only' } |
  { type: 'information'; blocks: ReturnType<typeof information> } | { type: 'published_text'; text: string } |
  { type: 'chat_history'; messages: readonly ChatMessage[] } | { type: 'history'; jobs: readonly JobView[] } |
  { type: 'reputation'; summary: ReturnType<typeof reputation> } | { type: 'contacts'; contacts: ReturnType<typeof privateContacts> } |
  { type: 'role_counts'; clientProfiles: number; masterProfiles: number } |
  { type: 'repayment'; request: ReturnType<typeof repaymentView> } |
  ({ type: 'payout'; amount: bigint; settled: boolean } & TransferView) |
  { type: 'inbox'; messages: readonly CoreState['inbox'][string][] };
function view(job: Job, actor: Principal, state: CoreState): JobView {
  const ownClient = actor.userId === job.clientId && actor.role === 'client';
  const scope = job.snapshot ?? (ownClient ? job.draft : null);
  requireThat(scope, 'InvalidTransition');
  const assignedMaster = actor.userId === job.selectedMasterId && actor.role === 'master' && job.reservation?.state==='assigned';
  const revision=ownClient&&job.state==='draft'?state.events.findLast(event=>['operation:new_job','operation:edit_draft'].includes(event.type)&&event.context.kind==='job'&&event.context.jobId===job.id)?.operationId:undefined;
  requireThat(!ownClient||job.state!=='draft'||revision,'InvalidReference');
  return { id: job.id, state: job.state, items: scope.items, cep: scope.cep, fap: job.financial?.fap ?? null,
    publicAddress: scope.publicAddress, address: ownClient || assignedMaster ? scope.address : null,
    chatId: ownClient || actor.userId === job.selectedMasterId ? job.chatId : own(job.offers, actor.userId)?.chatId ?? null,
    completedAt: job.completedAt, acceptedAt: job.acceptedAt,
    ...(revision?{draftRevision:revision}:{}),
    ...(actor.role !== 'admin' && scope.point !== undefined ? { point: scope.point } : {}),
    ...(actor.role !== 'admin' && publicBuilding(scope.details)!==undefined?{building:publicBuilding(scope.details)!}:{}),
    ...((ownClient || assignedMaster) && scope.details !== undefined ? { details: scope.details } : {}) };
}
function currentOrAbsent(state: Pick<ReferenceReadState, 'current' | 'published' | 'drafts' | 'events'>): CatalogRevision | null {
  if (state.current === null) {
    requireThat(Object.keys(state.published).length === 0, 'InvalidReference');
    return null;
  }
  return Integrity.currentCatalog(state);
}
function editions(catalog: CatalogRevision, id: string): LocalizedStrings {
  return { th: publishedText(catalog, id, 'th'), ru: publishedText(catalog, id, 'ru'), en: publishedText(catalog, id, 'en') };
}
function publicCatalog(catalog: CatalogRevision): CatalogProjection {
  return catalogDisplayProjection(catalog, (id, locale) => publishedText(catalog, id, locale));
}
function inboxMessages(state:CoreState,actor:Principal){
  const sources=state.events.filter(record=>record.type==='operation:inbox');
  for(const source of sources)requireThat(source.actorRole==='admin'&&source.proof?.kind==='inbox','InvalidReference');
  const originals=sources.filter(source=>source.proof?.kind==='inbox'&&source.proof.message.recipientId===actor.userId);
  const saved=Object.entries(state.inbox).filter(([,message])=>{Validate.repositoryRecord(message);return message.recipientId===actor.userId;});
  requireThat(saved.length===originals.length&&new Set(originals.map(source=>source.proof?.kind==='inbox'?source.proof.message.id:null)).size===originals.length,'InvalidReference');
  return originals.map(source=>{
    requireThat(source.proof?.kind==='inbox','InvalidReference');const message=source.proof.message;
    requireThat(message.at===source.at&&sameFact(own(state.inbox,message.id),message)&&state.events.filter(record=>record.type==='inbox_message'&&record.operationId===source.operationId&&record.subjectId===message.id&&record.at===source.at&&record.actorId===source.actorId&&record.actorRole==='admin'&&sameFact(record.recipients,[message.recipientId])).length===1,'InvalidReference');
    return message;
  });
}
type ReferenceQuery = Extract<Query, {type: 'public_catalog' | 'admin_catalog' | 'configuration' | 'admin_policy'}>;
async function referenceQuery(repository: AtomicRepository, auth: AuthenticationPort, clock: Clock, session: string,
  input: ReferenceQuery, mapConfiguration?: MapConfiguration | null): Promise<Result<QueryValue>> {
  const scope = input.type === 'public_catalog' || input.type === 'admin_catalog' ? 'catalog' : 'policy';
  const publicRead = input.type === 'public_catalog' || input.type === 'configuration' && !session;
  if (publicRead) {
    const loaded = await Validate.readReference(repository, scope); if (!loaded.ok) return loaded;
    return checked(() => {
      if (input.type === 'public_catalog') {
        const current = currentOrAbsent(loaded.value);
        return {type: 'public_catalog', catalog: current ? publicCatalog(current) : null};
      }
      const policy = effectivePolicy(loaded.value.policies, clock.now(), loaded.value.events);
      return {type: 'configuration', version: policy.version, effectiveAt: policy.effectiveAt,
        supportRequestPhotoLimit: policy.supportRequestPhotoLimit ?? 0, locales: policy.locales, map: mapConfiguration ?? null};
    });
  }
  const sessionShape = checked(() => Validate.text('Unauthorized')(session)); if (!sessionShape.ok) return sessionShape;
  const authenticated = await Validate.callPort(() => auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!authenticated.ok) return authenticated;
  const loaded = await Validate.readReference(repository, scope, authenticated.value.role === 'admin' ? undefined : authenticated.value.userId); if (!loaded.ok) return loaded;
  const verified = await Validate.callPort(() => auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!verified.ok) return verified;
  return checked(() => {
    const actor = verified.value, state = loaded.value;
    requireThat(actor.userId === authenticated.value.userId && actor.role === authenticated.value.role, 'Unauthorized');
    if (actor.role !== 'admin') { requireActive(own(state.users, actor.userId), actor, actor.role); accountById(state, actor.userId); }
    if (input.type === 'admin_catalog') {
      requireThat(actor.role === 'admin' && (actor.permissions.includes('catalog') || actor.permissions.includes('content_approval')), 'Unauthorized');
      return {type: 'admin_catalog', current: currentOrAbsent(state), drafts: Object.keys(state.drafts).map(key => Integrity.catalogByKey(state, key, 'drafts'))};
    }
    const policy = effectivePolicy(state.policies, clock.now(), state.events);
    if (input.type === 'admin_policy') {
      requireSystemSettings(actor);
      return {type: 'admin_policy', current: policy, latestVersion: state.policies.at(-1)!.version,
        revisions: state.policies.map(value => ({version: value.version, effectiveAt: value.effectiveAt}))};
    }
    requireThat(actor.role === 'client' || actor.role === 'master', 'Unauthorized');
    requireThat(Number.isSafeInteger(policy.supportRequestPhotoLimit) && policy.supportRequestPhotoLimit! > 0, 'InvalidConfiguration');
    return {type: 'configuration', version: policy.version, effectiveAt: policy.effectiveAt, supportRequestPhotoLimit: policy.supportRequestPhotoLimit!, locales: policy.locales,
      map: mapConfiguration ? {urlTemplate: mapConfiguration.urlTemplate, attribution: mapConfiguration.attribution,
        attributionUrl: mapConfiguration.attributionUrl, userAgent: mapConfiguration.userAgent,
        initialCenter: {latitude: mapConfiguration.initialCenter.latitude, longitude: mapConfiguration.initialCenter.longitude}, initialZoom: mapConfiguration.initialZoom} : null};
  });
}
async function notificationSettingsQuery(repository: AtomicRepository, auth: AuthenticationPort, session: string,
  initial: Principal, notifications?: NotificationPort): Promise<Result<QueryValue>> {
  const loaded=await Validate.readReference(repository,'preferences',initial.userId);if(!loaded.ok)return loaded;
  const current=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!current.ok)return current;
  const actor=current.value;
  const admission=checked(()=>{
    requireThat(actor.userId===initial.userId&&actor.role===initial.role,'Unauthorized');
    if(actor.role!=='admin'){requireActive(own(loaded.value.users,actor.userId),actor,actor.role);accountById(loaded.value,actor.userId);}
  });
  if(!admission.ok)return admission;
  const channels:string[]=[],emailChannels:string[]=[];
  for(const channel of notifications?.supportedChannels??[]){
    try{
      const capability=await notifications?.capability?.(channel);
      if(!capability?.ok||capability.value.channel!==channel||!capability.value.available||!capability.value.authenticatedOutcomes||
        actor.role==='admin'&&capability.value.kind==='push')continue;
      channels.push(channel);
      if(capability.value.kind==='email')emailChannels.push(channel);
    }catch{/* Unavailable external capability does not remove canonical Inbox. */}
  }
  const latest=await Validate.readReference(repository,'preferences',actor.userId);if(!latest.ok)return latest;
  const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
  return checked(()=>{requireThat(verified.value.userId===actor.userId&&verified.value.role===actor.role,'Unauthorized');if(actor.role!=='admin'){requireActive(own(latest.value.users,actor.userId),verified.value,actor.role);accountById(latest.value,actor.userId);}return {type:'notification_settings',preference:Integrity.notificationPreference(latest.value,actor.userId,actor.role,channels),channels,eventTypes:notificationTypes.filter(type=>visibleNotification(type,actor.role)),emailChannels};});
}
function sessionIdentity(displayName: string, actor: Principal) {
  return { type: 'session' as const, userId: actor.userId, role: actor.role, displayName,
           ...(actor.role==='admin'&&actor.administrativeLevel?{administrativeLevel:actor.administrativeLevel}:{}),
           ...(actor.role==='admin'&&actor.accessGeneration?{accessGeneration:actor.accessGeneration}:{}),
        capabilities: { catalog: actor.role === 'admin' && (actor.permissions.includes('catalog') || actor.permissions.includes('content_approval')),
          support: actor.role === 'admin' && actor.permissions.includes('support'), policy: actor.role === 'admin' && actor.permissions.includes('policy'),
          settingsAdmitted: actor.role === 'admin' && actor.permissions.includes('policy') && actor.permissions.includes('system_settings'),
             audit: actor.role === 'admin' && actor.permissions.includes('audit'),finance:actor.role==='admin'&&actor.permissions.includes('finance'),administration:actor.role==='admin'&&actor.permissions.includes('administration'),resolution:actor.role==='admin'&&actor.permissions.includes('resolution'),repaymentSettings:actor.role==='admin'&&(actor.administrativeLevel==='superadmin'||actor.delegatedPermissions?.includes('policy')===true) } };
}
function visibleAdminWork(actor: Principal, work: AdminWorkCounts) {
  return {
    support: actor.permissions.includes('support') ? work.support : null,
    finance: actor.permissions.includes('finance') ? work.finance : null,
    inbox: actor.permissions.includes('resolution') ? work.inbox : null,
  };
}
function suppliedEventCursor(after:string|null):number|null {
  return after!==null&&/^\d{1,15}$/.test(after)?Number(after):null;
}
function supportRequestsView(state:CoreState,actor:Principal) {
  if(actor.role==='admin')authorize(actor,'support');
  Integrity.supportRequestInventory(state);
  const available=Object.values(state.supportRequests??{}).filter(request=>actor.role==='admin'||request.userId===actor.userId&&request.userRole===actor.role);
  return {type:'support_requests' as const,requests:available.map(value=>{
    const request=Integrity.supportRequestById(state,value.id);
    return {...request,displayName:own(state.users,request.userId)?.displayName??null,chatMode:request.chatId?Integrity.threadById(state,request.chatId).mode:null};
  }).sort((a,b)=>b.createdAt-a.createdAt||a.id.localeCompare(b.id))};
}

function notificationWindowStart(after:string|null, length:number):number {
  const supplied=suppliedEventCursor(after);
  return supplied!==null&&supplied<=length?supplied:length;
}
/** Recipient-addressed change signals. Preferences, sound and the notification
 * age window are deliberately irrelevant: this is data synchronization, not a
 * notification decision. Access is still filtered by recipient identity, role,
 * visibility and administrative permissions; consumers must re-read the
 * resource through its authorized query before using it. */
function addressedUpdateEvents(events:Readonly<CoreState['events']>,actor:Principal):Models['AddressedUpdate'][] {
  return events.flatMap<Models['AddressedUpdate']>(source=>{
    // Support state is shared by all currently authorized support employees,
    // not only by recipients of the original notification. The immutable
    // operation context also identifies the owner on another active device.
    const context=source.context;
    const ownActor=source.actorId===actor.userId&&source.actorRole===actor.role;
    // Direct Inbox messages are owned by the account, not by a single
    // role. Preserve role-specific delivery and sound; only invalidate the
    // account-owned collection on another active role of that same account.
    if(source.type==='inbox_message'&&actor.role!=='admin'){
      const recipientRole=own(source.recipientRoles,actor.userId);
      return source.actorRole==='admin'&&context.kind==='configuration'&&source.proof===null&&
        source.subjectId.trim()&&source.recipients.length===1&&source.recipients[0]===actor.userId&&
        (recipientRole==='client'||recipientRole==='master')?
        [{id:source.id,type:source.type,at:source.at,resource:null}]:[];
    }
    // A read receipt belongs to one identity AND role, not the sender of the
    // original message or the other employees. Other devices of this same
    // principal need to invalidate their confirmed read projections.
    if(source.type==='operation:mark_chat_read'||source.type==='operation:mark_inbox_read'){
      const proof=source.proof;
      if(!ownActor||proof?.kind!=='read_receipt'||source.recipients.length!==0)return [];
      if(source.type==='operation:mark_inbox_read'){
        return proof.chatId===null&&context.kind==='account'&&context.userId===actor.userId?
          [{id:source.id,type:source.type,at:source.at,resource:{kind:'account',id:actor.userId}}]:[];
      }
      if(typeof proof.chatId!=='string'||!proof.chatId)return [];
      const resource=context.kind==='support'&&context.chatId===proof.chatId&&
        (actor.role==='admin'?actor.permissions.includes('support'):context.userId===actor.userId&&context.userRole===actor.role)?
        {kind:'support' as const,id:proof.chatId}:context.kind==='job'&&actor.role!=='admin'?
        // The committed receipt is the actor's own fact. A master can have
        // acknowledged a temporary offer before any master was selected.
        {kind:'chat' as const,id:proof.chatId}:null;
      return resource?[{id:source.id,type:source.type,at:source.at,resource}]:[];
    }
    if(source.type==='operation:message'&&context.kind==='job'&&ownActor&&actor.role!=='admin'){
      const message=source.proof?.kind==='message'?source.proof.message:null;
      if(!message||message.authorId!==actor.userId||message.sender!=='user'||typeof message.chatId!=='string'||!message.chatId)return [];
      return [{id:source.id,type:source.type,at:source.at,resource:{kind:'chat',id:message.chatId}}];
    }
    // All presently authorized support employees may read the support chat,
    // even when not in the original notification directory snapshot.
    if(source.type==='chat_message'&&context.kind==='support'&&actor.role==='admin'&&
        source.actorRole===context.userRole&&source.actorId===context.userId&&source.facts.chatId===context.chatId){
      return actor.permissions.includes('support')?[{id:source.id,type:source.type,at:source.at,resource:{kind:'support',id:context.chatId}}]:[];
    }
    // Replies by an employee are notifications to the customer, not to the
    // other authorized employees watching the same conversation. Likewise,
    // a user's own message may have been sent from another active device.
    if(source.type==='operation:message'&&context.kind==='support'){
      const message=source.proof?.kind==='message'?source.proof.message:null;
      if(!message||message.chatId!==context.chatId||message.authorId!==source.actorId)return [];
      const permitted=actor.role==='admin'?actor.permissions.includes('support')&&source.actorRole==='admin'&&message.sender==='helpy':
        context.userId===actor.userId&&context.userRole===actor.role&&source.actorId===actor.userId&&source.actorRole===actor.role&&message.sender==='user';
      return permitted?[{id:source.id,type:source.type,at:source.at,resource:{kind:'support',id:context.chatId}}]:[];
    }
    const supportOperation=(context.kind==='support'&&(source.type==='operation:support'||source.type==='operation:close_support'))||
      (context.kind==='contact'&&(source.type==='operation:request_support'||source.type==='operation:withdraw_support_request'));
    if(supportOperation&&(context.kind==='support'||context.kind==='contact')){
      if(source.type==='operation:support'&&context.kind==='support'&&context.basis==='repayment'&&
        source.actorRole==='admin'&&source.proof===null&&source.recipients.length===0&&source.subjectId===source.operationId&&
        actor.role==='master'&&context.userRole==='master'&&context.userId===actor.userId){
        // Opening this chat also links the existing repayment card. Keep the
        // distinct support_opened notification and its support-chat address.
        return [{id:source.id,type:source.type,at:source.at,resource:{kind:'repayment',id:context.basisId}}];
      }
      const permitted=actor.role==='admin'?actor.permissions.includes('support')&&source.type!=='operation:request_support':
        context.userId===actor.userId&&context.userRole===actor.role&&source.type!=='operation:support';
      return permitted?[{id:source.id,type:source.type,at:source.at,resource:notificationResource(source,true)}]:[];
    }
    const lifecycle=addressedLifecycleResource(source,actor);
    if(lifecycle!==undefined)return [{id:source.id,type:source.type,at:source.at,resource:lifecycle}];
    if((source.actorId===actor.userId&&source.actorRole===actor.role)||!source.recipients.includes(actor.userId)||own(source.recipientRoles,actor.userId)!==actor.role||
      actor.role==='admin'&&!administrativeNotificationPermissions(source.type).some(permission=>actor.permissions.includes(permission)))return [];
    return [{id:source.id,type:source.type,at:source.at,resource:notificationResource(source,true)}];
  });
}
export async function query(repository: AtomicRepository, auth: AuthenticationPort, clock: Clock, session: string, input: Query,
  ports: { readonly supportAttachments?: SupportAttachmentPolicyPort; readonly geocoding?: ReverseGeocodingPort; readonly mapConfiguration?: MapConfiguration | null;readonly notifications?:NotificationPort;readonly payments?:PaymentProviderPort;readonly diagnostics?:Diagnostics;readonly repaymentMethods?:readonly RepaymentMethod[];readonly repaymentFormats?:RepaymentFormatPort; readonly addressedCursorSigner?:(session:string)=>Promise<(value:string)=>Promise<string>> } = {}): Promise<Result<QueryValue> | { readonly ok: false; readonly error: { readonly code: 'RateLimited' | 'InfrastructureUnavailable'; readonly detail: string } }> {
  clock = Validate.guardedClock(clock);
  const shape = checked(() => Validate.query(input)); if (!shape.ok) return shape;
  if (input.type === 'public_catalog' || input.type === 'admin_catalog' || input.type === 'configuration' || input.type === 'admin_policy')
    return referenceQuery(repository, auth, clock, session, snapshotFact(input), ports.mapConfiguration);
  const requestedJobId = input.type === 'job' ? input.jobId : undefined;
  if (input.type === 'public_jobs'||!session&&input.type==='job') {
    const publicRepository = requestedJobId !== undefined && repository.readJob
      ? {read: () => repository.readJob!(requestedJobId)}
      : input.type==='public_jobs' && repository.readInformationScope ? {read:()=>repository.readInformationScope!({kind:'public_jobs'})}
      : repository;
    const loaded = await Validate.readRepository(publicRepository); if (!loaded.ok) return loaded;
    return checked(() => {
      const state = loaded.value;
      const now = clock.now();
      if(input.type==='job'){
        const job=Integrity.jobById(state,input.jobId);requireThat(acceptingOffers(job,now),'Unauthorized');
        const snapshot=job.snapshot;requireThat(snapshot,'InvalidReference');
        const building=publicBuilding(snapshot.details);
        // Guest address lookup keeps the existing DTO shape, but must never
        // expose answers, photo references, offers, or conversation metadata.
        return {type:'job',job:{id:job.id,state:job.state,items:[],cep:snapshot.cep,
          fap:null,publicAddress:snapshot.publicAddress,address:null,chatId:null,
          completedAt:null,acceptedAt:null,...(snapshot.point?{point:snapshot.point}:{}),
          ...(building!==undefined?{building}:{})}};
      }
      const jobs = Object.values(state.jobs).filter(job => { Validate.job(job); return acceptingOffers(job, now); })
        .map(job => Integrity.jobById(state, job.id)).sort((a, b) => cycle(b).publishedAt - cycle(a).publishedAt).map(job => {
          const snapshot = job.snapshot; requireThat(snapshot, 'InvalidReference');
          const catalog = Integrity.catalogByKey(state, snapshot.catalogKey, 'published');
           return { id: job.id, publishedAt: cycle(job).publishedAt, catalogKey: snapshot.catalogKey, cep: snapshot.cep, publicAddress: snapshot.publicAddress,...(snapshot.point?{point:snapshot.point}:{}),...(publicBuilding(snapshot.details)!==undefined?{building:publicBuilding(snapshot.details)!}:{}),
            services: snapshot.items.map(item => {
              const { category, entity, scenario } = resolveRoute(catalog, item, false);
              return { categoryId: category.id, entityId: entity.id, scenarioId: scenario.id,
                category: editions(catalog, category.title), service: editions(catalog, entity.title), scenario: editions(catalog, scenario.title) };
            }) };
        });
      return { type: 'public_jobs', jobs };
    });
  }
  const sessionShape = checked(() => { Validate.text('Unauthorized')(session); Validate.query(input); }); if (!sessionShape.ok) return sessionShape;
  input = snapshotFact(input);
  const authenticated = await Validate.callPort(() => auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!authenticated.ok) return authenticated;
  if(input.type==='notification_settings')return notificationSettingsQuery(repository,auth,session,authenticated.value,ports.notifications);
  if(input.type==='session'&&authenticated.value.role!=='admin'){
    const loaded=await Validate.readReference(repository,'policy',authenticated.value.userId);if(!loaded.ok)return loaded;
    const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
    return checked(()=>{
      const actor=verified.value,state=loaded.value;
      requireThat(actor.userId===authenticated.value.userId&&actor.role===authenticated.value.role,'Unauthorized');
      requireActive(own(state.users,actor.userId),actor,actor.role);accountById(state,actor.userId);
      effectivePolicy(state.policies,clock.now(),state.events);
      return sessionIdentity(own(state.users, actor.userId)?.displayName ?? actor.userId, actor);
    });
  }
  if(input.type==='session'&&authenticated.value.role==='admin'&&repository.readAdminSession){
    const loaded=await Validate.readAdminSession({readAdminSession:userId=>repository.readAdminSession!(userId)},authenticated.value.userId);if(!loaded.ok)return loaded;
    const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
    return checked(()=>{
      const actor=verified.value,state=loaded.value;
      requireThat(actor.userId===authenticated.value.userId&&actor.role==='admin','Unauthorized');
      effectivePolicy(state.policies,clock.now(),state.events);
      return {...sessionIdentity(state.displayName,actor),work:visibleAdminWork(actor,state.work)};
    });
  }
  if(input.type==='repayment_methods'&&authenticated.value.role==='admin'){
    const loaded=await Validate.readReference(repository,'repayment_methods');if(!loaded.ok)return loaded;
    const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
    return checked(()=>{
      const actor=verified.value,state=loaded.value;
      requireThat(actor.userId===authenticated.value.userId&&actor.role==='admin','Unauthorized');
      effectivePolicy(state.policies,clock.now(),state.events);
      requireRepaymentSettings(actor);
      return {type:'repayment_methods',methods:repaymentMethods(state,ports.repaymentMethods,ports.repaymentFormats)};
    });
  }
  // An empty window does not consume preferences, messages or operational
  // aggregates. Preserve the same cursor contract and post-read access check.
  // A nonempty window still follows the complete existing applicability path.
  if(input.type==='notification_updates'&&authenticated.value.role==='admin'&&repository.readEventCursor){
    const cursor=await Validate.readEventCursor({readEventCursor:()=>repository.readEventCursor!()});
    if(!cursor.ok)return cursor;
    if(notificationWindowStart(input.after,cursor.value)===cursor.value){
      const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
      return checked(()=>{
        requireThat(verified.value.role==='admin'&&verified.value.userId===authenticated.value.userId,'Unauthorized');
        return {type:'notification_updates',after:String(cursor.value),events:[]};
      });
    }
  }
  if(input.type==='addressed_updates'&&repository.readAddressedUpdates){
    const cursor=parseAddressedCursor(input.after);
    const anchored=input.after===anchoredAddressedCursorStart||cursor?.anchor!==undefined;
    const versioned=input.after===addressedCursorStart||cursor?.generation!=null;
    const loaded=await Validate.readAddressedUpdates({readAddressedUpdates:(userId,role,start,limit,anchored)=>repository.readAddressedUpdates!(userId,role,start,limit,anchored)},authenticated.value.userId,authenticated.value.role,cursor?.sequence??null,500,anchored);
    if(!loaded.ok)return loaded;
    const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
    const access=checked(()=>{
      const actor=verified.value,{account,events,after,tail,generation}=loaded.value;
      requireThat(actor.userId===authenticated.value.userId&&actor.role===authenticated.value.role,'Unauthorized');
      if(actor.role!=='admin'){requireActive(own(account.users,actor.userId),actor,actor.role);accountById(account,actor.userId);}
      requireThat(after<=tail,'RepositoryUnavailable');
      return {actor,events,after,tail,generation};
    });
    if(!access.ok)return access;
    const {actor,events,after,tail,generation}=access.value;
    if(anchored){
      const {anchors}=loaded.value;
      if(!anchors)return {ok:false,error:{code:'RepositoryUnavailable',detail:'RepositoryUnavailable'}};
      try{
        if(!ports.addressedCursorSigner)throw new Error('Addressed cursor signer unavailable');
        const signValue=await ports.addressedCursorSigner(session);
        const sign=async(sequence:number,marker:string|null)=>signValue(JSON.stringify(['addressed-v2',actor.userId,actor.role,actor.accessGeneration??null,generation,sequence,marker]));
        const reset=!cursor||cursor.reset||cursor.generation!==generation||cursor.sequence>tail||
          (cursor.sequence>0&&anchors.before===null)||cursor.anchor!==await sign(cursor.sequence,anchors.before);
        const sequence=reset?tail:after,marker=reset?anchors.tail:anchors.after;
        if(sequence>0&&marker===null)throw new Error('Missing addressed marker');
        const anchor=!reset&&sequence===cursor.sequence?cursor.anchor:await sign(sequence,marker);
        return checked(()=>({type:'addressed_updates',after:formatAnchoredAddressedCursor(generation,sequence,anchor!,reset),events:reset?[]:addressedUpdateEvents(events,actor)}));
      }catch{return {ok:false,error:{code:'RepositoryUnavailable',detail:'RepositoryUnavailable'}};}
    }
    return checked(()=>{
      // A cursor belongs to one admitted database only. On replacement,
      // obtain the new tail in this very snapshot, not an intermediate page
      // from the obsolete numerical cursor. The client reconciles afterward.
      if(versioned&&(cursor===null||cursor.generation!==generation))return {type:'addressed_updates',after:formatAddressedCursor(generation,tail),events:[]};
      return {type:'addressed_updates',after:versioned?formatAddressedCursor(generation,after):String(after),events:addressedUpdateEvents(events,actor)};
    });
  }
  if(input.type==='support_requests'&&repository.readSupportRequests){
    const loaded=await Validate.readSupportRequests({readSupportRequests:(userId,role)=>repository.readSupportRequests!(userId,role)},authenticated.value.userId,authenticated.value.role);
    if(!loaded.ok)return loaded;
    const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
    return checked(()=>{
      const actor=verified.value,state=loaded.value;
      requireThat(actor.userId===authenticated.value.userId&&actor.role===authenticated.value.role,'Unauthorized');
      if(actor.role!=='admin'){requireActive(own(state.users,actor.userId),actor,actor.role);accountById(state,actor.userId);}
      return supportRequestsView(state,actor);
    });
  }
  if(input.type==='admin_audit'&&authenticated.value.role==='admin'&&repository.readAudit){
    const allowed=checked(()=>authorize(authenticated.value,'audit'));if(!allowed.ok)return allowed;
    const loaded=await Validate.readAudit({readAudit:()=>repository.readAudit!()});if(!loaded.ok)return loaded;
    const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
    return checked(()=>{
      const actor=verified.value;
      requireThat(actor.userId===authenticated.value.userId&&actor.role==='admin','Unauthorized');
      return {type:'admin_audit',...auditReadProjection(loaded.value,actor,input)};
    });
  }
  if(input.type==='admin_diagnostics'){
    const allowed=checked(()=>authorize(authenticated.value,'audit'));if(!allowed.ok)return allowed;
    // Technical samples are not a projection of business state. Preserve the
    // repository admission fence, but do not load unrelated domain tables.
    const admitted=repository.admittedRevision
      ? await Validate.readAdmittedRevision({admittedRevision:()=>repository.admittedRevision!()})
      : await Validate.readRepository(repository);
    if(!admitted.ok)return admitted;
    const current=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!current.ok)return current;
    const actor=current.value;
    const identity=checked(()=>{requireThat(actor.userId===authenticated.value.userId&&actor.role===authenticated.value.role,'Unauthorized');authorize(actor,'audit');});if(!identity.ok)return identity;
    if(!ports.diagnostics)return {ok:false,error:{code:'InfrastructureUnavailable',detail:'InfrastructureUnavailable'}};
    const request=input,integer:Validate.Shape=value=>requireThat(Number.isSafeInteger(value),'InvalidReference');
    const diagnostics=await Validate.callPort(()=>ports.diagnostics!.sink.read(request),Validate.object({entries:Validate.list(Validate.object({sequence:integer,entry:value=>requireThat(validDiagnosticEntry(value),'InvalidReference')},'InvalidReference'),'InvalidReference'),nextCursor:Validate.nullable(integer)},'InvalidReference'),'RepositoryUnavailable');
    if(!diagnostics.ok)return diagnostics;
    const latest=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!latest.ok)return latest;
    return checked(()=>{requireThat(latest.value.userId===actor.userId&&latest.value.role===actor.role,'Unauthorized');authorize(latest.value,'audit');
       return {type:'admin_diagnostics',...diagnostics.value,readiness:{database:'ready',diagnosticSink:'ready',paymentAdapter:ports.payments?.dispatch&&ports.payments.reconcile?'configured':'unavailable',notificationChannels:ports.notifications?.supportedChannels.length??0},dropped:ports.diagnostics!.status().dropped,capacity:ports.diagnostics!.sink.capacity??null};});
  }
  const historyChatId = input.type === 'chat_history' ? input.chatId : undefined;
  const historyRepository = historyChatId !== undefined && repository.readChatHistory
    ? {read: () => repository.readChatHistory!(historyChatId, authenticated.value.userId, authenticated.value.role)} : repository;
  const queryRole = authenticated.value.role;
  const financialMaster=input.type==='financial_overview'?input.masterId:null;
  const administrativeId=input.type==='administrative_resource'?input.id:undefined;
  const queryRepository = input.type === 'financial_overview' && repository.readFinancialOverview
    ? {read: () => repository.readFinancialOverview!(authenticated.value,financialMaster)}
    : input.type === 'dialogs' && repository.readDialogs ? {read: () => repository.readDialogs!(queryRole)}
    : input.type === 'platform_inbox' && repository.readPlatformInbox ? {read: () => repository.readPlatformInbox!(authenticated.value,input)}
    : input.type === 'read_state' && repository.readNotificationState ? {read: () => repository.readNotificationState!(authenticated.value)}
    : input.type === 'job' && requestedJobId !== undefined && repository.readJob ? {read: () => repository.readJob!(requestedJobId, authenticated.value.userId)}
    : input.type === 'history' && repository.readHistory && (queryRole === 'client' || queryRole === 'master')
      ? {read: () => repository.readHistory!(authenticated.value.userId, queryRole)}
    : input.type==='feed' && repository.readInformationScope ? {read:()=>repository.readInformationScope!({kind:'feed',actorId:authenticated.value.userId})}
    : (input.type==='payment'||input.type==='payout') && repository.readJob ? {read:()=>repository.readJob!(input.jobId,authenticated.value.userId)}
    : input.type==='administrative_resource' && input.kind==='job' && repository.readJob ? {read:()=>repository.readJob!(input.id,authenticated.value.userId)}
    : input.type==='administrative_resource' && input.kind==='repayment' && repository.readFinancialOverview ? {read:()=>repository.readFinancialOverview!(authenticated.value,null,administrativeId)}
    : input.type==='administrative_resource' && input.kind==='support' && repository.readAdministrativeChat ? {read:()=>repository.readAdministrativeChat!(input.id,authenticated.value)}
    : input.type==='administrative_resource' && (input.kind==='contact'||input.kind==='feedback'||input.kind==='resolution') && repository.readInformationScope
      ? {read:()=>repository.readInformationScope!({kind:'administrative',resourceKind:input.kind as 'contact'|'feedback'|'resolution',id:input.id,actor:authenticated.value})}
    : (input.type==='debt'||input.type==='cash_availability') && repository.readInformationScope ? {read:()=>repository.readInformationScope!({kind:input.type,masterId:input.masterId,actor:authenticated.value})}
    : input.type==='repayment' && repository.readInformationScope ? {read:()=>repository.readInformationScope!({kind:'repayment',requestId:input.requestId,actor:authenticated.value})}
      : historyRepository;
  const loaded = await Validate.readRepository(queryRepository); if (!loaded.ok) return loaded; const state = loaded.value;
  // The session is rechecked after the last repository await; all following
  // projection work is synchronous, so no second read is needed.
  const current = await Validate.callPort(() => auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!current.ok) return current;
  const identity = checked(() => requireThat(current.value.userId === authenticated.value.userId && current.value.role === authenticated.value.role, 'Unauthorized'));
  if (!identity.ok) return identity;
  let actor = current.value;
  const admission = checked(() => {
    if (actor.role !== 'admin') { requireActive(own(state.users, actor.userId), actor, actor.role); accountById(state, actor.userId); }
  });
  if (!admission.ok) return admission;
  if(input.type==='repayment_reference'){
    const allowed=checked(()=>{const request=Integrity.repaymentById(state,input.requestId);repaymentView(request,actor);requireThat(request.status==='agreed','InvalidRepayment');return snapshotFact(request);});if(!allowed.ok)return allowed;
    if(!ports.payments?.verifyRepayment)return {ok:false,error:{code:'InfrastructureUnavailable',detail:'InfrastructureUnavailable'}};
    const result=await Validate.callPort(()=>ports.payments!.verifyRepayment!(input.proof),Validate.object({requestId:Validate.text(),masterId:Validate.text(),agreementId:Validate.text(),amount:Validate.bigint(),currency:Validate.text(),method:Validate.text(),channel:Validate.text(),reference:Validate.text()}),'ProviderConflict');if(!result.ok)return result;
    const latest=await Validate.readRepository(repository);if(!latest.ok)return latest;const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
    return checked(()=>{requireThat(verified.value.userId===actor.userId&&verified.value.role===actor.role,'Unauthorized');if(verified.value.role!=='admin')requireActive(own(latest.value.users,verified.value.userId),verified.value,verified.value.role);const request=Integrity.repaymentById(latest.value,input.requestId);repaymentView(request,verified.value);requireThat(sameFact(request,allowed.value)&&result.value.requestId===request.id&&result.value.masterId===request.masterId&&result.value.agreementId===request.agreementId&&result.value.amount===request.agreedAmount&&result.value.method===request.method&&result.value.currency==='THB','ProviderConflict');return {type:'repayment_reference',reference:result.value};});
  }
  if(input.type==='notification_target')return checked(() => {
    const source=state.events.find(event=>event.id===input.eventId);
    requireThat(source&&source.recipients.includes(actor.userId)&&own(source.recipientRoles,actor.userId)===actor.role&&visibleNotification(source.type,actor.role),'NotFound');
    const resource=notificationResource(source,true);
    let target:Models['NotificationTarget']|null=null;
    const access=checked(()=>{
      if(actor.role==='admin')requireThat(administrativeNotificationPermissions(source.type).some(permission=>actor.permissions.includes(permission)),'Unauthorized');
      else requireActive(accountById(state,actor.userId),actor,actor.role);
      if(resource?.kind==='chat'||resource?.kind==='support'){
        const thread=Integrity.threadById(state,resource.id);
        participant(thread,actor);requireThat(!discardedChat(thread,state.events),'NotFound');
        target={kind:resource.kind,id:resource.id};
      }else if(resource?.kind==='job'){
        authorizedJob(state,actor,resource.id,clock.now());target={kind:'job',id:resource.id};
      }else if(resource?.kind==='repayment'){
        repaymentView(Integrity.repaymentById(state,resource.id),actor);target={kind:'repayment',id:resource.id};
      }
    });
    return {type:'notification_target',target:access.ok?target:null};
  });
  if(input.type==='addressed_updates')return checked(()=>{
    const start=notificationWindowStart(input.after,state.events.length);
    const window=state.events.slice(start,start+500);
    return {type:'addressed_updates',after:String(start+window.length),events:addressedUpdateEvents(window,actor)};
  });
  if(input.type==='notification_updates')return checked(()=>{
    requireThat(actor.role==='admin','Unauthorized');
    const start=notificationWindowStart(input.after,state.events.length);
    // The cursor contains no IDs from other recipients' events.
    const window=state.events.slice(start,start+500);
    const after=String(start+window.length);
    const preference=Integrity.notificationPreference(state,actor.userId,'admin');
    const now=clock.now();
    // Evaluate the saved preference history at event creation and through polling.
    // A disabled category never becomes a historical signal when enabled again.
    const changes=state.events.flatMap((record,index)=>record.type==='operation:preferences'&&record.actorId===actor.userId&&record.actorRole==='admin'&&record.proof?.kind==='preferences'?[{index,preference:record.proof.preference}]:[]);
    const events=window.flatMap((source,offset):Models['NotificationUpdate'][]=>{
      const type=source.type as keyof typeof notificationPriority;
      if(!own(notificationPriority,type)||!preference.eventTypes.includes(type)||source.actorId===actor.userId||
        !source.recipients.includes(actor.userId)||own(source.recipientRoles,actor.userId)!=='admin'||
        !administrativeNotificationPermissions(type).some(permission=>actor.permissions.includes(permission))||
        now-source.at>90||!notificationApplicable(state,source,actor.userId,now))return [];
      const position=start+offset;
      const atCreation=changes.findLast(change=>change.index<position)?.preference;
      const later=changes.filter(change=>change.index>position);
      if(atCreation&&!atCreation.eventTypes.includes(type)||later.some(change=>!change.preference.eventTypes.includes(type)))return [];
      const sound=preference.soundRequested&&(atCreation?.soundRequested??true)&&later.every(change=>change.preference.soundRequested);
      const resource=notificationResource(source,true);
      return [{id:source.id,priority:sound?notificationPriority[type]:'silent',
        chatId:type==='chat_message'&&(resource?.kind==='support'||resource?.kind==='chat')?resource.id:null}];
    });
    return {type:'notification_updates',after,events};
  });
  if(input.type==='search_place'){
    const allowed=checked(()=>{
      requireThat(actor.role==='client'&&['th','ru','en'].includes(input.locale)&&input.text.trim()&&input.text.length<=160,'Unauthorized');
      requireActive(own(state.users,actor.userId),actor,'client');
      const job=Integrity.jobById(state,input.jobId);
      requireThat(job.clientId===actor.userId&&job.state==='draft'&&job.draft,'Unauthorized');
      return snapshotFact(job.draft);
    });if(!allowed.ok)return allowed;
    if(!ports.geocoding?.search)return {ok:false,error:{code:'InfrastructureUnavailable',detail:'InfrastructureUnavailable'}};
    let found;
    try { found=checkedSearchGeocodingResult(await ports.geocoding.search(input.text,input.locale)); }
    catch(cause) { if(cause instanceof TypeError||cause instanceof RangeError||cause instanceof ReferenceError||cause instanceof SyntaxError)throw cause;
      return {ok:false,error:{code:'InfrastructureUnavailable',detail:'InfrastructureUnavailable'}}; }
    if(!found.ok)return found;
    const latest=await Validate.readRepository(repository);if(!latest.ok)return latest;
    const verified=await Validate.callPort(()=>auth.authenticate(session),Validate.principal,'Unauthorized');if(!verified.ok)return verified;
    return checked(()=>{
      requireThat(verified.value.userId===actor.userId&&verified.value.role==='client','Unauthorized');
      requireActive(own(latest.value.users,actor.userId),verified.value,'client');
      const job=Integrity.jobById(latest.value,input.jobId);
      requireThat(job.clientId===actor.userId&&job.state==='draft','Unauthorized');
      requireThat(sameFact(job.draft,allowed.value),'Conflict');
      return {type:'search_place',...found.value};
    });
  }
  if (input.type === 'reverse_geocode') {
    const request = input;
    const allowed = checked(() => {
      requireThat(actor.role === 'client', 'Unauthorized'); requireActive(own(state.users, actor.userId), actor, 'client');
      const job = Integrity.jobById(state, request.jobId); requireThat(job.clientId === actor.userId && job.state === 'draft' && job.draft, 'Unauthorized');
      validateAddressLocation({ point: request.point }); requireThat(['th','ru','en'].includes(request.locale), 'InvalidLocale'); return snapshotFact(job.draft);
    });
    if (!allowed.ok) return allowed;
    if (!ports.geocoding) return { ok: false, error: { code: 'InfrastructureUnavailable', detail: 'InfrastructureUnavailable' } };
    let translated;
    try { translated = checkedGeocodingResult(await ports.geocoding.reverse(request.point, request.locale)); }
    catch (cause) { if (cause instanceof TypeError || cause instanceof RangeError || cause instanceof ReferenceError || cause instanceof SyntaxError) throw cause;
      return { ok: false, error: { code: 'InfrastructureUnavailable', detail: 'InfrastructureUnavailable' } }; }
    if (!translated.ok) return translated;
    const latest = await Validate.readRepository(repository); if (!latest.ok) return latest;
    const verified = await Validate.callPort(() => auth.authenticate(session), Validate.principal, 'Unauthorized'); if (!verified.ok) return verified;
    return checked(() => {
      requireThat(verified.value.userId === actor.userId && verified.value.role === 'client', 'Unauthorized');
      requireActive(own(latest.value.users, actor.userId), verified.value, 'client');
      const job = Integrity.jobById(latest.value, request.jobId); requireThat(job.clientId === actor.userId && job.state === 'draft', 'Unauthorized');
      requireThat(sameFact(job.draft, allowed.value), 'Conflict');
      requireThat(typeof translated.value.publicAddress === 'string' && translated.value.publicAddress.trim(), 'InvalidScope');
      return { type: 'reverse_geocode', point: request.point, ...translated.value };
    });
  }
  return checked(() => {
    Validate.query(input);
    requireThat(input && typeof input.type === 'string' && ['client', 'master', 'admin'].includes(actor.role), 'InvalidTransition');
    if (actor.role !== 'admin') { requireActive(own(state.users, actor.userId), actor, actor.role); accountById(state, actor.userId); }
    const policy = effectivePolicy(state.policies, clock.now(), state.events);
    const availableFeed = () => {
      for (const job of Object.values(state.jobs)) Validate.job(job);
      return feed(state, actor.userId, own(state.users, actor.userId)!.specialization, clock.now());
    };
    const jobForParticipant = (id: string) => authorizedJob(state, actor, id, clock.now());
    switch (input.type) {
      case 'repayment_methods':requireRepaymentSettings(actor);return {type:'repayment_methods',methods:repaymentMethods(state,ports.repaymentMethods,ports.repaymentFormats)};
      case 'read_state': return {type:'read_state', ...notificationReadState(state, actor, input)};
      case 'admin_audit':return {type:'admin_audit',...auditProjection(state,actor,input)};
       case 'session': return { ...sessionIdentity(own(state.users, actor.userId)?.displayName ?? actor.userId, actor),
          ...(actor.role==='admin'?{work:visibleAdminWork(actor,{
            support:Object.values(state.supportRequests??{}).filter(request=>request.status==='pending').length+
              Object.values(state.repayments).filter(request=>['requested','agreed'].includes(request.status)&&!request.supportChatId).length+
              Object.values(state.threads).filter(thread=>{
                if(thread.context.type!=='support'||thread.mode==='closed')return false;
                const last=thread.messageIds.at(-1);
                return last===undefined||own(state.messages,last)?.sender!=='helpy';
              }).length,
            finance:Object.values(state.repayments).filter(request=>['requested','agreed'].includes(request.status)).length,
            inbox:Object.values(state.cases).filter(value=>value.status==='admin_resolution_pending'&&state.events.some(event=>event.type==='resolution_opened'&&event.subjectId===value.id&&event.recipients.includes(actor.userId)&&own(event.recipientRoles,actor.userId)==='admin')).length,
          })}:{}) };
       case 'financial_overview':return {type:'financial_overview',...financialOverview(state,actor,input,policy,ports.repaymentFormats)};
       case 'master_search':{
         requireThat(actor.role==='admin'&&(actor.permissions.includes('finance')||actor.permissions.includes('policy')),'Unauthorized');const text=input.text.trim().toLocaleLowerCase();requireThat(text&&Number.isSafeInteger(input.limit)&&input.limit>=1&&input.limit<=20,'InvalidConfiguration');
         return {type:'master_search',masters:Object.values(state.users).filter(user=>user.masterActive&&(user.id.toLocaleLowerCase().includes(text)||user.displayName.toLocaleLowerCase().includes(text))).sort((a,b)=>a.id.localeCompare(b.id)).slice(0,input.limit).map(user=>({id:user.id,displayName:user.displayName}))};
       }
       case 'administrative_resource':{
          const {id,kind}=input;
          if(kind==='feedback'){
            const {feedback,source}=feedbackForRecipient(state,actor,id);
            return {type:'administrative_resource',resource:{kind,id,state:'recorded',subjectId:feedback.authorId,userRole:source.actorRole,chatId:null,amount:null,deadline:null,caseId:null,feedback:{...feedback}}};
          }
          if(kind==='resolution'){
            authorize(actor,'resolution');const resolution=own(state.cases,id);requireThat(resolution,'NotFound');const job=Integrity.jobById(state,resolution.jobId);
            requireThat(job.resolutionId===id&&job.snapshot&&job.financial,'InvalidReference');
            const inspection=state.events.findLast(event=>event.type==='resolution_inspected'&&event.subjectId===id&&event.actorId===actor.userId&&event.actorRole==='admin');
            requireThat(inspection,'EvidenceRequired');resolutionEvidence(job,state,state.events,[inspection.id],id);
            const messages=resolutionThreads(state,job,id,state.events).flatMap(thread=>Integrity.threadById(state,thread.id).messageIds.map(messageId=>messageById(state,thread,messageId,state.events)));
             const materials=[...job.evidence.map(material=>({...material,reason:null})),...(job.cancellation?[{id:job.cancellation.id,actorId:job.cancellation.initiator,at:job.cancellation.requestedAt,reason:job.cancellation.reason,explanation:job.cancellation.explanation,photoIds:job.cancellation.evidence},
               ...(job.cancellation.response?[{id:job.cancellation.response.id,actorId:job.cancellation.response.actorId,at:job.cancellation.response.at,reason:null,explanation:job.cancellation.response.explanation,photoIds:[]}]:[])]:[])];
             const request=job.cancellation,payment=job.reservation?.method==='cash'?undefined:job.reservation?.operations.findLast(value=>value.status==='success');
             const cancellation=request?{id:request.id,initiator:request.initiator,reason:request.reason,explanation:request.explanation,remainingWork:request.remainingWork,classification:request.classification,evidence:request.evidence,requestedAt:request.requestedAt,
               response:request.response?{...request.response,workStopped:request.workStopped,financialConsent:request.financialConsent}:null}:null;
             const evidence=resolutionEvidence(job,state,state.events,[...new Set([...resolution.evidence,...(request?.response?.evidence??[])])],id);
             return {type:'administrative_resource',resource:{kind,id,state:resolution.status,subjectId:job.id,userRole:null,chatId:null,amount:job.financial.fap,deadline:null,caseId:id,
               inspection:{caseId:id,jobId:job.id,inspectionId:inspection.id,snapshot:job.snapshot,financial:job.financial,funds:job.funds,messages,materials,cancellation,evidence,
                 payment:{method:job.reservation?.method??null,operationId:payment?.id??null,amount:payment?.amount??null,status:payment?.status??null}}}};
          }
         if(kind==='repayment'){
           requireThat(actor.role==='master'||actor.role==='admin'&&(actor.permissions.includes('finance')||actor.permissions.includes('support')),'Unauthorized');const request=Integrity.repaymentById(state,id);
           requireThat(actor.role==='admin'||request.masterId===actor.userId,'Unauthorized');
           const finance=actor.role==='master'||actor.permissions.includes('finance');
           const record=finance?financialOverview(state,actor,{masterId:request.masterId,cursor:null,limit:1,requestId:id},policy,ports.repaymentFormats).records[0]??null:null;
            return {type:'administrative_resource',resource:{kind,id,state:request.status,subjectId:request.masterId,userRole:'master',chatId:actor.role==='master'||actor.permissions.includes('support')?request.supportChatId:null,amount:finance?request.agreedAmount??request.amount:null,deadline:null,caseId:null,financialRecord:record,
              repaymentRequest:{id:request.id,masterId:request.masterId,amount:request.amount,requestedAt:request.requestedAt,status:request.status,supportChatId:actor.role==='master'||actor.permissions.includes('support')?request.supportChatId:null,masterName:own(state.users,request.masterId)?.displayName??null}}};
         }
         if(kind==='contact'){
            authorize(actor,'support');const request=Integrity.supportRequestById(state,id);return {type:'administrative_resource',resource:{kind,id,state:request.status,subjectId:request.userId,userRole:request.userRole,chatId:request.chatId,amount:null,deadline:null,caseId:null,supportRequest:{...request,displayName:own(state.users,request.userId)?.displayName??null,chatMode:request.chatId?Integrity.threadById(state,request.chatId).mode:null}}};
         }
         if(kind==='support'){
           const thread=Integrity.threadById(state,id);participant(thread,actor);requireThat(thread.context.type==='support','Unauthorized');return {type:'administrative_resource',resource:{kind,id,state:thread.mode,subjectId:actor.role==='admin'?thread.context.userId:actor.userId,userRole:thread.context.userRole,chatId:id,amount:null,deadline:null,caseId:null}};
         }
         requireThat(kind==='job','InvalidConfiguration');const job=jobForParticipant(id),workingAccess=actor.role==='admin'||actor.role==='client'&&actor.userId===job.clientId||actor.role==='master'&&actor.userId===job.selectedMasterId,active=['assigned','working','client_accepted'].includes(job.state),cancellation=workingAccess&&active&&job.cancellation?.response===null?job.cancellation.responseTimer.deadline:null;
         const deadline=cancellation??(workingAccess&&active?job.inactivityThreshold?.deadline??null:job.state==='published'?job.cycles.at(-1)?.countdown?.deadline??null:job.state==='reserved'?job.reservation?.countdown.deadline??null:null);
         return {type:'administrative_resource',resource:{kind,id,state:job.state,subjectId:job.id,userRole:null,chatId:actor.role==='admin'?null:actor.role==='client'?job.chatId:own(job.offers,actor.userId)?.chatId??null,amount:null,deadline,caseId:workingAccess?job.resolutionId:null,...{deadlineKind:cancellation?'cancellation' as const:active?'inactivity' as const:'publication' as const}}};
       }
      case 'platform_inbox':{
         return {type:'platform_inbox',...platformInbox(state,actor,input,inboxMessages(state,actor),clock.now())};
      }
      case 'dialogs': {
        const available = Object.values(state.threads).filter(thread => !discardedChat(thread, state.events)).filter(thread => thread.context.type === 'support'
          ? actor.role === 'admin' ? actor.permissions.includes('support') : thread.context.userId === actor.userId && thread.context.userRole === actor.role
          : actor.role === 'client' && thread.context.clientId === actor.userId || actor.role === 'master' && thread.context.masterId === actor.userId);
        const dialogs = available.map(value => {
          const thread = Integrity.threadById(state, value.id); participant(thread, actor);
          const job = thread.context.type === 'job' ? Integrity.jobById(state, thread.context.jobId) : null;
          const offer = job && thread.context.type === 'job' ? own(job.offers, thread.context.masterId) : null;
          const canSend = thread.mode !== 'closed' && (thread.mode !== 'temporary' || job?.state === 'published' &&
            offer?.state === 'open' && (acceptingOffers(job, clock.now()) || thread.protected));
          const supportPhotos = thread.context.type === 'support' && ports.supportAttachments
            ? Validate.syncPort(() => ({ ok: true, value: ports.supportAttachments!.photosAllowed(actor) }), Validate.boolean('InvalidPhoto'), 'InvalidPhoto') : null;
          if (supportPhotos) requireThat(supportPhotos.ok, supportPhotos.ok ? 'InvalidPhoto' : supportPhotos.error.code);
          const counterpartId = thread.context.type === 'job' ? actor.role === 'client' ? thread.context.masterId : thread.context.clientId : actor.role === 'admin' ? thread.context.userId : null;
          const jobLabels=jobNotificationLabels(state,job);
          return { id: thread.id, jobLabels, context: thread.context.type, mode: thread.mode,
            jobId: job?.id ?? null, masterId: thread.context.type === 'job' ? thread.context.masterId : null, basis: thread.context.type === 'support' ? thread.context.basis : null,
            basisId: thread.context.type === 'support' ? thread.context.basisId : null,
            userRole: thread.context.type === 'support' ? thread.context.userRole : null,
            counterpartId, counterpartName: counterpartId ? own(state.users, counterpartId)?.displayName ?? null : null,
            actionDeadlines:job&&['assigned','working','client_accepted'].includes(job.state)?[
              ...(job.cancellation&&job.cancellation.response===null&&(job.cancellation.initiator===job.clientId?job.selectedMasterId:job.clientId)===actor.userId?[{kind:'cancellation' as const,at:job.cancellation.responseTimer.deadline}]:[]),
              ...(job.inactivityThreshold?[{kind:'inactivity' as const,at:job.inactivityThreshold.deadline}]:[]),
            ]:[],
            canSend, canPhoto: canSend && (thread.mode === 'working' || supportPhotos?.ok === true && supportPhotos.value === true),
            canTerminate: canSend && thread.mode === 'temporary',
            canClose: thread.context.type === 'support' && thread.mode === 'support',
            publishedAt: thread.mode === 'temporary' ? job?.cycles.at(-1)?.publishedAt ?? null : null,
            publicationProtected: thread.mode === 'temporary' && thread.protected,
            closedByExpiry: thread.mode === 'closed' && offer?.closedReason === 'expired',
            deadline: thread.mode === 'temporary' ? job?.state === 'reserved' ? job.reservation!.countdown.deadline : job?.cycles.at(-1)?.countdown?.deadline ?? null : null,
            deadlineKind:thread.mode==='temporary'?(job?.state==='reserved'?'reservation' as const:'publication' as const):null,
            reminderAt: thread.reminder?.deadline ?? null,
             languageNotice: actor.role === 'master' && thread.context.type === 'job' ? thread.languageNotice : null,
             closedAt:thread.context.type==='support'&&thread.mode==='closed'?state.events.findLast(record=>record.type==='operation:close_support'&&record.context.kind==='support'&&record.context.chatId===thread.id)?.at??null:null,
            lastMessageAt: thread.messageIds.length ? own(state.messages, thread.messageIds.at(-1)!)?.at ?? null : null };
        }).sort((a, b) => (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0) || a.id.localeCompare(b.id));
        return { type: 'dialogs', dialogs, ...(actor.role==='admin'&&actor.permissions.includes('support')?{repaymentRequests:Object.values(state.repayments).filter(request=>['requested','agreed'].includes(request.status)&&!request.supportChatId).map(value=>{const request=Integrity.repaymentById(state,value.id);return {id:request.id,masterId:request.masterId,amount:request.amount,requestedAt:request.requestedAt,status:request.status,supportChatId:request.supportChatId,masterName:own(state.users,request.masterId)?.displayName??null};})}:{}) };
      }
      case 'support_requests': return supportRequestsView(state,actor);
      case 'support_attachment_set': {
        const set = Integrity.supportAttachmentSetById(state, input.setId);
        requireThat(actor.userId === set.userId && actor.role === set.userRole, 'Unauthorized');
        return { type: 'support_attachment_set', set };
      }
      case 'feed': {
        requireThat(actor.role === 'master', 'Unauthorized');
        const jobs = availableFeed();
        for (const job of jobs) Integrity.jobById(state, job.id);
        return { type: 'feed', jobs };
      }
       case 'job': return { type: 'job', job: view(jobForParticipant(input.jobId), actor, state) };
      case 'payment': { const job = jobForParticipant(input.jobId); requireThat(actor.userId === job.clientId && job.reservation, 'Unauthorized'); return { type: 'payment', view: paymentView(job.reservation, clock.now()) }; }
      case 'debt': if (actor.role === 'admin') authorize(actor, 'finance'); else requireThat(actor.userId === input.masterId && actor.role === 'master', 'Unauthorized');
        requireThat(own(state.users, input.masterId)?.masterActive === true, 'NotFound'); accountById(state, input.masterId); return { type: 'debt', view: debtView(state, input.masterId, policy) };
      case 'cash_availability': requireThat(actor.role === 'client' && own(state.users, input.masterId)?.masterActive === true, 'Unauthorized'); accountById(state, input.masterId); return { type: 'cash_availability', mode: debtView(state, input.masterId, policy).mode };
       case 'information': {
         const job = input.jobId ? jobForParticipant(input.jobId) : null;
         requireThat(!job || job.snapshot?.catalogKey === input.catalogKey, 'InvalidReference');
          const catalog = Integrity.catalogByKey(state, input.catalogKey, 'published');
         return { type: 'information', blocks: information(catalog, job?.snapshot?.items ?? input.targets, actor.role, input.locale) };
       }
      case 'published_text': {
        // A translation is a presentation of the original obligation, not a new
        // authority for its visibility, version or contextual ownership.
        const original = Integrity.catalogByKey(state, input.catalogKey, 'published');
        const blocks = original.blocks.filter(block => block.textId === input.textId);
        if (blocks.length) requireThat(actor.role === 'admin' ? actor.permissions.includes('content_approval') : blocks.some(block => block.enabled && block.roles.includes(actor.role as 'client' | 'master')), 'Unauthorized');
        if (input.jobId) {
          const job = jobForParticipant(input.jobId); requireThat(job.snapshot?.catalogKey === input.catalogKey, 'InvalidReference');
          if (blocks.length) {
            const applicable = actor.role === 'admin' ? job.snapshot.rules : information(original, job.snapshot.items, actor.role, input.locale);
            requireThat(blocks.some(block => applicable.some(rule => rule.id === block.id && rule.revision === block.revision) &&
              job.snapshot!.rules.some(rule => rule.id === block.id && rule.revision === block.revision)), 'InvalidReference');
          }
        }
        const key = input.corrected ? Integrity.correctionKey(state, input.catalogKey, input.textId) : input.catalogKey;
        const catalog = Integrity.catalogByKey(state, key, 'published'); requireThat(original.texts.some(text => text.id === input.textId &&
          catalog.texts.some(corrected => corrected.id === text.id && corrected.meaning === text.meaning)), 'InvalidReference');
        return { type: 'published_text', text: publishedText(catalog, input.textId, input.locale) }; }
      case 'chat_history': { const thread = Integrity.threadById(state, input.chatId); participant(thread, actor); return { type: 'chat_history', messages: history(state, thread, actor, state.events) }; }
      case 'history': {
        const jobs = Integrity.completedJobs(state, (clientId, masterId) => actor.role === 'client' ? clientId === actor.userId : masterId === actor.userId);
         return { type: 'history', jobs: orderHistory(state, jobs, actor, policy.historyLimit, state.events).map(job => view(jobForParticipant(job.id), actor, state)) };
      }
      case 'reputation': {
        requireThat(own(state.users, input.masterId)?.masterActive === true, 'NotFound');
        accountById(state, input.masterId);
        // Forbidden self-orders stay excluded without discarding lawful experience.
        const selfJobs = new Set(Object.values(state.jobs).filter(job => { Validate.repositoryRecord(job); return job.clientId === job.selectedMasterId; }).map(job => job.id));
        const reviewIds = new Set([...Object.values(state.reviews).filter(review => { Validate.repositoryRecord(review);
          return review.masterId === input.masterId && !selfJobs.has(review.jobId); }).map(review => review.id),
          ...state.events.flatMap(record => record.proof?.kind === 'review' && record.proof.review.masterId === input.masterId &&
            !selfJobs.has(record.proof.review.jobId) ? [record.proof.review.id] : [])]);
        for (const id of reviewIds) Integrity.reviewById(state, id);
        return { type: 'reputation', summary: reputation(state, Integrity.completedJobs(state, (_, masterId) => masterId === input.masterId), input.masterId) };
      }
      case 'contacts': return { type: 'contacts', contacts: privateContacts(accountById(state, input.userId), actor) };
      case 'role_counts': { authorize(actor, 'accounts'); const users = accountList(state);
        return { type: 'role_counts', clientProfiles: users.filter(user => user.clientActive === true).length, masterProfiles: users.filter(user => user.masterActive === true).length }; }
      case 'repayment': { const request = Integrity.repaymentById(state, input.requestId); return { type: 'repayment', request: repaymentView(request, actor) }; }
      case 'payout': {
        const job = Integrity.jobById(state,input.jobId);if(actor.role==='admin')authorize(actor,'finance');
        const payout = own(state.payouts, job.id); requireThat(payout && (actor.role === 'admin' || actor.role === 'master' && actor.userId === job.selectedMasterId), 'Unauthorized');
        return { type: 'payout', amount: payout.amount, settled: payout.settled, ...transferView(payout) };
      }
      case 'inbox':return {type:'inbox',messages:inboxMessages(state,actor)};
      default: requireThat(false, 'InvalidTransition', 'Unsupported query');
    }
  });
}
