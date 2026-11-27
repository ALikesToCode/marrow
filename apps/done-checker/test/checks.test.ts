import { afterAll, describe, expect, it } from 'vitest';
import type { Check, CheckResult, Evidence, JobState } from '@marrow/core';
import { DemoAgentRunner, createDoneCheckerApp } from '../src/app.ts';
import type { CommandExecutor } from '../src/executor.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import { RecordedExecutor } from '../src/recorded-executor.ts';
import { FAKE_HEAD, FakeExecutor, TempRepo, cleanUp, criterionTaking, snapshotWith, tempDir } from './support.ts';

afterAll(cleanUp);

function checksFor(executor: CommandExecutor, kind: string): Check[] {
  const checks = createDoneCheckerApp({ executor, sampleRepoRoot: '/unused' }).evidenceKinds[kind];
  if (checks === undefined) throw new Error(`no checks for ${kind}`);
  return checks;
}

/** Runs the checks on a claim whose criterion takes the claim's own kind, unless another criterion is given. */
async function runAll(checks: Check[], evidence: Evidence, snapshot: JobState, criterion = criterionTaking(evidence.evidenceKind)): Promise<CheckResult[]> {
  return Promise.all(checks.map((check) => check.run(evidence, snapshot, criterion)));
}

const testsClaim = (payload: unknown = {}): Evidence => ({ evidenceKind: 'tests-pass', payload });
const filesClaim = (files: unknown): Evidence => ({ evidenceKind: 'files-changed', payload: { files } });

