import { exactFields, isApiQueryValue, isApiResult } from '@helpy/contracts';
import type { ApiQuery, ApiQueryValue, CommandEnvelope, CommandView } from '@helpy/contracts';
import { ApiClientFailure, type AdminApi } from '../application/catalog-workspace.ts';

export class BrowserApi implements AdminApi {
  private session = '';
  private readonly transport: typeof fetch;
  private readonly timeoutMs: number;
  constructor(transport: typeof fetch = (input, init) => fetch(input, init), timeoutMs = 10000) { this.transport = transport; this.timeoutMs = timeoutMs; }
  open(session: string): void { this.session = session; }
  private async request(path: string, body: object): Promise<unknown> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new ApiClientFailure('timeout')); }, this.timeoutMs); });
    try {
      return await Promise.race([timeout, (async () => {
        const response = await this.transport(path, { method: 'POST', signal: controller.signal, credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': 'application/json', ...(this.session ? { authorization: `Bearer ${this.session}` } : {}) }, body: JSON.stringify(body) });
        let value: unknown;
        try { value = await response.json(); } catch { throw new ApiClientFailure('invalid'); }
        if (!isApiResult(value)) throw new ApiClientFailure('invalid');
        if (!value.ok) throw new ApiClientFailure('api', value.error.code);
        if (response.status !== 200) throw new ApiClientFailure('invalid');
        return value.value;
      })()]);
    } catch (error) { if (error instanceof ApiClientFailure) throw error; throw new ApiClientFailure('network'); }
    finally { clearTimeout(timer); }
  }
  async query(query: ApiQuery): Promise<ApiQueryValue> {
    const value = await this.request('/api/v1/queries', { query });
    if (!isApiQueryValue(value) || value.type !== query.type) throw new ApiClientFailure('invalid');
    return value;
  }
  async command(envelope: CommandEnvelope): Promise<CommandView> {
    const value = await this.request('/api/v1/commands', envelope);
    if (!exactFields(value, ['kind', 'id']) || typeof value.kind !== 'string' || value.id !== null && typeof value.id !== 'string') throw new ApiClientFailure('invalid');
    return { kind: value.kind, id: value.id as string | null };
  }
  async translate(original: string, source: string, target: string): Promise<string> {
    const value = await this.request('/api/v1/translations/draft', { original, source, target });
    if (!exactFields(value, ['candidate', 'approved']) || typeof value.candidate !== 'string' || value.approved !== false) throw new ApiClientFailure('invalid');
    return value.candidate;
  }
}
