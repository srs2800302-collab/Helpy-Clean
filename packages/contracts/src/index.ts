import catalog from '../lib/src/catalog.json' with { type: 'json' };
export {addressedCursorStart,anchoredAddressedCursorStart,parseAddressedCursor,formatAddressedCursor,formatAnchoredAddressedCursor,isAddressedGeneration} from './addressed-cursor.js';
export type {AddressedCursor} from './addressed-cursor.js';

export const languages = Object.freeze(['th', 'ru', 'en'] as const);
export type Language = (typeof languages)[number];
export type TextKey = 'title' | 'adminTitle' | 'foundation' | 'description' |
  'language' | 'preferenceUnavailable';

export function isLanguage(value: unknown): value is Language {
  return value === 'th' || value === 'ru' || value === 'en';
}

export function text(language: Language, key: TextKey): string {
  return catalog.messages[language][key];
}

export function languageName(language: Language): string {
  return catalog.languages[language];
}
export type UiKey = keyof (typeof import('../lib/src/catalog.json', { with: { type: 'json' } }))['ui']['en'];
export function uiText(language: Language, key: UiKey): string { return catalog.ui[language][key]; }
export function codeText(language:Language,value:string):string{
  const raw=value.replace(/^operation:/,''),event=`event_${raw}` as UiKey,key=`code_${raw.replace(/[^a-z0-9]/gi,'_').toLowerCase()}` as UiKey;
  const identifier=value.replace(/[^a-z0-9]/gi,'_').toLowerCase(),normalized=raw.replace(/[^a-z0-9]/gi,'_').toLowerCase();
  const code=Object.hasOwn(catalog.codes,identifier)?identifier:Object.hasOwn(catalog.codes,normalized)?normalized:null;
  if(code)return catalog.codes[code as keyof typeof catalog.codes][language];
  if(!value.startsWith('operation:')&&Object.hasOwn(catalog.ui.en,event))return uiText(language,event);
  if(Object.hasOwn(catalog.ui.en,key))return uiText(language,key);
  return uiText(language,'systemEvent');
}

export interface HealthResponse {
  readonly status: 'ok';
  readonly contractVersion: 1;
}

export function isHealthResponse(value: unknown): value is HealthResponse {
  return typeof value === 'object' && value !== null &&
    'status' in value && value.status === 'ok' &&
    'contractVersion' in value && value.contractVersion === 1 &&
    Object.keys(value).length === 2;
}

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key:string]:Json };
export type Decimal = string & { readonly __decimal: unique symbol };
export function decimalMoney(value:unknown):Decimal {
  if(typeof value!=='string'||!/^(?:0|[1-9][0-9]*)$/.test(value))throw new Error('Bad decimal money');return value as Decimal;
}
export const commandFields = {
  configure_repayment_method:{configuration:'@RepaymentMethod',expectedRevision:'string?'},
  mark_chat_read:{chatId:'string',messageIds:'list:string'},mark_inbox_read:{eventIds:'list:string',inboxIds:'list:string'},
  purge_chat_content:{jobId:'string'},
  publish_policy:{policy:'@PolicyConfiguration',expectedVersion:'string'},threshold:{masterId:'string',amount:'money?'},save_catalog:{draft:'@CatalogRevision',expectedSequence:'number?'},
  approve_text:{key:'string',textId:'string',locale:'string',sequence:'number',revision:'number'},approve_content_set:{key:'string',sequence:'number',revisions:'list:@TextRevisionReference',confirmed:'boolean'},
  publish_catalog:{key:'string',sequence:'number'},translation_correction:{oldCatalogKey:'string',newCatalogKey:'string',textId:'string',sameMeaningConfirmed:'boolean'},
  profile:{displayName:'string',photoId:'string?',specialization:'@MasterSpecialization'},activate:{role:'string'},switch_role:{role:'string'},locale:{locale:'string'},bind_contact:{proof:'string'},
  new_job:{id:'string',draft:'@JobDraft'},edit_draft:{jobId:'string',draft:'@JobDraft',expectedDraftRevision:'optional:string'},publish_job:{jobId:'string'},link_jobs:{jobId:'string',linkedJobId:'string'},
  initial_offer:{jobId:'string',id:'string',chatId:'string'},message:{chatId:'string',id:'string',original:'string',photoIds:'list:string',sender:'string'},
  revise_price:{jobId:'string',masterId:'string',amount:'money',reason:'string',confirmed:'boolean'},approve_price:{jobId:'string',masterId:'string',approved:'boolean',confirmed:'boolean'},
  final_application:{jobId:'string',masterId:'string',confirmed:'boolean',amount:'money',recipientId:'string'},select_master:{jobId:'string',masterId:'string',confirmed:'boolean',amount:'money'},
  terminate_negotiation:{jobId:'string',masterId:'string',confirmed:'boolean',reason:'string'},publication_deadline:{jobId:'string',cycleIndex:'number'},cash:{jobId:'string'},
  initiate_payment:{jobId:'string',id:'string',route:'string'},payment_outcome:{jobId:'string',proof:'string'},reservation_deadline:{jobId:'string'},decline_reservation:{jobId:'string',confirmed:'boolean'},
  accept_work:{jobId:'string',accepted:'boolean',explanation:'string'},submit_result:{jobId:'string',explanation:'string',photoIds:'list:string'},complete:{jobId:'string'},
  cancel:{jobId:'string',id:'string',reason:'string',explanation:'string',evidence:'list:string',confirmed:'boolean',classification:'string',remainingWork:'string'},
  cancellation_response:{jobId:'string',workStopped:'boolean',financialConsent:'boolean',explanation:'string',remainingWork:'optional:string',evidence:'optional:list:string'},
  open_resolution:{jobId:'string',id:'string',evidence:'list:string'},decide_resolution:{caseId:'string',decision:'@ResolutionDecisionInput'},inspect_resolution:{caseId:'string'},reminders:{jobId:'string'},
  start_payout:{jobId:'string',attemptId:'string'},payout_outcome:{jobId:'string',proof:'string'},start_settlement:{obligationId:'string',attemptId:'string'},settlement_outcome:{obligationId:'string',proof:'string'},
  request_repayment:{id:'string',amount:'money',confirmed:'boolean'},agree_repayment:{requestId:'string',amount:'money',method:'string',agreementId:'string'},
  receive_repayment:{requestId:'string',masterId:'string',amount:'money',receiptId:'string',agreementId:'string',actuallyReceived:'boolean',evidence:'string',incoming:'optional:@IncomingRepaymentReference',proof:'optional:string'},
  close_repayment:{requestId:'string',reason:'string'},support:{id:'string',userId:'string',userRole:'string',basis:'string',basisId:'string'},close_support:{chatId:'string'},
  prepare_support_attachments:{id:'string'},cancel_support_attachments:{setId:'string'},
  request_support:{id:'string',reason:'string',photoIds:'list:string',attachmentSetId:'string?'},withdraw_support_request:{requestId:'string'},
  review:{jobId:'string',id:'string',stars:'number',marks:'list:string',comment:'string'},hide_review:{reviewId:'string',reason:'string'},hide_history:{jobId:'string'},
  preferences:{preference:'@NotificationPreference'},inbox:{id:'string',recipientId:'string',original:'string'},feedback:{id:'string',original:'string'},evaluate_retention:{factId:'string'},
} as const;
export const queryFields = {
  repayment_methods:{},
  read_state:{eventIds:'list:string',inboxIds:'list:string',chatId:'optional:string'},
  public_catalog:{},public_jobs:{},admin_catalog:{},session:{},configuration:{},admin_policy:{},dialogs:{},
  reverse_geocode:{jobId:'string',point:'@GeoPoint',locale:'string'},support_requests:{},support_attachment_set:{setId:'string'},
  search_place:{jobId:'string',text:'string',locale:'string'},
  financial_overview:{masterId:'string?',cursor:'string?',limit:'number'},platform_inbox:{cursor:'string?',limit:'number',audience:'optional:string',employeeId:'optional:string?',from:'optional:number',to:'optional:number',eventType:'optional:string?',needsAction:'optional:boolean',unreadOnly:'optional:boolean'},notification_settings:{},
  administrative_resource:{kind:'string',id:'string'},master_search:{text:'string',limit:'number'},
  repayment_reference:{requestId:'string',proof:'string'},
  notification_target:{eventId:'string'},notification_updates:{after:'string?'},addressed_updates:{after:'string?'},
  admin_audit:{from:'number',to:'number',operation:'string?',status:'string?',identifier:'string?',cursor:'number?',limit:'number'},
  admin_diagnostics:{from:'number',to:'number',category:'string?',outcome:'string?',identifier:'string?',cursor:'number?',limit:'number'},
  feed:{},job:{jobId:'string'},payment:{jobId:'string'},debt:{masterId:'string'},cash_availability:{masterId:'string'},
  information:{catalogKey:'string',targets:'list:@CatalogTarget',locale:'string',jobId:'optional:string'},published_text:{catalogKey:'string',textId:'string',locale:'string',corrected:'optional:boolean',jobId:'optional:string'},
  chat_history:{chatId:'string'},history:{},reputation:{masterId:'string'},contacts:{userId:'string'},role_counts:{},repayment:{requestId:'string'},payout:{jobId:'string'},inbox:{},
} as const;
type Field<T> = T extends 'money'?Decimal:T extends 'money?'?Decimal|null:T extends 'string'?string:T extends 'string?'?string|null:
  T extends 'number'?number:T extends 'number?'?number|null:T extends 'boolean'?boolean:T extends 'array'?readonly Json[]:T extends 'object'?{readonly [key:string]:Json}:
  T extends `optional:${infer S}`?Field<S>|undefined:T extends `list:${infer S}`?readonly Field<S>[]:
  T extends `@${infer N extends keyof Models}`?Models[N]:never;
