import { writeFileSync } from 'node:fs';
import path from 'node:path';

// Test adapter only: SIGSTOP holds the exact physical boundary until the
// controller observes the marker and SIGKILLs this process, without an HTTP ack.
export function processBarriers(db, objects, directory) {
  const barrier = JSON.parse(process.env.HELPY_F5_PROCESS_BARRIER ?? 'null');
  if (barrier === null) return;
  if (process.env.NODE_ENV !== 'test' || process.env.HELPY_F5_TEST_ONLY !== 'true' ||
      !['before-commit', 'after-commit', 'object-created'].includes(barrier.phase) ||
      typeof barrier.id !== 'string' || !/^[a-z0-9-]+$/.test(barrier.id)) throw new Error('Invalid controlled process barrier');
  const halt = () => {
    writeFileSync(path.join(directory, 'process-barrier.json'), JSON.stringify({ ...barrier, pid: process.pid, transactionOpen: db.sqlite.isTransaction }) + '\n', { mode: 0o600 });
    process.kill(process.pid, 'SIGSTOP');
    throw new Error('A crash barrier must be terminated, never resumed');
  };
  const matches = statements => statements.some(statement => statement.sql.startsWith('INSERT INTO operation_receipts') && statement.values[0] === barrier.id);
  if (barrier.phase === 'before-commit') db.beforeCommit = statements => { if (matches(statements)) halt(); };
  if (barrier.phase === 'after-commit') db.afterCommit = statements => { if (matches(statements)) halt(); };
  if (barrier.phase === 'object-created') {
    const create = objects.create.bind(objects);
    objects.create = async (id, ...args) => { const result = await create(id, ...args); if (result.ok && id === barrier.id) halt(); return result; };
  }
}
