import type { CoreState } from '../../application/ports.js';
import type { ReadQuery } from '../../application/notification-read.js';
import type { Principal } from '../../domain/core.js';
import { assertRequestActive } from '../request-execution-context.js';
import { RepositoryError } from './d1-atomic-repository.js';
import type { Database } from './d1-atomic-repository.js';
import type { Table } from './d1-projection.js';
import { readScopedQueryProjection } from './d1-scoped-projection.js';

// Keep complete operational aggregates: threadById/jobById, receipt origins,
// support bases and purge evidence require these even for a global counter.
// The common projection reads the complete physical event journal exactly once.
// No per-actor CTE, repeated scope discovery or duplicated admission snapshot.
const tables = [
  'users', 'user_identities', 'policies', 'jobs', 'job_financials',
  'offers', 'payment_operations', 'financial_obligations', 'transfer_attempts',
  'ledger_entries', 'debt_repayments', 'resolution_cases', 'chat_threads',
  'chat_messages',
] as const satisfies readonly Table[];
const optional = ['support_attachment_sets', 'support_requests', 'saved_translations', 'chat_content_purges'] as const satisfies readonly Table[];

/** Reader for an informational projection, not a transaction base.
 * A future repository integration must pass its existing schema discovery. */
export function readReadStateProjection(db: Database, present: ReadonlySet<string>, actor: Principal): Promise<CoreState> {
  return readScopedQueryProjection(db, add => {
    for (const table of [...tables, ...optional.filter(table => present.has(table))]) add(table, `SELECT * FROM ${table}`);
    add('inbox_messages', 'SELECT * FROM inbox_messages WHERE recipient_id=?', [actor.userId]);
  });
}

/** Adapter for the existing isolated R6 comparison harness. Deliberately
 * performs the discovery on every call, so the profile charges its full cost.
 * No schema cache is introduced here and no production API uses this adapter. */
export class D1ReadStateReader {
  constructor(readonly db: Database) {}

  async readReadState(actor: Principal, _input: ReadQuery): Promise<CoreState> {
    try {
      await assertRequestActive();
      const result = await this.db.batch([this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN('support_attachment_sets','support_requests','saved_translations','chat_content_purges')")]);
      if (result.length !== 1 || !result[0]!.success || ![0, 2, 3, 4].includes(result[0]!.results.length)) throw new RepositoryError();
      const names = new Set<string>();
      for (const row of result[0]!.results) {
        if (typeof row.name !== 'string' || !(optional as readonly string[]).includes(row.name) || names.has(row.name)) throw new RepositoryError();
        names.add(row.name);
      }
      if (names.size && (!names.has('support_attachment_sets') || !names.has('support_requests'))) throw new RepositoryError();
      return await readReadStateProjection(this.db, names, actor);
    } catch { throw new RepositoryError(); }
  }
}

export function readReadState(db: Database, actor: Principal, input: ReadQuery): Promise<CoreState> {
  return new D1ReadStateReader(db).readReadState(actor, input);
}
