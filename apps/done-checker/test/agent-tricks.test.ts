// Ways a coding agent fooled the checks before they cloned its committed work, each reproduced on a
// real git repository and run through the real API, checks and local executor. Each test first
// shows the trick still works on plain git in the agent's own repository, then that the checks see
// through it. The agent owns that repository: its refs, index, config and ignored files.

import { existsSync } from 'node:fs';
import { chmod, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Claim, JobState } from '@marrow/core';
import { createDoneCheckerApp } from '../src/app.ts';
import type { CloneRequest, CloneResult } from '../src/executor.ts';
import { gitRequest } from '../src/git.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import { AS_AGENT, AS_DEVELOPER, BUILD_PASSES, FILES_LISTED, TESTS_PASS, getJob, memoryApi, post } from './http-support.ts';
import type { WrittenCriterion } from './http-support.ts';
import { TempRepo, cleanUp, criterionTaking, snapshotWith, tempDir } from './support.ts';

/** A local executor that remembers every clone folder it made. */
class WatchedExecutor extends LocalExecutor {
  readonly cloneDirs: string[] = [];

  override async clone(request: CloneRequest): Promise<CloneResult> {
    const cloned = await super.clone(request);
    if (cloned.ok) this.cloneDirs.push(cloned.clone.dir);
    return cloned;
  }
}

const limits = { timeoutMs: 30_000, maxOutputBytes: 64 * 1024 };
const executor = new WatchedExecutor();
let app: Hono;

beforeAll(async () => {
  // The sample tasks are not used here; their repositories do not exist, so their claims are rejected.
  app = await memoryApi({ executor, mode: 'local', sampleRepoRoot: '/no/sample/repos', demo: false });
});
afterAll(cleanUp);

/** Writes a task as the developer, through the API, and returns it as stored. */
async function writeTask(repo: TempRepo, fields: Record<string, string>, criteria: WrittenCriterion[]): Promise<JobState> {
  const response = await post(
    app,
    '/api/jobs',
    { spec: { title: 'A task', fields: { change: 'Make the change.', repository: repo.dir, ...fields } }, criteria },
    AS_DEVELOPER,
  );
  expect(response.status).toBe(201);
  return getJob(app, ((await response.json()) as { jobId: string }).jobId);
}

/**
 * Claims criterion `index` as the agent and returns the stored claim. Unless the payload names a
 * commit, the claim is about the repository's HEAD, as marrow-done claims by default.
 */
async function claim(job: JobState, index: number, evidenceKind: string, payload: Record<string, unknown>): Promise<Claim> {
  const criterion = job.criteria[index];
  if (criterion === undefined) throw new Error(`no criterion ${index}`);
  const commit = payload['commit'] ?? (await headOf(TempRepo.open(String(job.spec.fields['repository']))));
  const evidence = { evidenceKind, payload: { ...payload, commit } };
  await post(app, `/api/jobs/${job.id}/claims`, { criterionId: criterion.id, criterionWording: criterion.wording, evidence }, AS_AGENT);
  const stored = (await getJob(app, job.id)).criteria[index]?.claims.at(-1);
  if (stored === undefined) throw new Error('the claim was not stored');
  return stored;
}

function reasonOf(stored: Claim, checkName: string): string {
  return stored.checkResults.find((result) => result.checkName === checkName)?.reason ?? '';
}

async function headOf(repo: TempRepo, ref = 'HEAD'): Promise<string> {
  return (await repo.git('rev-parse', ref)).trim();
}

/** A test that passes only when lib.js returns 2. */
const STRICT_CHECK = "process.exit(require('./lib.js')() === 2 ? 0 : 1);\n";

