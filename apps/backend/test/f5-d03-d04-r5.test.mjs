import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { query } from '../dist/application/queries.js';
import { isApiQueryValue } from '@helpy/contracts';

const actors = ['client:client', 'master:master'];
const chatId = 'chat:job:master';
async function dialog(h, actor, id = chatId) {
  const result = await query(h.repository, h.ports.auth, h.clock, actor, { type: 'dialogs' }, h.ports);
  assert.equal(result.ok, true, result.error?.code);
  assert.ok(isApiQueryValue(result.value), 'Typed projection');
  const chat = result.value.dialogs.find(value => value.id === id);
  assert.ok(chat);
  return chat;
}

test('R5 both roles: true publication date, expired pending scheduler, and confirmed expiry closure', async () => {
  const h = harness(); await h.published(); await h.offer();
  const cycle = h.repository.state.jobs.job.cycles[0];
  assert.notEqual(cycle.publishedAt, cycle.countdown.deadline);
  for (const actor of actors) {
    const view = await dialog(h, actor);
    assert.equal(view.publishedAt, cycle.publishedAt);
    assert.equal(view.deadline, cycle.countdown.deadline);
    assert.equal(view.deadlineKind, 'publication');
    assert.equal(view.publicationProtected, false);
    assert.equal(view.closedByExpiry, false);
    assert.equal(view.canSend, true);
  }
  h.clock.value = cycle.countdown.deadline;
  for (const actor of actors) {
    const view = await dialog(h, actor);
    assert.equal(view.mode, 'temporary');
    assert.equal(view.closedByExpiry, false);
    assert.equal(view.canSend, false);
    assert.equal(view.canTerminate, false);
  }
  await h.ok('admin', { type: 'publication_deadline', jobId: 'job', cycleIndex: 0 });
  for (const actor of actors) {
    const view = await dialog(h, actor);
    assert.equal(view.mode, 'closed');
    assert.equal(view.closedByExpiry, true);
    assert.equal(view.canSend, false);
    assert.equal(view.canTerminate, false);
  }
});

test('R5 both roles: protected negotiation retains its publication, reminder and actual closure cause', async () => {
  const h = harness(); await h.published(); await h.offer(); await h.bilateral();
  const cycle = h.repository.state.jobs.job.cycles[0];
  const reminder = h.repository.state.threads[chatId].reminder.deadline;
  h.clock.value = cycle.countdown.deadline;
  await h.ok('admin', { type: 'publication_deadline', jobId: 'job', cycleIndex: 0 });
  for (const actor of actors) {
    const view = await dialog(h, actor);
    assert.equal(view.mode, 'temporary');
    assert.equal(view.publishedAt, cycle.publishedAt);
    assert.equal(view.publicationProtected, true);
    assert.equal(view.closedByExpiry, false);
    assert.equal(view.canSend, true);
    assert.equal(view.canTerminate, true);
    assert.equal(view.reminderAt, reminder);
  }
  await h.ok('admin', { type:'terminate_negotiation', jobId:'job', masterId:'master', confirmed:true, reason:'Reviewed negotiations' });
  for (const actor of actors) {
    const view = await dialog(h, actor);
    assert.equal(view.mode, 'closed');
    assert.equal(view.closedByExpiry, false);
  }
});

test('R5 working chat is not labelled expired or temporary', async () => {
  const h = harness(); await h.published(); await h.offer(); await h.assigned();
  for (const actor of actors) {
    const view = await dialog(h, actor);
    assert.equal(view.mode, 'working');
    assert.equal(view.publishedAt, null);
    assert.equal(view.deadline, null);
    assert.equal(view.publicationProtected, false);
    assert.equal(view.closedByExpiry, false);
    assert.equal(view.canSend, true);
  }
});
