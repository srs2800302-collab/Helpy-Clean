import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { restoreDerivedFixture } from './p01-r7-restore-derived-fixture.mjs';
import { D1AtomicRepository, withinRepositoryAdmission } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { D1BackgroundProgress } from '../dist/infrastructure/d1/d1-background-progress.js';
import { D1LogicalTransfer } from '../dist/infrastructure/d1/d1-logical-transfer.js';
import { D1RequestLimits } from '../dist/infrastructure/d1/d1-request-limits.js';
import { D1PhotoMetadataStore } from '../dist/infrastructure/d1/d1-photo-metadata-store.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';

const migration = name => readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8');
const database = (t,indexed) => {
  const db = new LocalDatabase(':memory:', {f5:true});
  if (indexed) for (const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql']) db.sqlite.exec(migration(name));
  t.after(() => db.close());
  return db;
};
const rule = {query:{requests:20,windowMs:60000,concurrent:4}};

test('expected 0009 distinguishes complete loss of its objects from a genuine legacy schema', async t => {
  const f = await restoreDerivedFixture(t,database);
  const legacy = database(t,false);
  const legacyNames = new Set(legacy.sqlite.prepare('SELECT name FROM sqlite_master').all().map(row => row.name));
  const delta = f.targetDb.sqlite.prepare("SELECT name,type FROM sqlite_master WHERE name LIKE 'p01_%' ORDER BY CASE type WHEN 'trigger' THEN 0 WHEN 'view' THEN 1 WHEN 'index' THEN 2 ELSE 3 END").all();
  // Keep 0008 and remove the entire 0009 set using the actual migrations.
  legacy.sqlite.exec(migration('0008_p01_transaction_background_indexes.sql'));
  for (const {name} of legacy.sqlite.prepare('SELECT name FROM sqlite_master').all()) legacyNames.add(name);
  for (const {name,type} of delta) if (!legacyNames.has(name)) f.targetDb.sqlite.exec(`DROP ${type} "${name}"`);
  assert.equal(f.targetDb.sqlite.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:false,error:{code:'InvalidReference',detail:'InvalidReference'}});
  await assert.rejects(new D1AtomicRepository(f.targetDb).read());
});

test('logical activation invalidates a previous target HTTP lease, and does not import provider credentials', async t => {
  const f = await restoreDerivedFixture(t,database);
  const limits = new D1RequestLimits(f.targetDb,rule,()=>10_000);
  const before = await limits.acquire('query','same-user');
  assert.ok(before.ok);
  const repo = new D1AtomicRepository(f.targetDb);
  await assert.rejects(repo.read());
  assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:true,value:undefined});
  await assert.rejects(limits.run(before.lease,()=>repo.read()), {code:'InfrastructureUnavailable'});
  const after = await limits.acquire('query','same-user');
  assert.ok(after.ok);
  assert.notEqual(after.lease.id,before.lease.id);
  assert.ok((await limits.run(after.lease,()=>repo.read())).jobs['restore-due']);
  assert.equal(f.targetDb.sqlite.prepare('SELECT COUNT(*) AS n FROM push_bindings').get().n,0);
});

test('post-seal canonical media preparation blocks cutover, including during object copy', async t => {
  const f = await restoreDerivedFixture(t,database);
  const original = f.objects.restore.bind(f.objects);
  let changed = false;
  f.objects.restore = async (...args) => {
    if (!changed) {
      changed = true;
      const metadata = new D1PhotoMetadataStore(new D1AtomicRepository(f.sourceDb),f.clock);
      const photo = {id:'post-seal-photo',ownerId:'client',format:'image/webp',businessRef:{kind:'job',id:'restore-due'},present:true};
      assert.ok((await metadata.prepareUpload('post-seal-preparation','client','synthetic-signature',photo,()=>({ok:true,value:undefined}),'client')).ok);
    }
    return original(...args);
  };
  assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:false,error:{code:'RetentionBlocked',detail:'RetentionBlocked'}});
  assert.ok(changed);
  await assert.rejects(new D1AtomicRepository(f.targetDb).read());
  assert.ok((await new D1AtomicRepository(f.sourceDb).read()).jobs['restore-due']);
});

