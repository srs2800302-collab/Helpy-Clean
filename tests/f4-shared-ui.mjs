import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
// Supply the exact production catalogue without embedding its bytes in argv.
const catalog = await readFile(path.join(root, 'packages/contracts/lib/src/catalog.json'));
const server = createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== '/catalog.json') {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
  }).end(catalog);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const url = `http://127.0.0.1:${server.address().port}/catalog.json`;
  const child = spawn('flutter', [
    'test', `--dart-define=HELPY_TEST_CATALOG_URL=${url}`,
    '--platform', 'chrome', '--reporter', 'expanded',
    'test/f4_shared_ui_test.dart', 'test/f4_third_pass_test.dart',
    'test/f4_fourth_pass_test.dart',
  ], { cwd: path.join(root, 'apps/mobile'), stdio: 'inherit', timeout: 300000 });
  const [status] = await once(child, 'close');
  process.exitCode = status === 0 ? 0 : 1;
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
