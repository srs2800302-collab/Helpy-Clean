import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { isApiQueryValue } from '@helpy/contracts';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { handleHttp } from '../dist/transport/http-handler.js';
import { harness } from './f2-harness.mjs';

const configPath = new URL('../wrangler.jsonc', import.meta.url).pathname;
const migrations = new URL('../migrations/', import.meta.url);
const readState = { type: 'read_state', inboxIds: [], eventIds: [] };
const supportReads = ['configuration', 'support_requests', 'dialogs'];

// Replay the Flutter Support route's request schedule through the real HTTP
// handler; D1 instrumentation reads workerd metadata, not SELECT result size.
for (const [history, extra] of [['small', 0], ['expanded', 8]]) {
  test(`R6 A3 Support HTTP / workerd D1 cycle: ${history}`, async t => {
    const h = harness();
    await h.completed('card');
    for (let i = 0; i < extra; i++) await h.completed('card', `extra-${i}`);
    await h.ok('client:client', { type:'request_support', id:'contact', reason:'Synthetic', photoIds:[], attachmentSetId:null });
    await h.ok('admin', { type:'support', id:'support-chat', userId:'client', userRole:'client', basis:'contact', basisId:'contact' });
    const platform = await getPlatformProxy({ configPath, persist:false, remoteBindings:false, envFiles:[] });
    t.after(() => platform.dispose());
    const raw = platform.env.DB;
    for (const name of (await readdir(migrations)).filter(name => name.endsWith('.sql')).sort()) {
      const sql = unstable_splitSqlQuery(await readFile(new URL(name, migrations), 'utf8'));
      assert.ok((await raw.batch(sql.map(source => raw.prepare(source)))).every(row => row.success));
    }
    let active;
    const db = {
      prepare: raw.prepare.bind(raw),
      async batch(statements) {
        const rows = await raw.batch(statements);
        if (active) for (const row of rows) {
          for (const field of ['rows_read', 'rows_written']) {
            assert.ok(Number.isSafeInteger(row.meta?.[field]), `missing D1 ${field}`);
            active[field] += row.meta[field];
          }
        }
        return rows;
      },
    };
    const repository = new D1AtomicRepository(db);
    // Keep the original R5 reader selection for the reference schedule.
    // The R6 side exercises the real integrated repository dispatch. All
    // unaffected methods (financial, support, configuration, admission) keep
    // their existing implementation. This is a controlled comparison of
    // schedules and reader selection on one fixture, not a second R5 binary.
    const r5FullReaders = new Set(['readNotificationState', 'readDialogs', 'readPlatformInbox']);
    const r5Repository = new Proxy(repository, {
      get(target, key) {
        if (r5FullReaders.has(key)) return undefined;
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const portsByMode = {
      R5: { ...h.ports, repository: r5Repository },
      R6: { ...h.ports, repository },
    };
    const stages = [structuredClone(h.repository.state)];
    await h.ok('master:master', { type:'preferences', preference:{userId:'master', role:'master', eventTypes:[], channels:[], soundRequested:false} });
    stages.push(structuredClone(h.repository.state));
    await h.ok('admin', { type:'message', chatId:'support-chat', id:'answer', original:'Synthetic reply', photoIds:[], sender:'helpy' });
    stages.push(structuredClone(h.repository.state));
    const store = async (id, value) => {
      assert.equal((await repository.transact(id, 'fixture', id, 'return', state => {
        Object.assign(state, structuredClone(value));
        return {ok:true,value:null};
      })).ok, true);
    };
    await store('initial', stages[0]);

    const modes = ['R5', 'R6'];
    const stats = Object.fromEntries(modes.map(mode => [mode, {http:0, rows_read:0, rows_written:0, queries:{}}]));
    const visible = {};
    async function request(mode, query) {
      active = stats[mode];
      active.http++;
      active.queries[query.type] = (active.queries[query.type] ?? 0) + 1;
      try {
        const response = await handleHttp({ method:'POST', path:'/api/v1/queries', headers:{authorization:'Bearer client:client', 'content-type':'application/json'}, body:new TextEncoder().encode(JSON.stringify({query})) }, {ports:portsByMode[mode]});
        assert.equal(response.status, 200, JSON.stringify(response.body));
        assert.ok(isApiQueryValue(response.body.value));
        return response.body.value;
      } finally { active = undefined; }
    }
    async function full(mode) {
      visible[mode] = [];
      for (const type of supportReads) visible[mode].push(await request(mode, {type}));
    }
    for (const mode of modes) await full(mode); // Identical route entry.
    let after = 'g1', lastFull = 0;
    for (let tick = 1; tick <= 12; tick++) {
      if (tick === 3) await store('unrelated', stages[1]);
      if (tick === 5) await store('support-reply', stages[2]);
      for (const mode of modes) await request(mode, readState);
      await full('R5');
      const batch = await request('R6', {type:'addressed_updates', after});
      const relevant = batch.events.some(event => event.resource?.kind === 'contact' || event.resource?.kind === 'support' && event.type !== 'operation:mark_chat_read' || event.type === 'operation:publish_policy');
      assert.equal(relevant, tick === 5);
      if (after === 'g1' || relevant || tick - lastFull === 6) {
        await full('R6');
        lastFull = tick;
      } else {
        assert.deepEqual(await request('R6', {type:'configuration'}), visible.R6[0]);
      }
      after = batch.after;
      assert.deepEqual(visible.R6, visible.R5, `tick ${tick}`);
    }
    assert.ok(stats.R6.http < stats.R5.http);
    assert.ok(stats.R6.rows_read < stats.R5.rows_read);
    assert.equal(stats.R5.rows_written, 0);
    assert.equal(stats.R6.rows_written, 0);
    console.log(JSON.stringify({profile:'r6-combined-support', readerSelection:'R5-full-vs-R6-integrated', history, extra, ticks:12, ...stats, remoteD1Certified:false}));

    // Measure each Activity route independently; their leases don't cause
    // two simultaneous resources to appear in the foreground on Mobile.
    for (const [route, resource] of [
      ['client-finance', {type:'financial_overview', masterId:null, cursor:null, limit:20}],
      ['support-card', {type:'administrative_resource', kind:'support', id:'support-chat'}],
    ]) {
      for (const mode of modes) stats[mode] = {http:0, rows_read:0, rows_written:0, queries:{}};
      const initial = await request('R5', resource);
      assert.deepEqual(await request('R6', resource), initial);
      after = 'g1';
      lastFull = 0;
      for (let tick = 1; tick <= 12; tick++) {
        for (const mode of modes) await request(mode, readState);
        assert.deepEqual(await request('R5', resource), initial);
        const batch = await request('R6', {type:'addressed_updates', after});
        assert.deepEqual(batch.events, []);
        if (after === 'g1' || tick - lastFull === 6) {
          assert.deepEqual(await request('R6', resource), initial);
          lastFull = tick;
        }
        after = batch.after;
      }
      assert.equal(stats.R6.http, stats.R5.http + 2, 'tail and physical recovery checks count toward total HTTP');
      assert.ok(stats.R6.rows_read < stats.R5.rows_read);
      assert.equal(stats.R5.rows_written, 0);
      assert.equal(stats.R6.rows_written, 0);
      console.log(JSON.stringify({profile:'r6-combined-activity', readerSelection:'R5-full-vs-R6-integrated', route, history, extra, ticks:12, ...stats, remoteD1Certified:false}));
    }
  });
}