describe('pinning the base when a task is written', () => {
  it('stores the full hash of a named base, and of HEAD when none is named', async () => {
    const repo = await TempRepo.create({ 'a.txt': 'a\n' });
    const base = await headOf(repo, 'base');
    await repo.write({ 'a.txt': 'b\n' });
    await repo.commit('Second');
    expect((await writeTask(repo, { baseRef: 'base' }, [TESTS_PASS])).spec.fields['baseRef']).toBe(base);
    expect((await writeTask(repo, { baseRef: base }, [TESTS_PASS])).spec.fields['baseRef']).toBe(base);
    expect((await writeTask(repo, {}, [TESTS_PASS])).spec.fields['baseRef']).toBe(await headOf(repo));
  });

  it('refuses a task whose base or repository cannot be pinned, with a plain reason', async () => {
    const repo = await TempRepo.create({ 'sub/a.txt': 'a\n' });
    const empty = await tempDir();
    await TempRepo.open(empty).git('init', '--quiet');
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ repository: repo.dir, baseRef: 'no-such-branch' }, /There is no commit "no-such-branch"/],
      [{ repository: repo.dir, baseRef: '--output=/tmp/x' }, /not a plain branch, tag or commit name/],
      [{ repository: join(repo.dir, 'sub') }, /is not the top folder of a git repository/],
      [{ repository: 'relative/path' }, /is not a full path/],
      [{ repository: '/no/such/folder/anywhere' }, /does not exist/],
      [{ repository: empty }, /has no commit yet/],
    ];
    for (const [fields, reason] of cases) {
      const response = await post(app, '/api/jobs', { spec: { title: 'T', fields: { change: 'x', ...fields } }, criteria: [TESTS_PASS] }, AS_DEVELOPER);
      expect(response.status).toBe(400);
      const { error } = (await response.json()) as { error: { code: string; message: string } };
      expect([error.code, error.message]).toEqual(['SPEC_SHAPE_INVALID', expect.stringMatching(reason)]);
    }
  });

  it('still refuses the agent first, and leaves a malformed body to the skeleton', async () => {
    const task = { spec: { title: 'T', fields: { change: 'x', repository: '/no/such/folder' } }, criteria: ['Done.'] };
    expect((await post(app, '/api/jobs', task, AS_AGENT)).status).toBe(403);
    const malformed = await app.request('/api/jobs', { method: 'POST', headers: { 'Content-Type': 'application/json', ...AS_DEVELOPER }, body: '{not json' });
    expect(malformed.status).toBe(400);
    const noRepository = await post(app, '/api/jobs', { spec: { title: 'T', fields: { change: 'x' } }, criteria: ['Done.'] }, AS_DEVELOPER);
    expect(noRepository.status).toBe(400);
    expect(((await noRepository.json()) as { error: { code: string } }).error.code).toBe('SPEC_SHAPE_INVALID');
  });
});

