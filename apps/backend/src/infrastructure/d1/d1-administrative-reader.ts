import type { CoreState } from '../../application/ports.js';
import type { Principal, Role } from '../../domain/core.js';
import type { Database } from './d1-atomic-repository.js';
import { queryAdmissionEvents, readScopedQueryProjection } from './d1-scoped-projection.js';

/** Aggregate selected for one `administrative_resource` card. `kind` is the
 * client-supplied discriminator; unknown values still need a state that
 * preserves the canonical authorization refusal. */
export interface AdministrativeRequest {
  readonly kind: string;
  readonly id: string;
  readonly actor: Principal;
}

/** Already accepted reader paths this dispatcher reuses instead of loading a
 * second copy of the same evidence. */
export interface AdministrativeReaders {
  readJob(jobId: string, actorId?: string): Promise<CoreState>;
  readFinancialOverview(): Promise<CoreState>;
  readChatHistory(chatId: string, userId: string, role: Role): Promise<CoreState>;
}

/**
 * Read-only aggregate for `administrative_resource`.
 *
 * Every card keeps the dependencies of its canonical projection:
 * - `job` is exactly the accepted job aggregate.
 * - `repayment` is the accepted financial-overview aggregate, because
 *   `financialOverview` derives receipt numbering, instructions and debt from
 *   the whole financial history, not from the selected request alone.
 * - `support` reuses the accepted support-chat-history reader, which keeps the
 *   complete thread, its messages, basis request/repayment evidence and the
 *   account admission; closed chats and redacted content stay canonical.
 * - `feedback`, `contact` and `resolution` use the common scoped projection
 *   below with the same admission, decoder and full immutable journal.
 * Unknown kinds read only the reference/admission scope so the query can
 * return its canonical InvalidConfiguration or authorization refusal.
 */
export function readAdministrativeState(db: Database, present: ReadonlySet<string>, request: AdministrativeRequest, readers: AdministrativeReaders): Promise<CoreState> {
  const { kind, id, actor } = request;
  if (kind === 'job') return readers.readJob(id, actor.userId);
  if (kind === 'repayment') return readers.readFinancialOverview();
  if (kind === 'support') return readers.readChatHistory(id, actor.userId, actor.role);
  if (kind === 'feedback') return readFeedbackState(db, id, actor);
  if (kind === 'contact') return readContactState(db, present, id, actor);
  if (kind === 'resolution') return readResolutionState(db, present, id, actor);
  return readAdmissionState(db, actor);
}

/** Reference and actor-admission evidence only: policy evaluation and the
 * non-admin account checks happen before the card discriminator is examined. */
function readAdmissionState(db: Database, actor?: Principal): Promise<CoreState> {
  return readScopedQueryProjection(db, add => {
    add('policies', 'SELECT * FROM policies');
    if (actor) {
      add('users', 'SELECT * FROM users WHERE user_id=?', [actor.userId]);
      add('user_identities', 'SELECT * FROM user_identities WHERE user_id=?', [actor.userId]);
    }
    add('debt_repayments', 'SELECT * FROM debt_repayments WHERE receipt_id IS NOT NULL');
  });
}

function readFeedbackState(db: Database, id: string, actor: Principal): Promise<CoreState> {
  const admission = queryAdmissionEvents(actor.role === 'admin' ? undefined : actor.userId);
  return readScopedQueryProjection(db, add => {
    add('policies', 'SELECT * FROM policies');
    if (actor.role !== 'admin') {
      add('users', 'SELECT * FROM users WHERE user_id=?', [actor.userId]);
      add('user_identities', 'SELECT * FROM user_identities WHERE user_id=?', [actor.userId]);
    }
    add('feedback', 'SELECT * FROM feedback WHERE feedback_id=?', [id]);
  }, { where:`${admission.where} OR (type='feedback_received' AND subject_id=?)`, values:[...admission.values,id] });
}

/** Contact request card: the request, its attachment set, its opened chat with
 * complete messages and the addressed owner name. */
function readContactState(db: Database, present: ReadonlySet<string>, id: string, actor: Principal): Promise<CoreState> {
  return readScopedQueryProjection(db, add => {
    add('policies', 'SELECT * FROM policies');
    add('users', 'SELECT * FROM users WHERE user_id IN (SELECT user_id FROM support_requests WHERE request_id=?) OR user_id=?', [id, actor.userId]);
    add('user_identities', 'SELECT * FROM user_identities WHERE user_id IN (SELECT user_id FROM users WHERE user_id IN (SELECT user_id FROM support_requests WHERE request_id=?) OR user_id=?)', [id, actor.userId]);
    add('support_requests', 'SELECT * FROM support_requests WHERE request_id=?', [id]);
    if (present.has('support_attachment_sets')) add('support_attachment_sets',
      'SELECT * FROM support_attachment_sets WHERE set_id IN (SELECT attachment_set_id FROM support_requests WHERE request_id=? AND attachment_set_id IS NOT NULL)', [id]);
    add('chat_threads', 'SELECT * FROM chat_threads WHERE chat_id IN (SELECT chat_id FROM support_requests WHERE request_id=? AND chat_id IS NOT NULL)', [id]);
    add('chat_messages', 'SELECT * FROM chat_messages WHERE chat_id IN (SELECT chat_id FROM support_requests WHERE request_id=?)', [id]);
    add('debt_repayments', 'SELECT * FROM debt_repayments WHERE receipt_id IS NOT NULL');
  });
}