type Variant<T> = {[K in keyof T]:{readonly type:K}&{readonly [P in keyof T[K] as T[K][P] extends `optional:${string}`?never:P]:Field<T[K][P]>}&
  {readonly [P in keyof T[K] as T[K][P] extends `optional:${string}`?P:never]?:Field<T[K][P]>}}[keyof T];
export type ApiCommand = Variant<typeof commandFields>;
export type ApiQuery = Variant<typeof queryFields>;
export interface CommandEnvelope {readonly operationId:string;readonly command:ApiCommand}
export interface QueryEnvelope {readonly query:ApiQuery}
export interface CommandView {readonly kind:string;readonly id:string|null}
export const methodRoutes = {login:'/api/v1/account/access',recover:'/api/v1/account/access',translateMessage:'/api/v1/translations/message',
  translateSupportRequest:'/api/v1/translations/support-request',draftTranslation:'/api/v1/translations/draft',dispatchNotification:'/api/v1/notifications/dispatch',notificationDevice:'/api/v1/notifications/device',adminSettingsAccess:'/api/v1/account/access'} as const;
export const apiFailureCodes = ['Unauthorized','Forbidden','NotFound','Conflict','InvalidConfiguration','InvalidIdentity','IdentityOccupied','ContactUnverified','ClaimConsumed',
  'RoleInactive','ProfileIncomplete','InvalidLocale','TranslationUnavailable','TranslationPending','ApprovalRequired','StaleRevision','InvalidReference','InactiveEntity','InvalidScope','RequiredAnswer','RequiredPhoto','InvalidPhoto','RouteRequired','StopCondition',
  'PublishedSnapshotImmutable','PublicationExpired','SpecializationMismatch','ChatClosed','ConfirmationRequired','DiscussionRequired','PriceAlreadyRevised','FinalApplicationRequired','ReservationExpired','CashUnavailable','PaymentOutcomeUnknown','ProviderConflict',
  'InvalidMoney','InvalidRate','FixedRecoveryRate','DestinationUnverified','RouteUnavailable','InvalidRepayment','ReceiptUnconfirmed','DebtChanged','InvalidTransition','ResolutionRequired','EvidenceRequired','FundsMismatch','RetentionBlocked','SelfOrderForbidden','TextRejected','TextSafetyUnavailable',
  'RepositoryUnavailable','RepositoryOutcomeUnknown','BadRequest','UnsupportedMediaType','InfrastructureUnavailable','RateLimited'] as const;
export type ApiErrorCode = typeof apiFailureCodes[number];
export type ApiResult<T=Json> = {readonly ok:true;readonly value:T}|{readonly ok:false;readonly error:{readonly code:ApiErrorCode}};
export interface AccountAccessEnvelope {readonly method:'login'|'recover'|'settings';readonly proof:string;readonly operationId:string}
export interface MessageTranslationEnvelope {readonly messageId:string;readonly target:string}
export interface SupportRequestTranslationEnvelope {readonly requestId:string;readonly target:string}
export interface DraftTranslationEnvelope {readonly original:string;readonly source:string;readonly target:string}
export interface NotificationDispatchEnvelope {readonly eventId:string;readonly recipientId:string;readonly channel:string;readonly operationId:string}
export const publicJobFields={id:'string',state:'enum:draft|published|reserved|assigned|working|client_accepted|completed|expired|cancelled',items:'list:@ScopeItem',cep:'money',fap:'money?',publicAddress:'string',building:'optional:string',address:'string?',chatId:'string?',completedAt:'number?',acceptedAt:'number?',point:'optional:@GeoPoint',details:'optional:@PrivateAddressDetails'} as const;
export const publicMessageFields={id:'string',chatId:'string',authorId:'string',sender:'enum:user|helpy',original:'string',originalLanguage:'string?',photoIds:'list:string',at:'number'} as const;
export const queryViewFields={repayment_methods:{methods:'list:@RepaymentMethod'},feed:{jobs:'list:@FeedProjection'},job:{job:'@JobProjection'},payment:{view:'@PaymentProjection'},debt:{view:'@DebtProjection'},cash_availability:{mode:'enum:cash_and_noncash|noncash_only'},
  session:{userId:'string',role:'enum:client|master|admin',displayName:'string',capabilities:'@SessionCapabilities',administrativeLevel:'optional:enum:superadmin|administrator',accessGeneration:'optional:string',work:'optional:@AdministrativeWork'},
  configuration:{version:'string',effectiveAt:'number',supportRequestPhotoLimit:'number',locales:'list:string',map:'@MapConfiguration?'},
  admin_policy:{current:'@PolicyConfiguration',latestVersion:'string',revisions:'list:@PolicyRevision'},dialogs:{dialogs:'list:@DialogProjection',repaymentRequests:'optional:list:@RepaymentSupportView'},
  reverse_geocode:{point:'@GeoPoint',publicAddress:'string',building:'optional:string'},
  search_place:{point:'@GeoPoint',publicAddress:'string',building:'optional:string',verifiedInput:'optional:enum:street|building|street_and_building'},
  support_requests:{requests:'list:@SupportRequestView'},support_attachment_set:{set:'@SupportAttachmentSetView'},
  financial_overview:{debt:'@DebtProjection?',records:'list:@FinancialRecordView',nextCursor:'string?',masterId:'optional:string?',masterName:'optional:string?',repaymentRoutes:'optional:list:string',activeRepaymentId:'optional:string?'},
  read_state:{unreadCount:'number',dialogs:'list:@UnreadDialogView',chatMessages:'list:@ReadItemView',events:'list:@ReadItemView',inboxMessages:'list:@ReadItemView'},
  platform_inbox:{events:'list:@SystemNotificationView',messages:'list:@InboxProjection',nextCursor:'string?',employees:'optional:list:string'},
  administrative_resource:{resource:'@AdministrativeResource'},master_search:{masters:'list:@MasterSearchEntry'},
  repayment_reference:{reference:'@VerifiedRepaymentReference'},
  notification_settings:{preference:'@NotificationPreference?',channels:'list:string',eventTypes:'list:string',emailChannels:'optional:list:string'},
  notification_target:{target:'@NotificationTarget?'},notification_updates:{after:'string?',events:'list:@NotificationUpdate'},addressed_updates:{after:'string?',events:'list:@AddressedUpdate'},
  admin_audit:{rows:'list:@AuditRecordView',nextCursor:'number?',operations:'list:string',summary:'@AuditSummaryView'},
  admin_diagnostics:{entries:'list:@DiagnosticSampleView',nextCursor:'number?',readiness:'@DependencyReadinessView',dropped:'number',capacity:'optional:number?'},
  public_catalog:{catalog:'@CatalogProjection?'},public_jobs:{jobs:'list:@JobCard'},admin_catalog:{current:'@CatalogRevision?',drafts:'list:@CatalogRevision'},
  information:{blocks:'list:@InformationProjection'},published_text:{text:'string'},chat_history:{messages:'list:@MessageProjection'},history:{jobs:'list:@JobProjection'},reputation:{summary:'@ReputationProjection'},
  contacts:{contacts:'contacts'},role_counts:{clientProfiles:'number',masterProfiles:'number'},repayment:{request:'@RepaymentProjection'},
  payout:{amount:'money',settled:'boolean',state:'enum:ready|needsResolution|settled',providerStatus:'enum:pending|unknown|success|failed?',operationId:'string?',deadline:'number?',reason:'enum:provider_outcome_unknown?',failureReason:'string?'},inbox:{messages:'list:@InboxProjection'}} as const;
