import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {LocalDatabase} from './f3-d1-harness.mjs';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {restoreDerivedFixture} from './p01-r7-restore-derived-fixture.mjs';
function database(t,indexed){
  const db=new LocalDatabase(':memory:',{f5:true});
  if(indexed)for(const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])db.sqlite.exec(readFileSync(new URL(`../migrations/${name}`,import.meta.url),'utf8'));
  t.after(()=>db.close());return db;
}

for(const [name,damage] of [
  ['missing event lookup',db=>db.sqlite.exec('DELETE FROM p01_event_keys WHERE (kind,value,event_id) IN (SELECT kind,value,event_id FROM p01_event_keys LIMIT 1)')],
  ['missing deadline lookup',db=>db.sqlite.exec("DELETE FROM p01_deadlines WHERE job_id='restore-due'")],
  ['wrong deadline lookup',db=>db.sqlite.exec("UPDATE p01_deadlines SET deadline=deadline+1 WHERE job_id='restore-due'")],
  ['missing media lifecycle lookup',db=>db.sqlite.exec("DELETE FROM p01_media_lifecycle WHERE photo_id='restore-pending-photo'")],
  ['missing event maintenance trigger',db=>db.sqlite.exec('DROP TRIGGER p01_event_keys_insert')],
  ['missing translation invalidation trigger',db=>db.sqlite.exec('DROP TRIGGER p01_translation_source_update')],
  ['missing deadline maintenance trigger',db=>db.sqlite.exec('DROP TRIGGER p01_deadline_jobs_update')],
  ['missing media maintenance trigger',db=>db.sqlite.exec('DROP TRIGGER p01_media_lifecycle_update')],
  ['wrong event trigger owner',db=>db.sqlite.exec('DROP TRIGGER p01_event_keys_insert; CREATE TRIGGER p01_event_keys_insert AFTER INSERT ON jobs BEGIN SELECT 1; END')],
  ['same-owner no-op event trigger',db=>db.sqlite.exec('DROP TRIGGER p01_event_keys_insert; CREATE TRIGGER p01_event_keys_insert AFTER INSERT ON domain_events BEGIN SELECT 1; END')],
  ['substituted canonical deadline view',db=>db.sqlite.exec("DROP VIEW p01_deadline_source; CREATE VIEW p01_deadline_source AS SELECT job_id,kind,deadline,cycle_index,policy_version,master_id FROM p01_deadlines")],
  ['unexpected translation witness',db=>db.sqlite.exec("INSERT INTO p01_translation_ready SELECT message_id,'th',provider_version,translation_id FROM saved_translations WHERE status='ready'")],
])test(`R7 restore rejects ${name} although physical integrity passes`,async t=>{
  const f=await restoreDerivedFixture(t,database);
  const {targetDb:db}=f;
  assert.ok(db.sqlite.prepare('SELECT COUNT(*) AS n FROM p01_event_keys').get().n>0);
  assert.ok(db.sqlite.prepare("SELECT 1 FROM p01_deadlines WHERE job_id='restore-due'").get());
  assert.ok(db.sqlite.prepare("SELECT 1 FROM p01_media_lifecycle WHERE photo_id='restore-pending-photo'").get());
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM saved_translations WHERE status='ready'").get().n,1);
  damage(db);
  assert.equal(db.sqlite.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(),[]);
  const result=await f.service.restore('admin',f.archive,f.target,f.objects,f.source);
  assert.deepEqual(result,{ok:false,error:{code:'InvalidReference',detail:'InvalidReference'}});
  await assert.rejects(new D1AtomicRepository(db).read());
  assert.ok((await new D1AtomicRepository(f.sourceDb).read()).jobs['restore-due']);
  if(name==='missing event lookup'){
    db.sqlite.exec('INSERT OR IGNORE INTO p01_event_keys SELECT kind,value,event_id FROM p01_event_key_source');
    assert.equal((await f.service.restore('admin',f.archive,f.target,f.objects,f.source)).ok,true);
    assert.ok((await new D1AtomicRepository(db).read()).jobs['restore-due']);
    await assert.rejects(new D1AtomicRepository(f.sourceDb).read());
  }
});
for(const indexed of [true,false])test(`R7 intact ${indexed?'indexed':'legacy'} restore remains admitted`,async t=>{
  const f=await restoreDerivedFixture(t,database,indexed);
  assert.equal((await f.service.restore('admin',f.archive,f.target,f.objects,f.source)).ok,true);
  assert.ok((await new D1AtomicRepository(f.targetDb).read()).jobs['restore-due']);
});
