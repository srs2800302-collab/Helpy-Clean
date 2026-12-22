import { harness } from './f2-harness.mjs';
import { scope } from './f2-fixtures.mjs';

function draft(h, jobId) {
  const items = structuredClone([scope(h.fixture)]);
  for (const item of items) for (const [key, ids] of Object.entries(item.photos)) item.photos[key] = ids.map(id => `${jobId}:${id}`);
  return { items, cep: 1000n, publicAddress: 'SYNTHETIC PUBLIC DISTRICT STREET', address: 'SYNTHETIC PRIVATE ADDRESS', point: { latitude: 13.7, longitude: 100.5 }, details: { building: 'SYNTHETIC BUILDING' } };
}

async function newJob(h, clientId, jobId) {
  await h.ok(`${clientId}:client`, { type: 'new_job', id: jobId, draft: draft(h, jobId) });
  await h.ok(`${clientId}:client`, { type: 'publish_job', jobId });
}

async function completedJob(h, clientId, masterId, jobId, incoming) {
  await newJob(h, clientId, jobId);
  const chatId = `chat:${jobId}:${masterId}`;
  await h.ok(`${masterId}:master`, { type: 'initial_offer', jobId, id: `offer:${jobId}:${masterId}`, chatId });
  if (incoming) await h.ok(`${masterId}:master`, { type: 'message', id: `incoming:${jobId}`, chatId, original: `Synthetic ${jobId}`, photoIds: [], sender: 'user' });
  const amount = h.repository.state.jobs[jobId].offers[masterId].initialPrice;
  await h.ok(`${masterId}:master`, { type: 'final_application', jobId, masterId, confirmed: true, amount, recipientId: clientId });
  await h.ok(`${clientId}:client`, { type: 'select_master', jobId, masterId, confirmed: true, amount });
  await h.ok(`${clientId}:client`, { type: 'cash', jobId });
  await h.ok(`${clientId}:client`, { type: 'accept_work', jobId, accepted: true, explanation: '' });
  await h.ok(`${masterId}:master`, { type: 'complete', jobId });
}

async function contact(h, userId, suffix, adminReplies = 1, close = false) {
  const requestId = `request-${suffix}`, chatId = `support-${suffix}`;
  await h.ok(`${userId}:client`, { type: 'request_support', id: requestId, reason: `Synthetic ${suffix} request`, photoIds: [], attachmentSetId: null });
  await h.ok('admin', { type: 'support', id: chatId, userId, userRole: 'client', basis: 'contact', basisId: requestId });
  for (let i = 0; i < adminReplies; i++) await h.ok('admin', { type: 'message', chatId, id: `message-${suffix}-${i}`, original: `Synthetic ${suffix} reply ${i}`, photoIds: [], sender: 'helpy' });
  if (close) await h.ok('admin', { type: 'close_support', chatId });
  return { requestId, chatId };
}

