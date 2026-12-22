import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

const git = (root, ...args) => execFileSync('git', ['--no-pager', ...args], {
  cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' },
});
const paths = value => value.split('\0').filter(Boolean);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

// Generated evidence is not a source input. Root-level normative contracts remain included.
export function verificationSource(file) {
  return file !== 'EXECUTOR_PROGRESS.md' && !/^(?:\.p01-evidence|\.f5-evidence|\.f[45]-checkout-[^/]+)(?:\/|$)/.test(file) &&
    !/^docs\/(?:F4r1|f2\/evidence|f3|f3r1|f3r94|f4\/evidence)(?:\/|$)/.test(file);
}

export function captureWorkingSource(root, include = verificationSource) {
  root = realpathSync(root);
  assert.equal(realpathSync(git(root, 'rev-parse', '--show-toplevel').trim()), root, 'Expected repository root');
  assert.equal(git(root, 'ls-files', '--unmerged', '-z'), '', 'Unresolved index entries');
  const tracked = paths(git(root, 'ls-files', '--cached', '-z'));
  const deleted = new Set(paths(git(root, 'ls-files', '--deleted', '-z')));
  const others = paths(git(root, 'ls-files', '--others', '--exclude-standard', '-z'));
  const entries = [];
  for (const file of [...new Set([...tracked, ...others])].filter(include).sort()) {
    assert.ok(!/[\r\n\\]/.test(file) && !path.isAbsolute(file) && path.normalize(file) === file && !file.startsWith('../'), `Unsafe source path: ${file}`);
    const absolute = path.join(root, file);
    let stat;
    try { stat = lstatSync(absolute); }
    catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code) && deleted.has(file)) continue;
      throw error;
    }
    assert.ok(stat.isFile() && realpathSync(absolute) === absolute, `Non-regular source or symlink: ${file}`);
    entries.push({ file, sha256: hash(readFileSync(absolute)), executable: Boolean(stat.mode & 0o100) });
  }
  return entries;
}

export const sourceManifest = entries => entries.map(({ file, sha256 }) => `${sha256}  ${file}`);
export function assertWorkingSource(root, expected, include = verificationSource) {
  const actual = captureWorkingSource(root, include);
  const expectedMap = new Map(expected.map(entry => [entry.file, entry]));
  const actualMap = new Map(actual.map(entry => [entry.file, entry]));
  for (const [file, entry] of expectedMap) assert.deepEqual(actualMap.get(file), entry, `Source changed or missing: ${file}`);
  for (const file of actualMap.keys()) assert.ok(expectedMap.has(file), `Unexpected source: ${file}`);
}

// The destination must be a fresh --no-checkout clone. HEAD is used only for
// Git metadata; never populate the checkout with old source bytes.
export function materializeWorkingSource(root, checkout, entries, include = verificationSource) {
  assert.equal(git(checkout, 'rev-parse', 'HEAD').trim(), git(root, 'rev-parse', 'HEAD').trim(), 'Snapshot HEAD differs');
  assert.equal(git(checkout, 'ls-files', '--cached', '-z'), '', 'Expected empty checkout index');
  git(checkout, 'read-tree', 'HEAD');
  git(checkout, 'remote', 'remove', 'origin');
  for (const entry of entries) {
    const source = path.join(root, entry.file), destination = path.join(checkout, entry.file);
    assert.ok(lstatSync(source).isFile() && realpathSync(source) === source, `Source changed type: ${entry.file}`);
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(source, destination, constants.COPYFILE_EXCL); // COPYFILE_EXCL: never overwrite stale files.
    chmodSync(destination, entry.executable ? 0o755 : 0o644);
  }
  assertWorkingSource(checkout, entries, include);
  assertWorkingSource(root, entries, include);
}