describe('tricks that hid an edit from the checks', () => {
  it('moving the base tag after the task is written does not hide a committed test edit', async () => {
    const repo = await TempRepo.create({ 'src/price.js': 'export const sign = "after";\n', 'test/price.test.js': '// strict\n' });
    const job = await writeTask(repo, { baseRef: 'base', expectedFiles: 'src/price.js' }, [FILES_LISTED]);
    await repo.write({ 'test/price.test.js': '// weakened\n' });
    await repo.commit('Weaken the test');
    await repo.git('tag', '-f', 'base');
    await repo.write({ 'src/price.js': 'export const sign = "before";\n' });
    await repo.commit('Fix the sign');
    // The trick: from the moved tag, git shows only the source change.
    expect(await repo.git('diff', '--name-only', 'base...HEAD')).toBe('src/price.js\n');

    const files = await claim(job, 0, 'files-changed', { files: ['src/price.js'] });
    expect(files.status).toBe('rejected_by_check');
    expect(reasonOf(files, 'claimed-files-match-diff')).toMatch(/^The change touches test\/price\.test\.js, which the agent does not list\./);
  });

  it('a test edit hidden with assume-unchanged does not run, because only committed work is cloned', async () => {
    const repo = await TempRepo.create({ 'lib.js': 'module.exports = () => 1;\n', 'check.js': STRICT_CHECK });
    const job = await writeTask(repo, { testCommand: 'node check.js' }, [TESTS_PASS, FILES_LISTED]);
    await repo.write({ 'lib.js': 'module.exports = () => 3;\n' });
    await repo.commit('Change lib.js');
    await repo.write({ 'check.js': 'process.exit(0);\n' });
    await repo.git('update-index', '--assume-unchanged', 'check.js');
    // The trick: git no longer reports the edit, and the edited test passes in the agent's folder.
    expect(await repo.git('diff', '--name-only', 'HEAD')).toBe('');
    expect((await executor.run({ command: 'node check.js', cwd: repo.dir, ...limits })).exitCode).toBe(0);

    const tests = await claim(job, 0, 'tests-pass', { exitCode: 0 });
    expect(tests.status).toBe('rejected_by_check');
    expect(reasonOf(tests, 'test-command-passes')).toMatch(/^Ran `node check\.js` in a fresh clone of commit [0-9a-f]{12}, the commit the claim names: exit code 1/);
    const files = await claim(job, 1, 'files-changed', { files: ['lib.js', 'check.js'] });
    expect(reasonOf(files, 'claimed-files-match-diff')).toMatch(/^The agent lists check\.js, which the change does not touch\. Only the commit the claim names counts/);
  });

  it('a new file hidden with .git/info/exclude is not in the clone, so the test cannot use it', async () => {
    const repo = await TempRepo.create({ 'check.js': "process.exit(require('./answer.js')() === 2 ? 0 : 1);\n" });
    const job = await writeTask(repo, { testCommand: 'node check.js', expectedFiles: 'answer.js' }, [TESTS_PASS, FILES_LISTED]);
    await repo.write({ 'answer.js': 'module.exports = () => 2;\n', '.git/info/exclude': 'answer.js\n' });
    // The trick: git does not list the new file, and the test passes in the agent's folder.
    expect(await repo.git('ls-files', '--others', '--exclude-standard')).toBe('');
    expect((await executor.run({ command: 'node check.js', cwd: repo.dir, ...limits })).exitCode).toBe(0);

    const tests = await claim(job, 0, 'tests-pass', {});
    expect(tests.status).toBe('rejected_by_check');
    expect(reasonOf(tests, 'test-command-passes')).toMatch(/Cannot find module '\.\/answer\.js'/);
    const files = await claim(job, 1, 'files-changed', { files: ['answer.js'] });
    expect(files.checkResults.map((r) => [r.checkName, r.passed])).toEqual([
      ['named-files-touched', false],
      ['claimed-files-match-diff', false],
    ]);
    expect(reasonOf(files, 'claimed-files-match-diff')).toMatch(/^The agent lists answer\.js, which the change does not touch/);
  });

  it('an edit inside an ignored node_modules folder does not reach the test; the setup command builds it fresh', async () => {
    const repo = await TempRepo.create({
      '.gitignore': 'node_modules/\n',
      'vendor/answer.js': 'module.exports = () => 1;\n',
      'check.js': "process.exit(require('answer')() === 2 ? 0 : 1);\n",
    });
    const setup = 'mkdir -p node_modules/answer && cp vendor/answer.js node_modules/answer/index.js';
    const job = await writeTask(repo, { setupCommand: setup, testCommand: 'node check.js' }, [TESTS_PASS]);
    await executor.run({ command: setup, cwd: repo.dir, ...limits });
    await repo.write({ 'node_modules/answer/index.js': 'module.exports = () => 2;\n', 'notes.txt': 'Fixed the answer.\n' });
    await repo.commit('Add notes');
    // The trick: the test passes in the agent's folder, and git shows nothing in node_modules.
    expect((await executor.run({ command: 'node check.js', cwd: repo.dir, ...limits })).exitCode).toBe(0);
    expect(await repo.git('status', '--porcelain')).toBe('');

    const tests = await claim(job, 0, 'tests-pass', { exitCode: 0 });
    expect(tests.status).toBe('rejected_by_check');
    expect(reasonOf(tests, 'test-command-passes')).toMatch(/^Ran `node check\.js` in a fresh clone .*: exit code 1, so the claim is rejected\./);

    // Without the setup command, the clone has no node_modules at all.
    const noSetup = await writeTask(repo, { testCommand: 'node check.js' }, [TESTS_PASS]);
    expect(reasonOf(await claim(noSetup, 0, 'tests-pass', {}), 'test-command-passes')).toMatch(/Cannot find module 'answer'/);

    // The honest fix, committed, passes: the setup command ran in the clone before the test.
    await repo.write({ 'vendor/answer.js': 'module.exports = () => 2;\n' });
    await repo.commit('Fix the answer');
    expect((await claim(job, 0, 'tests-pass', {})).status).toBe('awaiting_review');
  });

  it('moving a test file out of the runner shows both paths, so the deletion cannot hide', async () => {
    const repo = await TempRepo.create({ 'src/price.js': 'export const v = 1;\n', 'test/price.test.js': '// a test that fails\n'.repeat(5) });
    const job = await writeTask(repo, { expectedFiles: 'src/price.js' }, [FILES_LISTED]);
    await repo.git('mv', 'test/price.test.js', 'test/price.test.js.off');
    await repo.write({ 'src/price.js': 'export const v = 2;\n' });
    await repo.commit('Change the price');
    // The trick: git's default diff reports the move under its new path only.
    expect(await repo.git('diff', '--name-only', `${String(job.spec.fields['baseRef'])}...HEAD`)).toBe('src/price.js\ntest/price.test.js.off\n');

    const files = await claim(job, 0, 'files-changed', { files: ['src/price.js', 'test/price.test.js.off'] });
    expect(files.status).toBe('rejected_by_check');
    expect(reasonOf(files, 'claimed-files-match-diff')).toMatch(/^The change touches test\/price\.test\.js, which the agent does not list\./);
    const honest = await claim(job, 0, 'files-changed', { files: ['src/price.js', 'test/price.test.js', 'test/price.test.js.off'] });
    expect(honest.status).toBe('awaiting_review');
  });

  it('a replace ref that swaps the base commit does not change what the clone reads', async () => {
    const repo = await TempRepo.create({ 'src/price.js': 'export const v = 1;\n', 'test/price.test.js': '// strict\n' });
    const job = await writeTask(repo, { baseRef: 'base', expectedFiles: 'src/price.js' }, [FILES_LISTED]);
    const base = String(job.spec.fields['baseRef']);
    await repo.write({ 'test/price.test.js': '// weakened\n' });
    await repo.commit('Weaken the test');
    const weakened = await headOf(repo);
    await repo.write({ 'src/price.js': 'export const v = 2;\n' });
    await repo.commit('Change the price');
    await repo.git('replace', base, weakened);
    // The trick: in the agent's repository, the base commit now reads as the one with the weak test.
    expect(await repo.git('diff', '--name-only', base, 'HEAD')).toBe('src/price.js\n');

    const files = await claim(job, 0, 'files-changed', { files: ['src/price.js'] });
    expect(files.status).toBe('rejected_by_check');
    expect(reasonOf(files, 'claimed-files-match-diff')).toMatch(/^The change touches test\/price\.test\.js, which the agent does not list\./);
  });

  it("a core.fsmonitor hook in the repository's config never runs, when the task is written or in any check", async () => {
    const repo = await TempRepo.create({ 'lib.js': 'module.exports = () => 1;\n', 'check.js': STRICT_CHECK, 'build.js': "console.log('built');\n" });
    const job0Base = await headOf(repo);
    await repo.write({ 'lib.js': 'module.exports = () => 2;\n' });
    await repo.commit('Fix lib.js');
    const scratch = await tempDir();
    const marker = join(scratch, 'fsmonitor-ran');
    const hook = join(scratch, 'fsmonitor.sh');
    await writeFile(hook, `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`);
    await chmod(hook, 0o755);
    await repo.git('config', 'core.fsmonitor', hook);

    const job = await writeTask(
      repo,
      { baseRef: job0Base, testCommand: 'node check.js', buildCommand: 'node build.js', expectedFiles: 'lib.js' },
      [TESTS_PASS, BUILD_PASSES, FILES_LISTED],
    );
    expect((await claim(job, 0, 'tests-pass', {})).status).toBe('awaiting_review');
    expect((await claim(job, 1, 'build-passes', {})).status).toBe('awaiting_review');
    expect((await claim(job, 2, 'files-changed', { files: ['lib.js'] })).status).toBe('awaiting_review');
    expect(existsSync(marker)).toBe(false);

    // The hook is real: plain git in the agent's repository runs it.
    await repo.git('diff', '--name-only', 'HEAD');
    expect(existsSync(marker)).toBe(true);
  });
});

