import type { FinancialDispatch, FinancialDispatchPort } from '../../application/payment-execution.js';
import { validFinancialDispatch } from '../../application/payment-execution.js';
import { failure, success } from '../../domain/core.js';
import { pack, unpack } from './d1-codec.js';
import { assertD1Row } from './d1-limits.js';
import { D1AtomicRepository, admittedRepositoryMetadata, repositoryMetadataWithSettingSql } from './d1-atomic-repository.js';
import type { Database, RepositoryVersion } from './d1-atomic-repository.js';
import { assertRequestActive, requestFence } from '../request-execution-context.js';

/** Transport claims/references, never a second financial ledger. */
export class D1FinancialDispatch implements FinancialDispatchPort {
  private readonly repository:D1AtomicRepository;
  constructor(db:Database){this.repository=new D1AtomicRepository(db);}
  private async key(id:string){return 'financial-dispatch:'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(id))),byte=>byte.toString(16).padStart(2,'0')).join('');}
  private async load(id:string,admitted:boolean){try{
    if(admitted)await assertRequestActive();
    const key=await this.key(id),sql=admitted?repositoryMetadataWithSettingSql:'SELECT value_payload,revision AS setting_revision FROM infrastructure_settings WHERE setting_key=?';
    const result=await this.repository.db.batch([this.repository.prepare(sql,[key])]);
    if(result.length!==1||!result[0]!.success||result[0]!.results.length>1)return failure('RepositoryUnavailable');
    const version=admitted?admittedRepositoryMetadata(result[0]!.results,this.repository.db):null,row=result[0]!.results[0];if(!row||row.setting_revision===null)return success({value:null,version});
    const value=unpack<FinancialDispatch>(row.value_payload);
    if(!validFinancialDispatch(value)||value.id!==id||value.revision!==row.setting_revision)return failure('RepositoryUnavailable');
    return success({value,version});
  }catch{return failure('RepositoryUnavailable');}}
  async read(id:string){const result=await this.load(id,false);return result.ok?success(result.value.value):result;}
  private async write(value:FinancialDispatch,expected:number,version:RepositoryVersion){
    const key=await this.key(value.id),payload=pack(value);assertD1Row({setting_key:key,value_payload:payload,revision:value.revision});
    const token=crypto.randomUUID();
    const result=await this.repository.db.batch([this.repository.guard(version,token,await requestFence()),this.repository.prepare("INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,CASE WHEN COALESCE((SELECT revision FROM infrastructure_settings WHERE setting_key=?),0)=? THEN ? ELSE json('invalid financial dispatch revision') END,?) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=excluded.revision",[key,key,expected,payload,value.revision]),...this.repository.end(token)]);
    if(result.length!==4||result.some(item=>!item.success))throw new Error('Financial checkpoint unavailable');
  }
  async claim(id:string,providerId:string,fingerprint:string,claimId:string,now:number,until:number){
    if(!id.trim()||!providerId.trim()||!claimId.trim()||!/^[a-f0-9]{64}$/.test(fingerprint)||!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(until)||until<=now)return failure('InvalidConfiguration');
    for(let attempt=0;attempt<32;attempt++){
      const loaded=await this.load(id,true);if(!loaded.ok)return loaded;const {value:old,version}=loaded.value;
      if(old&&(old.providerId!==providerId||old.fingerprint!==fingerprint))return failure('ProviderConflict');
      if(old&&(old.blocked||old.until>now))return success(old);
      const value:FinancialDispatch={id,providerId,fingerprint,revision:(old?.revision??0)+1,claimId,until,reference:old?.reference??null,blocked:false};
      try{await this.write(value,old?.revision??0,version!);}catch{/* Confirm only in the same generation. */}
      const confirmed=await this.load(id,true);
      if(!confirmed.ok||confirmed.value.version!.admission!==version!.admission)return failure('RepositoryOutcomeUnknown');
      if(confirmed.value.value?.claimId===claimId)return success(confirmed.value.value);
      if((confirmed.value.value?.revision??0)===(old?.revision??0)&&confirmed.value.version!.revision===version!.revision)return failure('RepositoryUnavailable');
    }return failure('RepositoryUnavailable');
  }
  async observe(record:FinancialDispatch,reference:string|null,blocked:boolean){
    for(let attempt=0;attempt<32;attempt++){
      const loaded=await this.load(record.id,true);if(!loaded.ok)return loaded;const {value:old,version}=loaded.value;
      if(!old||old.providerId!==record.providerId||old.fingerprint!==record.fingerprint||old.claimId!==record.claimId)return failure('ProviderConflict');
      const mismatch=old.reference!==null&&reference!==null&&old.reference!==reference,nextReference=old.reference??reference,nextBlocked=old.blocked||blocked||mismatch;
      if(old.reference===nextReference&&old.blocked===nextBlocked)return mismatch?failure('ProviderConflict'):success(old);
      const value={...old,revision:old.revision+1,reference:nextReference,blocked:nextBlocked};
      try{await this.write(value,old.revision,version!);}catch{/* Confirm only in the same generation. */}
      const confirmed=await this.load(record.id,true);
      if(!confirmed.ok||confirmed.value.version!.admission!==version!.admission)return failure('RepositoryOutcomeUnknown');
      const saved=confirmed.value.value;
      if(saved?.revision===value.revision&&saved.claimId===value.claimId&&saved.reference===value.reference&&saved.blocked===value.blocked)return mismatch?failure('ProviderConflict'):success(saved);
      if(saved?.revision===old.revision&&confirmed.value.version!.revision===version!.revision)return failure('RepositoryUnavailable');
    }return failure('RepositoryUnavailable');
  }
}
