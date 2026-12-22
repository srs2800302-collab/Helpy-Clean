import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {getPlatformProxy,unstable_splitSqlQuery} from 'wrangler';
import {harness} from './f2-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1PhotoMetadataStore} from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import {R2PhotoStore} from '../dist/infrastructure/media/r2-photo-store.js';
import {MediaRetentionExecution} from '../dist/application/media-retention.js';

test('F5 RET-05/06 real local workerd D1/R2 atomically freezes metadata and conditionally replaces photo bytes with a nonresurrectable barrier',async t=>{
  const platform=await getPlatformProxy({configPath:new URL('../wrangler.jsonc',import.meta.url).pathname,persist:false,remoteBindings:false,envFiles:[]});t.after(()=>platform.dispose());const db=platform.env.DB;
  for(const name of ['0001_f3_base.sql','0002_f5_support_requests.sql','0003_f5_contact_support_basis.sql','0004_f5_saved_translations.sql','0005_f5_chat_content_purges.sql'])await db.batch(unstable_splitSqlQuery(await readFile(new URL(`../migrations/${name}`,import.meta.url),'utf8')).map(sql=>db.prepare(sql)));
  const h=harness();await h.completed('cash');const repository=new D1AtomicRepository(db);assert.equal((await repository.transact('seed-local-retention','fixture','seed','return',state=>{Object.assign(state,h.repository.state);return {ok:true,value:null};})).ok,true);
  const metadata=new D1PhotoMetadataStore(repository,h.clock),objects=new R2PhotoStore(platform.env.PHOTO_BUCKET),photo={id:'worker-orphan',ownerId:'client',format:'image/webp',businessRef:{kind:'job',id:'job'},present:true},signature='controlled-worker-origin',access=()=>({ok:true,value:undefined});
  assert.equal((await metadata.prepareUpload('upload-worker','client',signature,photo,access)).ok,true);assert.equal((await objects.create(photo.id,new Uint8Array([1,2,3]),signature)).ok,true);assert.equal((await metadata.register('upload-worker','client',signature,photo,access)).ok,true);
  h.clock.value=(await repository.read()).retention['evidence:job'].deadline;
  const legal={...h.ports.legalRetention,async withDeletion(scope,run){assert.equal(scope.photoId,photo.id);assert.equal(scope.factId,'evidence:job');return run();}};
  const executor=new MediaRetentionExecution(repository,metadata,objects,legal,h.clock,async text=>createHash('sha256').update(text).digest('hex'));
  assert.equal((await executor.run(photo.id)).ok,true);assert.equal(await objects.head(photo.id),false);assert.equal(await objects.read(photo.id),null);assert.equal((await metadata.find(photo.id)).present,false);
  assert.equal((await objects.create(photo.id,new Uint8Array([9]),signature)).error.code,'Conflict');assert.equal((await executor.run(photo.id)).ok,true);
  const stored=await platform.env.PHOTO_BUCKET.get(`photos/${photo.id}`);assert.equal((await stored.arrayBuffer()).byteLength,0);assert.match(stored.customMetadata.deletionScope,/^[a-f0-9]{64}$/);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
});
