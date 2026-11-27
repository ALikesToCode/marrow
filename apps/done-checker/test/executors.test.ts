import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createDoneCheckerApp } from '../src/app.ts';
import { commandKey, tailOf } from '../src/executor.ts';
import { gitRequest } from '../src/git.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import { RecordedExecutor } from '../src/recorded-executor.ts';
import type { RecordingFile } from '../src/recorded-executor.ts';
import { FAKE_BASE, FakeExecutor, TempRepo, cleanUp, criterionTaking, evidenceAbout, snapshotWith, tempDir } from './support.ts';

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

  // Each command prints the pid of a process that leaves the process group and holds the output
  // open for 6 seconds. Before the fix, the executor waited for it and answered after 6 seconds.
  const escapes: Array<[string, string]> = [
    ['setsid', 'setsid sleep 6 & echo "started $!"'],
    ['a detached child', `node -e "const c = require('node:child_process').spawn('sleep', ['6'], { detached: true, stdio: 'inherit' }); console.log('started ' + c.pid)"`],
  ];
  const hasSetsid = spawnSync('setsid', ['--version']).status === 0;

  for (const [how, command] of escapes) {
    it.skipIf(how === 'setsid' && !hasSetsid)(`answers soon after the timeout when ${how} keeps the output open`, async () => {
      const started = Date.now();
      const result = await new LocalExecutor({ graceMs: 200 }).run({ command, cwd: await tempDir(), timeoutMs: 1000, maxOutputBytes: 1024 });
      const elapsed = Date.now() - started;
      const pid = Number(/started (\d+)/.exec(result.output)?.[1]);
      if (pid > 0) process.kill(pid, 'SIGKILL');
      expect(elapsed).toBeLessThan(3000);
      expect(result).toMatchObject({ timedOut: true, leftRunning: true, exitCode: null });
      expect(result.output).toMatch(/started \d+/);
    });
  }

  it('says when a process outside the group may still be running', async () => {
    const executor = new FakeExecutor().on('npm test', { exitCode: null, timedOut: true, leftRunning: true, output: 'started' });
    const check = createDoneCheckerApp({ executor, sampleRepoRoot: '/unused' }).evidenceKinds['tests-pass']?.[0];
    const result = await check?.run(evidenceAbout('tests-pass'), snapshotWith({ repository: '/work/shop', testCommand: 'npm test', baseRef: FAKE_BASE }), criterionTaking('tests-pass'));
    expect(result?.passed).toBe(false);
    expect(result?.reason).toMatch(/did not finish within 120 seconds\. Its process group was stopped, but a process it started had left the group/);
  });

  it('does not run anything when the folder does not exist', async () => {
    const result = await executor.run({ command: 'echo should-not-run', cwd: '/no/such/folder/anywhere', ...limits });
    expect(result.exitCode).toBeNull();
    expect(result.error).toMatch(/does not exist/);
    expect(result.output).toBe('');
  });

  it('clones only the committed work, into a new folder that discard deletes', async () => {
    const repo = await TempRepo.create({ 'a.txt': 'committed\n', '.gitignore': 'node_modules/\n' });
    await repo.write({ 'a.txt': 'edited, not committed\n', 'new.txt': 'untracked\n', 'node_modules/x/index.js': 'ignored\n' });
    const head = (await repo.git('rev-parse', 'HEAD')).trim();
    for (const bare of [false, true]) {
      const cloned = await executor.clone({ repository: repo.dir, commit: head, bare, ...limits });
      if (!cloned.ok) throw new Error(cloned.reason);
      const { clone } = cloned;
      expect(clone.commit).toBe(head);
      expect(clone.dir.startsWith(repo.dir)).toBe(false);
      if (!bare) {
        expect(await readFile(join(clone.dir, 'a.txt'), 'utf8')).toBe('committed\n');
        expect(existsSync(join(clone.dir, 'new.txt'))).toBe(false);
        expect(existsSync(join(clone.dir, 'node_modules'))).toBe(false);
      }
      await executor.discard(clone);
      expect(existsSync(clone.dir)).toBe(false);
      expect(existsSync(dirname(clone.dir))).toBe(false);
    }
  });

  it('refuses to clone a folder that is not the top of a git repository, or has no commit', async () => {
    const repo = await TempRepo.create({ 'sub/a.txt': 'a\n' });
    const plain = await tempDir();
    const empty = await tempDir();
    await TempRepo.open(empty).git('init', '--quiet');
    for (const [repository, reason] of [
      [plain, /must be the top folder of a git repository/],
      [join(repo.dir, 'sub'), /must be the top folder of a git repository/],
      [empty, /^There is no commit a{40} in the committed work of /],
      ['/no/such/folder/anywhere', /does not exist/],
    ] as const) {
      const cloned = await executor.clone({ repository, commit: 'a'.repeat(40), bare: true, ...limits });
      expect(!cloned.ok && cloned.reason).toMatch(reason);
    }
  });

  it('clones exactly the commit named, not HEAD, and refuses one no branch or tag reaches', async () => {
    const repo = await TempRepo.create({ 'a.txt': 'first\n' });
    const first = (await repo.git('rev-parse', 'HEAD')).trim();
    await repo.write({ 'a.txt': 'second\n' });
    await repo.commit('Second');
    const cloned = await executor.clone({ repository: repo.dir, commit: first, bare: false, ...limits });
    if (!cloned.ok) throw new Error(cloned.reason);
    expect(cloned.clone.commit).toBe(first);
    expect(await readFile(join(cloned.clone.dir, 'a.txt'), 'utf8')).toBe('first\n');
    await executor.discard(cloned.clone);

    // A commit dropped by a reset is still in the agent's object store, but not in its committed history.
    await repo.write({ 'a.txt': 'dropped\n' });
    await repo.commit('Dropped');
    const dropped = (await repo.git('rev-parse', 'HEAD')).trim();
    await repo.git('reset', '--quiet', '--hard', first);
    expect((await repo.git('cat-file', '-t', dropped)).trim()).toBe('commit');
    for (const bare of [false, true]) {
      const refused = await executor.clone({ repository: repo.dir, commit: dropped, bare, ...limits });
      expect(!refused.ok && refused.reason).toMatch(new RegExp(`^There is no commit ${dropped} in the committed work of .*none of them reaches that commit`));
    }
    for (const commit of ['HEAD', 'main', first.slice(0, 12), '--upload-pack=touch /tmp/x']) {
      const refused = await executor.clone({ repository: repo.dir, commit, bare: true, ...limits });
      expect(!refused.ok && refused.reason).toMatch(/is not a full commit hash, so no commit of .* was copied/);
    }
  });

  it('is not fooled by a branch named like the commit hash', async () => {
    const repo = await TempRepo.create({ 'a.txt': 'named\n' });
    const named = (await repo.git('rev-parse', 'HEAD')).trim();
    await repo.write({ 'a.txt': 'other\n' });
    await repo.commit('Other');
    // The trick: a branch whose name is the named commit's hash, pointing at another commit, checked out.
    await repo.git('checkout', '--quiet', '-b', named);
    expect((await repo.git('rev-parse', `refs/heads/${named}`)).trim()).not.toBe(named);

    const plain = await executor.clone({ repository: repo.dir, commit: named, bare: false, ...limits });
    if (!plain.ok) throw new Error(plain.reason);
    expect(await readFile(join(plain.clone.dir, 'a.txt'), 'utf8')).toBe('named\n');
    await executor.discard(plain.clone);

    const bare = await executor.clone({ repository: repo.dir, commit: named, bare: true, ...limits });
    if (!bare.ok) throw new Error(bare.reason);
    const shown = await executor.run(gitRequest(['show', '--no-patch', '--format=%H', named], bare.clone.dir, limits));
    // Read as the object it names, with no ambiguity warning mixed into the output.
    expect(shown.output).toBe(`${named}\n`);
    await executor.discard(bare.clone);
  });

  it('drops inherited GIT_ variables, such as a GIT_DIR pointing at another repository', async () => {
    const saved = process.env['GIT_DIR'];
    process.env['GIT_DIR'] = '/somewhere/else/.git';
    try {
      const result = await executor.run({ command: 'echo "[$GIT_DIR]"', cwd: await tempDir(), ...limits });
      expect(result.output.trim()).toBe('[]');
    } finally {
      if (saved === undefined) delete process.env['GIT_DIR'];
      else process.env['GIT_DIR'] = saved;
    }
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
    clones: [{ repository: 'negative-prices', commit: 'b'.repeat(40) }],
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

  it('replays the commit a recorded clone held, and makes no copy', async () => {
    const cloned = await executor.clone({ repository: 'recorded-sample/negative-prices', commit: 'b'.repeat(40), bare: false, ...limits });
    expect(cloned).toEqual({
      ok: true,
      clone: { dir: 'recorded-sample/negative-prices', commit: 'b'.repeat(40), source: { kind: 'recorded', recordedAt: '2026-11-27T06:00:00.000Z' } },
    });
    const missing = await executor.clone({ repository: '/home/someone/project', commit: 'b'.repeat(40), bare: true, ...limits });
    expect(!missing.ok && missing.reason).toMatch(/hosted demo has no recording of the committed work in \/home\/someone\/project/);
    // A claim about any other commit has nothing to replay.
    const other = await executor.clone({ repository: 'recorded-sample/negative-prices', commit: 'e'.repeat(40), bare: true, ...limits });
    expect(!other.ok && other.reason).toMatch(/has recordings of commit b{40} of recorded-sample\/negative-prices only, not of commit e{40}/);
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
