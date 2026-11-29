import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
// Chrome's test asset channel does not complete JSON asset requests on this SDK.
// Supply the exact production catalogue as a compile-time test input, not a substitute UI.
const catalog = await readFile(path.join(root, 'packages/contracts/lib/src/catalog.json'), 'utf8');
const result = spawnSync('flutter', ['test', `--dart-define=HELPY_TEST_CATALOG=${Buffer.from(catalog).toString('base64')}`, '--platform', 'chrome', '--reporter', 'expanded', 'test/f4_shared_ui_test.dart', 'test/f4_third_pass_test.dart', 'test/f4_fourth_pass_test.dart'], { cwd: path.join(root, 'apps/mobile'), stdio: 'inherit', timeout: 300000 });
if (result.error) console.error(result.error.message);
process.exitCode = result.status === 0 ? 0 : 1;