export const methodEnvelopeFields={AccountAccessEnvelope:{method:'string',proof:'string',operationId:'string'},MessageTranslationEnvelope:{messageId:'string',target:'string'},
  SupportRequestTranslationEnvelope:{requestId:'string',target:'string'},DraftTranslationEnvelope:{original:'string',source:'string',target:'string'},NotificationDispatchEnvelope:{eventId:'string',recipientId:'string',channel:'string',operationId:'string'},NotificationDeviceEnvelope:{device:'string',token:'string?'}} as const;
export interface PublicJobView {
 readonly id:string;readonly state:'draft'|'published'|'reserved'|'assigned'|'working'|'client_accepted'|'completed'|'expired'|'cancelled';
  readonly items:readonly Models['ScopeItem'][];readonly cep:Decimal;readonly fap:Decimal|null;readonly publicAddress:string;readonly address:string|null;readonly chatId:string|null;
  readonly completedAt:number|null;readonly acceptedAt:number|null;
   readonly point?:Models['GeoPoint'];readonly building?:string;readonly details?:Models['PrivateAddressDetails'];
}
export interface PublicMessage {readonly id:string;readonly chatId:string;readonly authorId:string;readonly sender:'user'|'helpy';readonly original:string;readonly originalLanguage:string|null;readonly photoIds:readonly string[];readonly at:number}
export type ApiQueryValue =
  | {readonly type:'repayment_methods';readonly methods:readonly Models['RepaymentMethod'][]}
  | {readonly type:'read_state';readonly unreadCount:number;readonly dialogs:readonly Models['UnreadDialogView'][];readonly chatMessages:readonly Models['ReadItemView'][];readonly events:readonly Models['ReadItemView'][];readonly inboxMessages:readonly Models['ReadItemView'][]}
   | {readonly type:'reverse_geocode';readonly point:Models['GeoPoint'];readonly publicAddress:string;readonly building?:string}
   | {readonly type:'search_place';readonly point:Models['GeoPoint'];readonly publicAddress:string;readonly building?:string;readonly verifiedInput?:'street'|'building'|'street_and_building'}
  | {readonly type:'session';readonly userId:string;readonly role:'client'|'master'|'admin';readonly displayName:string;readonly capabilities:Models['SessionCapabilities'];readonly administrativeLevel?:'superadmin'|'administrator';readonly accessGeneration?:string;readonly work?:Models['AdministrativeWork']}
  | {readonly type:'configuration';readonly version:string;readonly effectiveAt:number;readonly supportRequestPhotoLimit:number;readonly locales:readonly string[];readonly map:Models['MapConfiguration']|null}
  | {readonly type:'admin_policy';readonly current:Models['PolicyConfiguration'];readonly latestVersion:string;readonly revisions:readonly Models['PolicyRevision'][]}
  | {readonly type:'dialogs';readonly dialogs:readonly Models['DialogProjection'][];readonly repaymentRequests?:readonly Models['RepaymentSupportView'][]}
  | {readonly type:'support_requests';readonly requests:readonly Models['SupportRequestView'][]}
  | {readonly type:'support_attachment_set';readonly set:Models['SupportAttachmentSetView']}
  | {readonly type:'financial_overview';readonly debt:Models['DebtProjection']|null;readonly records:readonly Models['FinancialRecordView'][];readonly nextCursor:string|null;readonly masterId?:string|null;readonly masterName?:string|null;readonly repaymentRoutes?:readonly string[];readonly activeRepaymentId?:string|null}
  | {readonly type:'platform_inbox';readonly events:readonly Models['SystemNotificationView'][];readonly messages:readonly Models['InboxProjection'][];readonly nextCursor:string|null;readonly employees?:readonly string[]}
  | {readonly type:'administrative_resource';readonly resource:Models['AdministrativeResource']}
  | {readonly type:'master_search';readonly masters:readonly Models['MasterSearchEntry'][]}
  | {readonly type:'repayment_reference';readonly reference:Models['VerifiedRepaymentReference']}
  | {readonly type:'notification_settings';readonly preference:Models['NotificationPreference']|null;readonly channels:readonly string[];readonly eventTypes:readonly string[];readonly emailChannels?:readonly string[]}
  | {readonly type:'notification_target';readonly target:Models['NotificationTarget']|null}
  | {readonly type:'notification_updates';readonly after:string|null;readonly events:readonly Models['NotificationUpdate'][]}
  | {readonly type:'addressed_updates';readonly after:string|null;readonly events:readonly Models['AddressedUpdate'][]}
  | {readonly type:'admin_audit';readonly rows:readonly Models['AuditRecordView'][];readonly nextCursor:number|null;readonly operations:readonly string[];readonly summary:Models['AuditSummaryView']}
  | {readonly type:'admin_diagnostics';readonly entries:readonly Models['DiagnosticSampleView'][];readonly nextCursor:number|null;readonly readiness:Models['DependencyReadinessView'];readonly dropped:number;readonly capacity?:number|null}
  | {readonly type:'public_catalog';readonly catalog:CatalogProjection|null}
 | {readonly type:'public_jobs';readonly jobs:readonly JobCard[]}
 | {readonly type:'admin_catalog';readonly current:CatalogRevision|null;readonly drafts:readonly CatalogRevision[]}
  | {readonly type:'feed';readonly jobs:readonly Models['FeedProjection'][]}
 | {readonly type:'job';readonly job:PublicJobView}
  | {readonly type:'payment';readonly view:Models['PaymentProjection']}
 | {readonly type:'debt';readonly view:{readonly outstandingDebt:Decimal;readonly effectiveMasterDebtThreshold:Decimal;readonly cashAvailable:boolean;readonly mode:'cash_and_noncash'|'noncash_only';readonly currency:'THB'}}
 | {readonly type:'cash_availability';readonly mode:'cash_and_noncash'|'noncash_only'}
 | {readonly type:'information';readonly blocks:readonly {readonly id:string;readonly revision:number;readonly text:string}[]}
 | {readonly type:'published_text';readonly text:string}
 | {readonly type:'chat_history';readonly messages:readonly PublicMessage[]}
 | {readonly type:'history';readonly jobs:readonly PublicJobView[]}
  | {readonly type:'reputation';readonly summary:Models['ReputationProjection']}
 | {readonly type:'contacts';readonly contacts:Readonly<Record<string,string|null>>}
 | {readonly type:'role_counts';readonly clientProfiles:number;readonly masterProfiles:number}
  | {readonly type:'repayment';readonly request:Models['RepaymentProjection']}
 | {readonly type:'payout';readonly amount:Decimal;readonly settled:boolean;readonly state:'ready'|'needsResolution'|'settled';readonly providerStatus:string|null;readonly operationId:string|null;readonly deadline:number|null;readonly reason:string|null;readonly failureReason:string|null}
 | {readonly type:'inbox';readonly messages:readonly {readonly id:string;readonly recipientId:string;readonly original:string;readonly at:number}[]};
