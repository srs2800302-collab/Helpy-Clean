import type { CoreState } from '../../application/ports.js';
import type { Principal } from '../../domain/core.js';
import type { Database } from './d1-atomic-repository.js';
import { readScopedQueryProjection } from './d1-scoped-projection.js';
import {targetSources} from './d1-target-projection.js';

/** Resource selected for one ordinary information query. */
export type OrdinaryRequest =
  | { readonly type: 'payment'; readonly jobId: string; readonly actorId: string }
  | { readonly type: 'payout'; readonly jobId: string; readonly actorId: string }
  | { readonly type: 'debt' | 'cash_availability'; readonly masterId: string; readonly actor: Principal }
  | { readonly type: 'repayment'; readonly requestId: string; readonly actor: Principal };

/** Already accepted reader paths reused instead of a second evidence loader. */
export interface OrdinaryReaders {
  readonly usesEventScope?: boolean;
  readJob(jobId: string, actorId?: string): Promise<CoreState>;
}

/**
 * Read-only aggregate for the ordinary information resources.
 *
 * - `payment` and `payout` are projections of one authorized job aggregate,
 *   exactly the accepted job reader.
 * - `debt` and `cash_availability` are `debtView`: the master's finance row and
 *   threshold history, the ledger entries of that master and the complete
 *   journal that `debtBalance` reconciles them against.
 * - `repayment` is one repayment request with its support chat, received
 *   receipt and ledger basis; request numbering and instruction history are
 *   not part of this query.
 */
export function readOrdinaryState(db: Database, request: OrdinaryRequest, readers: OrdinaryReaders): Promise<CoreState> {
  switch (request.type) {
    case 'payment': case 'payout': return readers.readJob(request.jobId, request.actorId);
    case 'debt': case 'cash_availability': return readMasterFinanceState(db, request.masterId, request.actor,readers.usesEventScope);
    case 'repayment': return readRepaymentState(db, request.requestId, request.actor);
  }
}

/** `debtView` reconciles the saved debt/threshold with the complete event
 * history and every ledger entry of the addressed master. Threshold history is
 * global because its physical positions are part of the projection. */
function readMasterFinanceState(db: Database, masterId: string, actor: Principal,target=false): Promise<CoreState> {
  return readScopedQueryProjection(db, add => {
    add('policies', 'SELECT * FROM policies');
    add('users', 'SELECT * FROM users WHERE user_id=? OR user_id=?', [masterId, actor.userId]);
    add('user_identities', 'SELECT * FROM user_identities WHERE user_id=? OR user_id=?', [masterId, actor.userId]);
    add('master_finance', `SELECT * FROM ${target?targetSources.master_finance:'master_finance'} WHERE master_id=?`, [masterId]);
    add('threshold_history', 'SELECT * FROM threshold_history');
    add('ledger_entries', 'SELECT * FROM ledger_entries WHERE master_id=?', [masterId]);
    add('debt_repayments', 'SELECT * FROM debt_repayments WHERE receipt_id IS NOT NULL');
  });
}

/** `repaymentById` checks the request against its support chat, received
 * receipt and ledger entry; `repaymentView` only adds the actor's access. */
function readRepaymentState(db: Database, requestId: string, actor: Principal): Promise<CoreState> {
  return readScopedQueryProjection(db, add => {
    add('policies', 'SELECT * FROM policies');
    add('users', 'SELECT * FROM users WHERE user_id=?', [actor.userId]);
    add('user_identities', 'SELECT * FROM user_identities WHERE user_id=?', [actor.userId]);
    add('chat_threads', 'SELECT * FROM chat_threads WHERE chat_id IN (SELECT support_chat_id FROM debt_repayments WHERE request_id=? AND support_chat_id IS NOT NULL)', [requestId]);
    add('chat_messages', 'SELECT * FROM chat_messages WHERE chat_id IN (SELECT support_chat_id FROM debt_repayments WHERE request_id=?)', [requestId]);
    add('ledger_entries', 'SELECT * FROM ledger_entries WHERE ledger_id IN (SELECT receipt_id FROM debt_repayments WHERE request_id=? AND receipt_id IS NOT NULL)', [requestId]);
    add('debt_repayments', 'SELECT * FROM debt_repayments WHERE request_id=? OR receipt_id IS NOT NULL', [requestId]);
  });
}
