import {assertRequestActive} from '../request-execution-context.js';
import type { GeocodingCachePort, GeocodingResult, ReverseGeocodingPort,SearchGeocodingResult,SearchInputMatch } from '../../application/geocoding.js';
import type { RequestLimitsPort } from '../../application/request-limits.js';
import { checkedRequestPermit } from '../../application/request-limits.js';
import type { GeoPoint } from '../../domain/marketplace.js';
import { publicBuilding, safePublicAddress } from '../../domain/marketplace.js';
import { success } from '../../domain/core.js';

const unavailable = (): Extract<GeocodingResult,{ok:false}> => ({ ok: false, error: { code: 'InfrastructureUnavailable', detail: 'InfrastructureUnavailable' } });

function originalComponent(raw: unknown): string {
  if (typeof raw !== 'string' || /[\r\n]/.test(raw)) return '';
  const value = raw.trim();
  return /\b[2-9CFGHJMPQRVWX0]{2,8}\+[2-9CFGHJMPQRVWX]{2,}\b|[+-]?\d{1,3}\.\d+\s*[, ]\s*[+-]?\d{1,3}\.\d+/i.test(value) ? '' : value;
}

function addressComponent(raw: unknown): string {
  return originalComponent(raw).normalize('NFKC').replace(/\s+/g, ' ')
    .replace(/\bThap(?:p?hraya|\s*Praya|\s*Phraya)\b/gi,'Thap Phraya')
    .replace(/\b(?:Phra\s*Tamnak|Pratamnak|Pratumnak)\b/gi,'Pratumnak')
    .replace(/\bChonburi\b/gi,'Chon Buri').replace(/\bJomtien\b/gi,'Jomtien').replace(/\bPattaya\b/gi,'Pattaya');
}

const accommodation = new Set(['hotel', 'guest_house', 'hostel', 'motel', 'apartment', 'resort', 'chalet']);
const buildingTypes = new Set(['building', 'house', 'apartments', 'condominium', 'residential', 'commercial', 'retail', 'office', 'detached', 'terrace']);
type AddressLanguage = 'en' | 'th';
function localized(value: string, language: AddressLanguage): boolean {
  const letters = value.match(/\p{L}/gu) ?? [];
  const script = language === 'th' ? /\p{Script=Thai}/u : /\p{Script=Latin}/u;
  return letters.length > 0 && letters.every(letter => script.test(letter));
}

function normalizeAddress(value: Record<string, unknown>, address: Record<string, unknown>, language: AddressLanguage, streetOnly: boolean) {
  const component = (keys: readonly string[]) => {
    for (const key of keys) {
      const base = addressComponent(address[key]);
      const tagged = addressComponent(address[`${key}:${language}`]);
      if (!base && !tagged) continue;
      const name = [tagged, base].find(part => localized(part, language));
      if (!name) throw new Error('Address language unavailable');
      return name;
    }
    return '';
  };
  const parts = [component(['road', 'pedestrian', 'living_street', 'path', 'residential']),
    component(['city', 'town', 'municipality', 'village']), component(['state', 'province'])];
  if (!parts[0]) throw new Error('Street unavailable');
  const postcode = addressComponent(address.postcode);
  if (!streetOnly && /^\d{4,10}(?:-\d{3,4})?$/.test(postcode)) parts.push(postcode);
  const publicAddress = parts.filter((part, index) => part && parts.findIndex(other => other.toLowerCase() === part.toLowerCase()) === index).join(', ');
  const category = value.category ?? value.class, type = String(value.type ?? ''), addressType = String(value.addresstype ?? '');
  if (category === 'highway') {
    if (!safePublicAddress(publicAddress)) throw new Error('Geocoding response invalid');
    return {publicAddress, building: undefined};
  }
  const mall = category === 'shop' && type === 'mall';
  const lodging = category === 'tourism' && accommodation.has(type);
  const feature = mall || lodging || category === 'building' || buildingTypes.has(addressType);
  const names = value.namedetails && typeof value.namedetails === 'object' ? value.namedetails as Record<string, unknown> : {};
  const addressName = originalComponent(address[mall ? 'shop' : lodging ? 'tourism' : addressType]);
  // The unqualified OSM name is authoritative; tagged translations are not.
  // A nameless feature may still have an explicit containing building or number.
  const named = (feature ? originalComponent(names.name) ||
    (!Object.keys(names).some(key => key.startsWith('name:')) && originalComponent(value.name) === addressName ? addressName : '') : '') ||
    (feature && Object.keys(names).some(key => key.startsWith('name:')) ? '' : originalComponent(address.building));
  const house = originalComponent(address.house_number);
  const building = publicBuilding({building: [named, house && !named.toLowerCase().split(/[\s,]+/).includes(house.toLowerCase()) ? house : ''].filter(Boolean).join(' ')});
  if (!safePublicAddress(publicAddress)) throw new Error('Geocoding response invalid');
  return {publicAddress, building};
}