export function isRecord(v:unknown):v is Record<string,unknown> {return v!==null&&typeof v==='object'&&!Array.isArray(v);}
export function exactFields(v:unknown,required:readonly string[],optional:readonly string[]=[]):v is Record<string,unknown> {
  return isRecord(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
}
function matches(value:unknown,kind:string):boolean {
  if(kind.startsWith('optional:'))return value===undefined||matches(value,kind.slice(9));
  if(kind.endsWith('?'))return value===null||matches(value,kind.slice(0,-1));
  if(kind.startsWith('list:'))return Array.isArray(value)&&value.every(item=>matches(item,kind.slice(5)));
  if(kind.startsWith('map:'))return isRecord(value)&&Object.values(value).every(item=>matches(item,kind.slice(4)));
  if(kind.startsWith('enum:'))return typeof value==='string'&&kind.slice(5).split('|').includes(value);
  if(kind==='scalar')return typeof value==='string'||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value);
  if(kind==='real')return typeof value==='number'&&Number.isFinite(value);
  if(kind==='answer')return matches(value,'scalar')||Array.isArray(value)&&value.every(item=>typeof item==='number'&&Number.isFinite(item));
  if(kind==='contacts')return isRecord(value)&&Object.values(value).every(item=>item===null||typeof item==='string');
  if(kind.startsWith('@'))return isModel(value,kind.slice(1) as keyof typeof modelFields);
  if(kind==='money')return typeof value==='string'&&/^(?:0|[1-9][0-9]*)$/.test(value);
  if(kind==='number')return Number.isSafeInteger(value);
  if(kind==='array')return Array.isArray(value);
  if(kind==='object')return isRecord(value);
  return typeof value===kind;
}
function variant(value:unknown,fields:Record<string,Record<string,string>>):boolean {
  if(!isWireJson(value)||!isRecord(value)||typeof value.type!=='string'||!Object.hasOwn(fields,value.type))return false;
  const schema=fields[value.type]!;
  return Object.keys(value).every(k=>k==='type'||Object.hasOwn(schema,k))&&Object.entries(schema).every(([k,kind])=>matches(value[k],kind));
}
export const isApiCommand=(value:unknown):value is ApiCommand=>variant(value,commandFields);
export const isApiQuery=(value:unknown):value is ApiQuery=>variant(value,queryFields);
export const isApiQueryValue=(value:unknown):value is ApiQueryValue=>variant(value,queryViewFields);
export function isApiResult(value:unknown):value is ApiResult {
  return isWireJson(value)&&isRecord(value)&&(value.ok===true&&exactFields(value,['ok','value'])||value.ok===false&&exactFields(value,['ok','error'])&&
    exactFields(value.error,['code'])&&(apiFailureCodes as readonly unknown[]).includes(value.error.code));
}
function isWireJson(value:unknown,seen=new Set<object>()):boolean {
  if(value===null||typeof value==='string'||typeof value==='boolean')return true;
  if(typeof value==='number')return Number.isFinite(value);
  if(typeof value!=='object'||seen.has(value)||seen.size>=64||(!Array.isArray(value)&&Object.getPrototypeOf(value)!==Object.prototype))return false;
  if(Array.isArray(value)&&Object.keys(value).length!==value.length)return false;
  if(Object.values(Object.getOwnPropertyDescriptors(value)).some(d=>d.get||d.set))return false;
  seen.add(value);const valid=Object.values(value).every(child=>isWireJson(child,seen));seen.delete(value);return valid;
}
export function encodeWire(value:unknown):Json {
  if(typeof value==='bigint')return String(value);
  if(value===null||typeof value==='string'||typeof value==='boolean')return value;
  if(typeof value==='number'&&Number.isFinite(value))return value;
  if(Array.isArray(value))return value.map(encodeWire);
  if(isRecord(value))return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==undefined).map(([k,v])=>[k,encodeWire(v)]));
  throw new Error('Invalid wire value');
}
export function decodeCommandMoney(command:ApiCommand):unknown {
  const c=JSON.parse(JSON.stringify(command)) as Record<string,unknown>;
  const convert=(o:Record<string,unknown>,keys:readonly string[])=>{for(const key of keys)if(o[key]!==null&&o[key]!==undefined)o[key]=BigInt(decimalMoney(o[key]));};
  if(['threshold','revise_price','final_application','select_master','request_repayment','agree_repayment','receive_repayment'].includes(command.type))convert(c,['amount']);
  if(['new_job','edit_draft'].includes(command.type)){if(!isRecord(c.draft))throw new Error('Bad draft');convert(c.draft,['cep']);}
  if(command.type==='publish_policy') {
    if(!isRecord(c.policy))throw new Error('Bad policy');convert(c.policy,['globalDebtThreshold']);
    for(const key of ['commission','mutualCancellationFee','falseCallFee','falseCallMasterShare']){if(!isRecord(c.policy[key]))throw new Error('Bad rate');convert(c.policy[key],['numerator','denominator']);}
  }
  if(command.type==='decide_resolution'&&isRecord(c.decision)&&c.decision.shares!==undefined){if(!isRecord(c.decision.shares))throw new Error('Bad shares');convert(c.decision.shares,['clientRefund','masterCompensation']);}
  return c;
}

