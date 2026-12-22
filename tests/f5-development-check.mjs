import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runProcess } from './process-runner.mjs';
import { captureWorkingSource, sourceManifest, assertWorkingSource, materializeWorkingSource } from './working-source.mjs';

// Development regression only. This does not certify the 115 F5 acceptance groups.
const root = path.resolve(import.meta.dirname, '..');
const evidenceRoot = path.join(root, existsSync(path.join(root, '.p01-evidence/baseline-head.txt')) ? '.p01-evidence' : '.f5-evidence');
await mkdir(evidenceRoot, { recursive: true });
const nativeOnly=process.argv.includes('--native-only');
const localTestPort=process.env.HELPY_LOCALTEST_PORT??'3000';
if(!/^[1-9]\d{0,4}$/.test(localTestPort)||Number(localTestPort)>65535)throw new Error('Invalid LocalTest loopback port');
const flutterConcurrency=process.env.HELPY_FLUTTER_TEST_CONCURRENCY??'1';
if(!['1','2'].includes(flutterConcurrency))throw new Error('Invalid Flutter test concurrency');
const arguments_=process.argv.slice(2).filter(value=>value!=='--native-only');
if(arguments_.length>1)throw new Error('Expected one evidence directory');
const output = arguments_[0] ? path.resolve(arguments_[0]) : await mkdtemp(path.join(evidenceRoot, 'development-'));
if (arguments_[0]) await mkdir(output);
const temporary = await mkdtemp(path.join(root, '.f5-checkout-'));
const checkout = path.join(temporary, 'checkout');
const env = { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1',
  TMPDIR: process.env.TMPDIR ?? '/tmp', HELPY_BROWSER_EVIDENCE: path.join(output, 'browser'), HELPY_R60_VISUAL_EVIDENCE: path.join(output,'mobile-visual') };
const report = { kind: 'development-regression-not-f5-acceptance', head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, env, encoding: 'utf8' }).trim(),
  started: new Date().toISOString(), steps: [], status: 'RUNNING' };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const abort = new AbortController();
