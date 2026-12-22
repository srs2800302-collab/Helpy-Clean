import { apiFailureCodes, decodeCommandMoney, encodeWire, exactFields, isApiCommand, isApiQuery, isRecord,isModel } from '@helpy/contracts';
import type { ApiErrorCode, HealthResponse, Json } from '@helpy/contracts';
import type { DomainCore, CorePorts, Command } from '../application/domain-core.js';
import type { Query } from '../application/queries.js';
import { query } from '../application/queries.js';
import type { PhotoApplicationService } from '../application/photo-service.js';
import type { PhotoReference } from '../application/photo-ports.js';
import type { AdministrativeSettingsAccessPort } from '../application/administrative-access.js';
import type { RequestCategory, RequestLimitsPort } from '../application/request-limits.js';
import { checkedRequestPermit } from '../application/request-limits.js';
import * as Validate from '../application/validation.js';
import type { MapConfiguration, ReverseGeocodingPort } from '../application/geocoding.js';
import type { BackgroundRunner } from '../application/background-runner.js';
import type { Diagnostics,DiagnosticTrace } from '../application/diagnostics.js';
import type {RecipientLocalePort} from '../application/ports.js';
import {registerPush} from '../application/device-push.js';

/** Runtime adapter: keep the authenticated g2 cursor wire signature unchanged. */
async function addressedCursorSigner(session:string):(Promise<(value:string)=>Promise<string>>){
  const encoder=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',encoder.encode(session),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return async value=>Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,encoder.encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');
}

export interface HttpRequest {readonly method:string;readonly path:string;readonly headers?:Readonly<Record<string,string>>;readonly body?:Uint8Array;readonly bodyTooLarge?:boolean;readonly sourceKey?:string}
export const maxHttpBodyBytes=12582912;
export interface HttpResponse {readonly status:number;readonly body:HealthResponse|Json|Uint8Array;readonly headers?:Readonly<Record<string,string>>}
export interface HttpApplication {
  readonly core:DomainCore;readonly ports:CorePorts;readonly photos:PhotoApplicationService;
  readonly accountAccess:(proof:string,operationId:string,recovery:boolean)=>ReturnType<DomainCore['authenticate']>;
  readonly administrativeAccess?:AdministrativeSettingsAccessPort;
  readonly requestLimits?:RequestLimitsPort;
  readonly geocoding?:ReverseGeocodingPort;
  readonly mapConfiguration?:MapConfiguration|null;
  readonly background?:BackgroundRunner;
  readonly diagnostics?:Diagnostics;
  readonly recipientLocales?:RecipientLocalePort;
}
const routes:Record<string,string>={'/health':'GET','/api/v1/account/access':'POST','/api/v1/commands':'POST','/api/v1/queries':'POST',
   '/api/v1/translations/message':'POST','/api/v1/translations/support-request':'POST','/api/v1/translations/draft':'POST','/api/v1/notifications/dispatch':'POST','/api/v1/notifications/device':'POST','/api/v1/admin/access':'POST'};
