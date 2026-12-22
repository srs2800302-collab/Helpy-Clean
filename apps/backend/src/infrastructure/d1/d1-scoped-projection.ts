import type { CoreState } from '../../application/ports.js';
import { assertRequestActive } from '../request-execution-context.js';
import { admittedRepositoryMetadata, repositoryMetadataSql, RepositoryError } from './d1-atomic-repository.js';
import type { Database, Statement } from './d1-atomic-repository.js';
import { materialize, materializeEventScope, stateTables } from './d1-projection.js';
import type { Projection, Row, Table } from './d1-projection.js';
import type { D1Value } from './d1-limits.js';

export type AddStatement = (table: Exclude<Table,'domain_events'>, sql: string, values?: readonly D1Value[]) => void;
type EventSelection = { readonly where: string; readonly values: readonly D1Value[] };

export function queryAdmissionEvents(userId?: string): EventSelection {
  const policy = "type='operation:publish_policy'";
  // Use the canonical context (or the independently indexed actor operand),
  // not a derived lookup that could hide a contradictory account event.
  const contextUser = "(SELECT json_extract(f.value,'$[1][1]') FROM json_each(CASE WHEN json_valid(context_payload) THEN context_payload END,'$.value[1]') f WHERE json_extract(f.value,'$[0]')='userId')";
  return userId === undefined ? {where:policy,values:[]} : {
    where:`${policy} OR (type IN ('operation:login','operation:recover','operation:profile','operation:activate','operation:locale','operation:bind_contact') AND (${contextUser}=? OR actor_id=?))`,
    values:[userId,userId],
  };
}

/**
 * Materialize a read-only aggregate from caller-selected rows.
 *
 * This is the same loading and evidence-checking mechanism as the accepted
 * query readers: one D1 batch, shared repository admission, and the canonical
 * decoder. A caller selecting only related evidence must keep every positive
 * and contradictory candidate for the consumer, not just its expected proofs.
 * Selected events keep their relative physical order; full reads still require
 * a dense journal. Neither mode is a transaction base.
 */
export async function readScopedQueryProjection(db: Database, build: (add: AddStatement) => void, events?: EventSelection): Promise<CoreState> {
  try {
    await assertRequestActive();
    const statements: Statement[] = [db.prepare(repositoryMetadataSql)];
    const tables: Table[] = [];
    const add = (table: Table, sql: string, values: readonly D1Value[] = []) => {
      tables.push(table);
      statements.push(values.length ? db.prepare(sql).bind(...values) : db.prepare(sql));
    };
    build(add);
    add('domain_events', `SELECT * FROM domain_events${events ? ` WHERE ${events.where}` : ''} ORDER BY event_sequence`, events?.values);
    const result = await db.batch(statements);
    if (result.length !== statements.length || result.some(row => !row.success)) throw new RepositoryError();
    admittedRepositoryMetadata(result[0]!.results, db);
    const rows = Object.fromEntries(stateTables.map(table => [table, [] as Row[]])) as Projection;
    tables.forEach((table, index) => { rows[table] = result[index + 1]!.results.map(row => ({ ...row })); });
    return events ? materializeEventScope(rows) : materialize(rows);
  } catch (error) {
    if (error instanceof RepositoryError) throw error;
    throw new RepositoryError();
  }
}
