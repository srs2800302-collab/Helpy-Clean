import { spawn } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The IPC owner can be SIGKILLed during a media operation. Its disconnect must
// terminate the browser group as well, not leave private decoded pixels alive.
let child, stopping = false;
function stop() {
  stopping = true;
  if (!child?.pid) return;
  try { if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL'); }
  catch (error) { if (error.code !== 'ESRCH') throw error; }
}
process.on('disconnect', stop); process.on('SIGTERM', stop); process.on('SIGINT', stop);
if (!process.connected) process.exit(1);
const args = JSON.parse(process.argv[2]);
if (!Array.isArray(args) || !args.every(value => typeof value === 'string')) process.exit(1);
const directory = args.find(value => value.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
if (!directory || path.dirname(path.resolve(directory)) !== path.resolve(tmpdir()) || !path.basename(directory).startsWith('helpy-f5-images-')) process.exit(1);
process.stdout.on('error', stop); process.stderr.on('error', stop);
child = spawn(process.env.CHROME_EXECUTABLE ?? 'google-chrome', args, { detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
child.once('error', () => process.exit(1));
child.once('close', async code => { const expected = stopping; stop(); await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); process.exit(expected ? 0 : code ?? 1); });
child.once('spawn', () => {
  if (process.connected && !stopping) process.send({ type: 'spawned', pid: child.pid }, error => { if (error) stop(); });
  if (stopping || !process.connected) stop();
});
