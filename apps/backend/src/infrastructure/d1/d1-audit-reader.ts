import type { AuditReadState } from '../../application/audit-projection.js';
import { assertRequestActive } from '../request-execution-context.js';
import { admittedRepositoryMetadata, repositoryMetadataSql, RepositoryError } from './d1-atomic-repository.js';
import type { Database } from './d1-atomic-repository.js';
import { CodecError } from './d1-codec.js';
import { materialize, stateTables } from './d1-projection.js';
import type { Projection, Row, Table } from './d1-projection.js';

// The audit's operation selector is global. Policy, cancellation, repayment and
// delivery evidence may precede or follow the selected time window. Preserve
// the complete canonical event sequence; never page/reindex this evidence.
const auditTables = ['domain_events','policies','threshold_history','deliveries','debt_repayments'] as const satisfies readonly Table[];


/** One admitted D1 snapshot; read-only, with the original codec and evidence
 * validation. No job/catalog/chat/retention aggregates or account credentials
 * are materialized. Receipt rows are retained for receive_repayment proof
 * reconstruction performed by the canonical materializer.
 */
export async function readAuditState(db:Database):Promise<AuditReadState> {
  try {
    await assertRequestActive();
    const auditSql = [repositoryMetadataSql,
      ...auditTables.map(table => table === 'debt_repayments'
        ? 'SELECT * FROM debt_repayments WHERE receipt_id IS NOT NULL'
        : `SELECT * FROM ${table}`),
      'SELECT user_id,display_name FROM users',
      "SELECT COUNT(*) AS pending FROM resolution_cases WHERE status='admin_resolution_pending'",
    ];
    const result = await db.batch(auditSql.map(sql => db.prepare(sql)));
    if(result.length !== auditSql.length || result.some(row => !row.success)) throw new CodecError();
    admittedRepositoryMetadata(result[0]!.results);
    const rows = Object.fromEntries(stateTables.map(table => [table,[] as Row[]])) as Projection;
    for(const [index,table] of auditTables.entries()) rows[table] = result[index+1]!.results;
    // materialize() checks physical positions against the canonical dense
    // sequence, unlike materializeEventScope(), which deliberately renumbers.
    const {events,policies,thresholdHistory,deliveries} = materialize(rows);
    const names = new Map<string,{displayName:string}>();
    for(const row of result[auditTables.length+1]!.results){
      if(typeof row.user_id !== 'string' || typeof row.display_name !== 'string' || names.has(row.user_id)) throw new CodecError();
      names.set(row.user_id,{displayName:row.display_name});
    }
    const counts = result[auditTables.length+2]!.results;
    const activeResolutionCases = counts[0]?.pending;
    if(counts.length !== 1 || typeof activeResolutionCases !== 'number' || !Number.isSafeInteger(activeResolutionCases) || activeResolutionCases < 0) throw new CodecError();
    return {events,policies,thresholdHistory,deliveries,users:Object.fromEntries(names),activeResolutionCases};
  } catch { throw new RepositoryError(); }
}