const interrupt = () => abort.abort();
process.once('SIGTERM', interrupt); process.once('SIGINT', interrupt);
async function run(name, command, args, directory = checkout, review = false) {
  if (abort.signal.aborted) throw new Error('Verification interrupted');
  const started = Date.now();
  const logs = { stdout: path.join(output, `${name}.stdout.log`), stderr: path.join(output, `${name}.stderr.log`) };
  await Promise.all(Object.values(logs).map(file => writeFile(file, '')));
  report.currentStep = name;
  await writeFile(path.join(output, 'runs.json'), JSON.stringify(report, null, 2) + '\n');
  const stepEnv = name === 'admin-command-recovery-browser'
    ? { ...env, HELPY_BROWSER_EVIDENCE: path.join(output, 'admin-command-recovery') }
    : env;
  const child = await runProcess(command, args, { cwd: directory, env: stepEnv, signal: abort.signal,
    // P adds the full paired/local-workerd suite. Let its existing tests keep
    // their own deadlines without imposing the older 20-minute suite cap.
    timeoutMs: name === 'browser' ? 300000 : ['verify','worker-test'].includes(name) ? 3600000 : 1200000,
    onOutput: (stream, bytes) => appendFileSync(logs[stream], bytes) });
    const step = { name, command: [command, ...args], exitCode: child.exitCode, signal: child.signal, durationMs: Date.now() - started, ...(child.failure ? { failure: child.failure } : {}) };
    if (review) {
      try {
        const result = JSON.parse(child.stdout);
        const unsupported = child.exitCode === 1 && result.findings.length === 0 && !result.summary.error_count && !result.summary.truncated &&
          result.components.length > 0 && result.components.every(component => component.detail === 'UNSUPPORTED_TYPECHECK_SCOPE: no Python sources');
        if (unsupported) step.applicability = 'NOT_APPLICABLE_PYTHON_ONLY_NOT_PASS';
        else if (result.summary.truncated || result.summary.error_count || result.summary.warning_count || result.findings.length) step.analysisFailure = true;
        step.components = result.components;
      } catch { step.analysisFailure = true; }
    }
    if (['verify', 'worker-test', 'dart-test', 'mobile-test', 'admin-command-recovery-browser', 'admin-r50-state-browser'].includes(name) && /(?:ℹ |# )(?:fail|cancelled|skipped|todo) [1-9]|\+\d+\s+~[1-9]/.test(child.stdout)) step.testFailure = true;
    report.steps.push(step);
    await writeFile(path.join(output, 'runs.json'), JSON.stringify(report, null, 2) + '\n');
     console.log(`${name}: exit ${child.exitCode}${child.failure ? ` (${child.failure})` : ''}`);
     if (!review && (step.exitCode !== 0 || step.failure || step.testFailure)) throw new Error(`Required verification step failed: ${name}`);
     return step;
}
try {
  const entries = captureWorkingSource(root);
  await run('clone-local', 'git', ['clone', '--local', '--no-hardlinks', '--no-checkout', root, checkout], root);
  materializeWorkingSource(root, checkout, entries);
  await writeFile(path.join(output, 'source.sha256'), sourceManifest(entries).join('\n') + '\n');
  await mkdir(path.join(checkout, 'docs/f2/evidence'), { recursive: true });
  const steps = [
    ['npm-ci', 'npm', ['ci', '--no-audit', '--no-fund']],
    ['verify', 'npm', ['run', 'verify']],
    ['generated', process.execPath, ['tests/f4-generated.mjs']],
    ...['worker:types:check', 'worker:typecheck', 'worker:build', 'worker:test'].map(script => [script.replaceAll(':', '-'), 'npm', ['run', script, '--workspace', '@helpy/backend']]),
    ['dart-restore', 'dart', ['pub', 'get', '--enforce-lockfile'], 'packages/contracts'],
    ['dart-format', 'dart', ['format', '--output=none', '--set-exit-if-changed', 'lib', 'test'], 'packages/contracts'],
    ['dart-analyze', 'dart', ['analyze', '--fatal-infos'], 'packages/contracts'],
    ['dart-test', 'dart', ['test'], 'packages/contracts'],
    ['mobile-restore', 'flutter', ['pub', 'get', '--enforce-lockfile'], 'apps/mobile'],
    ['mobile-format', 'dart', ['format', '--output=none', '--set-exit-if-changed', 'lib', 'test'], 'apps/mobile'],
    ['mobile-analyze', 'flutter', ['analyze', '--fatal-infos'], 'apps/mobile'],
    ['mobile-test', 'flutter', ['test', `--concurrency=${flutterConcurrency}`], 'apps/mobile'],
    ['shared-ui', process.execPath, ['tests/f4-shared-ui.mjs']],
    ['preview-build', process.execPath, ['apps/admin/scripts/build-preview.mjs']],
    ['admin-build', 'npm', ['run', 'build', '--workspace', '@helpy/admin']],
    ['admin-command-recovery-browser', process.execPath, ['--test', 'apps/admin/test/f5-command-journal.browser.mjs']],
    ['admin-r50-state-browser', process.execPath, ['--test', 'apps/admin/test/f5-r50-state.browser.mjs']],
    ['admin-final-layout-browser', process.execPath, ['--test', 'apps/admin/test/f5-r54-corrective.browser.mjs']],
    ['admin-d03-notifications-browser', process.execPath, ['--test', 'apps/admin/test/f5-d03-notifications.browser.mjs']],
    ['admin-r54-access-navigation-browser', process.execPath, ['--test', 'apps/admin/test/f5-r54-access-navigation.browser.mjs']],
    ['browser', process.execPath, ['tests/f4-browser.mjs', '--preview', '--mobile']],
    ['production-debug', 'flutter', ['build', 'apk', '--debug', '--flavor', 'production'], 'apps/mobile'],
    ['production-release', 'flutter', ['build', 'apk', '--release', '--flavor', 'production'], 'apps/mobile'],
    ['local-test-release', 'flutter', ['build', 'apk', '--release', '--flavor', 'localTest', '--dart-define=HELPY_LOCAL_TEST=true', `--dart-define=HELPY_API_URL=http://127.0.0.1:${localTestPort}`, '--target', 'lib/local_test_main.dart'], 'apps/mobile'],
  ];
  for (const [name, command, args, directory] of steps) {
    await run(name, command, args, directory ? path.join(checkout, directory) : checkout);
  }
  if(!nativeOnly){await run('review-versions', '/usr/local/bin/code-review', ['versions'], root, true);
  for (const target of ['apps/backend', 'apps/admin', 'packages/contracts', 'apps/mobile/lib', 'apps/mobile/test', 'apps/mobile/android/app/src/main', 'tests']) {
    for (const mode of ['ast-scan', 'lint', 'typecheck', 'security', 'gate']) {
      await run(`review-${target.replaceAll('/', '-')}-${mode}`, '/usr/local/bin/code-review', [mode, '--target', path.join(checkout, target)], root, true);
    }
  }
  }else report.stationReview='SEPARATE_DIRECT_COMMANDS_REQUIRED_NOT_INCLUDED';
  assertWorkingSource(checkout, entries);
  assertWorkingSource(root, entries);
  const artifacts = path.join(output, 'apk');
  await mkdir(artifacts);
  for (const flavor of ['production-debug', 'production-release', 'localtest-release']) {
    const file = `app-${flavor}.apk`;
    await copyFile(path.join(checkout, 'apps/mobile/build/app/outputs/flutter-apk', file), path.join(artifacts, file));
    await writeFile(path.join(artifacts, `${file}.sha256`), `${digest(await readFile(path.join(artifacts, file)))}  ${file}\n`);
  }
  report.status = report.steps.every(step => (step.exitCode === 0 || step.applicability) && !step.failure && !step.analysisFailure && !step.testFailure) ? 'CHECKS_PASSED_NOT_F5_ACCEPTANCE' : 'FAIL';
} catch (error) { report.status = abort.signal.aborted ? 'INTERRUPTED' : 'FAIL'; report.failure = error.message; }
finally {
  report.finished = new Date().toISOString();
  delete report.currentStep;
  await writeFile(path.join(output, 'runs.json'), JSON.stringify(report, null, 2) + '\n');
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  console.log(`${report.status}: ${output}`);
  if (report.status !== 'CHECKS_PASSED_NOT_F5_ACCEPTANCE') process.exitCode = 1;
  process.removeListener('SIGTERM', interrupt); process.removeListener('SIGINT', interrupt);
}