describe('tests-pass: test-command-passes', () => {
  const spec = { repository: '/work/shop', testCommand: 'npm test' };

  it('rejects a claim when the test command fails, with the end of the output as the reason', async () => {
    const executor = new FakeExecutor().on('npm test', { exitCode: 1, output: 'ok 1\nnot ok 2 - rounds half up\n# fail 1\n' });
    const [result] = await runAll(checksFor(executor, 'tests-pass'), testsClaim(), snapshotWith(spec));
    expect(result?.passed).toBe(false);
    expect(result?.reason).toMatch(/^Ran `npm test` in a fresh clone of commit cccccccccccc, the repository's HEAD: exit code 1, so the claim is rejected\./);
    expect(result?.reason).toContain('Only committed work counts');
    expect(result?.reason).toContain('not ok 2 - rounds half up\n# fail 1');
  });

  it('passes when the test command exits with 0', async () => {
    const executor = new FakeExecutor().on('npm test', { exitCode: 0, output: '# pass 12\n' });
    const [result] = await runAll(checksFor(executor, 'tests-pass'), testsClaim(), snapshotWith(spec));
    expect(result).toMatchObject({ passed: true });
    expect(result?.reason).toContain('exit code 0');
  });

  it("runs the task's command in a clone of the task's repository, whatever the claim says it ran", async () => {
    const executor = new FakeExecutor().on('npm test', { exitCode: 1, output: 'failed' });
    const claim = testsClaim({ command: 'true', exitCode: 0, outputTail: '# pass 99', note: 'All good.' });
    const [result] = await runAll(checksFor(executor, 'tests-pass'), claim, snapshotWith(spec));
    expect(result?.passed).toBe(false);
    expect(executor.clones).toEqual([expect.objectContaining({ repository: '/work/shop', bare: false })]);
    expect(executor.requests).toHaveLength(1);
    expect(executor.requests[0]).toMatchObject({ command: 'npm test', cwd: '/fake-clones/1' });
    expect(executor.requests[0]?.args).toBeUndefined();
    expect(executor.discarded).toEqual(['/fake-clones/1']);
  });

  it('runs the setup command in the clone first, and rejects without testing when it fails', async () => {
    const withSetup = { ...spec, setupCommand: 'npm ci' };
    const ok = new FakeExecutor().on('npm ci', { exitCode: 0 }).on('npm test', { exitCode: 0, output: '# pass 3' });
    const [passed] = await runAll(checksFor(ok, 'tests-pass'), testsClaim(), snapshotWith(withSetup));
    expect(passed?.passed).toBe(true);
    expect(ok.requests.map((r) => [r.command, r.cwd])).toEqual([
      ['npm ci', '/fake-clones/1'],
      ['npm test', '/fake-clones/1'],
    ]);

    const failing = new FakeExecutor().on('npm ci', { exitCode: 1, output: 'npm ERR! missing lockfile' });
    const [broken] = await runAll(checksFor(failing, 'tests-pass'), testsClaim(), snapshotWith(withSetup));
    expect(broken?.passed).toBe(false);
    expect(broken?.reason).toMatch(/^The setup command `npm ci`, run in a fresh clone of commit cccccccccccc.*failed with exit code 1, so `npm test` was not run and the claim is rejected\./);
    expect(broken?.reason).toContain('npm ERR! missing lockfile');
    expect(failing.requests.map((r) => r.command)).toEqual(['npm ci']);
    expect(failing.discarded).toEqual(['/fake-clones/1']);

    const slow = new FakeExecutor().on('npm ci', { exitCode: null, timedOut: true });
    const [stopped] = await runAll(checksFor(slow, 'tests-pass'), testsClaim(), snapshotWith(withSetup));
    expect(stopped?.reason).toMatch(/did not finish within 120 seconds, so `npm test` was not run/);
  });

  it('rejects when the repository cannot be cloned, and runs nothing', async () => {
    const executor = new FakeExecutor();
    executor.clone = async () => ({ ok: false, reason: 'Could not copy the committed work of /work/shop.' });
    const [result] = await runAll(checksFor(executor, 'tests-pass'), testsClaim(), snapshotWith(spec));
    expect(result).toMatchObject({ passed: false, reason: 'Could not copy the committed work of /work/shop.' });
    expect(executor.requests).toHaveLength(0);
  });

  it('rejects without running anything when the task names no test command', async () => {
    const executor = new FakeExecutor();
    const [result] = await runAll(checksFor(executor, 'tests-pass'), testsClaim({ command: 'true' }), snapshotWith({ repository: '/work/shop' }));
    expect(result?.passed).toBe(false);
    expect(result?.reason).toMatch(/names no test command/);
    expect(executor.requests).toHaveLength(0);
  });

  it('rejects when the command times out or cannot run', async () => {
    const timedOut = new FakeExecutor().on('npm test', { exitCode: null, timedOut: true, output: 'waiting…' });
    const [slow] = await runAll(checksFor(timedOut, 'tests-pass'), testsClaim(), snapshotWith(spec));
    expect(slow?.passed).toBe(false);
    expect(slow?.reason).toMatch(/did not finish within 120 seconds/);

    const missing = new FakeExecutor().on('npm test', { exitCode: null, error: 'The repository folder /work/shop does not exist on this machine.' });
    const [broken] = await runAll(checksFor(missing, 'tests-pass'), testsClaim(), snapshotWith(spec));
    expect(broken?.passed).toBe(false);
    expect(broken?.reason).toMatch(/did not run\. The repository folder \/work\/shop does not exist/);
  });

  it('says a replayed result is a recording, never a run made now', async () => {
    const executor = new RecordedExecutor(
      {
        note: '',
        recordedAt: '2026-11-27T06:00:00.000Z',
        recordedWith: '',
        clones: [{ repository: 'shop', commit: FAKE_HEAD }],
        results: [{ repository: 'shop', command: 'npm test', exitCode: 1, timedOut: false, output: '# fail 1', truncated: false, durationMs: 5, error: null }],
      },
      'recorded-sample',
    );
    const [result] = await runAll(checksFor(executor, 'tests-pass'), testsClaim(), snapshotWith({ repository: 'recorded-sample/shop', testCommand: 'npm test' }));
    expect(result?.passed).toBe(false);
    expect(result?.reason).toMatch(/^Replayed a recorded run of `npm test` \(recorded 2026-11-27 .*the hosted demo does not run commands\)/);
    expect(result?.reason).not.toMatch(/^Ran /);
  });
});

describe('every check, on a criterion that does not take its kind', () => {
  it('rejects without cloning or running anything, whatever the evidence', async () => {
    const executor = new FakeExecutor().on('npm test', { exitCode: 0 });
    const spec = snapshotWith({ repository: '/work/shop', testCommand: 'npm test', buildCommand: 'npm test', baseRef: 'a'.repeat(40) });
    for (const kind of ['tests-pass', 'build-passes', 'files-changed']) {
      const evidence = { evidenceKind: kind, payload: { files: ['a.js'] } };
      // A task stored before criteria named their kind: the criterion takes any kind.
      for (const result of await runAll(checksFor(executor, kind), evidence, spec, criterionTaking(null))) {
        expect(result.passed).toBe(false);
        expect(result.reason).toMatch(/^This criterion names no evidence kind, so the agent could choose which checks prove it\./);
      }
      const other = kind === 'files-changed' ? 'tests-pass' : 'files-changed';
      for (const result of await runAll(checksFor(executor, kind), evidence, spec, criterionTaking(other))) {
        expect(result.reason).toBe(`This criterion takes ${other} evidence only, not ${kind}.`);
      }
    }
    expect(executor.clones).toHaveLength(0);
    expect(executor.requests).toHaveLength(0);
  });
});

describe('build-passes: build-command-passes', () => {
  it('runs the build command, not the test command', async () => {
    const executor = new FakeExecutor().on('npm run build', { exitCode: 2, output: 'error TS2304' });
    const [result] = await runAll(
      checksFor(executor, 'build-passes'),
      { evidenceKind: 'build-passes', payload: {} },
      snapshotWith({ repository: '/work/shop', testCommand: 'npm test', buildCommand: 'npm run build' }),
    );
    expect(result?.passed).toBe(false);
    expect(result?.reason).toContain('exit code 2');
    expect(executor.requests.map((r) => r.command)).toEqual(['npm run build']);
  });
});

describe('files-changed, on a real git repository', () => {
  const executor = new LocalExecutor();
  const checks = () => checksFor(executor, 'files-changed');
  const base = { 'src/price.js': 'export const a = 1;\n', 'test/price.test.js': '// tests\n', 'README.md': '# Shop\n' };

  async function changedRepo(): Promise<TempRepo> {
    const repo = await TempRepo.create(base);
    await repo.write({ 'src/price.js': 'export const a = 2;\n', 'test/price.test.js': '// more tests\n' });
    await repo.commit('Agent change');
    return repo;
  }

  /** The base commit's full hash, as a task stores it. */
  async function baseOf(repo: TempRepo): Promise<string> {
    return (await repo.git('rev-parse', 'base')).trim();
  }

  it('passes both checks when the named files are touched and the list matches the diff', async () => {
    const repo = await changedRepo();
    const results = await runAll(
      checks(),
      filesClaim(['./test/price.test.js', 'src/price.js']),
      snapshotWith({ repository: repo.dir, baseRef: await baseOf(repo), expectedFiles: 'src/price.js, test/price.test.js' }),
    );
    expect(results.map((r) => [r.checkName, r.passed])).toEqual([
      ['named-files-touched', true],
      ['claimed-files-match-diff', true],
    ]);
    expect(results[0]?.reason).toContain('Changed: src/price.js, test/price.test.js');
  });

  it('rejects when the change misses a file the task names', async () => {
    const repo = await changedRepo();
    const [named] = await runAll(
      checks(),
      filesClaim(['src/price.js', 'test/price.test.js']),
      snapshotWith({ repository: repo.dir, baseRef: await baseOf(repo), expectedFiles: 'src/price.js\ntest/price.test.js\nREADME.md' }),
    );
    expect(named?.passed).toBe(false);
    expect(named?.reason).toMatch(/^The change does not touch README\.md, which the task names\./);
    expect(named?.reason).toContain('Named in the task: src/price.js, test/price.test.js, README.md');
  });

  it("rejects when the agent's list differs from the diff, in either direction", async () => {
    const repo = await changedRepo();
    const spec = snapshotWith({ repository: repo.dir, baseRef: await baseOf(repo) });
    const [, extra] = await runAll(checks(), filesClaim(['src/price.js', 'test/price.test.js', 'README.md']), spec);
    expect(extra?.passed).toBe(false);
    expect(extra?.reason).toMatch(/The agent lists README\.md, which the change does not touch\./);

    const [, missing] = await runAll(checks(), filesClaim(['src/price.js']), spec);
    expect(missing?.passed).toBe(false);
    expect(missing?.reason).toMatch(/The change touches test\/price\.test\.js, which the agent does not list\./);
  });

  it('leaves uncommitted and new files out of the change, and rejects a list that names them', async () => {
    const repo = await changedRepo();
    await repo.write({ 'README.md': '# Shop, edited\n', 'src/new.js': 'export {};\n' });
    const snapshot = snapshotWith({ repository: repo.dir, baseRef: await baseOf(repo), expectedFiles: 'src/price.js' });
    const [named, listed] = await runAll(checks(), filesClaim(['src/price.js', 'test/price.test.js', 'README.md', 'src/new.js']), snapshot);
    expect(named?.passed).toBe(true);
    expect(listed?.passed).toBe(false);
    expect(listed?.reason).toMatch(/^The agent lists README\.md, src\/new\.js, which the change does not touch\. Only committed work counts/);
    expect(listed?.reason).toContain('Uncommitted changes are not part of the claim.');

    await repo.commit('Commit the rest');
    const [, committed] = await runAll(checks(), filesClaim(['src/price.js', 'test/price.test.js', 'README.md', 'src/new.js']), snapshot);
    expect(committed?.passed).toBe(true);
  });

  it('rejects a task with no base, or a base that is not a pinned hash, without running git', async () => {
    const fake = new FakeExecutor();
    for (const [baseRef, reason] of [
      [undefined, /has no base commit/],
      ['base', /is not a pinned commit hash/],
      ['--output=/tmp/x', /is not a pinned commit hash/],
      ['abc123', /is not a pinned commit hash/],
    ] as const) {
      const [named, listed] = await runAll(
        checksFor(fake, 'files-changed'),
        filesClaim(['a.js']),
        snapshotWith({ repository: '/work/shop', expectedFiles: 'a.js', ...(baseRef === undefined ? {} : { baseRef }) }),
      );
      expect(named?.reason).toMatch(reason);
      expect(listed?.reason).toMatch(reason);
    }
    expect(fake.clones).toHaveLength(0);
    expect(fake.requests).toHaveLength(0);
  });

  it('rejects when the base commit is not in the committed history', async () => {
    const repo = await changedRepo();
    const [named] = await runAll(checks(), filesClaim(['src/price.js']), snapshotWith({ repository: repo.dir, baseRef: 'f'.repeat(40), expectedFiles: 'src/price.js' }));
    expect(named?.passed).toBe(false);
    expect(named?.reason).toMatch(/base commit f{40} is not in the history of the repository's committed work/);
  });

  it('rejects a claim that lists no files', async () => {
    const repo = await changedRepo();
    for (const payload of [{}, { files: 'src/price.js' }, { files: [1, 2] }, null]) {
      const [, result] = await runAll(checks(), { evidenceKind: 'files-changed', payload }, snapshotWith({ repository: repo.dir, baseRef: await baseOf(repo) }));
      expect(result?.passed).toBe(false);
      expect(result?.reason).toMatch(/does not list the files the agent changed/);
    }
  });

  it('rejects when the folder is not a git repository', async () => {
    const dir = await tempDir();
    const [result] = await runAll(checks(), filesClaim(['a.js']), snapshotWith({ repository: dir, baseRef: 'a'.repeat(40), expectedFiles: 'a.js' }));
    expect(result?.passed).toBe(false);
    expect(result?.reason).toMatch(/must be the top folder of a git repository/);
  });

  it('runs git directly in a bare clone, with fixed arguments and hardened settings, never through a shell', async () => {
    const baseHash = 'a'.repeat(40);
    const fake = new FakeExecutor()
      .on(`git cat-file -e ${baseHash}^{commit}`, { output: '' })
      .on(`git diff --no-renames --no-ext-diff --no-textconv --name-only --no-color -z ${baseHash} ${FAKE_HEAD}`, { output: 'a.js\u0000' });
    const results = await runAll(
      checksFor(fake, 'files-changed'),
      filesClaim(['a.js']),
      snapshotWith({ repository: '/work/shop', baseRef: baseHash, expectedFiles: 'a.js' }),
    );
    expect(results.every((r) => r.passed)).toBe(true);
    expect(fake.clones.every((c) => c.repository === '/work/shop' && c.bare)).toBe(true);
    expect(fake.requests.every((r) => r.command === 'git' && Array.isArray(r.args) && r.cwd.startsWith('/fake-clones/'))).toBe(true);
    expect(fake.requests[0]?.env).toMatchObject({
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_KEY_0: 'core.fsmonitor',
      GIT_CONFIG_VALUE_0: 'false',
      GIT_CONFIG_KEY_1: 'core.hooksPath',
      GIT_CONFIG_VALUE_1: '/dev/null',
    });
    expect(fake.discarded).toEqual(['/fake-clones/1', '/fake-clones/2']);
  });
});

describe('DemoAgentRunner', () => {
  const evidence = { evidenceKind: 'tests-pass', payload: {} };
  const runner = new DemoAgentRunner({ 'task-a': { tests: evidence, files: evidence } });

  function job(id: string, claims: Record<string, string[]>): JobState {
    return {
      ...snapshotWith({}),
      id,
      criteria: Object.entries(claims).map(([criterionId, statuses]) => ({
        id: criterionId,
        wording: `Criterion ${criterionId}`,
        rule: null,
        satisfied: false,
        changedBy: null,
        claims: statuses.map((status, i) => ({
          id: `${criterionId}-${i}`,
          criterionId,
          criterionWording: `Criterion ${criterionId}`,
          submitterIdentity: 'coding-agent',
          evidence,
          expectedChecks: ['x'],
          checkResults: [],
          verdict: null,
          status: status as 'submitted',
          submittedAt: '2026-11-27T00:00:00.000Z',
        })),
      })),
    };
  }

  it('claims only criteria with no claim, or whose latest claim was rejected, returned or retired', async () => {
    const result = await runner.run(job('task-a', { tests: ['rejected_by_check'], files: ['awaiting_review'] }));
    expect(result.ok && result.value.map((c) => c.criterionId)).toEqual(['tests']);

    const again = await runner.run(job('task-a', { tests: [], files: ['awaiting_review', 'returned'] }));
    expect(again.ok && again.value.map((c) => c.criterionId)).toEqual(['tests', 'files']);
  });

  it("claims with the evidence kind the criterion's rule names, whatever its script says", async () => {
    const state = job('task-a', { tests: [], files: [] });
    const files = state.criteria[1]!;
    files.rule = { evidenceKind: 'files-changed', params: {} };
    const result = await runner.run(state);
    expect(result.ok && result.value.map((c) => [c.criterionId, c.evidence.evidenceKind])).toEqual([
      ['tests', 'tests-pass'],
      ['files', 'files-changed'],
    ]);
  });

  it('makes no claim when nothing needs one, and knows only the sample tasks', async () => {
    const none = await runner.run(job('task-a', { tests: ['accepted'], files: ['awaiting_review'] }));
    expect(none.ok).toBe(false);
    const unknown = await runner.run(job('someone-elses-task', { tests: [] }));
    expect(!unknown.ok && unknown.error.message).toMatch(/only knows the sample tasks/);
  });
});
