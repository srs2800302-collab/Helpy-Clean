import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { f5Exclusions } from './f5-change-scope.mjs';

const root = path.resolve(import.meta.dirname, '..');
const f5Paths = f5Exclusions.map(value => value.slice(':(exclude)'.length));
const p01Migrations = ['apps/backend/migrations/0008_p01_transaction_background_indexes.sql', 'apps/backend/migrations/0009_p01_addressed_work.sql'];
const core = ['apps/backend/src/domain', 'apps/backend/src/application/invariants.ts',
  'apps/backend/src/application/authorization.ts', 'apps/backend/src/application/ports.ts'];
export const acceptedScopes = {
  f3: { ref: '5eb1e095f77d63e9dbb0f08077ba4681e37d5f0c', roots: [...core, 'apps/backend/test/http.test.mjs'], exclusions: [...f5Paths, 'apps/backend/src/domain/marketplace.ts'] },
  f4: { ref: '87fa42c', roots: [...core, 'apps/backend/src/application/domain-core.ts', 'apps/backend/migrations'], exclusions: [...f5Paths,...p01Migrations] },
  f5: { ref: '5b1a426f3c3fac240f147e29517b81be27dbf375', roots: ['apps/backend/migrations/0001_f3_base.sql'], exclusions: [] },
};
export function fingerprint(bytes, executable) {
  return { sha256: createHash('sha256').update(bytes).digest('hex'), executable };
}
export function acceptedManifest() {
  return JSON.parse(readFileSync(new URL('./fixtures/accepted-source-manifest.json', import.meta.url), 'utf8'));
}
export function assertAcceptedSources(group) {
  const { roots, exclusions } = acceptedScopes[group];
  const manifest = acceptedManifest().groups[group];
  assert.ok(manifest && Object.keys(manifest.files).length, `Missing accepted source fingerprints: ${group}`);
  const current = {};
  function visit(relative) {
    if (exclusions.includes(relative)) return;
    const absolute = path.join(root, relative);
    let stat;
    try { stat = lstatSync(absolute); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    assert.ok(!stat.isSymbolicLink(), `Protected source symlink: ${relative}`);
    if (stat.isDirectory()) {
      for (const name of readdirSync(absolute)) visit(`${relative}/${name}`);
    } else {
      assert.ok(stat.isFile(), `Protected source type: ${relative}`);
      current[relative] = fingerprint(readFileSync(absolute), Boolean(stat.mode & 0o100));
    }
  }
  for (const relative of roots) visit(relative);
  assert.deepEqual(Object.keys(current).sort(), Object.keys(manifest.files).sort(), `Protected file inventory: ${group}`);
  for (const [file, value] of Object.entries(manifest.files)) assert.deepEqual(current[file], value, `Accepted source changed: ${file}`);
}
