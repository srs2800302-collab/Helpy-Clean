import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { LocalDatabase } from './f3-d1-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { DomainCore } from '../dist/application/domain-core.js';
import { query } from '../dist/application/queries.js';

const request = id => ({ type: 'request_repayment', id, amount: 100n, confirmed: true });

test('R50 D06 concurrent request IDs serialize to one active request; replay/reopen/page boundaries and accounts are independent', async t => {
  const h = harness(); await h.completed(); h.repository.state.debt.master2 = 300n;
  const db = new LocalDatabase(':memory:', { f5: true }); t.after(() => db.close());
  const repository = new D1AtomicRepository(db);
  assert.equal((await repository.transact('seed', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  const instances = [repository, new D1AtomicRepository(db)].map(repository => new DomainCore({ ...h.ports, repository }));
  const results = await Promise.all(Array.from({ length: 8 }, (_, index) => instances[index % 2].execute('master:master', `concurrent-${index}`, request(`request-${index}`))));
  assert.equal(results.filter(value => value.ok).length, 1);
  assert.ok(results.filter(value => !value.ok).every(value => value.error.code === 'Conflict'));
  const winner = results.findIndex(value => value.ok), id = `request-${winner}`;
  assert.equal((await instances[1].execute('master:master', `concurrent-${winner}`, request(id))).ok, true);
  const state = await repository.read();
  assert.equal(Object.keys(state.repayments).length, 1); assert.equal(Object.keys(state.threads).length, 1);
  assert.equal(state.debt.master, 300n);
  assert.equal(state.events.filter(event => event.type === 'debt_repayment_requested').length, 1);
  const page = await query(repository, h.ports.auth, h.clock, 'master:master', { type: 'financial_overview', masterId: null, cursor: 'zzzz', limit: 1 },h.ports);
  assert.equal(page.ok, true); assert.deepEqual(page.value.records, []); assert.equal(page.value.activeRepaymentId, id);
  const other = await query(repository, h.ports.auth, h.clock, 'master2:master', { type: 'financial_overview', masterId: null, cursor: null, limit: 1 },h.ports);
  assert.equal(other.value.activeRepaymentId, null);
  const restarted = new DomainCore({ ...h.ports, repository: new D1AtomicRepository(db) });
  assert.equal((await restarted.execute('master2:master', 'other-account', request('other'))).ok, true);
  assert.equal((await restarted.execute('master:master', 'restart-duplicate', request('duplicate'))).error.code, 'Conflict');
  assert.equal((await restarted.execute('admin', 'close', { type: 'close_repayment', requestId: id, reason: 'Master cancelled request' })).ok, true);
  assert.equal((await restarted.execute('master:master', 'after-close', request('new'))).ok, true);
  assert.equal((await repository.read()).debt.master, 300n);
  assert.deepEqual(db.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
});

test('R50 D06 agreed amount changes in the same request; partial/full receipts reopen only a positive balance without duplicate effects', async () => {
  const h = harness(); await h.completed();
  await h.ok('master:master', request('one'));
  await h.ok('admin', { type: 'support', id: 'repayment-chat', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'one' });
  await h.ok('admin', { type: 'agree_repayment', requestId: 'one', amount: 80n, method: 'cash', agreementId: 'a1' });
  await h.reject('master:master', request('duplicate'), 'Conflict');
  await h.ok('admin', { type: 'agree_repayment', requestId: 'one', amount: 100n, method: 'cash', agreementId: 'a2' });
  const receipt = { type: 'receive_repayment', requestId: 'one', masterId: 'master', amount: 100n, receiptId: 'receipt-one', agreementId: 'a2', actuallyReceived: true, evidence: '' };
  await h.ok('admin', receipt, 'receipt-once'); await h.ok('admin', receipt, 'receipt-once');
  assert.equal(h.repository.state.debt.master, 200n);
  await h.ok('master:master', request('two'));
  await h.ok('admin', { type: 'support', id: 'second-chat', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'two' });
  await h.ok('admin', { type: 'agree_repayment', requestId: 'two', amount: 200n, method: 'cash', agreementId: 'a3' });
  await h.ok('admin', { ...receipt, requestId: 'two', amount: 200n, receiptId: 'receipt-two', agreementId: 'a3' });
  await h.reject('master:master', request('zero-balance'), 'InvalidRepayment');
  assert.equal(h.repository.state.debt.master, 0n);
  assert.equal(Object.keys(h.repository.state.receipts).length, 2);
});

test('R50 D06 historical duplicate projections and proofs remain unchanged; every active legacy request must close before a new one', async () => {
  const h = harness(); await h.completed(); await h.ok('master:master', request('legacy-a'));
  const retained = h.repository.state.repayments['legacy-a'];
  // Synthetic pre-R50 state: preserve the first request and its original proof.
  delete h.repository.state.repayments['legacy-a'];
  await h.ok('master:master', request('legacy-b'));
  h.repository.state.repayments['legacy-a'] = retained;
  const before = structuredClone(h.repository.state);
  await h.reject('master:master', request('new'), 'Conflict');
  assert.deepEqual(h.repository.state, before);
  await h.ok('admin', { type: 'close_repayment', requestId: 'legacy-a', reason: 'Authorized legacy reconciliation' });
  await h.reject('master:master', request('new'), 'Conflict');
  await h.ok('admin', { type: 'close_repayment', requestId: 'legacy-b', reason: 'Authorized legacy reconciliation' });
  await h.ok('master:master', request('new'));
  assert.equal(h.repository.state.debt.master, before.debt.master);
  assert.deepEqual(h.repository.state.ledger, before.ledger);
  assert.deepEqual(h.repository.state.events.slice(0, before.events.length), before.events);
  assert.equal(h.repository.state.events.filter(event => event.type === 'operation:close_repayment').length, 2);
});
