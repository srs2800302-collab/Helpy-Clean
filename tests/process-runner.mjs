import { spawn } from 'node:child_process';

// Bound the complete process group, not just the wrapper holding its pipes open.
export async function runProcess(command, args, { cwd, env = process.env, timeoutMs = 1200000,
  graceMs = 5000, maxOutputBytes = 64 * 1024 * 1024, signal, onOutput = () => {} } = {}) {
  const grouped = process.platform !== 'win32';
  const child = spawn(command, args, { cwd, env, detached: grouped, stdio: ['ignore', 'pipe', 'pipe'] });
  const stdout = [], stderr = [];
  let size = 0, failure, escalation;
  const kill = value => {
    try { if (grouped && child.pid) process.kill(-child.pid, value); else child.kill(value); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  const stop = reason => {
    if (failure) return;
    failure = reason;
    kill('SIGTERM');
    escalation = setTimeout(() => kill('SIGKILL'), graceMs);
  };
  const abort = () => stop('interrupted');
  const timeout = setTimeout(() => stop('timeout'), timeoutMs);
  signal?.addEventListener('abort', abort, { once: true });
  for (const [stream, chunks, name] of [[child.stdout, stdout, 'stdout'], [child.stderr, stderr, 'stderr']]) {
    stream.on('data', bytes => {
      size += bytes.byteLength;
      if (size > maxOutputBytes) { stop('output_limit'); return; }
      chunks.push(bytes);
      try { onOutput(name, bytes); } catch { stop('log_unavailable'); }
    });
  }
  const result = await new Promise(resolve => {
    child.once('error', () => { failure = 'spawn_failed'; });
    child.once('close', (exitCode, exitSignal) => resolve({ exitCode, signal: exitSignal }));
    if (signal?.aborted) abort();
  });
  clearTimeout(timeout); clearTimeout(escalation);
  signal?.removeEventListener('abort', abort);
  if (failure) kill('SIGKILL');
  return { ...result, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), failure };
}