/** Resolution inspection card: the case's job aggregate (with its offers,
 * selected chat, financial records and timers) plus the resolution support
 * threads and their complete messages. */
function readResolutionState(db: Database, present: ReadonlySet<string>, id: string, actor: Principal): Promise<CoreState> {
  return readScopedQueryProjection(db, add => {
    const jobIds = `SELECT job_id FROM jobs WHERE job_id IN (SELECT job_id FROM resolution_cases WHERE case_id=?) OR ` +
      `linked_job_id IN (SELECT job_id FROM resolution_cases WHERE case_id=?) OR ` +
      `job_id IN (SELECT linked_job_id FROM jobs WHERE job_id IN (SELECT job_id FROM resolution_cases WHERE case_id=?))`;
    const threadPredicate = `chat_id IN (SELECT chat_id FROM offers WHERE job_id IN (${jobIds})) OR ` +
      `chat_id IN (SELECT selected_chat_id FROM jobs WHERE job_id IN (${jobIds}) AND selected_chat_id IS NOT NULL) OR ` +
      `chat_id IN (SELECT chat_id FROM chat_threads WHERE basis='resolution' AND basis_id=?)`;
    const threadIds = `SELECT chat_id FROM chat_threads WHERE ${threadPredicate}`;
    const userPredicate = `user_id IN (SELECT client_id FROM jobs WHERE job_id IN (${jobIds})) OR ` +
      `user_id IN (SELECT master_id FROM offers WHERE job_id IN (${jobIds})) OR user_id=?`;
    const jobArgs = [id, id, id], threadArgs = [id, id, id, id, id, id, id], userArgs = [id, id, id, id, id, id, actor.userId];
    const ledgerArgs = [id, id, id, id, id, id];

    add('policies', 'SELECT * FROM policies');
    add('users', `SELECT * FROM users WHERE ${userPredicate}`, userArgs);
    add('user_identities', `SELECT * FROM user_identities WHERE user_id IN (SELECT user_id FROM users WHERE ${userPredicate})`, userArgs);
    add('jobs', `SELECT * FROM jobs WHERE job_id IN (${jobIds})`, jobArgs);
    add('job_financials', `SELECT * FROM job_financials WHERE job_id IN (${jobIds})`, jobArgs);
    add('offers', `SELECT * FROM offers WHERE job_id IN (${jobIds})`, jobArgs);
    add('payment_operations', `SELECT * FROM payment_operations WHERE job_id IN (${jobIds})`, jobArgs);
    add('chat_threads', `SELECT * FROM chat_threads WHERE ${threadPredicate}`, threadArgs);
    add('chat_messages', `SELECT * FROM chat_messages WHERE chat_id IN (${threadIds})`, threadArgs);
    if (present.has('chat_content_purges')) add('chat_content_purges', `SELECT * FROM chat_content_purges WHERE chat_id IN (${threadIds})`, threadArgs);
    if (present.has('saved_translations')) add('saved_translations',
      `SELECT * FROM saved_translations WHERE message_id IN (SELECT message_id FROM chat_messages WHERE chat_id IN (${threadIds}))`, threadArgs);
    add('resolution_cases', `SELECT * FROM resolution_cases WHERE case_id=? OR case_id IN (SELECT resolution_id FROM jobs WHERE job_id IN (${jobIds}) AND resolution_id IS NOT NULL)`, [id, ...jobArgs]);
    add('financial_obligations', `SELECT * FROM financial_obligations WHERE job_id IN (${jobIds})`, jobArgs);
    add('transfer_attempts', `SELECT * FROM transfer_attempts WHERE obligation_id IN (SELECT obligation_id FROM financial_obligations WHERE job_id IN (${jobIds}))`, jobArgs);
    add('ledger_entries', `SELECT * FROM ledger_entries WHERE basis IN (SELECT 'commission:'||job_id FROM jobs WHERE job_id IN (${jobIds}) UNION SELECT 'recovery:'||job_id FROM jobs WHERE job_id IN (${jobIds}))`, ledgerArgs);
    add('debt_repayments', 'SELECT * FROM debt_repayments WHERE receipt_id IS NOT NULL');
  });
}