// Shared structural schemas drive both runtime validators and generated Dart DTOs.
// Domain owns reference integrity, authorization and business transitions.
export const modelFields = {
  UnreadDialogView:{chatId:'string',unreadCount:'number',firstUnreadMessageId:'string'},ReadItemView:{id:'string',read:'boolean'},
  LocalizedStrings:{th:'string',ru:'string',en:'string'},
  CatalogCondition:{questionId:'string',equals:'scalar'},
  CatalogChoice:{id:'string',textId:'string'},
  CatalogQuestion:{id:'string',textId:'string',required:'boolean',kind:'enum:text|boolean|integer|choice|dimensions',choices:'optional:list:@CatalogChoice',when:'optional:list:@CatalogCondition'},
  CatalogPhoto:{id:'string',textId:'string',minimum:'number',maximum:'optional:number',formats:'list:string',when:'optional:list:@CatalogCondition'},
  CatalogTable:{id:'string',textId:'string',initialRows:'number',fixedRows:'optional:number',minimumRows:'number',columns:'list:@CatalogQuestion'},
  CatalogTarget:{categoryId:'string',entityId:'string',scenarioId:'string'},
  CatalogRoute:{id:'string',when:'list:@CatalogCondition',target:'@CatalogTarget'},
  CatalogStop:{id:'string',when:'list:@CatalogCondition',textId:'string'},
  CatalogForm:{id:'string',questions:'list:@CatalogQuestion',photos:'list:@CatalogPhoto',tables:'list:@CatalogTable',routes:'list:@CatalogRoute',stops:'list:@CatalogStop',linkedCategories:'list:string'},
  CatalogCategory:{id:'string',title:'string',description:'string',architecture:'enum:scenario_first|terminal|equipment|repeatable_points|structured|equipment_list',enabled:'boolean',order:'number'},
  CatalogEntity:{id:'string',categoryId:'string',title:'string',description:'string',enabled:'boolean',order:'number',scenarioIds:'list:string'},
  CatalogScenario:{id:'string',entityId:'string',action:'string',title:'string',form:'@CatalogForm'},
  CatalogBlock:{id:'string',revision:'number',textId:'string',roles:'list:enum:client|master',enabled:'boolean'},
  CatalogBinding:{id:'string',blockId:'string',blockRevision:'number',role:'enum:client|master',categoryId:'optional:string',entityId:'optional:string',scenarioId:'optional:string',order:'number'},
  CatalogEdition:{text:'string',revision:'number',approvedBy:'string?'},
  CatalogText:{id:'string',revision:'number',meaning:'number',editions:'map:@CatalogEdition'},
  PublishedText:{id:'string',editions:'@LocalizedStrings'},
  CatalogRevision:{id:'string',version:'number',sequence:'number',status:'enum:draft|published',texts:'list:@CatalogText',categories:'list:@CatalogCategory',entities:'list:@CatalogEntity',scenarios:'list:@CatalogScenario',blocks:'list:@CatalogBlock',bindings:'list:@CatalogBinding'},
  CatalogProjection:{key:'string',id:'string',version:'number',sequence:'number',texts:'list:@PublishedText',categories:'list:@CatalogCategory',entities:'list:@CatalogEntity',scenarios:'list:@CatalogScenario',blocks:'list:@CatalogBlock',bindings:'list:@CatalogBinding'},
  JobService:{categoryId:'string',entityId:'string',scenarioId:'string',category:'@LocalizedStrings',service:'@LocalizedStrings',scenario:'@LocalizedStrings'},
  JobCard:{id:'string',publishedAt:'number',catalogKey:'string',cep:'money',publicAddress:'string',building:'optional:string',point:'optional:@GeoPoint',services:'list:@JobService'},
  ScopeItem:{id:'string',categoryId:'string',entityId:'string',scenarioId:'string',answers:'map:answer',photos:'map:list:string',tables:'map:list:map:answer'},
  GeoPoint:{latitude:'real',longitude:'real'},
  MapConfiguration:{urlTemplate:'string',attribution:'string',attributionUrl:'string',userAgent:'string',initialCenter:'@GeoPoint',initialZoom:'number'},
  PrivateAddressDetails:{building:'optional:string',floor:'optional:string',unit:'optional:string',legacyAddress:'optional:string'},
  JobDraft:{items:'list:@ScopeItem',cep:'money',publicAddress:'string',address:'string',point:'optional:@GeoPoint',details:'optional:@PrivateAddressDetails'},
  MasterSpecialization:{categoryIds:'list:string',entityIds:'list:string'},
  TextRevisionReference:{textId:'string',revision:'number'},
  ExactRate:{numerator:'money',denominator:'money'},
  RetentionPeriod:{value:'number',unit:'enum:seconds|days|years'},
  PolicyConfiguration:{version:'string',effectiveAt:'number',initialDuration:'number',initialAutoClose:'boolean',repeatDurations:'list:number',repeatFloor:'number',
    negotiationFirstReminder:'number',negotiationRepeatReminder:'number',paymentSelectionTimeout:'number',providerConfirmation:'optional:number',
    clientPaymentRoutes:'list:string',masterPayoutRoutes:'list:string',repaymentRoutes:'optional:list:string',commission:'@ExactRate',globalDebtThreshold:'money',mutualCancellationFee:'@ExactRate',falseCallFee:'@ExactRate',falseCallMasterShare:'@ExactRate',
    cancellationResponse:'number',cancellationReminder:'number',inactivityFirstReminder:'number',inactivityRepeatReminder:'number',inactivityThreshold:'number',historyLimit:'number',
    communicationRetention:'@RetentionPeriod',evidenceRetention:'@RetentionPeriod',financialRetention:'@RetentionPeriod',auditRetention:'@RetentionPeriod',accountRetention:'@RetentionPeriod',locales:'list:string',supportRequestPhotoLimit:'optional:number'},
  PolicyRevision:{version:'string',effectiveAt:'number'},
  SessionCapabilities:{catalog:'boolean',support:'boolean',policy:'boolean',settingsAdmitted:'boolean',audit:'boolean',finance:'optional:boolean',administration:'optional:boolean',resolution:'optional:boolean',repaymentSettings:'optional:boolean'},
  AdministrativeWork:{support:'number?',finance:'number?',inbox:'number?'},
  AdministrativeAction:{action:'enum:inspect|assign|revoke|delegate|seats|settings_secret|settings_revoke|management_step_up|email|email_verify',userId:'optional:string',permissions:'optional:list:string',expiresAt:'optional:number?',seats:'optional:number',proof:'optional:string',address:'optional:string',enabled:'optional:boolean',secret:'optional:string'},
  AdministrativeEnvelope:{operationId:'string',action:'@AdministrativeAction'},
  AdministrativeDelegation:{permissions:'list:string',expiresAt:'number?',expiredAt:'number?'},
  AdministrativeEmployee:{userId:'string',active:'boolean',permissions:'list:string',delegation:'@AdministrativeDelegation?',settingsConfigured:'optional:boolean',displayName:'optional:string?'},
  AdministrativeEmail:{address:'string',enabled:'boolean',verified:'boolean',revision:'number'},
  AdministrationView:{level:'enum:superadmin|administrator',canManage:'boolean',admitted:'optional:boolean',scope:'list:string',expiresAt:'number?',stepUpUntil:'number',seats:'number',staff:'list:@AdministrativeEmployee',email:'@AdministrativeEmail?'},
  LanguageNotice:{language:'string',pending:'boolean'},
  LocalizedJobLabel:{locale:'enum:th|ru|en',text:'string'},
  DialogProjection:{id:'string',context:'enum:job|support',mode:'enum:temporary|working|support|closed',jobId:'string?',masterId:'optional:string?',basis:'string?',basisId:'string?',userRole:'enum:client|master?',
    counterpartId:'optional:string?',counterpartName:'optional:string?',jobLabels:'optional:list:@LocalizedJobLabel',
    actionDeadlines:'optional:list:@ActionDeadline',
    closedAt:'optional:number?',publishedAt:'optional:number?',publicationProtected:'optional:boolean',closedByExpiry:'optional:boolean',deadlineKind:'optional:enum:publication|reservation?',canSend:'boolean',canPhoto:'boolean',canTerminate:'boolean',canClose:'boolean',deadline:'number?',reminderAt:'number?',languageNotice:'@LanguageNotice?',lastMessageAt:'number?'},
  NotificationPreference:{userId:'string',role:'optional:string',eventTypes:'list:string',channels:'list:string',soundRequested:'boolean'},
  ResolutionFacts:{arrived:'boolean',partialWork:'boolean',voluntaryRefusalProven:'boolean',acceptanceReviewed:'boolean',historyReviewed:'boolean'},
  ResolutionShares:{clientRefund:'money',masterCompensation:'money'},
  ResolutionDecisionInput:{id:'string',type:'string',reason:'string',evidence:'list:string',facts:'@ResolutionFacts',shares:'optional:@ResolutionShares'},
  JobProjection:{...publicJobFields,draftRevision:'optional:string'},
  FeedProjection:{id:'string',publishedAt:'number',cep:'money',publicAddress:'string',building:'optional:string',items:'list:@ScopeItem',point:'optional:@GeoPoint'},
  MessageProjection:{...publicMessageFields},
  InformationProjection:{id:'string',revision:'number',text:'string'},
  PaymentProjection:{status:'enum:reserved|assigned|released|needsResolution',providerStatus:'enum:pending|unknown|success|failed?',deadline:'number',remaining:'number',operationId:'string?',providerDeadline:'number?',blockedReason:'enum:provider_outcome_unknown|terminal_or_expired?',reason:'string?',retryBlocked:'boolean'},
  DebtProjection:{outstandingDebt:'money',effectiveMasterDebtThreshold:'money',cashAvailable:'boolean',mode:'enum:cash_and_noncash|noncash_only',currency:'enum:THB',thresholdSource:'optional:enum:global|individual',individualThreshold:'optional:money?'},
  RepaymentProjection:{id:'string',masterId:'string',masterName:'optional:string',amount:'money',requestedAt:'number',agreedAmount:'money?',status:'enum:requested|agreed|received|closed',method:'enum:cash|bank_transfer|promptpay|wallet|card?',supportChatId:'string?',agreementId:'string?',receiptId:'string?'},
  RepaymentSupportView:{id:'string',masterId:'string',masterName:'string?',amount:'money',requestedAt:'number',status:'enum:requested|agreed|received|closed',supportChatId:'string?'},
  ModerationProjection:{actorId:'string',reason:'string',at:'number'},
  ReviewProjection:{id:'string',jobId:'string',clientId:'string',masterId:'string',stars:'number',marks:'list:enum:agreements_kept|careful_work|cleaned_up|would_hire_again',comment:'string',createdAt:'number',hidden:'boolean',moderation:'@ModerationProjection?'},
  ReputationProjection:{workQuality:'real?',reliability:'real?',reviewsCount:'number',experience:'number',reviews:'list:@ReviewProjection'},
  InboxProjection:{id:'string',recipientId:'string',original:'string',at:'number'},
  NotificationResourceView:{kind:'enum:job|support|repayment|account|contact|feedback',id:'string',available:'optional:boolean',chatId:'optional:string?',jobLabels:'optional:list:@LocalizedJobLabel',counterpartId:'optional:string?',counterpartName:'optional:string?',counterpartRole:'optional:enum:client|master?',authorId:'optional:string',authorName:'optional:string?',authorRole:'optional:enum:client|master',amount:'optional:money'},
  ActionDeadline:{kind:'enum:cancellation|inactivity',at:'number'},
  AdministrativeResource:{kind:'string',id:'string',state:'string',subjectId:'string',userRole:'string?',chatId:'string?',amount:'money?',deadline:'number?',caseId:'string?',financialRecord:'optional:@FinancialRecordView?',supportRequest:'optional:@SupportRequestView',repaymentRequest:'optional:@RepaymentSupportView',feedback:'optional:@FeedbackProjection',inspection:'optional:@ResolutionInspectionView',deadlineKind:'optional:enum:cancellation|inactivity|publication?' },
  FeedbackProjection:{id:'string',authorId:'string',original:'string',at:'number'},
  SnapshotRuleReference:{id:'string',revision:'number'},
  InspectionSnapshot:{catalogKey:'string',items:'list:@ScopeItem',cep:'money',publicAddress:'string',address:'string',rules:'list:@SnapshotRuleReference',photoIds:'list:string',point:'optional:@GeoPoint',details:'optional:@PrivateAddressDetails'},
  InspectionFinancial:{fap:'money',currency:'enum:THB',policyVersion:'string',commission:'@ExactRate',mutualCancellationFee:'@ExactRate',falseCallFee:'@ExactRate',falseCallMasterShare:'@ExactRate'},
  InspectionMaterial:{id:'string',actorId:'string',at:'number',explanation:'string',photoIds:'list:string',reason:'string?'},
  InspectionResponse:{id:'string',actorId:'string',at:'number',explanation:'string',remainingWork:'string',evidence:'list:string',workStopped:'boolean?',financialConsent:'boolean?'},
  InspectionCancellation:{id:'string',initiator:'string',reason:'string',explanation:'string',remainingWork:'string',classification:'enum:ordinary|unclassified|false_call|partial',evidence:'list:string',requestedAt:'number',response:'@InspectionResponse?'},
  InspectionEvidence:{id:'string',jobId:'string',actorId:'string',actorRole:'enum:client|master|admin',at:'number',kind:'enum:message|photo|work|cancellation|response|acceptance|history',explanation:'string',photoIds:'list:string'},
  InspectionPayment:{method:'enum:cash|bank_transfer|promptpay|wallet|card?',operationId:'string?',amount:'money?',status:'enum:pending|unknown|success|failed?'},
  ResolutionInspectionView:{caseId:'string',jobId:'string',inspectionId:'string',snapshot:'@InspectionSnapshot',financial:'@InspectionFinancial',funds:'enum:none|held|releasable|allocated',messages:'list:@MessageProjection',materials:'list:@InspectionMaterial',cancellation:'@InspectionCancellation?',evidence:'list:@InspectionEvidence',payment:'@InspectionPayment'},
  MasterSearchEntry:{id:'string',displayName:'string'},
  NotificationDeliveryView:{id:'string',recipientId:'optional:string',resultAt:'optional:number?',channel:'string',recipientRole:'enum:client|master|admin',attempt:'number',status:'enum:requested|pending|delivered|failed|accepted|unknown',targets:'optional:list:@PushDeliveryTargetView'},
  PushDeliveryTargetView:{id:'string',attempt:'number',status:'enum:pending|accepted|failed|unknown|invalid|skipped|retryable'},
  NotificationTarget:{kind:'enum:chat|support|job|repayment',id:'string'},
  NotificationUpdate:{id:'string',chatId:'string?',priority:'enum:single|double|silent'},
  AddressedResource:{kind:'enum:job|chat|support|repayment|account|contact|feedback',id:'string'},
  AddressedUpdate:{id:'string',type:'string',at:'number',resource:'@AddressedResource?'},
  SystemNotificationView:{id:'string',type:'string',at:'number',resource:'@NotificationResourceView?',status:'enum:pending|unknown|success|failed?',deliveries:'list:@NotificationDeliveryView',recipients:'optional:list:string',actionRequired:'optional:boolean',processedBy:'optional:string?',processedAt:'optional:number?'},
  FinancialAttemptView:{id:'string',amount:'money',status:'enum:pending|unknown|success|failed',at:'number',deadline:'number',reason:'string?'},
  IncomingRepaymentReference:{channel:'string',reference:'string'},
  VerifiedRepaymentReference:{requestId:'string',masterId:'string',agreementId:'string',amount:'money',currency:'enum:THB',method:'enum:promptpay|bank_transfer|wallet|card',channel:'string',reference:'string'},
  RepaymentMethod:{method:'enum:cash|bank_transfer|promptpay|wallet|card',revision:'string',instruction:'string',recipient:'optional:string',bank:'optional:string',account:'optional:string',promptPayId:'optional:string',qrPng:'optional:string',actionUrl:'optional:string'},
  RepaymentInstruction:{requestId:'string',masterId:'string',agreementId:'string',amount:'money',currency:'enum:THB',configuration:'@RepaymentMethod'},
  FinancialReceiptView:{id:'string',publicNumber:'optional:string',amount:'money',method:'enum:cash|bank_transfer|promptpay|wallet|card',at:'number',evidence:'string',requestId:'optional:string',masterId:'optional:string',actorId:'optional:string',agreementId:'optional:string?',basisKind:'optional:enum:cash|manual|provider?',channel:'optional:string?',reference:'optional:string?'},
  FinancialRecordView:{id:'string',kind:'enum:payout|refund|compensation|repayment',jobId:'string?',beneficiaryId:'string',amount:'money',at:'number',state:'enum:ready|needsResolution|settled|requested|agreed|received|closed',attempts:'list:@FinancialAttemptView',repayment:'@RepaymentProjection?',receipt:'@FinancialReceiptView?',instruction:'optional:@RepaymentInstruction?',instructionHistory:'optional:list:@RepaymentInstruction'},
  AuditChangeView:{field:'string',before:'string?',after:'string?'},
  AuditFactView:{field:'string',value:'string'},
  AuditRecordView:{sequence:'number',id:'string',type:'string',operationId:'string',subjectId:'string',actorId:'string',role:'enum:client|master|admin?',at:'number',policyVersion:'string?',status:'enum:recorded|pending|unknown|success|failed|eligible|blocked',reason:'string?',changes:'list:@AuditChangeView',deliveries:'list:@NotificationDeliveryView',details:'optional:list:@AuditFactView',level:'optional:enum:superadmin|administrator?'},
  AuditSummaryView:{activeResolutionCases:'number?',negotiationSamples:'number',negotiationTotalSeconds:'number',cancellationSamples:'number',cancellationTotalSeconds:'number'},
  DiagnosticEntryView:{correlationId:'string',at:'number',category:'enum:http|database|translation|geocoding|payment|notification|media|cleanup|background|text_safety',operation:'enum:command|query|access|read|write|claim|verify|dispatch|reconcile|translate|detect|reverse|image|erase|tick',outcome:'enum:ok|denied|conflict|failed|unknown|unavailable|duplicate',code:'string?',durationMs:'number',operationRef:'string?',eventRef:'string?',attemptRef:'string?'},
  DiagnosticSampleView:{sequence:'number',entry:'@DiagnosticEntryView'},
  DependencyReadinessView:{database:'enum:ready',diagnosticSink:'enum:ready|unavailable',paymentAdapter:'enum:configured|unavailable',notificationChannels:'number'},
  MessageTranslationView:{original:'string',translated:'string',locale:'string',originalLanguage:'optional:string?'},
  PhotoReferenceView:{kind:'enum:profile|job|chat|support_draft',id:'string'},
  SupportAttachmentSetView:{id:'string',userId:'string',userRole:'enum:client|master',createdAt:'number',status:'enum:open|submitted|cancelled',requestId:'string?'},
  SupportRequestView:{id:'string',userId:'string',userRole:'enum:client|master',reason:'string',photoIds:'list:string',attachmentSetId:'string?',createdAt:'number',policyVersion:'string',photoLimit:'number',status:'enum:pending|opened|withdrawn',chatId:'string?',originalLanguage:'optional:string?',displayName:'optional:string?',chatMode:'optional:enum:support|closed?'},
  StoredPhotoView:{id:'string',ownerId:'string',format:'enum:image/webp',businessRef:'@PhotoReferenceView',present:'boolean'},
} as const;
type ModelField<T> = T extends `optional:${infer S}` ? ModelField<S>|undefined :
  T extends `${infer S}?` ? ModelField<S>|null : T extends `list:${infer S}` ? readonly ModelField<S>[] :
  T extends `map:${infer S}` ? Readonly<Record<string,ModelField<S>>> :
  T extends `@${infer N extends keyof typeof modelFields}` ? Models[N] : T extends `enum:${string}` ? string :
  T extends 'scalar' ? string|number|boolean : T extends 'answer' ? string|number|boolean|readonly number[] :
  T extends 'real' ? number : T extends 'contacts' ? Readonly<Record<string,string|null>> : Field<T>;
