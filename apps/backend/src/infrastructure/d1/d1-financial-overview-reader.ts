import type { CoreState } from '../../application/ports.js';
import type { Database } from './d1-atomic-repository.js';
import type { Table } from './d1-projection.js';
import { readAdmittedQueryProjection } from './d1-query-projection.js';

/** Operational aggregates consulted by financialOverview and by the canonical
 * validators it invokes (jobById, settlementById, repaymentById, debtView,
 * receiptNumbers, repaymentInstructions, requirePurgedContent). Reference,
 * delivery, retention and retention-origin projections are deliberately not
 * loaded: none of those consumers reads them. The complete event journal is
 * always loaded because every historical/contradictory instruction proof,
 * receipt number, threshold, link, repayment agreement and method history is
 * validated globally; filtering it by indexed keys can hide a proof that is
 * reachable only through proof.binding. */
const loadedTables = [
  'users', 'user_identities', 'policies',
  'jobs', 'job_financials', 'payment_operations', 'offers',
  'financial_obligations', 'transfer_attempts',
  'debt_repayments', 'master_finance', 'threshold_history', 'ledger_entries',
  'resolution_cases', 'chat_threads', 'chat_messages',
] as const satisfies readonly Table[];

const optionalTables = ['chat_content_purges', 'saved_translations'] as const satisfies readonly Table[];

/** Entire required aggregates and the original physical event ordering,
 * from one admitted batch. Reuse the repository's existing schema discovery. */
export async function readFinancialOverviewState(db: Database, present: ReadonlySet<string>): Promise<CoreState> {
  return readAdmittedQueryProjection(db, [...loadedTables, ...optionalTables.filter(table => present.has(table))],present.has('event_scope'));
}
