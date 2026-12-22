import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import test from 'node:test';
import {getPlatformProxy,unstable_splitSqlQuery} from 'wrangler';
import {D1AtomicRepository} from '../dist/infrastructure/d1/d1-atomic-repository.js';
import {D1FinancialDispatch} from '../dist/infrastructure/d1/d1-financial-dispatch.js';
import {restoreDerivedFixture} from './p01-r7-restore-derived-fixture.mjs';

const configPath=new URL('../wrangler.jsonc',import.meta.url).pathname;
const migrations=new URL('../migrations/',import.meta.url);
async function database(t,indexed){
  const platform=await getPlatformProxy({configPath,persist:false,remoteBindings:false,envFiles:[]});
  t.after(()=>platform.dispose());
  const db=platform.env.DB;
  const files=(await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort();
  assert.equal(files.length,9);
  for(const name of indexed?files:files.slice(0,7)){
    const statements=unstable_splitSqlQuery(await readFile(new URL(name,migrations),'utf8'));
    const results=await db.batch(statements.map(sql=>db.prepare(sql)));
    assert.equal(results.length,statements.length,name);
    assert.ok(results.every(result=>result.success),name);
  }
  return db;
}
async function execute(db,...sql){
  const results=await db.batch(sql.map(statement=>db.prepare(statement)));
  assert.equal(results.length,sql.length);
  assert.ok(results.every(result=>result.success));
  return results;
}
for(const indexed of [true,false])test(`R7 workerd intact ${indexed?'indexed':'legacy'} restore remains admitted`,async t=>{
  const f=await restoreDerivedFixture(t,database,indexed);
  assert.equal((await f.service.restore('admin',f.archive,f.target,f.objects,f.source)).ok,true);
  assert.ok((await new D1AtomicRepository(f.targetDb).read()).jobs['restore-due']);
  await assert.rejects(new D1AtomicRepository(f.sourceDb).read());
});
for(const [name,damage] of [
  ['missing event lookup',['DELETE FROM p01_event_keys WHERE (kind,value,event_id) IN (SELECT kind,value,event_id FROM p01_event_keys LIMIT 1)']],
  ['same-owner no-op event trigger',['DROP TRIGGER p01_event_keys_insert','CREATE TRIGGER p01_event_keys_insert AFTER INSERT ON domain_events BEGIN SELECT 1; END']],
  ['substituted deadline view',['DROP VIEW p01_deadline_source','CREATE VIEW p01_deadline_source AS SELECT job_id,kind,deadline,cycle_index,policy_version,master_id FROM p01_deadlines']],
])test(`R7 workerd restore rejects ${name}`,async t=>{
  const f=await restoreDerivedFixture(t,database);
  const [lookup]=await execute(f.targetDb,'SELECT COUNT(*) AS n FROM p01_event_keys');
  assert.ok(lookup.results[0].n>0);
  await execute(f.targetDb,...damage);
  assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:false,error:{code:'InvalidReference',detail:'InvalidReference'}});
  await assert.rejects(new D1AtomicRepository(f.targetDb).read());
  assert.ok((await new D1AtomicRepository(f.sourceDb).read()).jobs['restore-due']);
  if(name==='missing event lookup'){
    await execute(f.targetDb,'INSERT OR IGNORE INTO p01_event_keys SELECT kind,value,event_id FROM p01_event_key_source');
    assert.equal((await f.service.restore('admin',f.archive,f.target,f.objects,f.source)).ok,true);
    assert.ok((await new D1AtomicRepository(f.targetDb).read()).jobs['restore-due']);
    await assert.rejects(new D1AtomicRepository(f.sourceDb).read());
  }
});

test('R7 workerd logical cutover preserves source and rejects post-seal financial observations',async t=>{
  const f=await restoreDerivedFixture(t,database);
  const dispatch=new D1FinancialDispatch(f.sourceDb),now=f.clock.now(),id='synthetic-worker-post-seal';
  const claim=await dispatch.claim(id,'synthetic-provider','c'.repeat(64),'claim',now,now+30);
  assert.equal(claim.ok,true);
  assert.equal((await dispatch.observe(claim.value,'synthetic-reference',true)).ok,true);
  assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:false,error:{code:'RetentionBlocked',detail:'RetentionBlocked'}});
  await assert.rejects(new D1AtomicRepository(f.targetDb).read());
  assert.ok((await new D1AtomicRepository(f.sourceDb).read()).jobs['restore-due']);
  assert.equal((await dispatch.read(id)).value.blocked,true);
});

for(const indexed of [true,false])test(`R8 workerd restores ${indexed?'0009':'0007'} with deployment migration metadata`,async t=>{
  const f=await restoreDerivedFixture(t,database,indexed);
  await execute(f.targetDb,'CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)');
  const files=(await readdir(migrations)).filter(name=>name.endsWith('.sql')).sort();
  const names=indexed?files:files.slice(0,7);
  const inserted=await f.targetDb.batch(names.map(name=>f.targetDb.prepare('INSERT INTO d1_migrations(name) VALUES (?)').bind(name)));
  assert.ok(inserted.every(result=>result.success));
  if(indexed){
    await execute(f.targetDb,"INSERT INTO d1_migrations(name) VALUES ('0010_unapproved.sql')");
    assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:false,error:{code:'InvalidReference',detail:'InvalidReference'}});
    await assert.rejects(new D1AtomicRepository(f.targetDb).read());
    await execute(f.targetDb,"DELETE FROM d1_migrations WHERE name='0010_unapproved.sql'");
  }
  assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:true,value:undefined});
  assert.ok((await new D1AtomicRepository(f.targetDb).read()).jobs['restore-due']);
});