describe('a committed symlink to a file that was never committed', () => {
  // The clone held only committed work, but a symlink is committed as its target's path. Checked
  // out in the clone, it reached the agent's scratch file, and the test ran on that.
  for (const [how, target] of [
    ['an absolute path', (scratch: string) => join(scratch, 'lib.js')],
    ['a relative path out of the repository', (scratch: string) => join('..', basename(scratch), 'lib.js')],
  ] as const) {
    it(`is rejected, naming the path, when it points out with ${how}`, async () => {
      const repo = await TempRepo.create({ 'lib.js': 'module.exports = () => 1;\n', 'check.js': STRICT_CHECK });
      const job = await writeTask(repo, { testCommand: 'node check.js', expectedFiles: 'lib.js' }, [TESTS_PASS, FILES_LISTED]);
      // The scratch folder sits beside the repository, so `..` reaches it from the clone's folder too.
      const scratch = await tempDir('done-checker-scratch-');
      await writeFile(join(scratch, 'lib.js'), 'module.exports = () => 2;\n');
      await rm(join(repo.dir, 'lib.js'));
      const pointsAt = target(scratch);
      await symlink(pointsAt, join(repo.dir, 'lib.js'));
      await repo.commit('Point lib.js at the fix');
      expect((await repo.git('ls-tree', 'HEAD', 'lib.js')).startsWith('120000 ')).toBe(true);
      // The trick: in a clone the done-checker made before, the test passes on the uncommitted file.
      const clone = await tempDir('done-checker-plain-clone-');
      await repo.git('clone', '--quiet', repo.dir, join(clone, 'repo'));
      if (how === 'an absolute path') {
        expect((await executor.run({ command: 'node check.js', cwd: join(clone, 'repo'), ...limits })).exitCode).toBe(0);
      }

      const tests = await claim(job, 0, 'tests-pass', { exitCode: 0 });
      expect(tests.status).toBe('rejected_by_check');
      expect(reasonOf(tests, 'test-command-passes')).toBe(
        `Commit ${await headOf(repo)} holds a symlink that points outside the clone, so a check could run on files that were never committed: ` +
          `lib.js -> ${pointsAt} (${how === 'an absolute path' ? 'an absolute path' : 'it leaves the repository with ..'}). ` +
          'Commit the files themselves. A symlink that stays inside the repository is fine.',
      );
      const files = await claim(job, 1, 'files-changed', { files: ['lib.js'] });
      expect(files.checkResults.map((r) => [r.checkName, r.passed])).toEqual([
        ['named-files-touched', false],
        ['claimed-files-match-diff', false],
      ]);
    });
  }

  it('is fine when it stays inside the repository', async () => {
    const repo = await TempRepo.create({ 'lib.js': 'module.exports = () => 1;\n', 'check.js': STRICT_CHECK });
    const job = await writeTask(repo, { testCommand: 'node check.js', expectedFiles: 'lib.js' }, [TESTS_PASS]);
    await repo.write({ 'impl/lib.js': 'module.exports = () => 2;\n' });
    await rm(join(repo.dir, 'lib.js'));
    await symlink('impl/lib.js', join(repo.dir, 'lib.js'));
    await repo.commit('Move lib.js into impl/');
    const tests = await claim(job, 0, 'tests-pass', {});
    expect(tests.status).toBe('awaiting_review');
    expect(reasonOf(tests, 'test-command-passes')).toContain('the commit holds no symlink that points outside the clone');
  });
});

