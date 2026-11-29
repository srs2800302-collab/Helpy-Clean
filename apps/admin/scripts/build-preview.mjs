import { createHash } from 'node:crypto';
import { readdir, readFile, mkdir, cp, writeFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../../..'), mobile = path.join(root, 'apps/mobile');
const hash = createHash('sha256');
const sdk = spawnSync('flutter', ['--version', '--machine'], { encoding: 'utf8' });
if (sdk.status !== 0) throw new Error('Flutter SDK unavailable');
const identity = JSON.parse(sdk.stdout);
if (identity.flutterVersion !== '3.50.0' || identity.dartSdkVersion !== '3.14.0') throw new Error('Unsupported Flutter/Dart SDK');
hash.update(identity.frameworkRevision); hash.update(identity.engineRevision);
async function sources(directory) {
  for (const entry of (await readdir(path.join(root, directory), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) await sources(file); else { hash.update(file); hash.update(await readFile(path.join(root, file))); }
  }
}
for (const directory of ['apps/mobile/lib', 'apps/mobile/web', 'apps/mobile/assets', 'packages/contracts/lib']) await sources(directory);
for (const file of ['apps/mobile/pubspec.yaml', 'apps/mobile/pubspec.lock', 'packages/contracts/pubspec.lock']) hash.update(await readFile(path.join(root, file)));
const version = hash.digest('hex').slice(0, 16);
const result = spawnSync('flutter', ['build', 'web', '--release', '--target', 'lib/preview_main.dart', '--no-web-resources-cdn', '--csp', '--base-href', `/preview/${version}/`], { cwd: mobile, stdio: 'inherit' });
if (result.status !== 0) throw new Error(`Flutter preview build failed: ${result.status}`);
const output = path.join(root, 'apps/admin/public/preview');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
await cp(path.join(mobile, 'build/web'), path.join(output, version), { recursive: true });
await writeFile(path.join(output, 'manifest.json'), JSON.stringify({ version }) + '\n');
console.log(`Flutter preview: /preview/${version}/`);
