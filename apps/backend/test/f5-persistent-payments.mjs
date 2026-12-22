import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { failure, success } from '../dist/domain/core.js';
import { sameFact } from '../dist/domain/provenance.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { persistentBucket } from './f5-persistent-media.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const normalized = operation => ({ ...operation, status: 'pending', reason: null });
const statuses = ['pending', 'unknown', 'success', 'failed'];
const anomalies = ['unexpected_receipt', 'reversal', 'chargeback'];

// Test-only, durable observable effects. No network, real bank or provider SDK.
export async function persistentPayments(directory) {
  const keys = await persistentBucket(path.join(directory, 'keys'), 'application/json');
  const instructions = await persistentBucket(path.join(directory, 'instructions'), 'application/json');
  const observations = await persistentBucket(path.join(directory, 'observations'), 'application/json');
  async function put(bucket, id, value) {
    const bytes = Buffer.from(pack(value)), signature = digest(bytes);
    try { await bucket.put(id, bytes, { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: 'application/json' }, customMetadata: { sourceSignature: signature } }); }
    catch { /* Only a confirmed identical saved object resolves an uncertain put. */ }
    const saved = await bucket.get(id);
    return !!saved && saved.customMetadata?.sourceSignature === signature && Buffer.from(await saved.arrayBuffer()).equals(bytes);
  }
  async function read(bucket, id) {
    const saved = await bucket.get(id); if (!saved) return null;
    const bytes = Buffer.from(await saved.arrayBuffer());
    if (digest(bytes) !== saved.customMetadata?.sourceSignature) throw new Error('Controlled payment storage unavailable');
    return unpack(bytes.toString('utf8'));
  }
  let secret = await read(keys, 'private-keys-v1');
  if (!secret) {
    await put(keys, 'private-keys-v1', { execution: randomBytes(32).toString('hex'), proof: randomBytes(32).toString('hex') });
    secret = await read(keys, 'private-keys-v1');
  }
  if (!secret || Object.keys(secret).length !== 2 || ![secret.execution, secret.proof].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) throw new Error('Controlled payment configuration unavailable');
  const proofKey = Buffer.from(secret.proof, 'hex');
  const providerId = 'isolated-f5-local-payments-v1';
  const reference = id => `synthetic:${digest(id)}`;
  const control = { initialStatus: 'success', dropNextReply: false, verified: true, available: true, capabilities: true };
  const proof = outcome => {
    const encoded = Buffer.from(pack(outcome)).toString('base64url');
    return `${encoded}.${createHmac('sha256', proofKey).update(encoded).digest('hex')}`;
  };
  async function latest(id) {
    let value = { status: 'pending', anomaly: null }, index = 0;
    for (; index < 64; index++) {
      const saved = await read(observations, `${id}:${index}`); if (!saved) break;
      if (!saved || Object.keys(saved).length !== 2 || !statuses.includes(saved.status) || saved.anomaly !== null && !anomalies.includes(saved.anomaly)) throw new Error('Controlled payment observation unavailable');
      value = saved;
    }
    if (index === 64) throw new Error('Controlled payment observation limit');
    return { value, index };
  }
  const port = {
    async repaymentAction(configuration){return control.capabilities&&['wallet','card'].includes(configuration.method)&&configuration.actionUrl===`https://payments.example.invalid/${configuration.method}`?success({method:configuration.method,revision:configuration.revision,actionUrl:configuration.actionUrl,available:true}):failure('RouteUnavailable');},
    async incomingRoute(route) { return success({ route, status: control.capabilities ? 'supported' : 'unsupported' }); },
    async capabilities(route) {
      return control.capabilities ? success({ providerId, route, kinds: ['payment', 'payout', 'refund', 'compensation'], idempotentCreate: true, lookupByKey: true, authenticatedOutcomes: true, requestSeconds: 5 }) : failure('RouteUnavailable');
    },
    async payoutDestination(masterId) { return success({ id: `synthetic-destination:${masterId}`, masterId, route: 'bank_transfer', verified: control.verified, available: control.available }); },
    async settlementDestination(obligation) {
      return success({ id: `synthetic-settlement:${obligation.sourcePaymentId}:${obligation.beneficiaryId}`, beneficiaryId: obligation.beneficiaryId,
        route: 'bank_transfer', verified: control.verified, available: control.available, sourcePaymentId: obligation.sourcePaymentId });
    },
    async verifyOutcome(value) {
      try {
        if (typeof value !== 'string' || value.length > 16384) return failure('ProviderConflict');
        const parts = value.split('.'); if (parts.length !== 2 || !/^[a-f0-9]{64}$/.test(parts[1])) return failure('ProviderConflict');
        const expected = createHmac('sha256', proofKey).update(parts[0]).digest();
        if (!timingSafeEqual(expected, Buffer.from(parts[1], 'hex'))) return failure('ProviderConflict');
        return success(unpack(Buffer.from(parts[0], 'base64url').toString('utf8')));
      } catch { return failure('ProviderConflict'); }
    },
    async reconcile(operation, knownReference = null) {
      try {
        if (knownReference !== null && knownReference !== reference(operation.id)) return failure('ProviderConflict');
        const saved = await read(instructions, operation.id);
        if (!saved) return success({ state: 'absent', reference: null, proof: null, anomaly: null });
        if (!sameFact(saved, normalized(operation))) return failure('ProviderConflict');
        const { value } = await latest(operation.id);
        if (value.anomaly) return success({ state: 'blocked', reference: reference(operation.id), proof: null, anomaly: value.anomaly });
        return success({ state: 'found', reference: reference(operation.id), anomaly: null, proof: proof({ operationId: operation.id, binding: saved.binding,
          amount: saved.amount, currency: saved.currency, status: value.status, ...(value.status === 'failed' ? { reason: 'unavailable' } : {}) }) });
      } catch { return failure('PaymentOutcomeUnknown'); }
    },
    async dispatch(operation) {
      try {
        if (!statuses.includes(control.initialStatus)) return failure('InvalidConfiguration');
        if (!await put(instructions, operation.id, normalized(operation))) return failure('ProviderConflict');
        // The instruction is the effect. A missing result after a crash stays pending.
        if (!(await latest(operation.id)).index) await put(observations, `${operation.id}:0`, { status: control.initialStatus, anomaly: null });
        if (control.dropNextReply) { control.dropNextReply = false; return failure('PaymentOutcomeUnknown'); }
        return port.reconcile(operation);
      } catch { return failure('PaymentOutcomeUnknown'); }
    },
  };
  return { port, executionKey: secret.execution, control,
    async setOutcome(operationId, status, anomaly = null) {
      if (!statuses.includes(status) || anomaly !== null && !anomalies.includes(anomaly)) return failure('ProviderConflict');
      if (!await read(instructions, operationId)) return failure('NotFound');
      const previous = await latest(operationId), next = { status, anomaly };
      if (sameFact(previous.value, next)) return success(undefined);
      if (previous.value.anomaly || ['success', 'failed'].includes(previous.value.status) && (status !== previous.value.status || !anomaly)) return failure('ProviderConflict');
      return await put(observations, `${operationId}:${previous.index}`, next) ? success(undefined) : failure('ProviderConflict');
    },
  };
}
