import assert from 'node:assert/strict';
import {harness} from './f2-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1LogicalTransfer,logicalHash,validateLogicalContent} from '../dist/infrastructure/d1/d1-logical-transfer.js';
import {LogicalTransfer} from '../dist/application/logical-transfer.js';
import {DomainCore} from '../dist/application/domain-core.js';
import {translationWork} from '../dist/infrastructure/translation/translation-work.js';
import {D1PhotoMetadataStore} from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
const ok=value=>({ok:true,value});
const actor={userId:'transfer-admin',role:'admin',permissions:['portability']};
export async function restoreDerivedFixture(t,database,indexed=true,beforeExport=async()=>{},schema=indexed?'0009':'0007'){
  const h=harness();
  await h.published('restore-due');await h.offer('restore-due');
  const message=(await h.message('client:client','SYNTHETIC RESTORE ORIGINAL','restore-due')).outcome.message;
  // Profile photos are not relevant to the order fixture.
  for(const user of Object.values(h.repository.state.users))user.photoId=null;
  const sourceDb=await database(t,indexed),targetDb=await database(t,indexed);
  const repository=new D1AtomicRepository(sourceDb);
  assert.equal((await repository.transact('fixture','fixture','fixture','return',state=>{Object.assign(state,h.repository.state);return ok(null);})).ok,true);
  const translated=await new DomainCore({...h.ports,repository,translationWork:translationWork('controlled-v1')}).translateMessage('master:master',message.id,'ru');
  assert.equal(translated.ok,true);
  const photo={id:'restore-pending-photo',ownerId:'client',format:'image/webp',businessRef:{kind:'job',id:'restore-due'},present:true};
  assert.equal((await new D1PhotoMetadataStore(repository,h.clock).prepareUpload('restore-pending-upload','client','synthetic-signature',photo,()=>ok(undefined),'client')).ok,true);
  const legal={...h.ports.legalRetention,async withRestoreAdmission(_snapshot,_target,run){return run();}};
  const service=new LogicalTransfer({...h.ports.auth,async authenticate(){return ok(actor);}},h.clock,logicalHash,validateLogicalContent,h.ports.repaymentFormats);
  const source=new D1LogicalTransfer(sourceDb,h.clock,legal),target=new D1LogicalTransfer(targetDb,h.clock,legal,schema);
  const bytes=Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAfQ//73v/+BiOh/AAA=','base64');
  const signatureDigest='a'.repeat(64),stored=new Map(),restored=new Map();
  for(const photo of h.photoMetadata.values())if(photo.businessRef.kind==='job'){
    const inserted=await sourceDb.batch([sourceDb.prepare('INSERT INTO photo_metadata(photo_id,owner_id,format,business_ref_kind,business_ref_id,present) VALUES(?,?,?,?,?,?)').bind(photo.id,photo.ownerId,'image/webp',photo.businessRef.kind,photo.businessRef.id,1)]);
    assert.equal(inserted.length,1);assert.equal(inserted[0].success,true);
    stored.set(photo.id,{signatureDigest,erasedScope:null,bytes});
  }
  const bucket=entries=>({async identity(id){const value=entries.get(id);return value?{signatureDigest:value.signatureDigest,erasedScope:value.erasedScope}:null;},async read(id){return entries.get(id)?.bytes??null;},async restore(id,bytes,signatureDigest,erasedScope){entries.set(id,{bytes,signatureDigest,erasedScope});return ok(undefined);}});
  const objects=bucket(restored);
  await beforeExport(sourceDb,h.clock.now());
  const archive=await service.export('admin','r7-derived',source,bucket(stored));
  assert.equal(archive.ok,true,JSON.stringify(archive,(_,value)=>typeof value==='bigint'?String(value):value));
  assert.equal((await target.stage(archive.value,actor)).ok,true);
  return {sourceDb,targetDb,target,source,service,objects,archive:archive.value,clock:h.clock,legal};
}
