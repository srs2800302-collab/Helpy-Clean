import catalog from '../lib/src/catalog.json' with { type: 'json' };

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
export type UiKey = 'catalogTitle' | 'jobsTitle' | 'customer' | 'professional' | 'refresh' | 'noConfiguration' | 'noJobs' |
  'loadFailed' | 'retry' | 'loading' | 'signIn' | 'registrationRequired' | 'sessionToken' | 'connect' | 'disconnect' |
  'accessDenied' | 'draft' | 'published' | 'createDraft' | 'saveDraft' | 'approveText' | 'approveSet' | 'publish' |
  'confirmApproval' | 'conflict' | 'saved' | 'version' | 'text' | 'structure' | 'preview' | 'orderForm' | 'submitOrder' |
  'respond' | 'information' | 'price' | 'address' | 'cancel' | 'selectService' | 'invalidInput' | 'translationDraft' |
  'translate' | 'candidate' | 'original' | 'sourceLanguage' | 'targetLanguage' | 'reloadServer' | 'requiredField' |
  'width' | 'height' | 'depth' | 'minimumRows' | 'fixedRows' | 'addRow' | 'removeRow' | 'linkedServices' |
  'createOrder' | 'myOrders' | 'back' | 'categories' | 'services' | 'scenarios' | 'forms' | 'content' | 'unsaved' | 'closePreview' | 'previewFailed' | 'previewDraftIncomplete' | 'enabled' | 'order' | 'add' | 'remove' | 'questions' | 'photos' | 'tables' | 'conditions' | 'routes' | 'rules' | 'approved' | 'notApproved' | 'sequence' |
  'minimum' | 'maximum' | 'options' | 'formats' | 'initialRows' | 'fieldType' | 'boolean' | 'integer' | 'meaning' |
  'settings' | 'openJobs' | 'workRules' | 'generalRules' | 'serviceInformation' | 'postOrder' | 'noOptions' | 'morePhotos' | 'untitled' | 'name' | 'itemDescription' | 'generalRule' | 'finishDraft' | 'useSelectedText' | 'linkedItemsFirst' | 'architectureActionFirst' | 'architectureTerminal' | 'architectureEquipment' | 'architectureRepeatable' | 'architectureStructured' | 'architectureEquipmentList' | 'yes' | 'no' | 'unrestricted' | 'search' | 'requiredPhotos' | 'removeRoleRules' | 'size' | 'showToken' | 'hideToken' | 'confirmDiscard' | 'confirmReload' | 'confirmSignOut' | 'confirmPublish' | 'applyTranslation' | 'confirmReplaceTranslation' | 'draftSaved' | 'translationApproved' | 'catalogueTextsApproved' | 'cataloguePublished';
