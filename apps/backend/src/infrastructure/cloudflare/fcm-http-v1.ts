import { notificationPriority, uiText } from '@helpy/contracts';
import type { NotificationPayload, PushOutcome } from '../../application/ports.js';

type AccessToken = () => Promise<string>;
const oauth = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/firebase.messaging';
const encode = (s: string) => new TextEncoder().encode(s);
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const json = (value: unknown) => base64url(encode(JSON.stringify(value)));

function googleToken(email: string, key: string, transport: typeof fetch): AccessToken {
  let credential: Promise<CryptoKey> | undefined;
  let cached: { token: string; expiry: number } | undefined;
  let pending: Promise<string> | undefined;
  return async () => {
    if (cached && cached.expiry > Date.now()) return cached.token;
    if (pending) return pending;
    pending = (async () => {
      const bytes = Uint8Array.from(atob(key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '')), c => c.charCodeAt(0));
      credential ??= crypto.subtle.importKey('pkcs8', bytes, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
      const iat = Math.floor(Date.now() / 1000);
      const assertion = `${json({ alg: 'RS256', typ: 'JWT' })}.${json({ iss: email, scope, aud: oauth, iat, exp: iat + 3600 })}`;
      const proof = base64url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await credential, encode(assertion))));
      const response = await transport(oauth, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${assertion}.${proof}` }) });
      if (!response.ok) throw new Error('FCM authorization unavailable');
      const value = await response.json() as { access_token?: unknown; token_type?: unknown; expires_in?: unknown };
      if (value.token_type !== 'Bearer' || typeof value.access_token !== 'string' || !/^[A-Za-z0-9._~+\/-]+=*$/.test(value.access_token) ||
          typeof value.expires_in !== 'number' || !Number.isSafeInteger(value.expires_in) || value.expires_in < 1 || value.expires_in > 3600) {
        throw new Error('Invalid FCM authorization result');
      }
      cached = { token: value.access_token, expiry: Date.now() + Math.max(0, value.expires_in - 60) * 1000 };
      return cached.token;
    })();
    try { return await pending; } finally { pending = undefined; }
  };
}

export class FcmHttpV1 {
  private constructor(readonly projectId: string, readonly environment: 'localTest' | 'production',
    private readonly transport: typeof fetch, private readonly credential: AccessToken) {}

  static production(config: {projectId?: string | undefined;serviceAccount?: string | undefined;privateKey?: string | undefined}, transport: typeof fetch) {
    const { projectId, serviceAccount, privateKey } = config;
    if (!projectId || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId) || !serviceAccount ||
        !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(serviceAccount) ||
        !privateKey || privateKey.length > 8192 || !/^-----BEGIN PRIVATE KEY-----\s+[A-Za-z0-9+/=\s]+-----END PRIVATE KEY-----\s*$/.test(privateKey)) return null;
    return new FcmHttpV1(projectId, 'production', transport, googleToken(serviceAccount, privateKey, transport));
  }

  static localTest(transport: typeof fetch) {
    return new FcmHttpV1('helpy-local-test', 'localTest', transport, async () => 'helpy-local-test');
  }

  async ready(): Promise<boolean> {
    try { await this.credential(); return true; } catch { return false; }
  }

  async send(payload: Readonly<NotificationPayload>, target: () => Promise<{token:string;bindingId:string;locale:string;soundRequested:boolean} | null>): Promise<PushOutcome> {
    let access: string;
    try { access = await this.credential(); } catch { return 'retryable'; } // No send request was issued.
    // Keep only an event reference; the client must resolve it with live access.
    const resource=payload.resource;
    let device: Awaited<ReturnType<typeof target>>;
    try { device = await target(); } catch { return 'skipped'; }
    if (!device) return 'skipped';
    const locale = device.locale === 'th' || device.locale === 'ru' ? device.locale : 'en';
    const title = uiText(locale, payload.type === 'chat_message' || payload.type === 'inbox_message' ? 'pushNewMessage' : 'pushSystemNotification');
    const priority = device.soundRequested ? notificationPriority[payload.type] : 'silent';
    const data = { eventId: payload.id, title, priority, bindingId:device.bindingId,
      ...(payload.type==='chat_message'&&(resource?.kind==='chat'||resource?.kind==='support')?{chatId:resource.id}:{}) };
    try {
      const response = await this.transport(`https://fcm.googleapis.com/v1/projects/${this.projectId}/messages:send`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message: { token:device.token, data, android: { priority: priority === 'silent' ? 'NORMAL' : 'HIGH', ttl: '3600s' } } }),
      });
      if (response.status === 200) {
        const body = await response.json() as { name?: unknown };
        return typeof body.name === 'string' && body.name.startsWith(`projects/${this.projectId}/messages/`) &&
          body.name.length > `projects/${this.projectId}/messages/`.length ? 'accepted' : 'unknown';
      }
      if (response.status >= 500) return 'unknown';
      const body = await response.json() as { error?: { code?: unknown; status?: unknown; details?: { '@type'?: string; errorCode?: string }[] } };
      if (body.error?.code !== response.status) return 'unknown';
      const fcm = Array.isArray(body.error.details) ? body.error.details.find(x => x?.['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError') : undefined;
      if (response.status === 404 && fcm?.errorCode === 'UNREGISTERED') return 'invalid';
      if (response.status === 429 && body.error.status === 'RESOURCE_EXHAUSTED') {
        const delay=response.headers.get('retry-after');
        return delay&&/^\d{1,3}$/.test(delay)&&Number(delay)<=120?'retryable':'failed';
      }
      return [400, 401, 403, 404].includes(response.status) ? 'failed' : 'unknown';
    } catch { return 'unknown'; }
  }
}
