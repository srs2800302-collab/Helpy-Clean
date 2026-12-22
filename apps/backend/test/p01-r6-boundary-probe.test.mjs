import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { dialogFixture, dialogQueries } from './p01-dialog-read-fixture.mjs';
import { query } from '../dist/application/queries.js';
import { pack } from '../dist/infrastructure/d1/d1-codec.js';

test('R6 informational readers: structurally invalid unrelated preference row', async t => {
  const h=await dialogFixture(),db=new LocalDatabase(':memory:',{f5:true});
  t.after(()=>db.close());
  for(const name of ['0008_p01_transaction_background_indexes.sql','0009_p01_addressed_work.sql'])db.sqlite.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
  const f=await dialogQueries(db,h);
  const inputs=[{type:'dialogs'},{type:'platform_inbox',cursor:null,limit:50},{type:'financial_overview',masterId:null,cursor:null,limit:50}];
  const session='master:master';
  const read=(repo,input)=>query(repo,f.auth,h.clock,session,input,h.ports);
  for(const input of inputs){const full=await read(f.full,input);assert.equal(full.ok,true,input.type);assert.deepEqual(await read(f.repo,input),full,input.type);}
  // Deliberately damage an unrelated account's preference codec in this disposable DB.
  db.sqlite.prepare('INSERT OR REPLACE INTO notification_preferences(user_id,role,events_payload,channels_payload,sound_requested) VALUES(?,?,?,?,?)').run('stranger','client','not-a-versioned-json-codec',pack([]),0);
  for(const input of inputs){const before=await read(f.full,input),after=await read(f.repo,input);
    console.log(JSON.stringify({query:input.type,full:before.ok?'OK':before.error.code,candidate:after.ok?'OK':after.error.code}));
    assert.equal(before.ok,false,input.type);assert.equal(before.error.code,'RepositoryUnavailable',input.type);assert.equal(after.ok,true,input.type);
  }
});
