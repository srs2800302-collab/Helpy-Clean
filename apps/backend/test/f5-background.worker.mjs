import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler';
import { harness } from './f2-harness.mjs';
import { D1AtomicRepository } from '../dist/infrastructure/d1/d1-atomic-repository.js';

test('F5 BG-01 actual local Worker scheduled entrypoint executes persisted deadlines without Mobile/Admin or a public scheduler credential', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-cron-'));
  // getPlatformProxy takes the versioned root; CLI --persist-to appends v3.
  const options = { configPath: new URL('../wrangler.jsonc', import.meta.url).pathname, persist: { path: path.join(directory, 'v3') }, remoteBindings: false, envFiles: [] };
  let platform = await getPlatformProxy(options), child, workerOutput = '';
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const closed = new Promise(resolve => child.once('close', resolve));
    if (process.platform === 'win32') child.kill('SIGKILL'); else process.kill(-child.pid, 'SIGKILL');
    await closed;
  }
  t.after(async () => {
    await stop();
    await platform?.dispose(); await rm(directory, { recursive: true, force: true });
  });
  const migration = await readFile(new URL('../migrations/0001_f3_base.sql', import.meta.url), 'utf8');
  await platform.env.DB.batch(unstable_splitSqlQuery(migration).map(sql => platform.env.DB.prepare(sql)));
  const h = harness({ initialDuration: 10 }); await h.published('worker-scheduled-job');
  assert.equal((await new D1AtomicRepository(platform.env.DB).transact('seed-cron', 'fixture', 'seed', 'return', state => { Object.assign(state, h.repository.state); return { ok: true, value: null }; })).ok, true);
  await platform.dispose(); platform = null;
  child = spawn(process.execPath, [new URL('../../../node_modules/wrangler/bin/wrangler.js', import.meta.url).pathname,
    'dev', '--local', '--test-scheduled', '--ip', '127.0.0.1', '--port', '0', '--persist-to', directory],
  { cwd: new URL('../', import.meta.url), detached: process.platform !== 'win32', env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: 'true', TYPHOON_API_KEY: 'F5_UNUSABLE_CONTROLLED_TEST_VALUE' }, stdio: ['ignore', 'pipe', 'pipe'] });
  const origin = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Worker scheduled startup timeout')), 60000);
    const receive = chunk => {
      output += chunk;
      workerOutput = (workerOutput + chunk).slice(-8192);
      const match = /Ready on (http:\/\/127\.0\.0\.1:\d+)/.exec(output);
      if (match) { clearTimeout(timer); resolve(match[1]); }
      if (output.length > 65536) { clearTimeout(timer); reject(new Error('Unexpected Worker startup output')); }
    };
    child.stdout.on('data', receive); child.stderr.on('data', receive);
    child.once('error', () => { clearTimeout(timer); reject(new Error('Worker unavailable')); });
    child.once('exit', () => { clearTimeout(timer); reject(new Error('Worker exited during startup')); });
  });
  const response = await fetch(`${origin}/cdn-cgi/local/scheduled?format=json&cron=${encodeURIComponent('*/5 * * * *')}`, { signal: AbortSignal.timeout(30000) });
  const responseBody = await response.text();
  assert.equal(response.status, 200, `${responseBody}\n${workerOutput}`);
  assert.equal(JSON.parse(responseBody).outcome, 'ok');
  const repeated = await fetch(`${origin}/cdn-cgi/local/scheduled?format=json&cron=${encodeURIComponent('*/5 * * * *')}`, { signal: AbortSignal.timeout(30000) });
  assert.equal(repeated.status, 200);
  assert.equal((await repeated.json()).outcome, 'ok');
  const denied = await fetch(`${origin}/api/v1/commands`, { method: 'POST', headers: { authorization: 'Bearer hel-py-background', 'content-type': 'application/json' },
    body: JSON.stringify({ operationId: 'public-scheduler-spoof', command: { type: 'publication_deadline', jobId: 'worker-scheduled-job', cycleIndex: 0 } }), signal: AbortSignal.timeout(30000) });
  assert.equal(denied.status, 401);
  await stop();
  platform = await getPlatformProxy(options);
  const state = await new D1AtomicRepository(platform.env.DB).read();
  assert.equal(state.jobs['worker-scheduled-job'].state, 'expired');
  assert.equal(state.events.filter(event => event.type === 'publication_closed').length, 1);
  assert.deepEqual((await platform.env.DB.prepare('PRAGMA foreign_key_check').all()).results, []);
});