function status(code:ApiErrorCode):number {
  if(code==='BadRequest')return 400;if(code==='Unauthorized')return 401;if(code==='Forbidden')return 403;if(code==='NotFound')return 404;
  if(['Conflict','IdentityOccupied','ClaimConsumed','StaleRevision','TranslationPending'].includes(code))return 409;
  if(code==='UnsupportedMediaType')return 415;
  if(code==='RateLimited')return 429;
  if(['RepositoryUnavailable','RepositoryOutcomeUnknown','InfrastructureUnavailable'].includes(code))return 503;
  return 422;
}
const error=(code:ApiErrorCode,override?:number):HttpResponse=>{
  if(!(apiFailureCodes as readonly unknown[]).includes(code))return {status:500,body:{ok:false,error:{code:'InfrastructureUnavailable'}}};
  return {status:override??status(code),body:{ok:false,error:{code}}};
};
function result(value:{ok:true;value:unknown}|{ok:false;error:{code:ApiErrorCode}}):HttpResponse {
  return value.ok?{status:200,body:{ok:true,value:encodeWire(value.value)}}:error(value.error.code);
}
// Keep the accepted pure F1 health entry point synchronous; all application I/O is awaited.
export function handleHttp(request:HttpRequest&{readonly path:'/health'}):HttpResponse;
export function handleHttp(request:HttpRequest):HttpResponse|Promise<HttpResponse>;
export function handleHttp(request:HttpRequest,app:HttpApplication|undefined):Promise<HttpResponse>;
export function handleHttp(request:HttpRequest,app?:HttpApplication):HttpResponse|Promise<HttpResponse> {
  const asynchronous=arguments.length>1;
  const operation=request.path==='/api/v1/commands'?'command':request.path==='/api/v1/account/access'?'access':request.path.startsWith('/api/v1/photos/')?request.method==='GET'?'read':'write':'query';
  const trace=app?.diagnostics?.start('http',operation,request.headers?.['x-helpy-diagnostic-id']);
  const complete=(response:HttpResponse):HttpResponse=>{
    const body=response.body,code=isRecord(body)&&body.ok===false&&isRecord(body.error)&&typeof body.error.code==='string'?body.error.code:null;
    trace?.finish(response.status<400?'ok':response.status===401||response.status===403?'denied':response.status===409?'conflict':response.status>=500?'unavailable':'failed',code);
    return trace?.id?{...response,headers:{...response.headers,'x-helpy-diagnostic-id':trace.id}}:response;
  };
  const immediate=(response:HttpResponse)=>asynchronous?Promise.resolve(complete(response)):complete(response);
  if(request.bodyTooLarge||request.body&&request.body.byteLength>maxHttpBodyBytes)return immediate(error('BadRequest'));
  const photo=/^\/api\/v1\/photos\/([^/]+)$/.exec(request.path),method=photo?'PUT, GET':routes[request.path];
  if(!method)return immediate(error('NotFound'));
  if(!method.split(', ').includes(request.method))return immediate({...error('BadRequest',405),headers:{allow:method}});
  if(request.path==='/health')return immediate({status:200,body:{status:'ok',contractVersion:1}});
  type Authentication=Awaited<ReturnType<CorePorts['auth']['authenticate']>>;
  let localeIdentity:Authentication|null=null;
  const execute=()=>executeHttp(request,app,photo?.[1],trace,localeIdentity);
  const withLocale=async()=>{
    const locale=request.headers?.['x-helpy-interface-locale'],session=/^Bearer ([^\s]+)$/i.exec(request.headers?.authorization??'')?.[1];
    // Authenticate only when the request actually carries a locale; the
    // identity is reused by the first query authentication below.
    localeIdentity=app?.recipientLocales&&session&&locale&&['th','ru','en'].includes(locale)
      ?await Validate.callPort(()=>app.ports.auth.authenticate(session),Validate.principal,'RepositoryUnavailable'):null;
    if(app?.recipientLocales&&localeIdentity?.ok){
       const source=request.headers?.['x-helpy-interface-source'],revision=Number(request.headers?.['x-helpy-interface-revision']);
       const selection=source&&/^[A-Za-z0-9_-]{16,64}$/.test(source)&&Number.isSafeInteger(revision)&&revision>=1?{source,revision}:undefined;
       if((source!==undefined||request.headers?.['x-helpy-interface-revision']!==undefined)&&!selection)return error('BadRequest');
       const explicit=request.headers?.['x-helpy-locale-sync']==='true';if(explicit&&!selection)return error('BadRequest');
       try{
         const saved=await app.recipientLocales.remember(localeIdentity.value,locale!,explicit?selection:undefined);
        if(!saved.ok&&request.headers?.['x-helpy-locale-sync']==='true')return error(saved.error.code);
      }catch{if(request.headers?.['x-helpy-locale-sync']==='true')return error('RepositoryUnavailable');}
    }
    const invalidSession = async(code:ApiErrorCode):Promise<HttpResponse> => {
      const response=error(code);
      if(code!=='Unauthorized'||!app?.ports.auth.revokedJournal||!session)return response;
      const retired=await app.ports.auth.revokedJournal(session);
      if(!retired.ok)return error(retired.error.code);
      if(retired.value===null)return response;
      const {userId,accessGeneration}=retired.value;
      if(typeof userId!=='string'||!userId.trim()||userId.length>256||typeof accessGeneration!=='string'||!accessGeneration.trim()||accessGeneration.length>256)return error('InfrastructureUnavailable');
      return {...response,headers:{'cache-control':'private, no-store','x-helpy-revoked-journal':encodeURIComponent(JSON.stringify([userId,accessGeneration]))}};
    };
    const response=await execute();
    const body=response.body;
    if(app&&session&&isRecord(body)&&body.ok===false&&isRecord(body.error)&&body.error.code==='Unauthorized'){
      const identity=localeIdentity??await Validate.callPort(()=>app.ports.auth.authenticate(session),Validate.principal,'RepositoryUnavailable');
      if(!identity.ok)return invalidSession(identity.error.code);
      // Domain denials also describe ownership/permission failures. Only a
      // confirmed invalid session may invalidate the clients' global identity.
      const current=await Validate.callPort(()=>app.ports.auth.authenticate(session),Validate.principal,'RepositoryUnavailable');
      if(!current.ok)return invalidSession(current.error.code);
      if(current.value.userId===identity.value.userId&&current.value.role===identity.value.role)return error('Forbidden');
    }
    return response;
  };
  return (app?.diagnostics?app.diagnostics.within(trace,withLocale):withLocale()).catch(cause=>{
    if(isRecord(cause)&&['RepositoryUnavailable','RepositoryOutcomeUnknown','InfrastructureUnavailable'].includes(String(cause.code)))return error(cause.code as ApiErrorCode);
    return error('InfrastructureUnavailable',500);
  }).then(complete);
}
async function executeHttp(request:HttpRequest,app:HttpApplication|undefined,photoSegment?:string,trace?:DiagnosticTrace,localeIdentity:Awaited<ReturnType<CorePorts['auth']['authenticate']>>|null=null):Promise<HttpResponse> {
  const headers=request.headers??{};
  const bearer=/^Bearer ([^\s]+)$/i.exec(headers.authorization??'')?.[1];
   if(!['/api/v1/account/access','/api/v1/queries'].includes(request.path)&&!bearer)return error('Unauthorized');
  if(!app)return error('InfrastructureUnavailable');
  if(photoSegment!==undefined) {
    let id:string;try{id=decodeURIComponent(photoSegment);}catch{return error('BadRequest');}
    if(!id.trim())return error('BadRequest');
    if(request.method==='GET') {
      const read=await app.photos.read(bearer!,id);return read.ok?{status:200,body:read.value.bytes,headers:{'content-type':read.value.photo.format,'cache-control':'private, no-store'}}:error(read.error.code);
    }
    const mime=headers['content-type']??'';if(!['image/jpeg','image/png','image/webp'].includes(mime))return error('UnsupportedMediaType');
    const kind=headers['x-business-ref-kind'],ref=headers['x-business-ref-id'],operation=headers['idempotency-key'];
    if(!['profile','job','chat','support_draft'].includes(kind??'')||!ref||!operation||!request.body)return error('BadRequest');
    trace?.link('operation',operation);return result(await app.photos.store(bearer!,operation,id,{kind:kind as PhotoReference['kind'],id:ref},mime,request.body));
  }
  if((headers['content-type']??'').split(';')[0]?.trim()!=='application/json')return error('UnsupportedMediaType');
  let body:unknown;try{body=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:false}).decode(request.body));}catch{return error('BadRequest');}
  const strings=(b:Record<string,unknown>,keys:readonly string[])=>keys.every(k=>typeof b[k]==='string'&&(b[k] as string).trim());
  const limited = async (category: RequestCategory, operationId: string | undefined, action: () => Promise<HttpResponse>): Promise<HttpResponse> => {
    if (!app.requestLimits) return action();
    let identity: string;
    if (category === 'account_access' && !bearer) {
      if (!request.sourceKey) return error('InfrastructureUnavailable');
      identity = request.sourceKey;
    } else {
      const actor = await Validate.callPort(() => app.ports.auth.authenticate(bearer ?? ''), Validate.principal, 'Unauthorized');
      if (!actor.ok) return error(actor.error.code);
      if (!['client','master','admin'].includes(actor.value.role)) return error('Unauthorized');
      identity = JSON.stringify([actor.value.userId, actor.value.role]);
    }
    let permit;
    try { permit = checkedRequestPermit(await app.requestLimits.acquire(category, identity, operationId), category, identity); } catch { return error('InfrastructureUnavailable'); }
    if (!permit.ok) return error(permit.reason === 'limited' ? 'RateLimited' : 'InfrastructureUnavailable');
    try { return await (app.requestLimits.run?app.requestLimits.run(permit.lease,action):action()); }
    finally { try { await app.requestLimits.release(permit.lease); } catch { /* A failed release cannot undo a committed business result. */ } }
  };
  const commandResult = (executed: Awaited<ReturnType<DomainCore['execute']>>): HttpResponse => {
    if (!executed.ok) return error(executed.error.code);
    const outcome = executed.value.outcome; let id: string | null = null;
    // Inspection also contains a cancellation with a different resource ID.
    if (outcome.kind === 'resolution_evidence') id = outcome.resolution.id;
    else for (const [key, value] of Object.entries(outcome)) if (key === 'id' && typeof value === 'string') id = value;
    else if (isRecord(value) && typeof value.id === 'string') id = value.id;
    return result({ ok: true, value: { kind: outcome.kind, id } });
  };
  switch(request.path) {
    case '/api/v1/admin/access': {
      if(!isModel(body,'AdministrativeEnvelope'))return error('BadRequest');
      if(!app.administrativeAccess?.administration)return error('InfrastructureUnavailable');
      return limited('account_access',body.operationId,async()=>result(await app.administrativeAccess!.administration!(bearer!,body.operationId,body.action)));
    }
    case '/api/v1/commands': {
      if(!exactFields(body,['operationId','command'])||typeof body.operationId!=='string'||!body.operationId.trim()||!isApiCommand(body.command))return error('BadRequest');
      trace?.link('operation',body.operationId);
      let command:Command;try{command=decodeCommandMoney(body.command) as Command;}catch{return error('BadRequest');}
        const category: RequestCategory | null = command.type === 'message' ? 'message' :command.type==='request_support'?'translation':
         ['initial_offer','revise_price','approve_price','final_application','select_master'].includes(command.type) ? 'offer' :
           ['initiate_payment','start_payout','start_settlement'].includes(command.type) ? 'payment' : null;
       if (category && app.requestLimits) {
         const replay = await app.core.replayCommand(bearer!, body.operationId, command);
         if (replay !== null) {
           if (replay.ok) {
             const actor = await Validate.callPort(() => app.ports.auth.authenticate(bearer!), Validate.principal, 'Unauthorized');
             if (!actor.ok) return error(actor.error.code);
             if (!replay.value.events.some(record => record.operationId === body.operationId && record.actorId === actor.value.userId && record.actorRole === actor.value.role)) return error('Unauthorized');
             try { await app.requestLimits.reconcile(category, JSON.stringify([actor.value.userId,actor.value.role]), body.operationId); } catch { /* Receipt replay performs no external effect. */ }
           }
           return commandResult(replay);
         }
       }
       return category ? limited(category, body.operationId, async () => commandResult(await app.core.execute(bearer!, body.operationId as string, command))) : commandResult(await app.core.execute(bearer!, body.operationId, command));
    }
     case '/api/v1/queries': {
       if(!exactFields(body,['query'])||!isApiQuery(body.query))return error('BadRequest');
        if(!['public_catalog','public_jobs','job','configuration'].includes(body.query.type)&&!bearer)return error('Unauthorized');
        // The locale check already authenticated this exact bearer; reuse it
        // for the first query authentication. The query still performs its own
        // fresh final authentication after the repository read.
        let first=true;
        const auth=localeIdentity?.ok?{...app.ports.auth,authenticate:async(token:string)=>{if(first&&token===bearer){first=false;return localeIdentity!;}return app.ports.auth.authenticate(token);}}:app.ports.auth;
        return result(await query(app.ports.repository,auth,app.ports.clock,bearer!,body.query as Query,{...app.ports,addressedCursorSigner,...(app.geocoding?{geocoding:app.geocoding}:{}),...(app.mapConfiguration?{mapConfiguration:app.mapConfiguration}:{})}));
     }
    case '/api/v1/account/access': {
      if(!exactFields(body,['method','proof','operationId'])||!strings(body,['proof','operationId'])||!['login','recover','settings'].includes(String(body.method)))return error('BadRequest');
      trace?.link('operation',body.operationId as string);
      if(body.method==='settings') {
        if(!bearer)return error('Unauthorized');
        if(!app.administrativeAccess)return error('InfrastructureUnavailable');
         return limited('account_access', body.operationId as string, async () => result(await app.administrativeAccess!.stepUp(bearer!,body.proof as string,body.operationId as string)));
      }
       return limited('account_access', body.operationId as string, async () => {
         const account=await app.accountAccess(body.proof as string,body.operationId as string,body.method==='recover');
         return account.ok?result({ok:true,value:{id:account.value.id,displayName:account.value.displayName,photoId:account.value.photoId,locale:account.value.locale}}):error(account.error.code);
       });
    }
     case '/api/v1/translations/message':
       if(!exactFields(body,['messageId','target'])||!strings(body,['messageId','target']))return error('BadRequest');
        return limited('translation', undefined, async () => result(await app.core.translateMessage(bearer!,body.messageId as string,body.target as string)));
     case '/api/v1/translations/support-request':
       if(!exactFields(body,['requestId','target'])||!strings(body,['requestId','target']))return error('BadRequest');
       return limited('translation', undefined, async () => result(await app.core.translateSupportRequest(bearer!,body.requestId as string,body.target as string)));
    case '/api/v1/translations/draft':
      if(!exactFields(body,['original','source','target'])||!strings(body,['original','source','target']))return error('BadRequest');
       return limited('translation', undefined, async () => result(await app.core.draftTranslation(bearer!,body.original as string,body.source as string,body.target as string)));
    case '/api/v1/notifications/dispatch':
      if(!exactFields(body,['eventId','recipientId','channel','operationId'])||!strings(body,['eventId','recipientId','channel','operationId']))return error('BadRequest');
      trace?.link('event',body.eventId as string);trace?.link('operation',body.operationId as string);
      return result(await app.core.dispatchNotification(bearer!,body.eventId as string,body.recipientId as string,body.channel as string,body.operationId as string));
    case '/api/v1/notifications/device':
      if(!exactFields(body,['device','token'])||typeof body.device!=='string'||body.token!==null&&typeof body.token!=='string')return error('BadRequest');
      return limited('account_access',undefined,async()=>result(await registerPush(app.ports,bearer!,body.device as string,body.token as string|null)));
    default:return error('NotFound');
  }
}