export type Models = {[N in keyof typeof modelFields]:
  {readonly [P in keyof typeof modelFields[N] as typeof modelFields[N][P] extends `optional:${string}`?never:P]:ModelField<typeof modelFields[N][P]>}&
  {readonly [P in keyof typeof modelFields[N] as typeof modelFields[N][P] extends `optional:${string}`?P:never]?:ModelField<typeof modelFields[N][P]>}};
export type CatalogProjection = Models['CatalogProjection'];
export type CatalogRevision = Models['CatalogRevision'];
export type JobCard = Models['JobCard'];
export type LocalizedStrings = Models['LocalizedStrings'];

// Display integrity is checked on the complete source, before visibility filtering.
// Approval, publication and business commands remain exclusively server-owned.
export function validateCatalogStructure(catalog: CatalogRevision): void {
  if (!isModel(catalog, 'CatalogRevision')) throw new Error('Invalid draft structure');
  const check = (valid: unknown, detail: string): void => { if (!valid) throw new Error(`Invalid display structure: ${detail}`); };
  const id = (value: string) => typeof value === 'string' && value.trim().length > 0;
  const unique = (values: readonly string[]) => check(values.every(id) && new Set(values).size === values.length, 'duplicate or empty identity');
  const reference = (value: string) => check(catalog.texts.some(text => text.id === value), `text ${value}`);
  check(id(catalog.id), 'catalog identity');
  for (const collection of [catalog.texts, catalog.categories, catalog.entities, catalog.scenarios, catalog.blocks, catalog.bindings]) unique(collection.map(item => item.id));
  for (const text of catalog.texts) check(Object.keys(text.editions).every(locale => /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(locale)), 'locale');
  for (const category of catalog.categories) { check(category.order >= 0, `category order ${category.id}`); reference(category.title); reference(category.description); }
  for (const entity of catalog.entities) {
    check(catalog.categories.some(item => item.id === entity.categoryId), `entity category ${entity.id}`);
    check(entity.order >= 0 && entity.scenarioIds.length > 0, `entity configuration ${entity.id}`);
    reference(entity.title); reference(entity.description); unique(entity.scenarioIds);
    check(entity.scenarioIds.every(value => catalog.scenarios.some(item => item.id === value && item.entityId === entity.id)), `entity scenarios ${entity.id}`);
  }
  const conditionValue = (question: Models['CatalogQuestion'], value: string | number | boolean): boolean => {
    switch (question.kind) {
      case 'text': return typeof value === 'string' && value.trim().length > 0;
      case 'boolean': return typeof value === 'boolean';
      case 'integer': return Number.isSafeInteger(value) && typeof value === 'number' && value > 0;
      case 'choice': return typeof value === 'string' && !!question.choices?.some(item => item.id === value);
      default: return false;
    }
  };
  for (const scenario of catalog.scenarios) {
    const entity = catalog.entities.find(item => item.id === scenario.entityId && item.scenarioIds.includes(scenario.id));
    check(entity && id(scenario.action) && id(scenario.form.id), `scenario owner ${scenario.id}`); reference(scenario.title);
    const form = scenario.form;
    unique([...form.questions, ...form.photos, ...form.tables, ...form.routes, ...form.stops].map(item => item.id));
    const conditions = (values: readonly Models['CatalogCondition'][] = [], known: readonly Models['CatalogQuestion'][] = form.questions) => {
      for (const value of values) { const question = known.find(item => item.id === value.questionId); check(question && conditionValue(question, value.equals), `condition ${value.questionId}`); }
    };
    const questions = (values: readonly Models['CatalogQuestion'][]) => {
      unique(values.map(item => item.id));
      values.forEach((question, index) => {
        reference(question.textId); conditions(question.when, values.slice(0, index));
        if (question.kind === 'choice') { check(question.choices?.length, `choices ${question.id}`); unique(question.choices!.map(item => item.id)); question.choices!.forEach(item => reference(item.textId)); }
      });
    };
    questions(form.questions);
    for (const photo of form.photos) { reference(photo.textId); conditions(photo.when); check(photo.formats.length > 0 && photo.formats.every(format => /^image\/[a-z0-9.+-]+$/.test(format)), `photo formats ${photo.id}`); }
    for (const table of form.tables) { reference(table.textId); check(table.columns.length > 0, `table columns ${table.id}`); questions(table.columns); }
    const active = entity!.enabled && catalog.categories.some(item => item.id === entity!.categoryId && item.enabled);
    for (const route of form.routes) {
      conditions(route.when);
      const category = catalog.categories.find(item => item.id === route.target.categoryId);
      const owner = catalog.entities.find(item => item.id === route.target.entityId && item.categoryId === category?.id);
      check(category && owner && catalog.scenarios.some(item => item.id === route.target.scenarioId && item.entityId === owner.id && owner.scenarioIds.includes(item.id)) && (!active || category.enabled && owner.enabled), `Invalid route reference: ${route.id}`);
    }
    for (const stop of form.stops) { conditions(stop.when); reference(stop.textId); }
    check(form.linkedCategories.every(value => catalog.categories.some(item => item.id === value && (!active || item.enabled))), `linked category ${scenario.id}`);
  }
  for (const block of catalog.blocks) { check(block.roles.length > 0 && new Set(block.roles).size === block.roles.length, `block roles ${block.id}`); reference(block.textId); }
  for (const binding of catalog.bindings) {
    const block = catalog.blocks.find(item => item.id === binding.blockId);
    check(block?.enabled && block.revision === binding.blockRevision && block.roles.includes(binding.role), `binding block ${binding.id}`);
    check(binding.order >= 0, `binding order ${binding.id}`);
    const entity = catalog.entities.find(item => item.id === binding.entityId);
    if (binding.categoryId) check(catalog.categories.some(item => item.id === binding.categoryId), `binding category ${binding.id}`);
    if (binding.entityId) check(entity && (!binding.categoryId || entity.categoryId === binding.categoryId), `binding entity ${binding.id}`);
    if (binding.scenarioId) check(catalog.scenarios.some(item => item.id === binding.scenarioId && (!entity || item.entityId === entity.id) && (!binding.categoryId || catalog.entities.some(owner => owner.id === item.entityId && owner.categoryId === binding.categoryId))), `binding scenario ${binding.id}`);
  }
}

