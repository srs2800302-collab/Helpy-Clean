import type { CoreState } from '../../application/ports.js';
import type { Database } from './d1-atomic-repository.js';
import { readScopedQueryProjection } from './d1-scoped-projection.js';

export interface PublicReadRequest {
  /** Authenticated master for `feed`; omitted for the anonymous listing. */
  readonly actorId?: string;
  /** `public_jobs` projects catalog editions; `feed` only publishes job scope. */
  readonly catalog: boolean;
}

/**
 * Read-only aggregate for `public_jobs` and `feed`.
 *
 * The listing examines every job and reconciles each accepting publication by
 * `jobById`: its client, every offer with its chat and complete message
 * history, its financial projection, resolution link and the publication and
 * cancellation timers. Those links, purges and proofs live in the complete
 * immutable journal, so it is loaded in full with its original numbering.
 * Only published jobs (plus a linked partner row, checked in both directions)
 * can enter that reconciliation; their dependents are restricted to exactly
 * those jobs. Catalogues are loaded only where the query projects their
 * editions (`public_jobs`), never for `feed`.
 *
 * Statements use joins instead of nested `IN` subqueries: the schema has few
 * secondary indexes, and a repeated nested scope would otherwise be rescanned
 * once per dependent statement.
 */
export function readPublicState(db: Database, present: ReadonlySet<string>, request: PublicReadRequest): Promise<CoreState> {
  const catalog = request.catalog, actorId = request.actorId;
  return readScopedQueryProjection(db, add => {
    const published = "SELECT job_id FROM jobs WHERE state='published'";
    const jobScope = `state='published' OR linked_job_id IN (${published})`;
    const readJobIds = `SELECT job_id FROM jobs WHERE ${jobScope}`;
    const userScope = `u.user_id IN (SELECT client_id FROM jobs WHERE state='published') OR ` +
      `u.user_id IN (SELECT DISTINCT o.master_id FROM offers o JOIN jobs j ON j.job_id=o.job_id WHERE j.state='published')` +
      (actorId === undefined ? '' : ' OR u.user_id=?');
    const userArgs = actorId === undefined ? [] : [actorId];

    if (catalog) {
      for (const table of ['catalog_revisions', 'catalog_texts', 'catalog_items'] as const) add(table, `SELECT * FROM ${table}`);
    }
    add('policies', 'SELECT * FROM policies');
    add('users', `SELECT * FROM users u WHERE ${userScope}`, userArgs);
    add('user_identities', `SELECT i.* FROM user_identities i WHERE i.user_id IN (SELECT u.user_id FROM users u WHERE ${userScope})`, userArgs);
    add('jobs', `SELECT * FROM jobs WHERE ${jobScope}`);
    add('job_financials', `SELECT * FROM job_financials WHERE job_id IN (${readJobIds})`);
    add('payment_operations', `SELECT * FROM payment_operations WHERE job_id IN (${readJobIds})`);
    add('offers', `SELECT * FROM offers WHERE EXISTS(SELECT 1 FROM jobs j WHERE j.job_id=offers.job_id AND j.state='published')`);
    add('chat_threads', `SELECT th.* FROM chat_threads th JOIN jobs j ON j.job_id=th.job_id WHERE j.state='published'`);
    add('chat_messages', `SELECT m.* FROM chat_messages m JOIN chat_threads th ON th.chat_id=m.chat_id JOIN jobs j ON j.job_id=th.job_id WHERE j.state='published'`);
    if (present.has('chat_content_purges')) add('chat_content_purges',
      `SELECT p.* FROM chat_content_purges p JOIN chat_threads th ON th.chat_id=p.chat_id JOIN jobs j ON j.job_id=th.job_id WHERE j.state='published'`);
    if (present.has('saved_translations')) add('saved_translations',
      `SELECT s.* FROM saved_translations s JOIN chat_messages m ON m.message_id=s.message_id JOIN chat_threads th ON th.chat_id=m.chat_id JOIN jobs j ON j.job_id=th.job_id WHERE j.state='published'`);
    add('resolution_cases', `SELECT c.* FROM resolution_cases c JOIN jobs j ON j.resolution_id=c.case_id WHERE j.state='published'`);
    add('financial_obligations', `SELECT o.* FROM financial_obligations o JOIN jobs j ON j.job_id=o.job_id WHERE j.state='published'`);
    add('transfer_attempts', `SELECT a.* FROM transfer_attempts a JOIN financial_obligations o ON o.obligation_id=a.obligation_id JOIN jobs j ON j.job_id=o.job_id WHERE j.state='published'`);
    // materialize() reconciles every receive_repayment proof in the complete
    // journal against its receipt projection; omitting one would turn a
    // successful full read into a false RepositoryUnavailable.
    add('debt_repayments', 'SELECT * FROM debt_repayments WHERE receipt_id IS NOT NULL');
  });
}
