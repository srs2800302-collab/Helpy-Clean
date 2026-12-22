import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { query } from '../dist/application/queries.js';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { readStateFixture } from './p01-r6-read-state-fixture.mjs';

test('R7 selected dispatch: actual repository matches full reads and retains unselected paths', async t => {
  const { h, caseId } = await readStateFixture();
  await h.published('open-r7');
  await h.offer('open-r7', 'master');
  await h.reserved('pay-r7', 'master');
  await h.completed('card', 'paid-r7');
  await h.ok('admin', { type: 'feedback', id: 'fb-r7', original: 'Synthetic feedback' });
  await h.ok('admin', { type: 'inspect_resolution', caseId });
  const db = new LocalDatabase(':memory:', { f5: true });
  t.after(() => db.close());
  for (const name of ['0008_p01_transaction_background_indexes.sql', '0009_p01_addressed_work.sql'])
    db.sqlite.exec(readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8'));
  const repo = new D1AtomicRepository(db);
  assert.equal((await repo.transact('seed-r7-selected', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  await repo.read();
  const calls = [];
  for (const name of ['read','readInformationScope','readJob','readFinancialOverview','readChatHistory']) {
    const original = repo[name].bind(repo);
    repo[name] = (...args) => { calls.push(name); return original(...args); };
  }
  const cases = [
    ['', {type:'public_jobs'}, 'readInformationScope'],
    ['master:master', {type:'feed'}, 'readInformationScope'],
    ['client:client', {type:'payment',jobId:'pay-r7'}, 'readJob'],
    ['master:master', {type:'payout',jobId:'paid-r7'}, 'readJob'],
    ['master:master', {type:'debt',masterId:'master'}, 'readInformationScope'],
    ['client:client', {type:'cash_availability',masterId:'master'}, 'readInformationScope'],
    ['master:master', {type:'repayment',requestId:'repay'}, 'readInformationScope'],
    ['admin', {type:'administrative_resource',kind:'job',id:'resjob'}, 'readJob'],
    ['admin', {type:'administrative_resource',kind:'repayment',id:'repay'}, 'readFinancialOverview'],
    ['admin', {type:'administrative_resource',kind:'contact',id:'request-one'}, 'readInformationScope'],
    ['admin', {type:'administrative_resource',kind:'feedback',id:'fb-r7'}, 'readInformationScope'],
    ['admin', {type:'administrative_resource',kind:'resolution',id:caseId}, 'readInformationScope'],
    ['admin', {type:'administrative_resource',kind:'support',id:'support-one'}, 'read'],
    ['master:master', {type:'reputation',masterId:'master'}, 'read'],
  ];
  const changes = db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes;
  for (const [session, input, path] of cases) {
    const expected = await query({read:()=>repo.read()},h.ports.auth,h.clock,session,input,h.ports);
    calls.length = 0;
    const actual = await query(repo,h.ports.auth,h.clock,session,input,h.ports);
    assert.deepEqual(actual,expected,`${session}/${input.type}/${input.kind??''}`);
    assert.deepEqual(calls,[path],`${session}/${input.type}/${input.kind??''} dispatch`);
  }
  assert.equal(db.sqlite.prepare('SELECT TOTAL_CHANGES() AS changes').get().changes,changes);
});
