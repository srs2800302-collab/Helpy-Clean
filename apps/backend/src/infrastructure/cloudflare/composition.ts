import { DomainCore } from '../../application/domain-core.js';
import type { CorePorts } from '../../application/domain-core.js';
import { PhotoApplicationService } from '../../application/photo-service.js';
import type { HttpApplication } from '../../transport/http-handler.js';
import { failure } from '../../domain/core.js';
import { D1AtomicRepository } from '../d1/d1-atomic-repository.js';
import type { Database } from '../d1/d1-atomic-repository.js';
import { D1PhotoMetadataStore } from '../d1/d1-photo-metadata-store.js';
import { R2PhotoStore, photoMetadataLookup } from '../media/r2-photo-store.js';
import type { Bucket } from '../media/r2-photo-store.js';
import { CloudflareImageProcessor } from '../media/cloudflare-image-processor.js';
import type { Images } from '../media/cloudflare-image-processor.js';
import { LocalTextSafety } from '../text-safety/local-text-safety.js';
import { TyphoonTranslation } from '../translation/typhoon-translation.js';
import { WorkerClock } from '../clock/worker-clock.js';
import { createAccountAccess } from './account-access.js';
import { D1RequestLimits } from '../d1/d1-request-limits.js';
import type { RequestRules } from '../d1/d1-request-limits.js';
import { D1GeocodingCache } from '../d1/d1-geocoding-cache.js';
import { NominatimGeocoding } from '../geocoding/nominatim-geocoding.js';
import { mapConfiguration } from '../geocoding/map-configuration.js';
import { composeBackground } from './background-composition.js';
import { translationWork } from '../translation/translation-work.js';
import { R2CommunicationArchive } from '../media/r2-communication-archive.js';
import { Diagnostics } from '../../application/diagnostics.js';
import { D1Diagnostics } from '../d1/d1-diagnostics.js';
import { diagnosticPorts } from '../diagnostic-ports.js';
import { diagnosticContext } from '../diagnostic-context.js';
import {D1RecipientLocales} from '../d1/d1-recipient-locales.js';
import {FcmHttpV1} from './fcm-http-v1.js';
import {D1PushBindings} from '../d1/d1-push-bindings.js';
import {pushIdentity} from '../push-identity.js';
import {repaymentFormats} from '../payment-formats.js';
import {pushChannel} from '../../application/ports.js';
import type {AuthenticationPort,NotificationPort} from '../../application/ports.js';
import {success} from '../../domain/core.js';
export interface Bindings {DB:Database;PHOTO_BUCKET:Bucket;IMAGES:Images;TYPHOON_API_KEY:string;TYPHOON_BASE_URL:string;TYPHOON_MODEL:string;COMMUNICATION_ARCHIVE_KEY?:string;FINANCIAL_EXECUTION_KEY?:string;RATE_LIMITS_JSON?:string;GEOCODER_ENDPOINT?:string;GEOCODER_CACHE_TTL_MS?:string;MAP_TILE_URL?:string;MAP_ATTRIBUTION?:string;MAP_ATTRIBUTION_URL?:string;MAP_INITIAL_LATITUDE?:string;MAP_INITIAL_LONGITUDE?:string;MAP_INITIAL_ZOOM?:string;BACKGROUND_MAX_TASKS?:string;FCM_PROJECT_ID?:string;FCM_SERVICE_ACCOUNT?:string;FCM_PRIVATE_KEY?:string;FCM_BINDING_KEY?:string;FCM_NOT_BEFORE?:string}
export function compose(env:Bindings,authority?:AuthenticationPort):HttpApplication {
  const identify=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');
  const diagnostics=new Diagnostics(new D1Diagnostics(env.DB),()=>Date.now(),()=>crypto.randomUUID().replaceAll('-',''),identify,16,diagnosticContext());
  const repository=new D1AtomicRepository(env.DB,32,diagnostics),metadata=new D1PhotoMetadataStore(repository),objects=new R2PhotoStore(env.PHOTO_BUCKET),recipientLocales=new D1RecipientLocales(env.DB);
  // Future provider authority is deliberately unavailable, never inferred from request data.
  const auth:AuthenticationPort=authority??{async authenticate(){return failure('Unauthorized');},async verifyClaim(){return failure('ContactUnverified');}};
  const ports:CorePorts=diagnosticPorts({repository,clock:new WorkerClock(),photos:photoMetadataLookup(metadata,objects),textSafety:new LocalTextSafety(),
    translation:new TyphoonTranslation(env.TYPHOON_API_KEY,fetch,15000,env.TYPHOON_BASE_URL,env.TYPHOON_MODEL),
    translationWork:translationWork(JSON.stringify(['typhoon',env.TYPHOON_BASE_URL,env.TYPHOON_MODEL,'r94-numeric-v1'])),
    communicationArchive:new R2CommunicationArchive(env.PHOTO_BUCKET,env.COMMUNICATION_ARCHIVE_KEY),
    recipientLocales,auth,repaymentFormats,
    payments:{async incomingRoute(){return failure('RouteUnavailable');},async verifyOutcome(){return failure('ProviderConflict');},
      async payoutDestination(){return failure('DestinationUnverified');},async settlementDestination(){return failure('DestinationUnverified');}},
    notifications:productionNotifications(env,auth),
    directory:{async admins(){throw new Error('Authorization directory unavailable');}},supportAttachments:{photosAllowed(){return false;}},
    legalRetention:{validate(){return failure('RetentionBlocked');},restrictions(){return failure('RetentionBlocked');}}},diagnostics);
  const digest=async(bytes:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))),b=>b.toString(16).padStart(2,'0')).join('');
  let rules:RequestRules|null=null;try {if(env.RATE_LIMITS_JSON)rules=JSON.parse(env.RATE_LIMITS_JSON) as RequestRules;}catch { /* Missing or invalid trusted configuration fails closed at use. */ }
  const geocoding=env.GEOCODER_ENDPOINT&&env.GEOCODER_CACHE_TTL_MS?new NominatimGeocoding(env.GEOCODER_ENDPOINT,
    new D1RequestLimits(env.DB,{geocoding:{requests:1,windowMs:1000,concurrent:1,minSpacingMs:1000}}),new D1GeocodingCache(env.DB),Number(env.GEOCODER_CACHE_TTL_MS)):undefined;
    return {core:new DomainCore(ports),ports,diagnostics,recipientLocales,background:composeBackground(ports,env.DB,Number(env.BACKGROUND_MAX_TASKS),env.FINANCIAL_EXECUTION_KEY,{metadata,objects},recipientLocales),mapConfiguration:mapConfiguration(env),requestLimits:new D1RequestLimits(env.DB,rules),...(geocoding?{geocoding:{reverse:(point,locale)=>diagnostics.result('geocoding','reverse',()=>geocoding.reverseWithNearbyStreet(point,locale)),search:(text,locale)=>diagnostics.result('geocoding','reverse',()=>geocoding.searchWithNearbyStreet(text,locale))}}:{}),accountAccess:createAccountAccess(ports),photos:new PhotoApplicationService(repository,ports.auth,metadata,objects,new CloudflareImageProcessor(env.IMAGES),digest,ports.clock,ports.supportAttachments,diagnostics)};
}