export async function readStateFixture({ ownJobs = 0, unrelatedJobs = 0, unrelatedSupport = 0 } = {}) {
  const h = harness();
  await h.ok('admin', { type: 'threshold', masterId: 'master', amount: 10_000_000n });
  await h.ok('admin', { type: 'threshold', masterId: 'master2', amount: 10_000_000n });
  await h.published('job');
  await h.offer('job', 'master');
  await h.offer('job', 'master2');
  await h.message('master:master', 'Synthetic job reply', 'job', 'master');
  await h.message('master2:master', 'Synthetic competing reply', 'job', 'master2');
  await h.message('client:client', 'Synthetic client reply', 'job', 'master');
  await h.assigned('cash', 'job');
  await h.ok('client:client', { type: 'accept_work', jobId: 'job', accepted: true, explanation: '' });
  await h.ok('master:master', { type: 'complete', jobId: 'job' });

  const support = await contact(h, 'client', 'one', 2);
  await h.ok('client:client', { type: 'message', chatId: support.chatId, id: 'support-own', original: 'Synthetic support answer', photoIds: [], sender: 'user' });

  await h.ok('master:master', { type: 'request_repayment', id: 'repay', amount: 100n, confirmed: true });
  await h.ok('admin', { type: 'support', id: 'support-repay', userId: 'master', userRole: 'master', basis: 'repayment', basisId: 'repay' });
  await h.ok('admin', { type: 'message', chatId: 'support-repay', id: 'repay-message', original: 'Synthetic repayment reply', photoIds: [], sender: 'helpy' });
  await h.ok('admin', { type: 'agree_repayment', requestId: 'repay', amount: 100n, method: 'bank_transfer', agreementId: 'agreement' });
  await h.ok('admin', { type: 'receive_repayment', requestId: 'repay', masterId: 'master', amount: 100n, receiptId: 'receipt', agreementId: 'agreement', actuallyReceived: true, evidence: 'synthetic bank receipt' });

  await h.published('resjob');
  await h.offer('resjob', 'master');
  await h.assigned('cash', 'resjob');
  await h.ok('client:client', { type: 'cancel', jobId: 'resjob', id: 'cancel', reason: 'Synthetic stop', explanation: 'Before arrival', remainingWork: '', classification: 'ordinary', evidence: [], confirmed: true });
  await h.ok('master:master', { type: 'cancellation_response', jobId: 'resjob', workStopped: true, financialConsent: true, explanation: '' });
  const caseId = h.repository.state.jobs.resjob.resolutionId;
  await h.ok('admin', { type: 'support', id: 'support-resolution', userId: 'master', userRole: 'master', basis: 'resolution', basisId: caseId });
  await h.ok('admin', { type: 'message', chatId: 'support-resolution', id: 'resolution-message', original: 'Synthetic resolution reply', photoIds: [], sender: 'helpy' });

  const foreign = await contact(h, 'stranger', 'foreign', 1, true);
  await h.ok('admin', { type: 'inbox', id: 'notice-client', recipientId: 'client', original: 'Synthetic client notice' });
  await h.ok('admin', { type: 'inbox', id: 'notice-master', recipientId: 'master', original: 'Synthetic master notice' });
  const readSource = h.repository.state.events.find(event => event.type === 'chat_message' && event.subjectId === 'message-one-0').id;
  await h.ok('client:client', { type: 'mark_chat_read', chatId: support.chatId, messageIds: ['message-one-0'] });
  await h.ok('client:client', { type: 'mark_inbox_read', eventIds: [], inboxIds: ['notice-client'] });

  for (let i = 0; i < ownJobs; i++) await completedJob(h, 'client', 'master2', `own-${i}`, true);
  for (let i = 0; i < unrelatedJobs; i++) await completedJob(h, 'stranger', 'master2', `unrelated-${i}`, true);
  for (let i = 0; i < unrelatedSupport; i++) await contact(h, 'stranger', `unrelated-support-${i}`, 3, true);

  const published = h.repository.state.events.find(event => event.type === 'job_published' && event.facts?.jobId === 'resjob')?.id
    ?? h.repository.state.events.find(event => event.type === 'job_published').id;
  return { h, caseId, support, foreign, readSource, published };
}

export const readStateInputs = support => [
  { type: 'read_state', eventIds: [], inboxIds: [] },
  { type: 'read_state', eventIds: [], inboxIds: [], chatId: 'chat:job:master' },
  { type: 'read_state', eventIds: [], inboxIds: [], chatId: 'chat:job:master2' },
  { type: 'read_state', eventIds: [], inboxIds: [], chatId: support.chatId },
  { type: 'read_state', eventIds: [], inboxIds: [], chatId: 'support-repay' },
  { type: 'read_state', eventIds: [], inboxIds: [], chatId: 'support-resolution' },
  { type: 'read_state', eventIds: [], inboxIds: [], chatId: 'support-foreign' },
  { type: 'read_state', eventIds: [], inboxIds: [], chatId: 'missing-chat' },
];
