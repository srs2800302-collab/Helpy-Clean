import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import baseline from '../packages/contracts/fixtures/f3-baseline-operations.json' with { type: 'json' };
import { acceptedManifest, assertAcceptedSources } from './accepted-source.mjs';

test('F5 retains every named baseline operation and never rewrites the accepted base migration', () => {
  assert.deepEqual(baseline, acceptedManifest().operations);
  assertAcceptedSources('f5');
});

test('F5 production TypeScript import closures do not include the controlled identity authority or test adapters', async () => {
  const visited = new Set();
  async function visit(file) {
    if (visited.has(file)) return; visited.add(file);
    assert.ok(!file.includes(`${path.sep}test${path.sep}`), file);
    const source = await readFile(file, 'utf8');
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    for (const statement of tree.statements) {
      const module = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier;
      if (!module || !ts.isStringLiteral(module) || !module.text.startsWith('.') || module.text.endsWith('.json')) continue;
      const target = path.resolve(path.dirname(file), module.text.replace(/\.js$/, '.ts'));
      await visit(target);
    }
  }
  await visit(path.resolve('apps/backend/src/main.ts')); await visit(path.resolve('apps/backend/src/infrastructure/cloudflare/worker.ts'));
  assert.ok([...visited].some(file => file.endsWith('domain-core.ts')));
});

test('F5 production Android entrypoint has no imports of test compositions or controlled credentials', async () => {
  const visited = new Set();
  async function visit(file) {
    if (visited.has(file)) return; visited.add(file);
    assert.ok(!file.includes(`${path.sep}test${path.sep}`), file);
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /f5-administrative-authority|HELPY_F5_TEST_ONLY|TestAdministrativeAuthority|TestProtectedStorage|local_test_(?:main|workbench)\.dart/);
    for (const match of source.matchAll(/(?:import|export|part)\s+'([^']+)'/g)) if (!match[1].includes(':')) await visit(path.resolve(path.dirname(file), match[1]));
  }
  await visit(path.resolve('apps/mobile/lib/main.dart'));
});

test('F5 native storage and private feature domains do not leak into the isolated preview', async () => {
  for (const file of ['core/session/domain/session_repository.dart', 'features/address/domain/address_repository.dart', 'features/messaging/domain/conversation_repository.dart', 'core/storage/protected_storage.dart']) {
    assert.doesNotMatch(await readFile(`apps/mobile/lib/${file}`, 'utf8'), /package:flutter|helpy_contracts|dart:io|dart:convert|MethodChannel|fromJson|toJson/);
  }
  const visited = new Set();
  async function visit(file) {
    if (visited.has(file)) return; visited.add(file);
    const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /android_protected_storage|api_session_repository|local_test_workbench|dart:io/);
    for (const match of source.matchAll(/(?:import|export|part)\s+'([^']+)'/g)) if (!match[1].includes(':')) await visit(path.resolve(path.dirname(file), match[1]));
  }
  await visit(path.resolve('apps/mobile/lib/preview_main.dart'));
  const native = await readFile('apps/mobile/android/app/src/main/kotlin/org/helpy/helpy_mobile/ProtectedStorage.kt', 'utf8');
  assert.match(native, /AndroidKeyStore/); assert.match(native, /AES\/GCM\/NoPadding/);
  assert.match(native, /noBackupFilesDir/); assert.match(native, /stream\.fd\.sync\(\)/);
  assert.doesNotMatch(native, /SharedPreferences|println|printStackTrace|Log\./);
  assert.match(await readFile('apps/mobile/android/app/src/main/AndroidManifest.xml', 'utf8'), /android:allowBackup="false"/);
});
