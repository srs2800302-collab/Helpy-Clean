import assert from 'node:assert/strict';
import test from 'node:test';
import { harness } from './f2-harness.mjs';
import { handleHttp } from '../dist/transport/http-handler.js';

for (const method of ['cash', 'card']) for (const response of [null, false, true]) {
  test(`F5 INT-04 RES-05 HTTP inspection acknowledges the case, not its cancellation: ${method}, response=${response}`, async () => {
    const h = harness(); await h.assigned(method);
    await h.ok('master:master', { type: 'cancel', jobId: 'job', id: 'distinct-cancellation-id', reason: 'Synthetic cancellation', explanation: 'Synthetic performed work', evidence: [], confirmed: true, classification: 'ordinary', remainingWork: 'Synthetic remaining work' });
    if (response !== null) await h.ok('client:client', { type: 'cancellation_response', jobId: 'job', workStopped: response, financialConsent: response, explanation: 'Synthetic client response', remainingWork: 'Synthetic client remaining work', evidence: [] });
    const caseId = h.repository.state.jobs.job.resolutionId;
    assert.notEqual(caseId, 'distinct-cancellation-id');
    const financial = structuredClone([h.repository.state.jobs, h.repository.state.ledger, h.repository.state.debt, h.repository.state.payouts, h.repository.state.obligations]);
    const request = { method: 'POST', path: '/api/v1/commands', headers: { authorization: 'Bearer admin', 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ operationId: 'inspection-original-operation', command: { type: 'inspect_resolution', caseId } })) };
    for (let replay = 0; replay < 2; replay++) {
      const actual = await handleHttp(request, { core: h.core, ports: h.ports });
      assert.equal(actual.status, 200);
      assert.deepEqual(actual.body, { ok: true, value: { kind: 'resolution_evidence', id: caseId } });
      assert.deepEqual([h.repository.state.jobs, h.repository.state.ledger, h.repository.state.debt, h.repository.state.payouts, h.repository.state.obligations], financial);
      assert.equal(h.repository.state.events.filter(event => event.type === 'resolution_inspected').length, 1);
    }
  });
}
