import type { RequestCategory, RequestLease, RequestLimitsPort, RequestPermit } from '../../application/request-limits.js';
import type { Database } from './d1-atomic-repository.js';
import { pack, unpack } from './d1-codec.js';
import {withinRequest} from '../request-execution-context.js';
import { assertD1Row } from './d1-limits.js';

export interface RequestRule { readonly requests: number; readonly windowMs: number; readonly concurrent: number; readonly minSpacingMs?: number }
export type RequestRules = Readonly<Partial<Record<RequestCategory, RequestRule>>>;
interface Counter { configuration: string; windowStart: number; count: number; nextAllowed: number; claims: { id: string; operation: string | null; expiresAt?:number }[] }
// Infrastructure liveness, not a configurable business threshold. External
// adapters must enforce their own shorter transport deadline.
const leaseMs=120000,heartbeatMs=30000;
class RequestLeaseError extends Error {
  readonly code='InfrastructureUnavailable';
  constructor(){super('Request lease unavailable');}
}
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const hash = async (value: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');

/** Shared durable counters use the existing infrastructure_settings CAS boundary. */
export class D1RequestLimits implements RequestLimitsPort {
  constructor(private readonly db: Database, private readonly rules: RequestRules | null, private readonly now: () => number = () => Date.now()) {}
  private rule(category: RequestCategory): RequestRule {
    const rule = this.rules?.[category];
    if (!rule || ![rule.requests, rule.windowMs, rule.concurrent].every(value => integer(value) && value > 0) ||
      rule.minSpacingMs !== undefined && !integer(rule.minSpacingMs)) throw new Error('Request limits unavailable');
    return rule;
  }
  private async load(key: string): Promise<{ revision: number; counter: Counter }> {
    const result = await this.db.batch([this.db.prepare('SELECT value_payload,revision FROM infrastructure_settings WHERE setting_key=?').bind(key)]);
    if (result.length !== 1 || !result[0]!.success || result[0]!.results.length > 1) throw new Error('Request limits unavailable');
    const row = result[0]!.results[0];
    if (!row) return { revision: 0, counter: { configuration: '', windowStart: this.now(), count: 0, nextAllowed: 0, claims: [] } };
    const counter = unpack<Counter>(row.value_payload);
    if (!integer(row.revision) || row.revision < 1 || !counter || typeof counter.configuration !== 'string' || !counter.configuration || !integer(counter.windowStart) || !integer(counter.count) || !integer(counter.nextAllowed) ||
      !Array.isArray(counter.claims) || !counter.claims.every(claim => claim && typeof claim.id === 'string' && (claim.operation === null || typeof claim.operation === 'string')&&(claim.expiresAt===undefined||integer(claim.expiresAt))) ||
      new Set(counter.claims.map(claim => claim.id)).size !== counter.claims.length) throw new Error('Request limits unavailable');
    return { revision: row.revision, counter };
  }
  private async change<T>(key: string, update: (counter: Counter) => { write: boolean; value: T }, confirmed: (counter: Counter) => boolean): Promise<T> {
    for (let attempt = 0; attempt < 32; attempt++) {
      const { revision, counter } = await this.load(key), result = update(counter);
      if (!result.write) return result.value;
      const next = revision + 1, payload = pack(counter);
      assertD1Row({ setting_key: key, value_payload: payload, revision: next });
      try {
        const committed = await this.db.batch([this.db.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,?) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=excluded.revision WHERE infrastructure_settings.revision=? RETURNING revision').bind(key, payload, next, revision)]);
        if (committed.length !== 1 || !committed[0]!.success) throw new Error('Request limits unavailable');
        if (committed[0]!.results.length === 1 && committed[0]!.results[0]!.revision === next) return result.value;
      } catch {
        if (confirmed((await this.load(key)).counter)) return result.value;
        throw new Error('Request limits unavailable');
      }
    }
    throw new Error('Request limits unavailable');
  }
  private async key(category: RequestCategory, identity: string): Promise<string> { return `request-rate:${category}:${await hash(identity)}`; }
  private configuration(rule: RequestRule): string { return pack([rule.requests, rule.windowMs, rule.concurrent, rule.minSpacingMs ?? 0]); }
  async acquire(category: RequestCategory, identity: string, operationId?: string): Promise<RequestPermit> {
    try {
      const rule = this.rule(category), key = await this.key(category, identity), id = crypto.randomUUID();
      const operation = operationId === undefined ? null : await hash(operationId);
      return await this.change(key, counter => {
        const configuration = this.configuration(rule);
        if (counter.configuration && counter.configuration !== configuration) throw new Error('Inconsistent request limit configuration');
        counter.configuration = configuration;
        const now = this.now();
        if (!integer(now) || now < counter.windowStart) throw new Error('Request limits unavailable');
        if (now - counter.windowStart >= rule.windowMs) { counter.windowStart = now; counter.count = 0; }
        // Older claim records cannot establish owner death and remain fail-closed.
        for(const claim of counter.claims)if(claim.expiresAt!==undefined&&claim.expiresAt<=now)
          counter.nextAllowed=Math.max(counter.nextAllowed,claim.expiresAt+(rule.minSpacingMs??0));
        counter.claims=counter.claims.filter(claim=>claim.expiresAt===undefined||claim.expiresAt>now);
        if (!Number.isSafeInteger(now+leaseMs))throw new Error('Request limits unavailable');
        if (counter.count >= rule.requests || counter.claims.length >= rule.concurrent || now < counter.nextAllowed) return { write: false, value: { ok: false, reason: 'limited' } as RequestPermit };
        counter.count++; counter.claims.push({ id, operation,expiresAt:now+leaseMs });
        return { write: true, value: { ok: true, lease: { category, identity, id } } as RequestPermit };
      }, counter => counter.claims.some(claim => claim.id === id));
    } catch { return { ok: false, reason: 'unavailable' }; }
  }
  async run<T>(lease:RequestLease,action:()=>Promise<T>):Promise<T>{
    const key=await this.key(lease.category,lease.identity),rule=this.rule(lease.category);
    let stopped=false,renewing:Promise<void>|null=null;
    const active=(counter:Counter)=>{
      const now=this.now(),claim=counter.claims.find(value=>value.id===lease.id);
      if(counter.configuration!==this.configuration(rule)||!integer(now)||now<counter.windowStart||
        !claim||claim.expiresAt===undefined||claim.expiresAt<=now)throw new RequestLeaseError();
      return claim;
    };
    const check=async()=>{
      if(stopped)throw new RequestLeaseError();
      try{
        const current=await this.load(key);active(current.counter);
        const now=this.now();if(current.counter.claims.find(value=>value.id===lease.id)!.expiresAt!<=now)throw new RequestLeaseError();
        return {key,claimId:lease.id,now};
      }catch{throw new RequestLeaseError();}
    };
    const renew=()=>{
      if(stopped||renewing)return;
      renewing=this.change(key,counter=>{
        const claim=active(counter),expiresAt=this.now()+leaseMs;
        if(!integer(expiresAt))throw new RequestLeaseError();
        claim.expiresAt=Math.max(claim.expiresAt!,expiresAt);
        return {write:true,value:undefined};
      },counter=>{try{return active(counter).expiresAt!>this.now()+heartbeatMs;}catch{return false;}})
        .catch(()=>{stopped=true;}).finally(()=>{renewing=null;});
    };
    await check();
    const interval=setInterval(renew,heartbeatMs);
    try{return await withinRequest({check},action);}
    finally{stopped=true;clearInterval(interval);if(renewing)await renewing;}
  }
  async release(lease: RequestLease): Promise<void> {
    const rule = this.rule(lease.category), key = await this.key(lease.category, lease.identity);
    await this.change(key, counter => {
      if (counter.configuration && counter.configuration !== this.configuration(rule)) throw new Error('Inconsistent request limit configuration');
      if (!counter.claims.some(claim => claim.id === lease.id)) return { write: false, value: undefined };
      counter.claims = counter.claims.filter(claim => claim.id !== lease.id);
      counter.nextAllowed = Math.max(counter.nextAllowed, this.now() + (rule.minSpacingMs ?? 0));
      return { write: true, value: undefined };
    }, counter => !counter.claims.some(claim => claim.id === lease.id));
  }
  async reconcile(category: RequestCategory, identity: string, operationId: string): Promise<void> {
    const key = await this.key(category, identity), operation = await hash(operationId), rule = this.rule(category);
    await this.change(key, counter => {
      const before = counter.claims.length; counter.claims = counter.claims.filter(claim => claim.operation !== operation);
      if (before !== counter.claims.length) counter.nextAllowed = Math.max(counter.nextAllowed, this.now() + (rule.minSpacingMs ?? 0));
      return { write: before !== counter.claims.length, value: undefined };
    }, counter => !counter.claims.some(claim => claim.operation === operation));
  }
}
