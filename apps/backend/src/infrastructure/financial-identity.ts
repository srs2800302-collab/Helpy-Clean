/** Stable, non-client-predictable IDs must survive restart/restore with the same key. */
export function financialIdentity(keyHex:string|undefined):(scope:string)=>Promise<string>{
  let key:Promise<CryptoKey>|undefined;
  return async scope=>{
    if(!keyHex||!/^[a-f0-9]{64}$/.test(keyHex))throw new Error('Financial execution configuration unavailable');
    key??=crypto.subtle.importKey('raw',Uint8Array.from(keyHex.match(/../g)!,pair=>Number.parseInt(pair,16)),{name:'HMAC',hash:'SHA-256'},false,['sign']);
    const bytes=new Uint8Array(await crypto.subtle.sign('HMAC',await key,new TextEncoder().encode(scope)));
    return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  };
}