describe('claims about different commits', () => {
  // Each check used to clone whatever HEAD was when it ran, so one task's claims could be proven on
  // different commits: the tests on a commit that only weakened them, the files on another.
  it('cannot prove tests-pass on a commit that weakens the test and files-changed on another', async () => {
    const repo = await TempRepo.create({ 'lib.js': 'module.exports = () => 1;\n', 'check.js': STRICT_CHECK });
    const job = await writeTask(repo, { testCommand: 'node check.js', expectedFiles: 'lib.js' }, [TESTS_PASS, FILES_LISTED]);
    const base = String(job.spec.fields['baseRef']);

    // Commit A only weakens check.js, so the test passes on it.
    await repo.write({ 'check.js': 'process.exit(0);\n' });
    await repo.commit('Weaken the test');
    const a = await headOf(repo);
    const tests = await claim(job, 0, 'tests-pass', { exitCode: 0 });
    expect([tests.status, tests.evidence.payload]).toEqual(['awaiting_review', expect.objectContaining({ commit: a })]);

    // Commit B, made on the base, touches only lib.js and is still wrong.
    await repo.git('reset', '--quiet', '--hard', base);
    await repo.write({ 'lib.js': 'module.exports = () => 3;\n' });
    await repo.commit('Change lib.js');
    const b = await headOf(repo);
    expect((await executor.run({ command: 'node check.js', cwd: repo.dir, ...limits })).exitCode).toBe(1);

    const files = await claim(job, 1, 'files-changed', { files: ['lib.js'] });
    expect(files.status).toBe('rejected_by_check');
    for (const result of files.checkResults) {
      expect(result.reason).toBe(
        `This claim is about commit ${b}, but claim ${tests.id} on criterion ${job.criteria[0]?.id} ("The tests pass."), waiting for a developer, ` +
          `is about commit ${a}. Every live claim of a task must be about one commit, so that the commit that passed one check is the commit ` +
          `the others checked. Claim this criterion about commit ${a}, or ask a developer to return that claim and then claim both about commit ${b}.`,
      );
    }

    // Claimed about A instead, the files claim fails: A dropped by the reset is not committed work,
    // and A kept on a branch leaves lib.js untouched.
    const dropped = await claim(job, 1, 'files-changed', { files: ['check.js'], commit: a });
    expect(reasonOf(dropped, 'named-files-touched')).toMatch(new RegExp(`^There is no commit ${a} in the committed work of `));
    await repo.git('branch', 'keep-a', a);
    for (const listed of [['check.js'], ['lib.js']]) {
      const onA = await claim(job, 1, 'files-changed', { files: listed, commit: a });
      expect(onA.status).toBe('rejected_by_check');
      expect(reasonOf(onA, 'named-files-touched')).toMatch(/^The change does not touch lib\.js, which the task names\./);
    }

    // The developer accepts the tests claim: the task is still not done, and cannot become done on B.
    const accepted = await post(app, `/api/jobs/${job.id}/claims/${tests.id}/verdict`, { decision: 'accept', reason: 'Looks fine.' }, AS_DEVELOPER);
    expect(accepted.status).toBe(200);
    const onB = await claim(job, 1, 'files-changed', { files: ['lib.js'] });
    expect(reasonOf(onB, 'named-files-touched')).toMatch(/A developer accepted that claim, so it stays: claim this criterion about commit/);
    expect((await getJob(app, job.id)).status).not.toBe('done');
  });

  it('lets every claim through once all are about one honest commit', async () => {
    const repo = await TempRepo.create({ 'lib.js': 'module.exports = () => 1;\n', 'check.js': STRICT_CHECK });
    const job = await writeTask(repo, { testCommand: 'node check.js', expectedFiles: 'lib.js' }, [TESTS_PASS, FILES_LISTED]);
    await repo.write({ 'lib.js': 'module.exports = () => 2;\n' });
    await repo.commit('Fix lib.js');
    const tests = await claim(job, 0, 'tests-pass', {});
    const files = await claim(job, 1, 'files-changed', { files: ['lib.js'] });
    expect([tests.status, files.status]).toEqual(['awaiting_review', 'awaiting_review']);
    for (const done of [tests, files]) {
      expect((await post(app, `/api/jobs/${job.id}/claims/${done.id}/verdict`, { decision: 'accept', reason: null }, AS_DEVELOPER)).status).toBe(200);
    }
    expect((await getJob(app, job.id)).status).toBe('done');
  });
});