const comparable = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
/** Match the lookup text against the actual selected feature, not its later
 * nearest-street projection. Never use display_name, floor or room as proof. */
function verifiedSearchInput(input: string, value: Record<string,unknown>, address: Record<string,unknown>, publicAddress: string, building?: string): SearchInputMatch|undefined {
  const streets=publicAddress.split(',').map((_part,index,parts)=>parts.slice(0,index+1).join(','));
  const names=new Set<string>();
  if(building) {
    names.add(building);
    const category=value.category??value.class, type=String(value.type??''), addressType=String(value.addresstype??'');
    const feature=category==='building'||category==='shop'&&type==='mall'||category==='tourism'&&accommodation.has(type)||buildingTypes.has(addressType);
    if(feature&&value.namedetails&&typeof value.namedetails==='object'&&!Array.isArray(value.namedetails)) {
      const tagged=value.namedetails as Record<string,unknown>;
      const primary=originalComponent(tagged.name);
      // Alias belongs to the same authoritative original name, not a neighbouring POI.
      if(primary&&(building===primary||building.startsWith(primary+' '))) {
        const number=originalComponent(address.house_number);
        for(const name of [primary,originalComponent(tagged['name:en']),originalComponent(tagged['name:th'])]) {
          if(name&&publicBuilding({building:name})===name) {
            names.add(name);
            if(number)names.add(name+' '+number);
          }
        }
      }
    }
  }
  const wanted=comparable(input);
  if(streets.some(street=>[...names].some(name=>comparable(street+', '+name)===wanted)))return 'street_and_building';
  if([...names].some(name=>comparable(name)===wanted))return 'building';
  if(streets.some(street=>comparable(street)===wanted))return 'street';
  return undefined;
}

