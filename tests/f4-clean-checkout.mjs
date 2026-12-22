import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, cp, writeFile, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { captureWorkingSource, sourceManifest, assertWorkingSource, materializeWorkingSource } from './working-source.mjs';

const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'docs/f4/evidence/clean-checkout');
try { await readFile(path.join(output, 'report.json')); await rename(output, `${output}-attempt-${Date.now()}`); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir(output, { recursive: true });
// Keep the disposable checkout inside the admitted repository tree so the
// unchanged station CodeReview can inspect it without widening its permissions.
const temporary = await mkdtemp(path.join(root, '.f4-checkout-'));
const snapshot = path.join(temporary, 'checkout');
const report = { status: 'RUNNING', sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), started: new Date().toISOString() };
try {
  const entries = captureWorkingSource(root);
  execFileSync('git', ['clone', '--no-hardlinks', '--no-checkout', root, snapshot], { cwd: root, stdio: 'pipe' });
  materializeWorkingSource(root, snapshot, entries);
  await writeFile(path.join(output, 'source.sha256'), sourceManifest(entries).join('\n') + '\n');
  await mkdir(path.join(snapshot, 'docs/f2/evidence'), { recursive: true });
  const child = spawnSync(process.execPath, ['tests/f4-verification.mjs', 'regression'], { cwd: snapshot, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 3600000 });
  await writeFile(path.join(output, 'runner.stdout.log'), child.stdout ?? '');
  await writeFile(path.join(output, 'runner.stderr.log'), (child.stderr ?? '') + (child.error?.message ?? ''));
  report.exitCode = child.status;
  report.signal = child.signal;
  if (child.error) report.error = child.error.message;
  await cp(path.join(snapshot, 'docs/f4/evidence/regression'), path.join(output, 'regression'), { recursive: true });
  await cp(path.join(snapshot, 'docs/f4/evidence/browser'), path.join(output, 'browser'), { recursive: true });
  if (child.status !== 0) throw new Error('Clean-checkout regression failed; inspect raw logs');
  assertWorkingSource(snapshot, entries);
  assertWorkingSource(root, entries);
  report.status = 'PASS';
} catch (error) { report.status = 'FAIL'; report.failure = error.message; process.exitCode = 1; }
finally {
  report.finished = new Date().toISOString();
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  console.log(`F4 clean checkout: ${report.status}${report.failure ? `: ${report.failure}` : ''}`);
}
