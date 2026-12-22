import type { PhotoObjectStorePort } from '../../application/photo-ports.js';
import type { PhotoMetadataPort } from '../../application/ports.js';
import type { PhotoMetadata } from '../../domain/catalog.js';
import { failure, success } from '../../domain/core.js';
export class PhotoInfrastructureError extends Error {readonly code='InfrastructureUnavailable';constructor(){super('Photo infrastructure unavailable');}}
export interface Bucket {
  head(key:string):Promise<{etag?:string;customMetadata?:Record<string,string>}|null>;
  get(key:string):Promise<{customMetadata?:Record<string,string>;arrayBuffer():Promise<ArrayBuffer>}|null>;
  put(key:string,value:Uint8Array,options:{onlyIf:{etagDoesNotMatch?:string;etagMatches?:string};httpMetadata:{contentType:string};customMetadata:Record<string,string>}):Promise<unknown|null>;
}
export class R2PhotoStore implements PhotoObjectStorePort {
  constructor(private readonly bucket:Bucket) {}
  private key(id:string):string {return `photos/${encodeURIComponent(id)}`;}
  async head(id:string):Promise<boolean> {try{const object=await this.bucket.head(this.key(id));return object!==null&&!object.customMetadata?.deletionScope;}catch{throw new PhotoInfrastructureError();}}
  async read(id:string):Promise<Uint8Array|null> {try{const object=await this.bucket.get(this.key(id));return object&&!object.customMetadata?.deletionScope?new Uint8Array(await object.arrayBuffer()):null;}catch{throw new PhotoInfrastructureError();}}
  async create(id:string,bytes:Uint8Array,signature:string) {
    try {
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature))),b=>b.toString(16).padStart(2,'0')).join('');
    const old=await this.bucket.head(this.key(id));
    if(old)return !old.customMetadata?.deletionScope&&old.customMetadata?.sourceSignature===digest?success(undefined):failure('Conflict');
    const result=await this.bucket.put(this.key(id),bytes,{onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'image/webp'},customMetadata:{sourceSignature:digest}});
    const confirmed=await this.bucket.head(this.key(id));if(!confirmed?.customMetadata?.deletionScope&&confirmed?.customMetadata?.sourceSignature===digest)return success(undefined);
    if(result===null&&confirmed!==null)return failure('Conflict');
    throw new PhotoInfrastructureError();
    }catch{return {ok:false as const,error:{code:'InfrastructureUnavailable' as const,detail:'InfrastructureUnavailable'}};}
  }
  async erase(id:string,signatureDigest:string,scopeId:string){
    if(!/^[a-f0-9]{64}$/.test(signatureDigest)||!/^[a-f0-9]{64}$/.test(scopeId))return failure('InvalidConfiguration');
    try{
      const key=this.key(id),old=await this.bucket.head(key);
      if(old?.customMetadata?.deletionScope){
        if(old.customMetadata.deletionScope!==scopeId||old.customMetadata.sourceSignature!==signatureDigest)return failure('Conflict');
        const saved=await this.bucket.get(key);return saved&&(await saved.arrayBuffer()).byteLength===0?success(undefined):failure('RepositoryOutcomeUnknown');
      }
      if(old&&(old.customMetadata?.sourceSignature!==signatureDigest||!old.etag))return failure('RetentionBlocked');
      // Replacing payload bytes with a private zero-byte barrier also excludes a
      // late conditional create after an abandoned upload or process restart.
      try{await this.bucket.put(key,new Uint8Array(),{onlyIf:old?{etagMatches:old.etag!}:{etagDoesNotMatch:'*'},httpMetadata:{contentType:'application/octet-stream'},customMetadata:{sourceSignature:signatureDigest,deletionScope:scopeId}});}catch{/* Resolve only from the actual saved barrier. */}
      const saved=await this.bucket.get(key),head=await this.bucket.head(key);
      if(saved&&head?.customMetadata?.deletionScope===scopeId&&head.customMetadata.sourceSignature===signatureDigest&&(await saved.arrayBuffer()).byteLength===0)return success(undefined);
      return failure('RepositoryOutcomeUnknown');
    }catch{return failure('RepositoryOutcomeUnknown');}
  }
  async identity(id:string){
    try{const value=await this.bucket.head(this.key(id));if(!value)return null;const signatureDigest=value.customMetadata?.sourceSignature,erasedScope=value.customMetadata?.deletionScope??null;if(!signatureDigest||!/^[a-f0-9]{64}$/.test(signatureDigest)||erasedScope!==null&&!/^[a-f0-9]{64}$/.test(erasedScope))throw new PhotoInfrastructureError();return {signatureDigest,erasedScope};}catch{throw new PhotoInfrastructureError();}
  }
  async restore(id:string,bytes:Uint8Array|null,signatureDigest:string,erasedScope:string|null){
    if(!/^[a-f0-9]{64}$/.test(signatureDigest)||erasedScope!==null&&!/^[a-f0-9]{64}$/.test(erasedScope)||erasedScope!==null&&bytes!==null)return failure('InvalidConfiguration');
    if(bytes===null&&erasedScope===null)return success(undefined);
    try{
      const key=this.key(id),payload=bytes??new Uint8Array(),metadata={sourceSignature:signatureDigest,...(erasedScope?{deletionScope:erasedScope}:{})},old=await this.bucket.head(key);
      if(!old){try{await this.bucket.put(key,payload,{onlyIf:{etagDoesNotMatch:'*'},httpMetadata:{contentType:erasedScope?'application/octet-stream':'image/webp'},customMetadata:metadata});}catch{/* Confirm exact stored identity and bytes, never overwrite a target. */}}
      const actual=await this.identity(id),object=await this.bucket.get(key);if(!actual||actual.signatureDigest!==signatureDigest||actual.erasedScope!==erasedScope||!object)return failure('Conflict');
      const saved=new Uint8Array(await object.arrayBuffer());return saved.length===payload.length&&saved.every((value,index)=>value===payload[index])?success(undefined):failure('Conflict');
    }catch{return failure('RepositoryOutcomeUnknown');}
  }
}
export function photoMetadataLookup(metadata:{find(id:string):Promise<PhotoMetadata|null>},objects:PhotoObjectStorePort):PhotoMetadataPort {
  return {async lookup(ids){try{const result=[];for(const id of ids){const photo=await metadata.find(id);if(photo)result.push({...photo,present:photo.present&&await objects.head(id)});}return success(result);}catch{return failure('RepositoryUnavailable');}}};
}
