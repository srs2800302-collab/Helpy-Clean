import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalImages } from './f5-local-images.mjs';
import { CloudflareImageProcessor } from '../dist/infrastructure/media/cloudflare-image-processor.js';
import { syntheticPng as png } from './f5-image-fixture.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const stream = bytes => new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });

test('F5 INT-08/PORT-02 existing processor uses real local decode/WebP encode and applies EXIF orientation without private metadata', async () => {
  const images = new LocalImages(), processor = new CloudflareImageProcessor(images);
  const processed = await processor.process(png, 'image/png', 1572864);
  assert.equal(processed.ok, true);
  assert.deepEqual(await images.info(stream(processed.value)), { format: 'image/webp', width: 4, height: 8 });
  assert.equal(Buffer.from(processed.value).toString('ascii', 0, 4), 'RIFF');
  const jpeg = Buffer.from(await images.render(png, 1920, 1920, 95, 'image/jpeg'));
  const exif = Buffer.from([255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
  const oriented = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
  const result = await processor.process(oriented, 'image/jpeg', 1572864);
  assert.equal(result.ok, true);
  assert.deepEqual(await images.info(stream(result.value)), { format: 'image/webp', width: 8, height: 4 });
  assert.ok(!Buffer.from(result.value).includes(Buffer.from('EXIF'))); assert.ok(!Buffer.from(result.value).includes(Buffer.from('XMP ')));
});

test('F5 INT-08 bounded headers reject invalid MIME/dimensions before decode; malformed image and oversized encoded result never register as valid', async () => {
  const images = new LocalImages(), processor = new CloudflareImageProcessor(images);
  const large = Buffer.from(png); large.writeUInt32BE(100001, 16); large.writeUInt32BE(100001, 20);
  assert.equal((await processor.process(large, 'image/png', 1572864)).error.code, 'InvalidPhoto');
  assert.equal((await processor.process(png, 'image/jpeg', 1572864)).error.code, 'InvalidPhoto');
  assert.equal((await processor.process(png.subarray(0, 24), 'image/png', 1572864)).error.code, 'InvalidPhoto');
  assert.equal((await processor.process(png, 'image/png', 1)).error.code, 'InvalidPhoto');
});

test('F5 INT-08 image-owner IPC loss terminates the actual browser group and removes its private profile', { timeout: 30000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-images-'));
  const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--password-store=basic', '--remote-debugging-port=0', `--user-data-dir=${directory}`, 'about:blank'];
  const guardian = spawn(process.execPath, [fileURLToPath(new URL('./f5-owned-chrome.mjs', import.meta.url)), JSON.stringify(args)], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let output = ''; guardian.stderr.on('data', chunk => { output = (output + chunk).slice(-4096); });
  t.after(() => { if (guardian.exitCode === null && guardian.signalCode === null) guardian.kill('SIGTERM'); });
  const exited = once(guardian, 'exit');
  const [message] = await Promise.race([once(guardian, 'message'), exited.then(([code]) => { throw new Error(`Image guardian exited before readiness: ${code} ${output}`); })]);
  assert.equal(message.type, 'spawned'); assert.ok(Number.isSafeInteger(message.pid));
  guardian.disconnect(); assert.equal((await exited)[0], 0); guardian.stderr.destroy();
  assert.throws(() => process.kill(message.pid, 0), error => error.code === 'ESRCH');
  await assert.rejects(access(directory));
});
