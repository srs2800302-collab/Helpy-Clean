import type { FailureCode, Result } from '../domain/core.js';
import { failure, failureCodes } from '../domain/core.js';
import type { GeoPoint } from '../domain/marketplace.js';
import { publicBuilding, safePublicAddress } from '../domain/marketplace.js';

export type GeocodingResult = Result<{ readonly publicAddress: string;readonly building?:string }> | { readonly ok: false; readonly error: { readonly code: 'RateLimited' | 'InfrastructureUnavailable'; readonly detail: string } };
export type SearchInputMatch = 'street'|'building'|'street_and_building';
export type SearchGeocodingResult = Result<{readonly point:GeoPoint;readonly publicAddress:string;readonly building?:string;readonly verifiedInput?:SearchInputMatch}>|Extract<GeocodingResult,{ok:false}>;
export interface ReverseGeocodingPort { reverse(point: GeoPoint, locale: string): Promise<GeocodingResult>;search?(text:string,locale:string):Promise<SearchGeocodingResult> }
export interface GeocodingCachePort {
  read(key: string, now: number): Promise<string | null>;
  store(key: string, publicAddress: string, expiresAt: number): Promise<void>;
}
export interface MapConfiguration {
  readonly urlTemplate: string; readonly attribution: string; readonly attributionUrl: string;
  readonly userAgent: string; readonly initialCenter: GeoPoint; readonly initialZoom: number;
}

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).every(key => typeof key === 'string') &&
    Object.values(Object.getOwnPropertyDescriptors(value)).every(property => !property.get && !property.set);
const unavailable: Extract<GeocodingResult,{ok:false}> = { ok: false, error: { code: 'InfrastructureUnavailable', detail: 'InfrastructureUnavailable' } };
export function checkedGeocodingResult(input: unknown): GeocodingResult {
  if (!object(input) || Object.keys(input).length !== 2 || typeof input.ok !== 'boolean') return unavailable;
  if (input.ok) {
    if (!object(input.value) || Object.keys(input.value).some(key=>!['publicAddress','building'].includes(key)) || typeof input.value.publicAddress !== 'string' || !input.value.publicAddress.trim() ||
      !safePublicAddress(input.value.publicAddress)||input.value.building!==undefined&&(typeof input.value.building!=='string'||!input.value.building.trim()||input.value.building.length>240||/[\r\n]/.test(input.value.building))) return unavailable;
    const building = typeof input.value.building === 'string' ? publicBuilding({building:input.value.building}) : undefined;
    return { ok: true, value: { publicAddress: input.value.publicAddress,...(building!==undefined?{building}:{}) } };
  }
  if (!object(input.error) || Object.keys(input.error).length !== 2 || typeof input.error.detail !== 'string' ||
    typeof input.error.code !== 'string' || ![...failureCodes, 'RateLimited', 'InfrastructureUnavailable'].includes(input.error.code)) return unavailable;
  const code = input.error.code;
  if (code === 'RateLimited' || code === 'InfrastructureUnavailable') return { ok: false, error: { code, detail: code } };
  return failure(code as FailureCode);
}

/** Validate the complete replacement-port result, before selecting any fields. */
export function checkedSearchGeocodingResult(input: unknown): SearchGeocodingResult {
  if (!object(input) || Object.keys(input).length !== 2 || typeof input.ok !== 'boolean') return unavailable;
  if (!input.ok) {
    const checked = checkedGeocodingResult(input);
    return checked.ok ? unavailable : checked;
  }
  const value = input.value;
  if (!object(value) || Object.keys(value).some(key => !['point','publicAddress','building','verifiedInput'].includes(key)) ||
      !object(value.point) || Object.keys(value.point).length !== 2 ||
      typeof value.point.latitude !== 'number' || !Number.isFinite(value.point.latitude) || Math.abs(value.point.latitude)>90 ||
      typeof value.point.longitude !== 'number' || !Number.isFinite(value.point.longitude) || Math.abs(value.point.longitude)>180 ||
      (Object.hasOwn(value,'verifiedInput') && (typeof value.verifiedInput!=='string'||!['street','building','street_and_building'].includes(value.verifiedInput)))) return unavailable;
  const address=checkedGeocodingResult({ok:true,value:{publicAddress:value.publicAddress,...(value.building!==undefined?{building:value.building}:{})}});
  if(!address.ok)return address;
  if((value.verifiedInput==='building'||value.verifiedInput==='street_and_building')&&!address.value.building)return unavailable;
  return {ok:true,value:{point:{latitude:value.point.latitude,longitude:value.point.longitude},...address.value,
    ...(typeof value.verifiedInput==='string'?{verifiedInput:value.verifiedInput as SearchInputMatch}:{})}};
}
