import { createHash } from 'node:crypto';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { failure, success } from '../dist/domain/core.js';
import { sameFact } from '../dist/domain/provenance.js';

// Controlled synthetic authority only, not a production legal/erasure process.
// Durable scope locks deliberately have no TTL: an unknown erase is reconciled
// under the same scope before a competing hold/revocation may be accepted.
export class TestLegalRetention {
  constructor(db,clock){this.db=db;this.clock=clock;this.beforeLock=null;}
  key(kind,id){return `synthetic-legal:${kind}:${createHash('sha256').update(id).digest('hex')}`;}
  read(key){if(this.db.fail)throw new Error('Legal authority unavailable');const row=this.db.sqlite.prepare('SELECT value_payload FROM infrastructure_settings WHERE setting_key=?').get(key);return row?unpack(row.value_payload):null;}
  write(key,value){this.db.sqlite.prepare('INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,?,1) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=infrastructure_settings.revision+1').run(key,pack(value));}
  validate(){return success(undefined);}
  change(operation){try{this.db.sqlite.exec('BEGIN IMMEDIATE');if(this.read('synthetic-legal:restore-admission')){this.db.sqlite.exec('ROLLBACK');return failure('Conflict');}const result=operation();this.db.sqlite.exec(result.ok?'COMMIT':'ROLLBACK');return result;}catch{if(this.db.sqlite.isTransaction)this.db.sqlite.exec('ROLLBACK');return failure('RetentionBlocked');}}
  restrictions(factId){try{return success(this.read(this.key('restriction',factId))??{hold:false,notBefore:null});}catch{return failure('RetentionBlocked');}}
  applicableExtension(factId){try{return success({policyVersion:this.read(this.key('extension',factId))?.policyVersion??null});}catch{return failure('RetentionBlocked');}}
  setRestrictions(factId,hold,notBefore=null){
    return this.change(()=>{if(this.read(this.key('lock',factId)))return failure('Conflict');this.write(this.key('restriction',factId),{hold,notBefore});return success(undefined);});
  }
  extend(factId,policyVersion){return this.change(()=>{if(this.read(this.key('lock',factId)))return failure('Conflict');this.write(this.key('extension',factId),{policyVersion});return success(undefined);});}
  grant(photoId,basis){
    return this.change(()=>{const locks=this.db.sqlite.prepare("SELECT value_payload FROM infrastructure_settings WHERE setting_key LIKE 'synthetic-legal:lock:%'").all();if(locks.some(row=>unpack(row.value_payload).photoId===photoId))return failure('Conflict');this.write(this.key('grant',photoId),{basis});return success(undefined);});
  }
  async withDeletion(scope,operation){
    await this.beforeLock?.(scope);
    const key=this.key('lock',scope.factId??scope.photoId);
    try{
      this.db.sqlite.exec('BEGIN IMMEDIATE');
      if(this.read('synthetic-legal:restore-admission')){this.db.sqlite.exec('ROLLBACK');return failure('RetentionBlocked');}
      const grant=this.read(this.key('grant',scope.photoId)),old=this.read(key),restriction=scope.factId?this.restrictions(scope.factId):success({hold:false,notBefore:null});
      if(!grant||grant.basis!==scope.basis||old&&!sameFact(old,scope)||!restriction.ok||restriction.value.hold||restriction.value.notBefore!==null&&this.clock.now()<restriction.value.notBefore){this.db.sqlite.exec('ROLLBACK');return failure('RetentionBlocked');}
      this.write(key,scope);this.db.sqlite.exec('COMMIT');
    }catch{if(this.db.sqlite.isTransaction)this.db.sqlite.exec('ROLLBACK');return failure('RetentionBlocked');}
    const result=await operation();
    if(result.ok)this.db.sqlite.prepare('DELETE FROM infrastructure_settings WHERE setting_key=? AND value_payload=?').run(key,pack(scope));
    return result;
  }
  async withRestoreAdmission(snapshotId,targetId,operation){
    try{
      this.db.sqlite.exec('BEGIN IMMEDIATE');const current=this.read('synthetic-legal:restore-admission');
      if(current&&(current.snapshotId!==snapshotId||current.targetId!==targetId)){this.db.sqlite.exec('ROLLBACK');return failure('Conflict');}
      if(this.db.sqlite.prepare("SELECT 1 FROM infrastructure_settings WHERE setting_key LIKE 'synthetic-legal:lock:%' LIMIT 1").get()){this.db.sqlite.exec('ROLLBACK');return failure('RetentionBlocked');}
      this.write('synthetic-legal:restore-admission',{snapshotId,targetId});this.db.sqlite.exec('COMMIT');
    }catch{if(this.db.sqlite.isTransaction)this.db.sqlite.exec('ROLLBACK');return failure('RetentionBlocked');}
    const result=await operation();if(result.ok||result.error.code!=='RepositoryOutcomeUnknown')this.db.sqlite.prepare("DELETE FROM infrastructure_settings WHERE setting_key='synthetic-legal:restore-admission' AND value_payload=?").run(pack({snapshotId,targetId}));return result;
  }
}