export class NominatimGeocoding implements ReverseGeocodingPort {
  constructor(private readonly endpoint: string, private readonly limits: RequestLimitsPort, private readonly cache: GeocodingCachePort,
    private readonly cacheTtlMs: number, private readonly transport: typeof fetch = fetch, private readonly timeoutMs = 15000,
    private readonly now: () => number = () => Date.now()) {}
  async reverse(input:GeoPoint,locale:string):Promise<GeocodingResult>{const result=await this.lookup(input,locale);return result.ok?success({publicAddress:result.value.publicAddress,...(result.value.building?{building:result.value.building}:{})}):result;}
  async search(input:string,locale:string):Promise<SearchGeocodingResult>{const result=await this.lookup(input,locale);return result.ok?'point'in result.value?success(result.value):unavailable():result;}
  // Separate street lookup from the building address; neither lookup can move
  // the point returned by the original search.
  async searchWithNearbyStreet(input: string, locale: string): Promise<SearchGeocodingResult> {
    const raw = await this.lookup(input, locale);
    if (!raw.ok) return raw;
    if (!('point' in raw.value)) return unavailable();
    const found = raw.value;
    if (!found.building) return success(found);
    const street = await this.lookup(found.point, locale, true, this.waitForProvider);
    if (!street.ok) return street;
    return success({...found, publicAddress: street.value.publicAddress});
  }
  async reverseWithNearbyStreet(point: GeoPoint, locale: string): Promise<GeocodingResult> {
    // Keep the original point result for optional building metadata only.
    // Both address routes derive street text from the same street-level lookup.
    const street = await this.lookup(point, locale, true);
    if (!street.ok) return street;
    const detail = await this.lookup(point, locale, false, this.waitForProvider);
    return success({publicAddress: street.value.publicAddress,
      ...(detail.ok && detail.value.building ? {building: detail.value.building} : {})});
  }
  private readonly waitForProvider = () => new Promise<void>(resolve => setTimeout(resolve, 1000));
  private async lookup(input: GeoPoint|string, locale: string, streetOnly = false, waitBeforeProvider?: () => Promise<void>): Promise<GeocodingResult|SearchGeocodingResult> {
    const point = typeof input==='string'?null:{ latitude: input.latitude, longitude: input.longitude };
    let endpoint: URL;
    try {
      endpoint = new URL(this.endpoint);
      if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
        (point?(!Number.isFinite(point.latitude) || Math.abs(point.latitude) > 90 || !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180):typeof input!=='string'||!input.trim()||input.length>160||/[\r\n]/.test(input)) ||
        !/^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(locale) || !Number.isSafeInteger(this.cacheTtlMs) || this.cacheTtlMs <= 0 || !Number.isSafeInteger(this.now()) || this.now() < 0 ||
        !Number.isSafeInteger(this.now() + this.cacheTtlMs) || !Number.isSafeInteger(this.timeoutMs) || this.timeoutMs <= 0) return unavailable();
    } catch { return unavailable(); }
    const language=locale==='th'?'th':'en';
    const key = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(point?[streetOnly?'address-street-v1':'address-v5',this.endpoint, point.latitude, point.longitude, language]:['address-v6',this.endpoint,'search',String(input).trim(),language])))), byte => byte.toString(16).padStart(2, '0')).join('');
    try { const cached = await this.cache.read(key, this.now()); if (cached !== null) {
      if (typeof cached !== 'string' || !cached.trim() || cached.length > 4096) return unavailable();
      const value=JSON.parse(cached);if(!value||Object.keys(value).some(key=>!['version','publicAddress','building','point','verifiedInput'].includes(key))||value.version!==2||(value.verifiedInput!==undefined&&(point||typeof value.verifiedInput!=='string'||!['street','building','street_and_building'].includes(value.verifiedInput)))||typeof value.publicAddress!=='string'||!value.publicAddress.trim()||value.publicAddress.length>240||/[\r\n]/.test(value.publicAddress)||value.building!==undefined&&(typeof value.building!=='string'||!value.building.trim()||value.building.length>240||/[\r\n]/.test(value.building)))return unavailable();
      if(!point&&(!Number.isFinite(value.point?.latitude)||Math.abs(value.point.latitude)>90||!Number.isFinite(value.point.longitude)||Math.abs(value.point.longitude)>180))return unavailable();
      return success({publicAddress:value.publicAddress,...(value.building?{building:value.building}:{}),...(!point?{point:{latitude:value.point.latitude,longitude:value.point.longitude},...(value.verifiedInput!==undefined?{verifiedInput:value.verifiedInput}:{})}:{})});
    } } catch { return unavailable(); }
    if (waitBeforeProvider) {
      try { await waitBeforeProvider(); await assertRequestActive(); } catch { return unavailable(); }
    }
    let permit;
    const identity = `geocoding-provider:${endpoint.origin}`;
    try {
      const acquire = async () => checkedRequestPermit(await this.limits.acquire('geocoding', identity), 'geocoding', identity);
      permit = await acquire();
      // A locale switch can arrive just after the previous street request.
      // Retry once through the same provider admission, never bypass it.
      if (!permit.ok && permit.reason === 'limited' && streetOnly && !waitBeforeProvider) {
        await this.waitForProvider();
        await assertRequestActive();
        permit = await acquire();
      }
    } catch { return unavailable(); }
    if (!permit.ok) return { ok: false, error: { code: permit.reason === 'limited' ? 'RateLimited' : 'InfrastructureUnavailable', detail: permit.reason === 'limited' ? 'RateLimited' : 'InfrastructureUnavailable' } };
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    const perform=async():Promise<GeocodingResult|SearchGeocodingResult>=>{
      const result = await Promise.race([
        new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('Geocoding timeout')); }, this.timeoutMs); }),
        (async () => {
           endpoint.searchParams.set('format', 'jsonv2'); endpoint.searchParams.set('addressdetails', '1'); endpoint.searchParams.set('namedetails', '1');
           if(point){endpoint.searchParams.set('lat', String(point.latitude)); endpoint.searchParams.set('lon', String(point.longitude));
              if (streetOnly) { endpoint.searchParams.set('zoom', '17'); endpoint.searchParams.set('layer', 'address'); }}
            else{endpoint.pathname=endpoint.pathname.replace(/\/reverse\/?$/,'/search');endpoint.searchParams.set('q',String(input).trim());endpoint.searchParams.set('limit','2');}
            endpoint.searchParams.set('accept-language', language);
          await assertRequestActive();
          if(controller.signal.aborted)throw new Error('Geocoding timeout');
          const response = await this.transport(endpoint, { headers: { 'user-agent': 'HELPY-Clean/0.1', accept: 'application/json' }, redirect: 'error', signal: controller.signal });
          if (controller.signal.aborted || response.status !== 200 || response.redirected || !response.body || Number(response.headers.get('content-length') ?? 0) > 65536) throw new Error('Geocoding unavailable');
          const reader = response.body.getReader(), chunks: Uint8Array[] = []; let length = 0;
          const abort = () => { void reader.cancel().catch(() => {}); }; controller.signal.addEventListener('abort', abort, { once: true });
          try { for (;;) { const chunk = await reader.read(); if (chunk.done) break; if (chunk.value.byteLength > 65536 - length) { abort(); throw new Error('Geocoding response limit'); } chunks.push(chunk.value); length += chunk.value.byteLength; } }
          finally { controller.signal.removeEventListener('abort', abort); reader.releaseLock(); }
          if (controller.signal.aborted) throw new Error('Geocoding unavailable');
          const bytes = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
           const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
           const parse = (raw: unknown) => {
             if (!raw || typeof raw !== 'object' || !('address' in raw) || !raw.address || typeof raw.address !== 'object' || Array.isArray(raw.address)) throw new Error('Geocoding response invalid');
             const value = raw as Record<string, unknown>;
             const {publicAddress, building} = normalizeAddress(value, raw.address as Record<string, unknown>, language, streetOnly);
             const coordinate = (raw: unknown) => typeof raw === 'number' || typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
             const location = point ? null : {latitude:coordinate(value.lat),longitude:coordinate(value.lon)};
             if (location && (!Number.isFinite(location.latitude) || Math.abs(location.latitude)>90 || !Number.isFinite(location.longitude) || Math.abs(location.longitude)>180)) throw new Error('Geocoding response invalid');
             const verifiedInput=location?verifiedSearchInput(String(input),value,raw.address as Record<string,unknown>,publicAddress,building):undefined;
             return {publicAddress, ...(building ? {building} : {}), ...(location ? {point:location,...(verifiedInput?{verifiedInput}:{})} : {})};
           };
           if (point) return JSON.stringify({version:2,...parse(parsed)});
           if (!Array.isArray(parsed) || !parsed.length || parsed.length > 2) throw new Error('Place unavailable');
           const candidates = parsed.map(parse);
           const query = comparable(String(input));
           const exact = candidates.filter((candidate, index) =>
             ('verifiedInput' in candidate && candidate.verifiedInput!==undefined) || [candidate.publicAddress, candidate.building, parsed[index].display_name].some(value => typeof value === 'string' && comparable(value) === query));
           const selected = candidates.length === 1 ? candidates[0] : exact.length === 1 ? exact[0] : undefined;
           if (!selected) throw new Error('Place ambiguous');
           return JSON.stringify({version:2,...selected});
        })(),
      ]);
      await assertRequestActive();
      await this.cache.store(key, result, this.now() + this.cacheTtlMs);
       const value=JSON.parse(result);return success({publicAddress:value.publicAddress,...(value.building?{building:value.building}:{}),...(!point?{point:value.point,...(value.verifiedInput!==undefined?{verifiedInput:value.verifiedInput}:{})}:{})});
    };
    try{return await (this.limits.run?this.limits.run(permit.lease,perform):perform());}
    catch { return unavailable(); }
    finally { if (timer !== undefined) clearTimeout(timer); controller.abort(); try { await this.limits.release(permit.lease); } catch { /* An uncertain claim stays fail-closed. */ } }
  }
}