test('physical snapshot keeps the pre-rollback generation and lease; isolated fencing requires both new generation and lease invalidation', async t => {
  const dir = await mkdtemp(join(tmpdir(),'helpy-r8-physical-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const f = await restoreDerivedFixture(t,database);
  assert.ok((await f.service.restore('admin',f.archive,f.target,f.objects,f.source)).ok);
  const original = f.targetDb;
  const now = ()=>10_000, limits = new D1RequestLimits(original,rule,now);
  const old = await limits.acquire('query','physical-fixture');
  assert.ok(old.ok);
  const progress = new D1BackgroundProgress(original), checkpoint = await progress.readForTick();
  assert.ok(checkpoint.admission);
  const file = join(dir,'snapshot.sqlite');
  original.sqlite.prepare('VACUUM INTO ?').run(file);
  assert.ok(await progress.advance(checkpoint.revision,null,10,[],{admission:checkpoint.admission}));
  await limits.release(old.lease);
  const rolled = new LocalDatabase(file,{openExisting:true,f5:true});
  t.after(() => rolled.close());
  const repo = new D1AtomicRepository(rolled), rolledProgress = new D1BackgroundProgress(rolled);
  const rolledLimits = new D1RequestLimits(rolled,rule,now);
  assert.equal(rolled.sqlite.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(await rolledProgress.readForTick(),checkpoint);
  assert.ok((await rolledLimits.run(old.lease,()=>repo.read())).jobs['restore-due']);
  assert.ok(await rolledProgress.advance(checkpoint.revision,null,10,[],{admission:checkpoint.admission}));
  // The next two writes emulate operator actions in an isolated file only.
  const newAdmission = pack({...unpack(checkpoint.admission),targetId:randomUUID().replaceAll('-','')});
  rolled.sqlite.prepare("UPDATE infrastructure_settings SET value_payload=?,revision=revision+1 WHERE setting_key='transfer:admission'").run(newAdmission);
  const current = await rolledProgress.readForTick();
  assert.equal(current.admission,newAdmission);
  assert.equal(await rolledProgress.advance(current.revision,null,10,[],{admission:checkpoint.admission}),false);
  await assert.rejects(withinRepositoryAdmission(checkpoint.admission,()=>repo.read()));
  assert.ok((await rolledLimits.run(old.lease,()=>repo.read())).jobs['restore-due']);
  rolled.sqlite.prepare("DELETE FROM infrastructure_settings WHERE setting_key GLOB 'request-rate:*'").run();
  await assert.rejects(rolledLimits.run(old.lease,()=>repo.read()),{code:'InfrastructureUnavailable'});
  const resumed = await rolledLimits.acquire('query','physical-fixture');
  assert.ok(resumed.ok);
  assert.notEqual(resumed.lease.id,old.lease.id);
  assert.ok((await rolledLimits.run(resumed.lease,()=>repo.read())).jobs['restore-due']);
});

// Actual Wrangler migration metadata is separate from application DDL.
const migrationFiles = readdirSync(new URL('../migrations/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort();
function installMigrationLedger(db, names) {
  db.sqlite.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)');
  const insert=db.sqlite.prepare('INSERT INTO d1_migrations(name) VALUES (?)');
  for(const name of names)insert.run(name);
}
for(const indexed of [true,false])test(`R8 restore accepts exact Wrangler ledger for ${indexed?'0009':'0007'}`,async t=>{
  const f=await restoreDerivedFixture(t,database,indexed);
  installMigrationLedger(f.targetDb,indexed?migrationFiles:migrationFiles.slice(0,7));
  assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:true,value:undefined});
  assert.ok((await new D1AtomicRepository(f.targetDb).read()).jobs['restore-due']);
});
for(const [name,mutate] of [
  ['missing migration',db=>db.sqlite.exec('DELETE FROM d1_migrations WHERE id=9')],
  ['unknown migration',db=>db.sqlite.exec("INSERT INTO d1_migrations(name) VALUES ('0010_unapproved.sql')")],
  ['unexpected application table',db=>db.sqlite.exec('CREATE TABLE unapproved_table (id INTEGER PRIMARY KEY)')],
])test(`R8 restore rejects ${name} despite Wrangler ledger`,async t=>{
  const f=await restoreDerivedFixture(t,database);
  installMigrationLedger(f.targetDb,migrationFiles);
  mutate(f.targetDb);
  assert.deepEqual(await f.service.restore('admin',f.archive,f.target,f.objects,f.source),{ok:false,error:{code:'InvalidReference',detail:'InvalidReference'}});
  await assert.rejects(new D1AtomicRepository(f.targetDb).read());
  assert.ok((await new D1AtomicRepository(f.sourceDb).read()).jobs['restore-due']);
});
