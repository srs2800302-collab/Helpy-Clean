import type { CoreState } from '../../application/ports.js';
import type { Database } from './d1-atomic-repository.js';
import type { Table } from './d1-projection.js';
import { readScopedQueryProjection } from './d1-scoped-projection.js';
import {targetSources} from './d1-target-projection.js';

/** Read complete selected aggregates and the original canonical journal in one
 * admitted batch. Only for informational queries, never a transaction base. */
export function readAdmittedQueryProjection(db: Database, aggregates: readonly Exclude<Table, 'domain_events'>[],target=false): Promise<CoreState> {
  return readScopedQueryProjection(db, add => {
    for (const table of aggregates) add(table, `SELECT * FROM ${target?targetSources[table]??table:table}`);
  });
}
