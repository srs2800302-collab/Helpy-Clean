import type { CoreState } from '../../application/ports.js';
import type { Principal } from '../../domain/core.js';
import type { InboxFilter } from '../../application/platform-inbox.js';
import type { Database } from './d1-atomic-repository.js';
import type { Table } from './d1-projection.js';
import { readAdmittedQueryProjection } from './d1-query-projection.js';
import { readScopedQueryProjection } from './d1-scoped-projection.js';

// dialogs uses threadById/jobById, catalogByKey, repaymentById and account/policy
// admission. Preserve whole aggregates, linked jobs, sibling offers, historical
// catalogs and support bases, including purged content. Deliveries are not
// part of dialog availability, ordering or deadlines.
const tables = [
  'users', 'user_identities', 'policies',
  'jobs', 'job_financials', 'payment_operations', 'offers',
  'financial_obligations', 'transfer_attempts', 'ledger_entries',
  'debt_repayments', 'resolution_cases', 'chat_threads', 'chat_messages',
] as const satisfies readonly Table[];
const optional = ['support_attachment_sets', 'support_requests', 'saved_translations', 'chat_content_purges'] as const satisfies readonly Table[];
const catalogs = ['catalog_revisions', 'catalog_texts', 'catalog_items'] as const;

export function readDialogState(db: Database, present: ReadonlySet<string>, role?: Principal['role']): Promise<CoreState> {
  // Administrators see support dialogs only, even after reauthentication.
  // A resolution basis still needs its job evidence but never catalog labels.
  return readAdmittedQueryProjection(db, [...tables, ...(role === 'admin' ? [] : catalogs), ...optional.filter(table => present.has(table))]);
}

/** Permissions can change after the batch. Scope by the stable identity/role,
 * not the caller's initial permissions or administrative level. */
export function readPlatformInboxState(db: Database, present: ReadonlySet<string>, actor: Principal, input: InboxFilter): Promise<CoreState> {
  return readScopedQueryProjection(db, add => {
    for (const table of [...tables, ...catalogs, 'feedback' as const, ...optional.filter(table => present.has(table))]) add(table, `SELECT * FROM ${table}`);
    add('inbox_messages', 'SELECT * FROM inbox_messages WHERE recipient_id=?', [actor.userId]);
    if (input.audience === 'staff') add('deliveries', 'SELECT * FROM deliveries WHERE recipient_role=?', [actor.role]);
    else add('deliveries', 'SELECT * FROM deliveries WHERE recipient_role=? AND recipient_id=?', [actor.role, actor.userId]);
  });
}
