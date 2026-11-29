import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

test('F4 keeps the accepted server kernel and 35-table migration unchanged; test identity is not a production dependency', async () => {
  assert.equal(execFileSync('git', ['diff', '6068586b172b86988b43fa1193e7abe8a4f0a2c6', '--', 'apps/backend/src/domain', 'apps/backend/src/application/domain-core.ts', 'apps/backend/src/application/invariants.ts', 'apps/backend/src/application/authorization.ts', 'apps/backend/src/application/ports.ts', 'apps/backend/migrations'], { encoding: 'utf8' }), '');
  const composition = await readFile('apps/backend/src/infrastructure/cloudflare/composition.ts', 'utf8');
  assert.match(composition, /authenticate\(\)\{return failure\('Unauthorized'\)/);
  const preview = await readFile('apps/backend/test/f4-preview.mjs', 'utf8');
  assert.match(preview, /process\.env\.NODE_ENV !== 'test'/); assert.match(preview, /HELPY_F4_TEST_ONLY/); assert.match(preview, /'127\.0\.0\.1'/);
  const mobile = await readFile('apps/mobile/lib/features/catalog/domain/catalog_repository.dart', 'utf8');
  assert.doesNotMatch(mobile, /fromJson|toJson|flutter|helpy_contracts|dart:io/);
  const manifest = await readFile('apps/mobile/android/app/src/main/AndroidManifest.xml', 'utf8');
  assert.match(manifest, /android.permission.INTERNET/); assert.doesNotMatch(manifest, /usesCleartextTraffic="true"/);
  assert.match(await readFile('apps/mobile/android/app/src/localTest/AndroidManifest.xml', 'utf8'), /usesCleartextTraffic="true"/);
  assert.doesNotMatch(await readFile('apps/admin/src/infrastructure/browser-api.ts', 'utf8'), /localStorage|sessionStorage/);
});

test('R11 Web import closure uses the real shared UI and DI, without native HTTP or session storage', async () => {
  const visited = new Set();
  async function imports(file) {
    if (visited.has(file)) return;
    visited.add(file); const source = await readFile(file, 'utf8');
    assert.doesNotMatch(source, /dart:io|catalog_api\.dart|shared_preferences_language\.dart|BrowserApi/);
    for (const match of source.matchAll(/import '([^']+)'/g)) if (!match[1].includes(':')) await imports(path.resolve(path.dirname(file), match[1]));
  }
  await imports(path.resolve('apps/mobile/lib/preview_main.dart'));
  for (const file of ['app.dart', 'core/shared_dependencies.dart', 'core/localization/language_cubit.dart', 'core/localization/language_menu.dart', 'features/catalog/presentation/catalog_form.dart', 'features/catalog/presentation/catalog_cubit.dart', 'features/catalog/data/catalog_mapper.dart']) assert.ok(visited.has(path.resolve('apps/mobile/lib', file)), file);
  const source = await readFile('apps/admin/src/presentation/flutter-preview.ts', 'utf8');
  assert.match(source, /setAttribute\('sandbox', 'allow-scripts'\)/); assert.doesNotMatch(source, /allow-same-origin|localStorage|sessionStorage|Bearer/);
  assert.match(source, /event\.source !== this\.frame\.contentWindow/); assert.match(source, /event\.origin !== 'null'/);
  assert.match(await readFile('apps/mobile/web/flutter_bootstrap.js', 'utf8'), /event\.source !== parent \|\| event\.origin !== location\.origin/);
});

test('R11 portable CI builds the real Android releases and isolated Web preview', async () => {
  const workflow = await readFile('.github/workflows/verify.yml', 'utf8');
  assert.match(workflow, /build apk --release --flavor production/); assert.match(workflow, /build apk --release --flavor localTest/);
  assert.match(workflow, /node apps\/admin\/scripts\/build-preview\.mjs/); assert.match(workflow, /node tests\/f4-shared-ui\.mjs/);
  assert.match(workflow, /node tests\/f4-browser\.mjs --preview --mobile/);
  const build = await readFile('apps/admin/scripts/build-preview.mjs', 'utf8');
  assert.match(build, /--no-web-resources-cdn/); assert.match(build, /lib\/preview_main\.dart/);
  assert.doesNotMatch(build, /\/opt\/|\/home\/demo|HELPY_API_URL|session/);
});