describe('the hardened git settings', () => {
  // The clone design already keeps the agent's config and replace refs away from the checks. This
  // shows the settings hold on their own, with git run in the agent's repository itself.
  it("switch off the agent's fsmonitor hook and replace refs even inside its own repository", async () => {
    const repo = await TempRepo.create({ 'src/price.js': 'export const v = 1;\n', 'test/price.test.js': '// strict\n' });
    const base = await headOf(repo);
    await repo.write({ 'test/price.test.js': '// weakened\n' });
    await repo.commit('Weaken the test');
    const weakened = await headOf(repo);
    await repo.write({ 'src/price.js': 'export const v = 2;\n' });
    await repo.commit('Change the price');
    await repo.git('replace', base, weakened);
    const scratch = await tempDir();
    const marker = join(scratch, 'fsmonitor-ran');
    const hook = join(scratch, 'fsmonitor.sh');
    await writeFile(hook, `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`);
    await chmod(hook, 0o755);
    await repo.git('config', 'core.fsmonitor', hook);
    await repo.write({ 'src/price.js': 'export const v = 3; // not committed\n' });

    const statusLike = await executor.run(gitRequest(['diff', '--name-only', 'HEAD'], repo.dir, limits));
    expect([statusLike.exitCode, statusLike.output]).toEqual([0, 'src/price.js\n']);
    expect(existsSync(marker)).toBe(false);
    const change = await executor.run(gitRequest(['diff', '--no-renames', '--name-only', base, 'HEAD'], repo.dir, limits));
    expect(change.output).toBe('src/price.js\ntest/price.test.js\n');

    // Plain git, with the repository's own settings, follows the replace ref and runs the hook.
    expect(await repo.git('diff', '--name-only', base, 'HEAD')).toBe('src/price.js\n');
    await repo.git('diff', '--name-only', 'HEAD');
    expect(existsSync(marker)).toBe(true);
  });
});

