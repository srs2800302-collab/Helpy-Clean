import { spawnSync, execFileSync } from 'node:child_process';
import { mkdir, writeFile, readFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const phase = process.argv[2];
if (!['baseline', 'acceptance', 'regression'].includes(phase)) throw new Error('Unknown phase');
const output = path.join(root, 'docs/f4/evidence', phase);
try { await readFile(path.join(output, 'runs.json')); await rename(output, `${output}-attempt-${Date.now()}`); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
await mkdir(output, { recursive: true });
const report = { phase, head: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), started: new Date().toISOString(), steps: [], status: 'RUNNING' };
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', NO_COLOR: '1' };
async function run(name, command, args, directory = root, pythonOnly = false, search = false) {
  const started = Date.now();
  const child = spawnSync(command, args, { cwd: directory, env, encoding: 'utf8', timeout: 1200000, maxBuffer: 64 * 1024 * 1024 });
  const stdout = child.stdout ?? '', stderr = child.stderr ?? '';
  await writeFile(path.join(output, `${name}.stdout.log`), stdout);
  await writeFile(path.join(output, `${name}.stderr.log`), stderr + (child.error?.message ?? ''));
  const unsupported = pythonOnly && child.status === 1 && (() => {
    const result = JSON.parse(stdout);
    return result.findings.length === 0 && result.summary.error_count === 0 && result.components.length > 0 && result.components.every(component => component.detail === 'UNSUPPORTED_TYPECHECK_SCOPE: no Python sources');
  })();
  const matches = search && child.status === 1 && (() => { const result = JSON.parse(stdout); return result.mode === 'search' && !result.summary.truncated && !result.summary.error_count && !result.summary.warning_count; })();
  report.steps.push({ name, command: [command, ...args], directory: path.relative(root, directory) || '.', exitCode: child.status, signal: child.signal, durationMs: Date.now() - started, ...(unsupported ? { applicability: 'NOT_APPLICABLE: Python-only component; project checked by tsc/Dart analyzer' } : {}), ...(matches ? { applicability: 'SEARCH_MATCHES: reviewed semantically in F4 correction report, not a failed gate' } : {}) });
  await writeFile(path.join(output, 'runs.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`${phase}: ${name}: exit ${child.status}`);
  if (child.status !== 0 && !unsupported && !matches) throw new Error(`${name}: failed, see ${path.relative(root, output)}`);
  if (['verify', 'worker-test', 'dart-test', 'mobile-test'].includes(name) && (/(?:^|\n)(?:ℹ |# )(?:fail|cancelled|skipped|todo) [1-9]/.test(stdout) || /\+\d+\s+~[1-9]/.test(stdout))) throw new Error(`${name}: nonzero failures/skips/todos`);
  return stdout;
}
try {
  await run('node', process.execPath, ['--version']);
  await run('npm', 'npm', ['--version']);
  await run('java', 'java', ['-version']);
  const version = JSON.parse(await run('flutter', 'flutter', ['--version', '--machine']));
  if (version.flutterVersion !== '3.50.0' || version.dartSdkVersion !== '3.14.0') throw new Error('Wrong Flutter/Dart');
  await run('npm-ci', 'npm', ['ci']);
   await run('verify', 'npm', ['run', 'verify']);
   await run('generated-contracts', process.execPath, ['tests/f4-generated.mjs']);
  for (const script of ['worker:types:check', 'worker:typecheck', 'worker:build', 'worker:test']) {
    await run(script.replaceAll(':', '-'), 'npm', ['run', script, '--workspace', '@helpy/backend']);
  }
  const contracts = path.join(root, 'packages/contracts'), mobile = path.join(root, 'apps/mobile');
  for (const [name, args] of [['restore', ['pub', 'get', '--enforce-lockfile']], ['format', ['format', '--output=none', '--set-exit-if-changed', 'lib', 'test']], ['analyze', ['analyze', '--fatal-infos']], ['test', ['test']]]) {
    await run(`dart-${name}`, 'dart', args, contracts);
    await run(`mobile-${name}`, name === 'format' ? 'dart' : 'flutter', args, mobile);
  }
   if (phase !== 'baseline') {
     await run('shared-ui-chrome', process.execPath, ['tests/f4-shared-ui.mjs']);
     await run('flutter-web-release', process.execPath, ['apps/admin/scripts/build-preview.mjs']);
     await run('admin-with-preview', 'npm', ['run', 'build', '--workspace', '@helpy/admin']);
     await run('browser', process.execPath, ['tests/f4-browser.mjs', '--mobile', '--preview']);
   }
  await run('apk-debug', 'flutter', ['build', 'apk', '--debug', '--flavor', 'production'], mobile);
  await run('gradle', './gradlew', ['--version'], path.join(mobile, 'android'));
  if (phase !== 'baseline') {
    await run('apk-release', 'flutter', ['build', 'apk', '--release', '--flavor', 'production', ...process.argv.slice(3)], mobile);
    await run('apk-local-test-release', 'flutter', ['build', 'apk', '--release', '--flavor', 'localTest', '--dart-define=HELPY_LOCAL_TEST=true', '--dart-define=HELPY_API_URL=http://127.0.0.1:3000'], mobile);
    const tools = process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, 'build-tools/36.1.0');
    if (tools) {
      const permissions = await run('apk-permissions', path.join(tools, 'aapt2'), ['dump', 'permissions', 'build/app/outputs/flutter-apk/app-production-release.apk'], mobile);
      if (!permissions.includes('android.permission.INTERNET')) throw new Error('Release INTERNET permission missing');
      const production = await run('apk-production-manifest', path.join(tools, 'aapt2'), ['dump', 'xmltree', '--file', 'AndroidManifest.xml', 'build/app/outputs/flutter-apk/app-production-release.apk'], mobile);
      if (/usesCleartextTraffic[^\n]*=true|debuggable[^\n]*=true/.test(production)) throw new Error('Production manifest weakened');
      const local = await run('apk-local-test-manifest', path.join(tools, 'aapt2'), ['dump', 'xmltree', '--file', 'AndroidManifest.xml', 'build/app/outputs/flutter-apk/app-localtest-release.apk'], mobile);
      if (!local.includes('org.helpy.helpy_mobile.localtest') || !/usesCleartextTraffic[^\n]*=true/.test(local) || /debuggable[^\n]*=true/.test(local)) throw new Error('Local test release isolation failed');
      await run('apk-local-test-signature', path.join(tools, 'apksigner'), ['verify', '--verbose', 'build/app/outputs/flutter-apk/app-localtest-release.apk'], mobile);
    }
  }
   await run('review-versions', 'code-review', ['versions']);
   for (const target of ['apps/backend', 'apps/admin', 'packages/contracts']) {
     for (const mode of ['gate', 'typecheck']) {
       const result = JSON.parse(await run(`review-project-${target.replaceAll('/', '-')}-${mode}`, 'code-review', [mode, '--target', path.join(root, target)]));
       if (result.status !== 'PASS' || result.summary.truncated || result.findings.length || !result.components.some(component => component.name === 'typescript' && component.status === 'ok')) throw new Error(`Project review ${target}: ${mode} incomplete`);
     }
   }
  for (const [target, pattern] of [
    ['apps/backend/src/application/queries.ts', 'publicCatalog|available|references|bindings'],
    ['apps/admin/src/application/catalog-workspace.ts', 'session|revision|pending|busy'],
    ['apps/mobile/lib/features/catalog', 'expired|minimumRows|when|_answers'],
    ['packages/contracts/src/index.ts', 'isModel|CatalogProjection|CatalogTable|CatalogPhoto'],
  ]) await run(`review-search-${target.replaceAll('/', '-')}`, 'code-review', ['search', '--target', path.join(root, target), '--pattern', pattern], root, false, true);
   for (const target of ['apps/backend/src', 'apps/backend/test', 'apps/admin/src', 'apps/admin/test', 'apps/admin/scripts', 'apps/mobile/lib', 'apps/mobile/test', 'apps/mobile/web', 'apps/mobile/scripts', 'packages/contracts/src', 'packages/contracts/lib', 'packages/contracts/scripts', 'packages/contracts/test', 'tests', '.github/workflows']) {
    for (const mode of ['gate', 'lint', 'typecheck', 'security', 'ast-scan']) {
      const pythonOnly = ['lint', 'typecheck'].includes(mode);
      const text = await run(`review-${target.replaceAll('/', '-')}-${mode}`, 'code-review', [mode, '--target', path.join(root, target)], root, pythonOnly);
      const result = JSON.parse(text);
      if ((!pythonOnly && result.status !== 'PASS') || result.summary.truncated || result.summary.error_count || result.summary.warning_count || result.findings.length) throw new Error(`Review ${target} ${mode}: requires review`);
    }
  }
  await run('diff-check', 'git', ['diff', '--check']);
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(file => file && !/^docs\/(F4r1(?:\/|$)|f2\/evidence|f3|f4\/evidence)/.test(file)).sort();
  const manifest = [];
  for (const file of [...new Set(files)]) manifest.push(`${createHash('sha256').update(await readFile(path.join(root, file))).digest('hex')}  ${file}`);
  await writeFile(path.join(output, 'source.sha256'), manifest.join('\n') + '\n');
  report.status = 'PASS';
} catch (error) {
  report.status = 'FAIL'; report.failure = error.message; process.exitCode = 1;
} finally {
  report.finished = new Date().toISOString();
  await writeFile(path.join(output, 'runs.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`${phase}: ${report.status}${report.failure ? `: ${report.failure}` : ''}`);
}