export function uiText(language: Language, key: UiKey): string { return catalog.ui[language][key]; }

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
  publish_policy:{policy:'object'},threshold:{masterId:'string',amount:'money?'},save_catalog:{draft:'object',expectedSequence:'number?'},
  approve_text:{key:'string',textId:'string',locale:'string',sequence:'number',revision:'number'},approve_content_set:{key:'string',sequence:'number',revisions:'array',confirmed:'boolean'},
  publish_catalog:{key:'string',sequence:'number'},translation_correction:{oldCatalogKey:'string',newCatalogKey:'string',textId:'string',sameMeaningConfirmed:'boolean'},
  profile:{displayName:'string',photoId:'string?',specialization:'object'},activate:{role:'string'},switch_role:{role:'string'},locale:{locale:'string'},bind_contact:{proof:'string'},
  new_job:{id:'string',draft:'object'},edit_draft:{jobId:'string',draft:'object'},publish_job:{jobId:'string'},link_jobs:{jobId:'string',linkedJobId:'string'},
  initial_offer:{jobId:'string',id:'string',chatId:'string'},message:{chatId:'string',id:'string',original:'string',photoIds:'array',sender:'string'},
  revise_price:{jobId:'string',masterId:'string',amount:'money',reason:'string',confirmed:'boolean'},approve_price:{jobId:'string',masterId:'string',approved:'boolean',confirmed:'boolean'},
  final_application:{jobId:'string',masterId:'string',confirmed:'boolean',amount:'money',recipientId:'string'},select_master:{jobId:'string',masterId:'string',confirmed:'boolean',amount:'money'},
  terminate_negotiation:{jobId:'string',masterId:'string',confirmed:'boolean',reason:'string'},publication_deadline:{jobId:'string',cycleIndex:'number'},cash:{jobId:'string'},
  initiate_payment:{jobId:'string',id:'string',route:'string'},payment_outcome:{jobId:'string',proof:'string'},reservation_deadline:{jobId:'string'},decline_reservation:{jobId:'string',confirmed:'boolean'},
  accept_work:{jobId:'string',accepted:'boolean',explanation:'string'},submit_result:{jobId:'string',explanation:'string',photoIds:'array'},complete:{jobId:'string'},
  cancel:{jobId:'string',id:'string',reason:'string',explanation:'string',evidence:'array',confirmed:'boolean',classification:'string',remainingWork:'string'},
  cancellation_response:{jobId:'string',workStopped:'boolean',financialConsent:'boolean',explanation:'string',remainingWork:'optional:string',evidence:'optional:array'},
  open_resolution:{jobId:'string',id:'string',evidence:'array'},decide_resolution:{caseId:'string',decision:'object'},inspect_resolution:{caseId:'string'},reminders:{jobId:'string'},
  start_payout:{jobId:'string',attemptId:'string'},payout_outcome:{jobId:'string',proof:'string'},start_settlement:{obligationId:'string',attemptId:'string'},settlement_outcome:{obligationId:'string',proof:'string'},
  request_repayment:{id:'string',amount:'money',confirmed:'boolean'},agree_repayment:{requestId:'string',amount:'money',method:'string',agreementId:'string'},
  receive_repayment:{requestId:'string',masterId:'string',amount:'money',receiptId:'string',agreementId:'string',actuallyReceived:'boolean',evidence:'string'},
  close_repayment:{requestId:'string',reason:'string'},support:{id:'string',userId:'string',userRole:'string',basis:'string',basisId:'string'},close_support:{chatId:'string'},
  review:{jobId:'string',id:'string',stars:'number',marks:'array',comment:'string'},hide_review:{reviewId:'string',reason:'string'},hide_history:{jobId:'string'},
  preferences:{preference:'object'},inbox:{id:'string',recipientId:'string',original:'string'},feedback:{id:'string',original:'string'},evaluate_retention:{factId:'string'},
} as const;
export const queryFields = {
  public_catalog:{},public_jobs:{},admin_catalog:{},
  feed:{},job:{jobId:'string'},payment:{jobId:'string'},debt:{masterId:'string'},cash_availability:{masterId:'string'},
  information:{catalogKey:'string',targets:'array',locale:'string',jobId:'optional:string'},published_text:{catalogKey:'string',textId:'string',locale:'string',corrected:'optional:boolean',jobId:'optional:string'},
  chat_history:{chatId:'string'},history:{},reputation:{masterId:'string'},contacts:{userId:'string'},role_counts:{},repayment:{requestId:'string'},payout:{jobId:'string'},inbox:{},
} as const;
type Field<T> = T extends 'money'?Decimal:T extends 'money?'?Decimal|null:T extends 'string'?string:T extends 'string?'?string|null:
  T extends 'number'?number:T extends 'number?'?number|null:T extends 'boolean'?boolean:T extends 'array'?readonly Json[]:T extends 'object'?{readonly [key:string]:Json}:
  T extends `optional:${infer S}`?Field<S>|undefined:never;
type Variant<T> = {[K in keyof T]:{readonly type:K}&{readonly [P in keyof T[K] as T[K][P] extends `optional:${string}`?never:P]:Field<T[K][P]>}&
  {readonly [P in keyof T[K] as T[K][P] extends `optional:${string}`?P:never]?:Field<T[K][P]>}}[keyof T];
