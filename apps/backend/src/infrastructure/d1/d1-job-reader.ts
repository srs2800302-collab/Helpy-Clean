import type { CoreState } from '../../application/ports.js';
import { assertRequestActive } from '../request-execution-context.js';
import { admittedRepositoryMetadata, repositoryMetadataSql, RepositoryError } from './d1-atomic-repository.js';
import type { Database, Statement } from './d1-atomic-repository.js';
import { materialize, stateTables } from './d1-projection.js';
import type { Projection, Row, Table } from './d1-projection.js';
import type { D1Value } from './d1-limits.js';

export interface JobReadRequest {
  readonly jobId: string;
  /** Authenticated account served by the request; omitted for the guest publication lookup. */
  readonly actorId?: string;
}

export interface HistoryReadRequest {
  readonly actorId: string;
  readonly role: 'client' | 'master';
}

/**
 * Read-only aggregate for the `job` query.
 *
 * The canonical `jobForParticipant`/`view` path reads the target job, every
 * offer of that job (with its chat and complete message history), the target
 * ledger/payout/resolution records, all policies and the complete immutable
 * event journal. Cross-job links, policy provenance, payment proofs, chat
 * purges, timers and completion evidence are validated against that journal,
 * so it is loaded in full and with its original sequence: a filtered or
 * renumbered journal could hide a contradictory proof. Unrelated jobs,
 * catalogues, support, preferences, deliveries, retention and unrelated
 * financial aggregates are not loaded.
 *
 * This is not a transaction snapshot and must never be used for writes.
 */
export function readJobState(db: Database, present: ReadonlySet<string>, request: JobReadRequest): Promise<CoreState> {
  return readScope(db, present, { kind: 'job', ...request });
}

/**
 * Read-only aggregate for the `history` query.
 *
 * `completedJobs` reconciles every saved completed job with the complete
 * completion journal and `orderHistory` reconciles the actor's hidden history
 * with its hide events. That inventory is global over jobs, so all jobs and
 * their dependent projections are read; only reference/support/notification/
 * retention aggregates that no history consumer touches are omitted. The
 * journal, policies and receipt basis stay complete for the same reasons as
 * the job aggregate.
 */
export function readHistoryState(db: Database, present: ReadonlySet<string>, request: HistoryReadRequest): Promise<CoreState> {
  return readScope(db, present, { kind: 'history', ...request });
}

type ScopeRequest = ({ kind: 'job' } & JobReadRequest) | ({ kind: 'history' } & HistoryReadRequest);

