import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const files = ['packages/contracts/lib/src/f3_api.g.dart', 'packages/contracts/lib/src/ui_keys.g.dart', 'packages/contracts/fixtures/f3-api.json'];
const before = await Promise.all(files.map(file => readFile(path.join(root, file))));
execFileSync(process.execPath, ['packages/contracts/scripts/generate-f3.mjs'], { cwd: root, stdio: 'inherit' });
execFileSync('dart', ['format', 'packages/contracts/lib'], { cwd: root, stdio: 'inherit' });
for (const [index, file] of files.entries()) {
  const after = await readFile(path.join(root, file));
  if (!after.equals(before[index])) {
    throw new Error(`Generated contract drift: ${file} (${before[index].length} bytes before, ${after.length} after)`);
  }
}
console.log('TS schemas -> generated Dart DTOs, UI keys and fixtures: byte-identical');
