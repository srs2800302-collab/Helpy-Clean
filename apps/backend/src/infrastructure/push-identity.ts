import type {PushIdentityPort} from '../application/ports.js';

export const pushDigest=async(value:string):Promise<string>=>Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),
  byte=>byte.toString(16).padStart(2,'0'),
).join('');
export const pushIdentity:PushIdentityPort={digest:pushDigest,newBindingId:()=>pushDigest(crypto.randomUUID())};
