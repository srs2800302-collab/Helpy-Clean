import assert from 'node:assert/strict';
import test from 'node:test';
import { runProcess } from './process-runner.mjs';

test('F5 verification records real exit status and bounded output without treating a log message as success', async () => {
  const result = await runProcess(process.execPath, ['-e', 'console.log("PASS");process.exitCode=3']);
  assert.equal(result.exitCode, 3);
  assert.match(result.stdout, /PASS/);
  assert.equal(result.failure, undefined);
  const excessive = await runProcess(process.execPath, ['-e', 'console.log("x".repeat(10000))'], { maxOutputBytes: 64 });
  assert.equal(excessive.failure, 'output_limit');
});

test('F5 verification timeout terminates a stubborn child and its inherited-pipe descendant', async () => {
  const result = await runProcess(process.execPath, ['-e', `
    const {spawn}=require('node:child_process');
    process.on('SIGTERM',()=>{});
    const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'inherit'});
    console.log(child.pid);setInterval(()=>{},1000);
  `], { timeoutMs: 500, graceMs: 100 });
  assert.equal(result.failure, 'timeout');
  assert.equal(result.signal, 'SIGKILL');
  assert.ok(Number(result.stdout.trim()) > 0);
});