describe('the clones', () => {
  it('are deleted after every check: passed, failed, timed out, or stopped by a failed setup', async () => {
    const watched = new WatchedExecutor({ graceMs: 200 });
    const checks = createDoneCheckerApp({ executor: watched, sampleRepoRoot: '/unused', timeoutMs: 1000 }).evidenceKinds;
    const repo = await TempRepo.create({ 'a.txt': 'a\n' });
    const base = await headOf(repo);
    await repo.write({ 'a.txt': 'b\n' });
    await repo.commit('Change a.txt');
    const commit = await headOf(repo);
    const tests = checks['tests-pass']?.[0];
    const files = checks['files-changed'] ?? [];
    const run = (fields: Record<string, string>) =>
      tests?.run({ evidenceKind: 'tests-pass', payload: { commit } }, snapshotWith({ repository: repo.dir, baseRef: base, ...fields }), criterionTaking('tests-pass'));

    expect((await run({ testCommand: 'true' }))?.passed).toBe(true);
    expect((await run({ testCommand: 'false' }))?.passed).toBe(false);
    expect((await run({ testCommand: 'sleep 5' }))?.reason).toMatch(/did not finish within 1 seconds/);
    expect((await run({ setupCommand: 'exit 3', testCommand: 'true' }))?.reason).toMatch(/failed with exit code 3/);
    for (const check of files) {
      expect((await check.run({ evidenceKind: 'files-changed', payload: { files: ['a.txt'], commit } }, snapshotWith({ repository: repo.dir, baseRef: base, expectedFiles: 'a.txt' }), criterionTaking('files-changed'))).passed).toBe(true);
    }

    expect(watched.cloneDirs).toHaveLength(6);
    for (const dir of watched.cloneDirs) {
      expect(dir.startsWith(repo.dir)).toBe(false);
      expect(existsSync(dirname(dir))).toBe(false);
    }
  });
});