export type ApiCommand = Variant<typeof commandFields>;
export type ApiQuery = Variant<typeof queryFields>;
export interface CommandEnvelope {readonly operationId:string;readonly command:ApiCommand}
export interface QueryEnvelope {readonly query:ApiQuery}
export interface CommandView {readonly kind:string;readonly id:string|null}
export const methodRoutes = {login:'/api/v1/account/access',recover:'/api/v1/account/access',translateMessage:'/api/v1/translations/message',
  draftTranslation:'/api/v1/translations/draft',dispatchNotification:'/api/v1/notifications/dispatch'} as const;
export const apiFailureCodes = ['Unauthorized','NotFound','Conflict','InvalidConfiguration','InvalidIdentity','IdentityOccupied','ContactUnverified','ClaimConsumed',
  'RoleInactive','ProfileIncomplete','InvalidLocale','TranslationUnavailable','ApprovalRequired','StaleRevision','InvalidReference','InactiveEntity','InvalidScope','RequiredAnswer','RequiredPhoto','InvalidPhoto','RouteRequired','StopCondition',
  'PublishedSnapshotImmutable','PublicationExpired','SpecializationMismatch','ChatClosed','ConfirmationRequired','DiscussionRequired','PriceAlreadyRevised','FinalApplicationRequired','ReservationExpired','CashUnavailable','PaymentOutcomeUnknown','ProviderConflict',
  'InvalidMoney','InvalidRate','FixedRecoveryRate','DestinationUnverified','RouteUnavailable','InvalidRepayment','ReceiptUnconfirmed','DebtChanged','InvalidTransition','ResolutionRequired','EvidenceRequired','FundsMismatch','RetentionBlocked','SelfOrderForbidden','TextRejected','TextSafetyUnavailable',
  'RepositoryUnavailable','RepositoryOutcomeUnknown','BadRequest','UnsupportedMediaType','InfrastructureUnavailable'] as const;
export type ApiErrorCode = typeof apiFailureCodes[number];
export type ApiResult<T=Json> = {readonly ok:true;readonly value:T}|{readonly ok:false;readonly error:{readonly code:ApiErrorCode}};
export interface AccountAccessEnvelope {readonly method:'login'|'recover';readonly proof:string;readonly operationId:string}
export interface MessageTranslationEnvelope {readonly messageId:string;readonly target:string}
export interface DraftTranslationEnvelope {readonly original:string;readonly source:string;readonly target:string}
export interface NotificationDispatchEnvelope {readonly eventId:string;readonly recipientId:string;readonly channel:string;readonly operationId:string}
export const publicJobFields={id:'string',state:'string',items:'array',cep:'money',fap:'money?',publicAddress:'string',address:'string?',chatId:'string?',completedAt:'number?',acceptedAt:'number?'} as const;
export const publicMessageFields={id:'string',chatId:'string',authorId:'string',sender:'string',original:'string',originalLanguage:'string?',photoIds:'array',at:'number'} as const;
export const queryViewFields={feed:{jobs:'array'},job:{job:'object'},payment:{view:'object'},debt:{view:'object'},cash_availability:{mode:'string'},
  public_catalog:{catalog:'@CatalogProjection?'},public_jobs:{jobs:'list:@JobCard'},admin_catalog:{current:'@CatalogRevision?',drafts:'list:@CatalogRevision'},
  information:{blocks:'array'},published_text:{text:'string'},chat_history:{messages:'array'},history:{jobs:'array'},reputation:{summary:'object'},
  contacts:{contacts:'object'},role_counts:{clientProfiles:'number',masterProfiles:'number'},repayment:{request:'object'},
  payout:{amount:'money',settled:'boolean',state:'string',providerStatus:'string?',operationId:'string?',deadline:'number?',reason:'string?',failureReason:'string?'},inbox:{messages:'array'}} as const;
export const methodEnvelopeFields={AccountAccessEnvelope:{method:'string',proof:'string',operationId:'string'},MessageTranslationEnvelope:{messageId:'string',target:'string'},
  DraftTranslationEnvelope:{original:'string',source:'string',target:'string'},NotificationDispatchEnvelope:{eventId:'string',recipientId:'string',channel:'string',operationId:'string'}} as const;