// One display projection; the caller owns the published/draft text policy.
export function catalogDisplayProjection(catalog: CatalogRevision, readText: (id: string, locale: Language) => string, restricted = false): CatalogProjection {
  validateCatalogStructure(catalog);
  const categories = catalog.categories.filter(item => item.enabled).sort((a, b) => a.order - b.order);
  const entities = catalog.entities.filter(item => item.enabled && categories.some(category => category.id === item.categoryId)).sort((a, b) => a.order - b.order);
  const scenarios = entities.flatMap(entity => entity.scenarioIds.map(id => {
    const scenario = catalog.scenarios.find(item => item.id === id && item.entityId === entity.id);
    if (!scenario) throw new Error(`Invalid scenario reference: ${id}`);
    const activeQuestion = (question: Models['CatalogQuestion']): Models['CatalogQuestion'] => {
      if (question.kind === 'choice') return question;
      const { choices: _ignored, ...active } = question;
      return active;
    };
    return { ...scenario, form: { ...scenario.form,
      questions: scenario.form.questions.map(activeQuestion),
      tables: scenario.form.tables.map(table => ({ ...table, columns: table.columns.map(activeQuestion) })),
    } };
  }));
  const available = catalog.blocks.filter(block => block.enabled && (restricted || block.roles.includes('client') && block.roles.includes('master')));
  const bindings = catalog.bindings.filter(binding => available.some(block => block.id === binding.blockId) &&
    (!binding.categoryId || categories.some(category => category.id === binding.categoryId)) &&
    (!binding.entityId || entities.some(entity => entity.id === binding.entityId)) &&
    (!binding.scenarioId || scenarios.some(scenario => scenario.id === binding.scenarioId))).sort((a, b) => a.order - b.order);
  const blocks = available.filter(block => bindings.some(binding => binding.blockId === block.id));
  const references = new Set<string>();
  for (const item of [...categories, ...entities]) { references.add(item.title); references.add(item.description); }
  for (const scenario of scenarios) {
    references.add(scenario.title);
    for (const question of [...scenario.form.questions, ...scenario.form.tables.flatMap(table => table.columns)]) {
      references.add(question.textId); question.choices?.forEach(choice => references.add(choice.textId));
    }
    for (const item of [...scenario.form.photos, ...scenario.form.tables, ...scenario.form.stops]) references.add(item.textId);
    for (const route of scenario.form.routes) if (!scenarios.some(target => target.id === route.target.scenarioId && target.entityId === route.target.entityId && entities.some(entity => entity.id === target.entityId && entity.categoryId === route.target.categoryId))) throw new Error(`Invalid route reference: ${route.id}`);
    if (scenario.form.linkedCategories.some(id => !categories.some(category => category.id === id))) throw new Error(`Invalid linked category: ${scenario.id}`);
  }
  blocks.forEach(block => references.add(block.textId));
  const projection = { key: `${catalog.id}:${catalog.version}`, id: catalog.id, version: catalog.version, sequence: catalog.sequence,
    categories, entities, scenarios, blocks, bindings, texts: [...references].map(id => ({ id, editions: { th: readText(id, 'th'), ru: readText(id, 'ru'), en: readText(id, 'en') } })) };
  if (!isModel(projection, 'CatalogProjection')) throw new Error('Invalid display projection');
  return JSON.parse(JSON.stringify(projection)) as CatalogProjection;
}