async function readScope(db: Database, present: ReadonlySet<string>, request: ScopeRequest): Promise<CoreState> {
  try {
    await assertRequestActive();
    const history = request.kind === 'history';
    // History needs the complete job inventory; a single job needs its own row,
    // its linked row and any row that links to it (both directions are checked).
    const jobPredicate = history ? '1=1' : 'job_id=? OR linked_job_id=? OR job_id IN (SELECT linked_job_id FROM jobs WHERE job_id=?)';
    const jobArgs: D1Value[] = history ? [] : [request.jobId, request.jobId, request.jobId];
    const jobIds = `SELECT job_id FROM jobs WHERE ${jobPredicate}`;
    const threadPredicate = `chat_id IN (SELECT chat_id FROM offers WHERE job_id IN (${jobIds})) OR ` +
      `chat_id IN (SELECT selected_chat_id FROM jobs WHERE (${jobPredicate}) AND selected_chat_id IS NOT NULL)`;
    const threadIds = `SELECT chat_id FROM chat_threads WHERE ${threadPredicate}`;
    const threadArgs: D1Value[] = [...jobArgs, ...jobArgs];

    const statements: Statement[] = [db.prepare(repositoryMetadataSql)];
    const tables: Table[] = [];
    const add = (table: Table, sql: string, values: readonly D1Value[] = []) => {
      tables.push(table);
      statements.push(values.length ? db.prepare(sql).bind(...values) : db.prepare(sql));
    };

    add('policies', 'SELECT * FROM policies');
    if(history&&present.has('event_scope')){
      // The full completion inventory is shared by all pages. Read each base
      // table once rather than rebuilding completion roots for each projection.
      for(const table of ['users','user_identities','jobs','job_financials','offers','payment_operations',
        'chat_threads','chat_messages','chat_content_purges','saved_translations','resolution_cases',
        'financial_obligations','transfer_attempts','ledger_entries'] as const)add(table,`SELECT * FROM ${table}`);
    }else{
    if (history) {
      // Every job is materialized and every completed one can be projected to
      // its actor, so the whole account directory is part of this aggregate.
      add('users', 'SELECT * FROM users');
      add('user_identities', 'SELECT * FROM user_identities');
    } else {
      const userPredicate = (request.actorId === undefined ? '' : 'user_id=? OR ') +
        `user_id IN (SELECT client_id FROM jobs WHERE ${jobPredicate}) OR ` +
        `user_id IN (SELECT master_id FROM offers WHERE job_id IN (${jobIds}))`;
      const userArgs: D1Value[] = request.actorId === undefined ? [...jobArgs, ...jobArgs] : [request.actorId, ...jobArgs, ...jobArgs];
      add('users', `SELECT * FROM users WHERE ${userPredicate}`, userArgs);
      add('user_identities', `SELECT * FROM user_identities WHERE user_id IN (SELECT user_id FROM users WHERE ${userPredicate})`, userArgs);
    }
    add('jobs', `SELECT * FROM jobs WHERE ${jobPredicate}`, jobArgs);
    add('job_financials', `SELECT * FROM job_financials WHERE job_id IN (${jobIds})`, jobArgs);
    add('offers', `SELECT * FROM offers WHERE job_id IN (${jobIds})`, jobArgs);
    add('payment_operations', `SELECT * FROM payment_operations WHERE job_id IN (${jobIds})`, jobArgs);
    add('chat_threads', `SELECT * FROM chat_threads WHERE ${threadPredicate}`, threadArgs);
    add('chat_messages', `SELECT * FROM chat_messages WHERE chat_id IN (${threadIds})`, threadArgs);
    if (present.has('chat_content_purges')) add('chat_content_purges', `SELECT * FROM chat_content_purges WHERE chat_id IN (${threadIds})`, threadArgs);
    if (present.has('saved_translations')) add('saved_translations',
      `SELECT * FROM saved_translations WHERE message_id IN (SELECT message_id FROM chat_messages WHERE chat_id IN (${threadIds}))`,
      threadArgs);
    add('resolution_cases', `SELECT * FROM resolution_cases WHERE case_id IN (SELECT resolution_id FROM jobs WHERE (${jobPredicate}) AND resolution_id IS NOT NULL)`, jobArgs);
    add('financial_obligations', `SELECT * FROM financial_obligations WHERE job_id IN (${jobIds})`, jobArgs);
    add('transfer_attempts', `SELECT * FROM transfer_attempts WHERE obligation_id IN (SELECT obligation_id FROM financial_obligations WHERE job_id IN (${jobIds}))`, jobArgs);
    if (history) add('ledger_entries', 'SELECT * FROM ledger_entries');
    else {
      const commission = `commission:${request.jobId}`, recovery = `recovery:${request.jobId}`;
      add('ledger_entries', 'SELECT * FROM ledger_entries WHERE ledger_id IN (?,?) OR basis IN (?,?)', [commission, recovery, commission, recovery]);
    }
    }
    // materialize() reconciles every receive_repayment proof in the complete
    // journal against its receipt projection; omitting a receipt would turn a
    // successful full read into a false RepositoryUnavailable here.
    add('debt_repayments', 'SELECT * FROM debt_repayments WHERE receipt_id IS NOT NULL');
    if (history) add('hidden_history', 'SELECT * FROM hidden_history WHERE user_id=? AND role=?', [request.actorId, request.role]);
    // Complete journal, original physical order. materialize() (not the
    // renumbering event-window materializer) keeps sequence gaps observable.
    add('domain_events', 'SELECT * FROM domain_events ORDER BY event_sequence');

    const result = await db.batch(statements);
    if (result.length !== statements.length || result.some(row => !row.success)) throw new RepositoryError();
    admittedRepositoryMetadata(result[0]!.results, db);
    const rows = Object.fromEntries(stateTables.map(table => [table, [] as Row[]])) as Projection;
    tables.forEach((table, index) => { rows[table] = result[index + 1]!.results.map(row => ({ ...row })); });
    return materialize(rows);
  } catch (error) {
    if (error instanceof RepositoryError) throw error;
    throw new RepositoryError();
  }
}
