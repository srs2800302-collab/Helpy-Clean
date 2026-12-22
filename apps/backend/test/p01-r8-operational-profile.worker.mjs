import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { query } from '../dist/application/queries.js';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { readStateFixture } from './p01-r6-read-state-fixture.mjs';

for (const [history, options] of [['small', {}], ['own', { ownJobs: 6 }], ['unrelated', { unrelatedJobs: 6, unrelatedSupport: 6 }]]) {
  test(`operational reads on workerd: ${history}`, async t => {
    const { h, support } = await readStateFixture(options);
    await h.ok('client:client', { type:'feedback', id:'r8-feedback', original:'Synthetic feedback' });
    const platform = await getPlatformProxy({ configPath:new URL('../wrangler.jsonc', import.meta.url).pathname, persist:false, remoteBindings:false, envFiles:[] });
    t.after(() => platform.dispose());
    const raw = platform.env.DB;
    const migrations = new URL('../migrations/', import.meta.url);
    for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
      const sql = unstable_splitSqlQuery(await readFile(new URL(name, migrations), 'utf8'));
      assert.ok((await raw.batch(sql.map(text => raw.prepare(text)))).every(row => row.success), name);
    }
    let entries = [];
    const db = {
      prepare(sql) {
        const stmt = raw.prepare(sql);
        return { sql, stmt, bind(...args) { return { sql, args, stmt:stmt.bind(...args) }; } };
      },
      async batch(statements) {
        const rows = await raw.batch(statements.map(s => s.stmt));
        entries.push(statements.map(({sql,args},i) => ({sql,args,row:rows[i]})));
        return rows;
      },
    };
    const seed = new D1AtomicRepository(db);
    assert.ok((await seed.transact('seed-r8', 'fixture', 'seed', 'return', state => {
      Object.assign(state, h.repository.state); return { ok:true, value:null };
    })).ok);
    const revision = await seed.admittedRevision();
    const auth = { ...h.ports.auth, async authenticate(token) {
      if (token === 'limited') return {ok:true,value:{userId:'admin',role:'admin',permissions:['finance']}};
      if (token === 'oversight') return {ok:true,value:{userId:'admin',role:'admin',permissions:['support','finance','resolution'],administrativeLevel:'superadmin'}};
      return h.ports.auth.authenticate(token);
    } };
    const cases = [
      ['client:client', {type:'read_state',eventIds:[],inboxIds:[],chatId:support.chatId}],
      ['master:master', {type:'read_state',eventIds:[],inboxIds:[]}],
      ['stranger:client', {type:'read_state',eventIds:[],inboxIds:[],chatId:support.chatId}],
      ['client:client', {type:'dialogs'}], ['master:master', {type:'dialogs'}],
      ['admin', {type:'dialogs'}], ['limited', {type:'dialogs'}],
      ['master:master', {type:'platform_inbox',cursor:null,limit:10,unreadOnly:true}],
      ['admin', {type:'platform_inbox',cursor:null,limit:10}],
      ['oversight', {type:'platform_inbox',cursor:null,limit:10,audience:'staff'}],
      ['admin', {type:'administrative_resource',kind:'feedback',id:'r8-feedback'}],
      ['admin', {type:'administrative_resource',kind:'feedback',id:'absent'}],
      ['limited', {type:'administrative_resource',kind:'feedback',id:'r8-feedback'}],
      ['admin', {type:'administrative_resource',kind:'contact',id:support.requestId}],
      ['master:master', {type:'repayment',requestId:'repay'}],
      ['stranger:client', {type:'repayment',requestId:'repay'}],
    ];
    for (const [session, input] of cases) {
      const read = repository => query(repository, auth, h.clock, session, input, h.ports);
      const expected = await read({read:() => seed.read()});
      const repo = new D1AtomicRepository(db);
      for (const phase of ['cold','warm']) {
        entries = [];
        const start = performance.now();
        const actual = await read(repo);
        const elapsedMs = Math.round((performance.now()-start)*100)/100;
        const flat = entries.flat();
        const metric = name => flat.reduce((sum,{row}) => {
          assert.ok(Number.isSafeInteger(row.meta?.[name]), name);
          return sum + row.meta[name];
        },0);
        assert.deepEqual(actual, expected, `${session}/${input.type}/${phase}`);
        assert.ok(flat.every(({sql}) => /^(SELECT|WITH)\b/i.test(sql.trim())));
        const rowsWritten = metric('rows_written');
        assert.equal(rowsWritten, 0);
        console.log(JSON.stringify({profile:'r8-operational',history,session,input,phase,elapsedMs,http:0,
          batches:entries.length,statements:flat.length,rowsRead:metric('rows_read'),rowsWritten,
          payloadBytes:flat.reduce((sum,{row}) => sum+Buffer.byteLength(JSON.stringify(row.results)),0),
          sql:entries.map(batch => batch.map(({sql,args})=>({sql,args}))),remoteD1Certified:false}));
      }
    }
    assert.equal(await seed.admittedRevision(), revision);
  });
}
