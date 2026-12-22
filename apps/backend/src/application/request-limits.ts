export type RequestCategory = 'account_access' | 'message' | 'offer' | 'payment' | 'translation' | 'geocoding';
export interface RequestLease { readonly category: RequestCategory; readonly identity: string; readonly id: string }
export type RequestPermit = { readonly ok: true; readonly lease: RequestLease } | { readonly ok: false; readonly reason: 'limited' | 'unavailable' };
export interface RequestLimitsPort {
  acquire(category: RequestCategory, identity: string, operationId?: string): Promise<RequestPermit>;
  /** Recoverable durable implementations fence the admitted action until it exits. */
  run?<T>(lease:RequestLease,action:()=>Promise<T>):Promise<T>;
  release(lease: RequestLease): Promise<void>;
  /** Only a currently authorized matching business receipt may reconcile a lost release. */
  reconcile(category: RequestCategory, identity: string, operationId: string): Promise<void>;
}

export function checkedRequestPermit(input: unknown, category: RequestCategory, identity: string): RequestPermit {
  const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) && Reflect.ownKeys(value).every(key => typeof key === 'string') &&
    Object.values(Object.getOwnPropertyDescriptors(value)).every(property => !property.get && !property.set);
  const unavailable: RequestPermit = { ok: false, reason: 'unavailable' };
  if (!object(input) || Object.keys(input).length !== 2 || typeof input.ok !== 'boolean') return unavailable;
  if (!input.ok) return input.reason === 'limited' || input.reason === 'unavailable' ? { ok: false, reason: input.reason } : unavailable;
  const lease = input.lease;
  if (!object(lease) || Object.keys(lease).length !== 3 || lease.category !== category || lease.identity !== identity || typeof lease.id !== 'string' || !lease.id.trim()) return unavailable;
  return { ok: true, lease: { category, identity, id: lease.id } };
}
