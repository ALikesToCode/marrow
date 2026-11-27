import { afterAll, describe, expect, it } from 'vitest';
import { commandKey, tailOf } from '../src/executor.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import { RecordedExecutor } from '../src/recorded-executor.ts';
import type { RecordingFile } from '../src/recorded-executor.ts';
import { cleanUp, tempDir } from './support.ts';

afterAll(cleanUp);

const limits = { timeoutMs: 10_000, maxOutputBytes: 64 * 1024 };

describe('LocalExecutor', () => {
  const executor = new LocalExecutor();

  it('runs a shell command line in the folder and keeps stdout and stderr', async () => {
    const dir = await tempDir();
    const result = await executor.run({ command: 'pwd; echo to-stderr >&2; exit 0', cwd: dir, ...limits });
    expect(result.exitCode).toBe(0);
    expect(result.error).toBeNull();
    expect(result.output).toContain(dir);
    expect(result.output).toContain('to-stderr');
    expect(result.source).toEqual({ kind: 'live' });
  });

  it('reports a failing exit code', async () => {
    const result = await executor.run({ command: 'echo failing; exit 3', cwd: await tempDir(), ...limits });
    expect(result.exitCode).toBe(3);
    expect(result.timedOut).toBe(false);
    expect(result.output.trim()).toBe('failing');
  });

  it('keeps only the end of long output', async () => {
    const result = await executor.run({
      command: `node -e "for (let i = 0; i < 5000; i++) console.log('line ' + i)"`,
      cwd: await tempDir(),
      timeoutMs: 10_000,
      maxOutputBytes: 200,
    });
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.output)).toBeLessThanOrEqual(200);
    expect(result.output).toContain('line 4999');
    expect(result.output).not.toContain('line 0\n');
  });

  it('stops a command that runs past its timeout, with everything it started', async () => {
    const started = Date.now();
    const result = await executor.run({
      command: 'sleep 30 & sleep 30',
      cwd: await tempDir(),
      timeoutMs: 300,
      maxOutputBytes: 1024,
    });
    expect(result.timedOut).toBe(true);
    expect(result.exitCode).toBeNull();
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it('does not run anything when the folder does not exist', async () => {
    const result = await executor.run({ command: 'echo should-not-run', cwd: '/no/such/folder/anywhere', ...limits });
    expect(result.exitCode).toBeNull();
    expect(result.error).toMatch(/does not exist/);
    expect(result.output).toBe('');
  });

  it('passes args to a program directly, without a shell', async () => {
    const result = await executor.run({ command: 'echo', args: ['$HOME; echo injected'], cwd: await tempDir(), ...limits });
    expect(result.output.trim()).toBe('$HOME; echo injected');
  });
});

describe('RecordedExecutor', () => {
  const file: RecordingFile = {
    note: 'test',
    recordedAt: '2026-11-27T06:00:00.000Z',
    recordedWith: 'test',
    results: [
      {
        repository: 'negative-prices',
        command: 'node --test',
        exitCode: 1,
        timedOut: false,
        output: 'ℹ fail 1\n',
        truncated: false,
        durationMs: 80,
        error: null,
      },
    ],
  };
  const executor = new RecordedExecutor(file, 'recorded-sample');

  it('replays a recorded result and marks it as recorded', async () => {
    const result = await executor.run({ command: 'node --test', cwd: 'recorded-sample/negative-prices', ...limits });
    expect(result.exitCode).toBe(1);
    expect(result.output).toBe('ℹ fail 1\n');
    expect(result.source).toEqual({ kind: 'recorded', recordedAt: '2026-11-27T06:00:00.000Z' });
  });

  it('says plainly that it cannot run a command it has no recording for', async () => {
    for (const request of [
      { command: 'npm test', cwd: 'recorded-sample/negative-prices' },
      { command: 'node --test', cwd: '/home/someone/project' },
    ]) {
      const result = await executor.run({ ...request, ...limits });
      expect(result.exitCode).toBeNull();
      expect(result.error).toMatch(/hosted demo has no recorded result/);
      expect(result.error).toMatch(/cannot run commands/);
      expect(result.source.kind).toBe('recorded');
    }
  });
});

describe('helpers', () => {
  it('commandKey writes a program and its args as one line', () => {
    expect(commandKey({ command: 'node --test' })).toBe('node --test');
    expect(commandKey({ command: 'git', args: ['diff', '--name-only'] })).toBe('git diff --name-only');
  });

  it('tailOf keeps the last lines and characters', () => {
    expect(tailOf('a\nb\nc\nd\n', 2)).toBe('c\nd');
    expect(tailOf('x'.repeat(50), 5, 10)).toBe(`…${'x'.repeat(9)}`);
  });
});
