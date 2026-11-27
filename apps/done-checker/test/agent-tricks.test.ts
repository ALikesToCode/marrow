// Ways a coding agent fooled the checks, each reproduced on a real git repository and run through
// the real API, checks and local executor. Each test first shows the trick still works on plain git
// in the agent's own repository, then that the checks see through it. The agent owns that
// repository: its refs, index, config and ignored files.

import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Claim, JobState } from '@marrow/core';
import { LocalExecutor } from '../src/local-executor.ts';
import { AS_AGENT, AS_DEVELOPER, getJob, memoryApi, post } from './http-support.ts';
import { TempRepo, cleanUp, tempDir } from './support.ts';

const executor = new LocalExecutor();
let app: Hono;

beforeAll(async () => {
  // The sample tasks are not used here; their repositories do not exist, so their claims are rejected.
  app = await memoryApi({ executor, mode: 'local', sampleRepoRoot: '/no/sample/repos', demo: false });
});
afterAll(cleanUp);

/** Writes a task as the developer, through the API, and returns it as stored. */
async function writeTask(repo: TempRepo, fields: Record<string, string>, criteria: string[]): Promise<JobState> {
  const response = await post(
    app,
    '/api/jobs',
    { spec: { title: 'A task', fields: { change: 'Make the change.', repository: repo.dir, ...fields } }, criteria },
    AS_DEVELOPER,
  );
  expect(response.status).toBe(201);
  return getJob(app, ((await response.json()) as { jobId: string }).jobId);
}

/** Claims criterion `index` as the agent and returns the stored claim. */
async function claim(job: JobState, index: number, evidenceKind: string, payload: unknown): Promise<Claim> {
  const criterion = job.criteria[index];
  if (criterion === undefined) throw new Error(`no criterion ${index}`);
  await post(app, `/api/jobs/${job.id}/claims`, { criterionId: criterion.id, criterionWording: criterion.wording, evidence: { evidenceKind, payload } }, AS_AGENT);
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

const FILES_CRITERION = 'The agent lists exactly the files it changed.';

describe('pinning the base when a task is written', () => {
  it('stores the full hash of a named base, and of HEAD when none is named', async () => {
    const repo = await TempRepo.create({ 'a.txt': 'a\n' });
    const base = await headOf(repo, 'base');
    await repo.write({ 'a.txt': 'b\n' });
    await repo.commit('Second');
    expect((await writeTask(repo, { baseRef: 'base' }, ['Done.'])).spec.fields['baseRef']).toBe(base);
    expect((await writeTask(repo, { baseRef: base }, ['Done.'])).spec.fields['baseRef']).toBe(base);
    expect((await writeTask(repo, {}, ['Done.'])).spec.fields['baseRef']).toBe(await headOf(repo));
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
      const response = await post(app, '/api/jobs', { spec: { title: 'T', fields: { change: 'x', ...fields } }, criteria: ['Done.'] }, AS_DEVELOPER);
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
    const job = await writeTask(repo, { baseRef: 'base', expectedFiles: 'src/price.js' }, [FILES_CRITERION]);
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
});