export interface PublicJobView {
 readonly id:string;readonly state:'draft'|'published'|'reserved'|'assigned'|'working'|'client_accepted'|'completed'|'expired'|'cancelled';
 readonly items:readonly Json[];readonly cep:Decimal;readonly fap:Decimal|null;readonly publicAddress:string;readonly address:string|null;readonly chatId:string|null;
 readonly completedAt:number|null;readonly acceptedAt:number|null;
}
export interface PublicMessage {readonly id:string;readonly chatId:string;readonly authorId:string;readonly sender:'user'|'helpy';readonly original:string;readonly originalLanguage:string|null;readonly photoIds:readonly string[];readonly at:number}
export type ApiQueryValue =
 | {readonly type:'public_catalog';readonly catalog:CatalogProjection|null}
 | {readonly type:'public_jobs';readonly jobs:readonly JobCard[]}
 | {readonly type:'admin_catalog';readonly current:CatalogRevision|null;readonly drafts:readonly CatalogRevision[]}
 | {readonly type:'feed';readonly jobs:readonly {readonly id:string;readonly publishedAt:number;readonly cep:Decimal;readonly publicAddress:string;readonly items:readonly Json[]}[]}
 | {readonly type:'job';readonly job:PublicJobView}
 | {readonly type:'payment';readonly view:Readonly<Record<string,Json>>}
 | {readonly type:'debt';readonly view:{readonly outstandingDebt:Decimal;readonly effectiveMasterDebtThreshold:Decimal;readonly cashAvailable:boolean;readonly mode:'cash_and_noncash'|'noncash_only';readonly currency:'THB'}}
 | {readonly type:'cash_availability';readonly mode:'cash_and_noncash'|'noncash_only'}
 | {readonly type:'information';readonly blocks:readonly {readonly id:string;readonly revision:number;readonly text:string}[]}
 | {readonly type:'published_text';readonly text:string}
 | {readonly type:'chat_history';readonly messages:readonly PublicMessage[]}
 | {readonly type:'history';readonly jobs:readonly PublicJobView[]}
 | {readonly type:'reputation';readonly summary:{readonly workQuality:number|null;readonly reliability:number|null;readonly reviewsCount:number;readonly experience:number;readonly reviews:readonly Json[]}}
 | {readonly type:'contacts';readonly contacts:Readonly<Record<string,string|null>>}
 | {readonly type:'role_counts';readonly clientProfiles:number;readonly masterProfiles:number}
 | {readonly type:'repayment';readonly request:Readonly<Record<string,Json>>}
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
export const isApiCommand=(value:unknown):value is ApiCommand=>variant(value,commandFields)&&
  (!isRecord(value)||value.type!=='save_catalog'||isModel(value.draft,'CatalogRevision'));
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
  JobCard:{id:'string',publishedAt:'number',catalogKey:'string',cep:'money',publicAddress:'string',services:'list:@JobService'},
} as const;
type ModelField<T> = T extends `optional:${infer S}` ? ModelField<S>|undefined :
  T extends `${infer S}?` ? ModelField<S>|null : T extends `list:${infer S}` ? readonly ModelField<S>[] :
  T extends `map:${infer S}` ? Readonly<Record<string,ModelField<S>>> :
  T extends `@${infer N extends keyof typeof modelFields}` ? Models[N] : T extends `enum:${string}` ? string :
  T extends 'scalar' ? string|number|boolean : Field<T>;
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
  if (name === 'CatalogTable') return (value.minimumRows as number) >= 0 && (value.initialRows as number) >= (value.minimumRows as number) &&
    (value.fixedRows === undefined || value.fixedRows === value.initialRows);
  if (name === 'CatalogPhoto') return (value.minimum as number) >= 0 && (value.maximum === undefined || (value.maximum as number) >= (value.minimum as number));
  if (name === 'CatalogProjection' || name === 'CatalogRevision') return (value.version as number) > 0 && (value.sequence as number) > 0;
  if (name === 'CatalogText') return (value.revision as number) > 0 && (value.meaning as number) > 0;
  if (name === 'CatalogEdition' || name === 'CatalogBlock') return (value.revision as number) > 0;
  if (name === 'CatalogCategory' || name === 'CatalogEntity' || name === 'CatalogBinding') return (value.order as number) >= 0;
  return true;
}
