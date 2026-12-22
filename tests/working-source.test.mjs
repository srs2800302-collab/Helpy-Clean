import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { captureWorkingSource, sourceManifest, assertWorkingSource, materializeWorkingSource } from './working-source.mjs';

const git = (root, ...args) => execFileSync('git', ['--no-pager', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
function put(root, file, content) {
  const target = path.join(root, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}
function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'helpy-working-source-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'source'), checkout = path.join(dir, 'checkout');
  mkdirSync(root);
  git(root, 'init', '-q');
  put(root, '.gitignore', 'node_modules/\n.f5-evidence/\n.p01-evidence/\n');
  put(root, 'apps/mobile/old.dart', 'old\n');
  put(root, 'apps/backend/deleted.ts', 'removed\n');
  put(root, 'apps/backend/edited.ts', 'baseline\n');
  put(root, 'docs/f2/evidence/old.json', '{}\n');
  put(root, 'docs/F2_DOMAIN_CORE_CONTRACT.md', 'norm\n');
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  return { root, checkout };
}
const inventory = entries => entries.map(entry => entry.file);

test('current source includes unstaged/staged additions and moves, never restores deleted HEAD files', t => {
  const { root, checkout } = fixture(t);
  renameSync(path.join(root, 'apps/mobile/old.dart'), path.join(root, 'apps/mobile/new.dart'));
  rmSync(path.join(root, 'apps/backend/deleted.ts'));
  put(root, 'apps/backend/edited.ts', 'current\n');
  put(root, 'tests/new.mjs', 'new\n');
  put(root, 'tests/staged.mjs', 'stage\n');
  git(root, 'add', 'tests/staged.mjs');
  put(root, 'tests/staged.mjs', 'stage then edited\n');
  chmodSync(path.join(root, 'tests/new.mjs'), 0o755);
  put(root, '.p01-evidence/old.patch', 'not source\n');
  put(root, 'node_modules/example/index.js', 'not source\n');
  const entries = captureWorkingSource(root);
  assert.deepEqual(inventory(entries), ['.gitignore', 'apps/backend/edited.ts', 'apps/mobile/new.dart', 'docs/F2_DOMAIN_CORE_CONTRACT.md', 'tests/new.mjs', 'tests/staged.mjs']);
  assert.equal(entries.find(entry => entry.file === 'tests/new.mjs').executable, true);
  const status = git(root, 'status', '--porcelain=v1', '-uall');
  const head = git(root, 'rev-parse', 'HEAD');
  git(root, 'clone', '--local', '--no-hardlinks', '--no-checkout', root, checkout);
  materializeWorkingSource(root, checkout, entries);
  assert.equal(existsSync(path.join(checkout, 'apps/mobile/old.dart')), false);
  assert.equal(existsSync(path.join(checkout, 'apps/backend/deleted.ts')), false);
  assert.equal(git(checkout, 'remote'), '');
  assert.equal(git(root, 'status', '--porcelain=v1', '-uall'), status);
  assert.equal(git(root, 'rev-parse', 'HEAD'), head);
  assert.deepEqual(sourceManifest(captureWorkingSource(checkout)), sourceManifest(entries));
});

test('integrity rejects new, removed and changed source or executable mode after capture', t => {
  const { root } = fixture(t);
  const entries = captureWorkingSource(root);
  put(root, 'tests/extra.mjs', 'extra\n');
  assert.throws(() => assertWorkingSource(root, entries), /Unexpected source: tests\/extra.mjs/);
  rmSync(path.join(root, 'tests/extra.mjs'));
  chmodSync(path.join(root, 'apps/backend/edited.ts'), 0o755);
  assert.throws(() => assertWorkingSource(root, entries), /Source changed or missing: apps\/backend\/edited.ts/);
  chmodSync(path.join(root, 'apps/backend/edited.ts'), 0o644);
  put(root, 'apps/backend/edited.ts', 'changed\n');
  assert.throws(() => assertWorkingSource(root, entries), /Source changed or missing: apps\/backend\/edited.ts/);
  put(root, 'apps/backend/edited.ts', 'baseline\n');
  rmSync(path.join(root, 'apps/mobile/old.dart'));
  assert.throws(() => assertWorkingSource(root, entries), /Source changed or missing: apps\/mobile\/old.dart/);
});

test('source symlinks are rejected rather than copied or silently ignored', t => {
  const { root } = fixture(t);
  symlinkSync('edited.ts', path.join(root, 'apps/backend/link.ts'));
  assert.throws(() => captureWorkingSource(root), /Non-regular source or symlink/);
});

test('a normal HEAD checkout cannot be reused as a working-source snapshot', t => {
  const { root, checkout } = fixture(t);
  git(root, 'clone', '--local', '--no-hardlinks', root, checkout);
  assert.throws(() => materializeWorkingSource(root, checkout, captureWorkingSource(root)), /Expected empty checkout index/);
});

test('evidence generated during checks does not change source inventory', t => {
  const { root } = fixture(t);
  const entries = captureWorkingSource(root);
  put(root, 'docs/f2/evidence/generated.json', '{}\n');
  put(root, '.p01-evidence/run/source.sha256', 'evidence\n');
  put(root, '.f5-evidence/run/result.json', '{}\n');
  assertWorkingSource(root, entries);
});