export function draftDisplayProjection(catalog: CatalogRevision): CatalogProjection {
  if (!isModel(catalog, 'CatalogRevision')) throw new Error('Invalid draft structure');
  for (const item of catalog.texts) for (const locale of languages) {
    if (!item.editions[locale]?.text.trim()) throw new Error(`Missing translation: ${item.id} / ${locale}`);
  }
  return catalogDisplayProjection(catalog, (id, locale) => {
    const value = catalog.texts.find(item => item.id === id)?.editions[locale]?.text;
    if (!value?.trim()) throw new Error(`Missing translation: ${id} / ${locale}`);
    return value;
  }, true);
}
export function isModel<N extends keyof Models>(value:unknown,name:N):value is Models[N] {
  const fields=modelFields[name];
  if (!fields||!isWireJson(value)||!isRecord(value)||!Object.keys(value).every(key=>Object.hasOwn(fields,key))||
    !Object.entries(fields).every(([key,kind])=>kind.startsWith('optional:')&&!Object.hasOwn(value,key)||Object.hasOwn(value,key)&&matches(value[key],kind))) return false;
  if (name === 'GeoPoint') return Math.abs(value.latitude as number) <= 90 && Math.abs(value.longitude as number) <= 180;
  if (name === 'CatalogTable') return (value.minimumRows as number) >= 0 && (value.initialRows as number) >= (value.minimumRows as number) &&
    (value.fixedRows === undefined || value.fixedRows === value.initialRows);
  if (name === 'CatalogPhoto') return (value.minimum as number) >= 0 && (value.maximum === undefined || (value.maximum as number) >= (value.minimum as number));
  if (name === 'CatalogProjection' || name === 'CatalogRevision') return (value.version as number) > 0 && (value.sequence as number) > 0;
  if (name === 'CatalogText') return (value.revision as number) > 0 && (value.meaning as number) > 0;
  if (name === 'CatalogEdition' || name === 'CatalogBlock') return (value.revision as number) > 0;
  if (name === 'CatalogCategory' || name === 'CatalogEntity' || name === 'CatalogBinding') return (value.order as number) >= 0;
  return true;
}
export { notificationPriority, notificationSignal } from './notification-priority.js';