function productionNotifications(env:Bindings,auth:AuthenticationPort):NotificationPort {
  const unavailable:NotificationPort={supportedChannels:[],async deliver(){return failure('RouteUnavailable');}};
  const provider=FcmHttpV1.production({projectId:env.FCM_PROJECT_ID,serviceAccount:env.FCM_SERVICE_ACCOUNT,privateKey:env.FCM_PRIVATE_KEY},fetch);
  const notBefore=Number(env.FCM_NOT_BEFORE);
  if(!provider||!env.FCM_BINDING_KEY||!/^[a-fA-F0-9]{64}$/.test(env.FCM_BINDING_KEY)||!Number.isSafeInteger(notBefore)||notBefore<1)return unavailable;
  const providerId=`fcm:production:${provider.projectId}:${notBefore}`;
  return {...unavailable,supportedChannels:[pushChannel],push:{auth,identity:pushIdentity,provider:{providerId,notBefore,ready:()=>provider.ready(),send:(payload,target)=>provider.send(payload,target)},bindings:new D1PushBindings(env.DB,providerId,env.FCM_BINDING_KEY)},
    async capability(channel){return channel===pushChannel&&await provider.ready() ? success({providerId,channel,kind:'push',available:true,authenticatedOutcomes:true,idempotentDelivery:false,reconciliation:false,safeRetry:false,maxAttempts:1,retrySeconds:0}) : failure('RouteUnavailable');}};
}
