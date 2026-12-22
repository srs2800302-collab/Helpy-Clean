import type { CommunicationArchivePort } from '../../application/ports.js';
import { failure, success } from '../../domain/core.js';
import { pack } from '../d1/d1-codec.js';
import type { Bucket } from './r2-photo-store.js';

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const unhex = (text: string) => {
  if (!/^(?:[a-f0-9]{2})+$/.test(text)) throw new Error('Invalid sealed evidence');
  return Uint8Array.from(text.match(/../g)!, pair => Number.parseInt(pair, 16));
};
const digest = async (bytes: Uint8Array) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))));

/** No ordinary read API. Legal retrieval/erasure authority is outside this port. */
export class R2CommunicationArchive implements CommunicationArchivePort {
  constructor(private readonly bucket: Bucket, private readonly keyHex: string | undefined) {}
  async preserve(input: Parameters<CommunicationArchivePort['preserve']>[0]) {
    try {
      if (!this.keyHex || !/^[a-f0-9]{64}$/.test(this.keyHex)) return failure('RetentionBlocked');
      const key = await crypto.subtle.importKey('raw', unhex(this.keyHex), 'AES-GCM', false, ['encrypt','decrypt']);
      const bytes = new TextEncoder().encode(pack(input)), fingerprint = await digest(bytes);
      const reference = `held-communication/${await digest(new TextEncoder().encode(JSON.stringify([input.jobId,input.operationId,fingerprint])))}`;
      const chunkBytes = 262144, count = Math.ceil(bytes.length / chunkBytes);
      const store = async (name: string, value: Uint8Array) => {
        const old = await this.bucket.head(name);
        if (!old) await this.bucket.put(name, value, { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/json' }, customMetadata: { sourceSignature: fingerprint } });
        const head = await this.bucket.head(name), object = await this.bucket.get(name);
        if (head?.customMetadata?.sourceSignature !== fingerprint || !object) throw new Error('Unconfirmed sealed evidence');
        const stored = new Uint8Array(await object.arrayBuffer());
        if (stored.length > chunkBytes * 2 + 4096) throw new Error('Invalid sealed evidence');
        return stored;
      };
      for (let index = 0; index < count; index++) {
        const plain = bytes.subarray(index * chunkBytes, (index + 1) * chunkBytes), iv = crypto.getRandomValues(new Uint8Array(12));
        const additionalData = new TextEncoder().encode(JSON.stringify([reference,fingerprint,index]));
        const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plain));
        const stored = await store(`${reference}/${index}`, new TextEncoder().encode(JSON.stringify({ iv: hex(iv), ciphertext: hex(encrypted) })));
        const value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(stored)) as { iv: string; ciphertext: string };
        if (!value || Object.keys(value).length !== 2 || typeof value.iv !== 'string' || value.iv.length !== 24 || typeof value.ciphertext !== 'string') throw new Error('Invalid sealed evidence');
        const confirmed = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(value.iv), additionalData }, key, unhex(value.ciphertext)));
        if (await digest(confirmed) !== await digest(plain)) throw new Error('Invalid sealed evidence');
      }
      const manifest = new TextEncoder().encode(JSON.stringify({ version: 1, fingerprint, count, bytes: bytes.length }));
      const confirmed = await store(reference, manifest);
      if (new TextDecoder().decode(confirmed) !== new TextDecoder().decode(manifest)) throw new Error('Unconfirmed sealed evidence');
      return success({ reference });
    } catch { return failure('RetentionBlocked'); }
  }
}
