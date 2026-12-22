import { createHash, randomBytes } from 'node:crypto';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';
import { assertD1Row } from '../dist/infrastructure/d1/d1-limits.js';
import { pack, unpack } from '../dist/infrastructure/d1/d1-codec.js';
import { event, success } from '../dist/domain/core.js';
import { effectivePolicy, retentionFact } from '../dist/domain/policy.js';
import { registerRetention } from '../dist/application/invariants.js';

// Test-only extension: its row CAS and the existing append-only audit commit in
// one D1 batch. The accepted production repository and migration are unchanged.
class AuthorityCommit extends D1AtomicRepository {
  constructor(db, statement) { super(db); this.statement = statement; }
  diff(before, after) { return [...super.diff(before, after), this.statement]; }
}

export class PersistentAdministrativeState {
  constructor(db, namespace, configuration, clock) {
    if (typeof namespace !== 'string' || !/^[a-z0-9-]{1,64}$/.test(namespace)) throw new Error('Invalid administrative authority configuration');
    this.db = db; this.namespace = namespace; this.configuration = pack(configuration); this.clock = clock;
    this.legacyConfiguration = configuration.sessionSeconds === null ? pack({ ...configuration, sessionSeconds: 3600 }) : null;
    this.key = `fixture-admin:${namespace}`; this.repository = new D1AtomicRepository(db);
  }
  async load() {
    try {
      const result = await this.db.batch([this.db.prepare('SELECT value_payload,revision FROM infrastructure_settings WHERE setting_key=?').bind(this.key)]);
      if (result.length !== 1 || !result[0].success || result[0].results.length > 1) throw new Error();
      const row = result[0].results[0];
      if (!row) {
        const state = await this.repository.read();
        if (state.events.some(item => item.facts.authorityNamespace === this.namespace)) throw new Error();
        return { revision: 0, state: null };
      }
      if (!Number.isSafeInteger(row.revision) || row.revision < 1 || typeof row.value_payload !== 'string' || row.value_payload.length > 1024 * 1024) throw new Error();
      const value = unpack(row.value_payload);
      if (!value || Object.keys(value).length !== 3 || value.version !== 1 || value.configuration !== this.configuration && value.configuration !== this.legacyConfiguration || !value.state) throw new Error();
      return { revision: row.revision, state: value.state };
    } catch { throw new Error('Administrative authority unavailable'); }
  }
  async commit(revision, state, audits) {
    if (audits.length < 1 || audits.length > 64) throw new Error('Administrative authority unavailable');
    const payload = pack({ version: 1, configuration: this.configuration, state }), next = revision + 1;
    assertD1Row({ setting_key: this.key, value_payload: payload, revision: next });
    // A failed row version deliberately aborts the entire batch, including audit
    // and repository receipt. No process-local lock is a cross-instance guard.
    const statement = this.db.prepare("INSERT INTO infrastructure_settings(setting_key,value_payload,revision) VALUES(?,CASE WHEN COALESCE((SELECT revision FROM infrastructure_settings WHERE setting_key=?),0)=? THEN ? ELSE json('invalid authority revision') END,?) ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=excluded.revision")
      .bind(this.key, this.key, revision, payload, next);
    const repository = new AuthorityCommit(this.db, statement), operationId = `authority:${randomBytes(24).toString('hex')}`;
    const signature = createHash('sha256').update(payload).digest('hex'), now = this.clock.now();
    const result = await repository.transact(operationId, 'controlled-authority:admin', signature, 'return', current => {
      const policy = effectivePolicy(current.policies, now, current.events);
      for (const audit of audits) {
        const source = event({ actor: audit.actor, now, operationId }, 'operation:administrative_access', audit.userId, [],
          { action: audit.action, ...audit.fields, authorityNamespace: this.namespace });
        const fact = retentionFact('audit', now, 'recorded', policy, this.clock), id = `audit:${source.id}`;
        registerRetention(current, id, fact); current.events.push({ ...source, policyVersion: policy.version, retentions: [{ id, fact }] });
      }
      return success(undefined);
    });
    if (!result.ok) throw new Error('Administrative authority unavailable');
    return next;
  }
}
