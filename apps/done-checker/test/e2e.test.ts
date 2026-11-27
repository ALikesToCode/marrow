// End to end through the real server (Marrow's HTTP API with the in-memory adapter), the real checks
// and the local executor, on the sample repositories built in a temporary folder.

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Claim, JobState } from '@marrow/core';
import { LABELS, SAMPLE_TASKS } from '../src/app.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import { buildSampleRepos } from '../src/sample-repos.ts';
import { AS_AGENT, AS_DEVELOPER, TESTS_PASS, getJob, memoryApi, post, returnPendingClaim } from './http-support.ts';
import { TempRepo, cleanUp, tempDir } from './support.ts';

let app: Hono;
let root: string;

beforeAll(async () => {
  root = await tempDir('done-checker-e2e-');
  await buildSampleRepos(root);
  app = await memoryApi({
    executor: new LocalExecutor(),
    mode: 'local',
    sampleRepoRoot: root,
    demo: true,
    beforeReset: async () => {
      await buildSampleRepos(root);
    },
  });
});
afterAll(cleanUp);

function latest(job: JobState, criterionId: string): Claim {
  const claim = job.criteria.find((c) => c.id === criterionId)?.claims.at(-1);
  if (claim === undefined) throw new Error(`no claim for ${criterionId}`);
  return claim;
}

async function verdict(jobId: string, claimId: string, body: unknown, headers: Record<string, string>) {
  return post(app, `/api/jobs/${jobId}/claims/${claimId}/verdict`, body, headers);
}

describe('the seeded sample tasks', () => {
  for (const task of SAMPLE_TASKS) {
    for (const claim of task.claims) {
      const expected = claim.expect === 'review' ? 'awaiting_review' : 'rejected_by_check';
      const kind = task.criteria.find((c) => c.id === claim.criterionId)?.evidenceKind;
      it(`${task.id}: the ${kind} claim for "${claim.criterionId}" is ${expected}`, async () => {
        const job = await getJob(app, task.id);
        expect(latest(job, claim.criterionId).status).toBe(expected);
        expect(latest(job, claim.criterionId).evidence.evidenceKind).toBe(kind);
      });
    }
  }

  it('names a developer as the author of every sample task, never the agent', async () => {
    for (const task of SAMPLE_TASKS) {
      expect([task.id, (await getJob(app, task.id)).createdBy]).toEqual([task.id, 'dev-reviewer']);
    }
  });

  it('rejects the false "tests pass" claim with the failing output as the reason', async () => {
    const claim = latest(await getJob(app, 'negative-prices'), 'tests');
    const result = claim.checkResults[0];
    expect(result?.passed).toBe(false);
    expect(result?.reason).toMatch(/^Ran `node --test` in a fresh clone of commit [0-9a-f]{12}, the commit the claim names: exit code 1/);
    expect(result?.reason).toContain("'-$-12.50'");
    // The agent's own report said otherwise; it is kept as evidence but not believed.
    expect(claim.evidence.payload).toMatchObject({ exitCode: 0 });
  });

  it('rejects the claim whose change misses README.md, in both file checks', async () => {
    const claim = latest(await getJob(app, 'slug-max-length'), 'files');
    expect(claim.checkResults.map((r) => [r.checkName, r.passed])).toEqual([
      ['named-files-touched', false],
      ['claimed-files-match-diff', false],
    ]);
    expect(claim.checkResults[0]?.reason).toMatch(/does not touch README\.md/);
  });

  it('puts only the claims that passed every check in front of the developer', async () => {
    const queue: string[] = [];
    for (const task of SAMPLE_TASKS) {
      const job = await getJob(app, task.id);
      for (const criterion of job.criteria) {
        for (const claim of criterion.claims) if (claim.status === 'awaiting_review') queue.push(`${task.id}/${criterion.id}`);
      }
    }
    expect(queue.sort()).toEqual(
      ['negative-prices/files', 'slug-max-length/tests', 'truncate-helper/build', 'truncate-helper/files', 'truncate-helper/tests'].sort(),
    );
  });
});

describe('the review gate', () => {
  it('lets a developer accept every honest claim, which makes the task done', async () => {
    let job = await getJob(app, 'truncate-helper');
    for (const criterion of job.criteria) {
      const response = await verdict(job.id, latest(job, criterion.id).id, { decision: 'accept', reason: 'Checked the diff.' }, AS_DEVELOPER);
      expect(response.status).toBe(200);
    }
    job = await getJob(app, 'truncate-helper');
    expect(job.status).toBe('done');
  });

  it('never lets the agent record a verdict, whatever role it sends', async () => {
    const job = await getJob(app, 'slug-max-length');
    const claimId = latest(job, 'tests').id;
    for (const headers of [AS_AGENT, { ...AS_AGENT, 'X-Acting-Role': 'developer' }, { 'X-Acting-Identity': 'someone', 'X-Acting-Role': 'agent' }]) {
      const response = await verdict(job.id, claimId, { decision: 'accept', reason: null }, headers);
      expect(response.status).toBe(403);
      expect(((await response.json()) as { error: { code: string } }).error.code).toBe('ROLE_NOT_PERMITTED');
    }
    expect(latest(await getJob(app, 'slug-max-length'), 'tests').status).toBe('awaiting_review');
  });

  it('refuses a verdict from a viewer, and a verdict on a claim a check rejected', async () => {
    const job = await getJob(app, 'negative-prices');
    const viewer = await verdict(job.id, latest(job, 'files').id, { decision: 'accept', reason: null }, { 'X-Acting-Identity': 'visitor', 'X-Acting-Role': 'viewer' });
    expect(viewer.status).toBe(403);
    const rejected = await verdict(job.id, latest(job, 'tests').id, { decision: 'accept', reason: null }, AS_DEVELOPER);
    expect(rejected.status).toBe(409);
  });

  it('lets the developer return a claim with a reason, and the demo agent claim it again', async () => {
    let job = await getJob(app, 'slug-max-length');
    const returned = await verdict(job.id, latest(job, 'tests').id, { decision: 'return', reason: 'Add a test for maxLength 0.' }, AS_DEVELOPER);
    expect(returned.status).toBe(200);
    job = await getJob(app, 'slug-max-length');
    expect(latest(job, 'tests').status).toBe('returned');

    const run = await post(app, '/api/jobs/slug-max-length/runs', undefined, AS_DEVELOPER);
    job = (await run.json()) as JobState;
    // The demo agent claimed only "tests" again; "files" was rejected, so it claimed that too.
    expect(latest(job, 'tests').status).toBe('awaiting_review');
    expect(latest(job, 'files').status).toBe('rejected_by_check');
    expect(job.criteria.find((c) => c.id === 'tests')?.claims).toHaveLength(2);
  });
});

describe('claims from a coding agent', () => {
  it('rejects a claim that the tests pass, then accepts it about the fixed commit once every claim is about that commit', async () => {
    const repo = TempRepo.open(join(root, 'negative-prices'));
    const headNow = async () => (await repo.git('rev-parse', 'HEAD')).trim();
    const claimOf = (criterionId: string, wording: string, payload: Record<string, unknown>) => ({ criterionId, criterionWording: wording, evidence: { evidenceKind: criterionId === 'tests' ? 'tests-pass' : 'files-changed', payload } });
    const testsAt = async () => claimOf('tests', 'The tests pass.', { note: 'Done.', commit: await headNow() });
    const status = async (response: Response) => ((await response.json()) as { claimStatus: string }).claimStatus;
    const sampleCommit = SAMPLE_TASKS.find((task) => task.id === 'negative-prices')?.commit;
    expect(await headNow()).toBe(sampleCommit);

    const before = await post(app, '/api/jobs/negative-prices/claims', await testsAt(), AS_AGENT);
    expect(await status(before)).toBe('rejected_by_check');

    const fixed = [
      '/** Formats an amount in cents as dollars: formatPrice(-1250) is "-$12.50". */',
      'export function formatPrice(cents) {',
      "  if (!Number.isInteger(cents)) throw new TypeError('cents must be a whole number');",
      "  const sign = cents < 0 ? '-' : '';",
      '  return `${sign}$${(Math.abs(cents) / 100).toFixed(2)}`;',
      '}',
      '',
    ].join('\n');
    await writeFile(join(root, 'negative-prices', 'src', 'price.js'), fixed);
    // Uncommitted, the fix is not part of the claim: the checks run on a clone of the commit it names.
    const uncommitted = await post(app, '/api/jobs/negative-prices/claims', await testsAt(), AS_AGENT);
    expect(await status(uncommitted)).toBe('rejected_by_check');
    expect(latest(await getJob(app, 'negative-prices'), 'tests').checkResults[0]?.reason).toContain('Only that commit counts');

    await repo.commit('Fix the sign');
    const fixedCommit = await headNow();
    // The seeded files claim, waiting for review, is about the sample commit, so a tests claim about
    // the fix is rejected until a developer returns it.
    const split = await post(app, '/api/jobs/negative-prices/claims', await testsAt(), AS_AGENT);
    expect(await status(split)).toBe('rejected_by_check');
    expect(latest(await getJob(app, 'negative-prices'), 'tests').checkResults[0]?.reason).toMatch(
      new RegExp(`^This claim is about commit ${fixedCommit}, but claim .* on criterion files .* is about commit ${String(sampleCommit)}\\.`),
    );

    await returnPendingClaim(app, 'negative-prices', 'files');
    const after = await post(app, '/api/jobs/negative-prices/claims', await testsAt(), AS_AGENT);
    expect(after.status).toBe(201);
    expect(await status(after)).toBe('awaiting_review');
    const files = claimOf('files', latest(await getJob(app, 'negative-prices'), 'files').criterionWording, { files: ['src/price.js', 'test/price.test.js'], commit: fixedCommit });
    expect(await status(await post(app, '/api/jobs/negative-prices/claims', files, AS_AGENT))).toBe('awaiting_review');
  });

  it("runs the developer's command, not a command named in the claim", async () => {
    const repo = await TempRepo.create({ 'check.js': 'process.exit(1);\n' });
    const created = await post(
      app,
      '/api/jobs',
      {
        spec: { title: 'A task of my own', fields: { change: 'Make check.js pass.', repository: repo.dir, testCommand: 'node check.js' } },
        criteria: [TESTS_PASS],
      },
      AS_DEVELOPER,
    );
    expect(created.status).toBe(201);
    const { jobId } = (await created.json()) as { jobId: string };
    const job = await getJob(app, jobId);
    const criterion = job.criteria[0]!;
    const response = await post(
      app,
      `/api/jobs/${jobId}/claims`,
      {
        criterionId: criterion.id,
        criterionWording: criterion.wording,
        evidence: { evidenceKind: 'tests-pass', payload: { command: 'true', exitCode: 0, outputTail: 'all passed', commit: (await repo.git('rev-parse', 'HEAD')).trim() } },
      },
      AS_AGENT,
    );
    expect(((await response.json()) as { claimStatus: string }).claimStatus).toBe('rejected_by_check');
    const reason = latest(await getJob(app, jobId), criterion.id).checkResults[0]?.reason;
    expect(reason).toMatch(/^Ran `node check\.js`/);

    // The screens show the not-started text for this task too, though no claim came with the sample.
    expect((await getJob(app, jobId)).runStartedAt).toBeNull();
    expect(LABELS.runNotStarted).toBe('No run of the demo agent is recorded for this task.');
  });

  it('refuses a task written or reworded by the agent, or by anyone but a developer', async () => {
    const body = { spec: { title: 'Agent task', fields: { change: 'x', repository: '/tmp', testCommand: 'true' } }, criteria: ['Done.'] };
    for (const headers of [AS_AGENT, { ...AS_AGENT, 'X-Acting-Role': 'developer' }, { 'X-Acting-Identity': 'visitor', 'X-Acting-Role': 'viewer' }]) {
      const response = await post(app, '/api/jobs', body, headers);
      expect(response.status).toBe(403);
    }
    // With no identity at all, Marrow's own rule answers first: every write names who acts.
    const anonymous = await post(app, '/api/jobs', body, {});
    expect([anonymous.status, ((await anonymous.json()) as { error: { code: string } }).error.code]).toEqual([400, 'IDENTITY_HEADER_MISSING']);
    const reword = await post(app, '/api/jobs/negative-prices/criteria/tests', { newWording: 'Anything goes.' }, AS_AGENT);
    expect(reword.status).toBe(403);
  });
});

describe('the API around the skeleton', () => {
  it('says the checks run commands on this machine', async () => {
    const about = (await (await app.request('/api/about')).json()) as { mode: string; modeNote: string; demo: boolean };
    expect(about).toMatchObject({ mode: 'local', demo: true });
    expect(about.modeNote).toMatch(/run the test and build commands/);
  });

  it('refuses a reset from anyone but a developer, and never from the agent, and changes nothing', async () => {
    const created = await post(
      app,
      '/api/jobs',
      { spec: { title: 'Kept task', fields: { change: 'x', repository: (await TempRepo.create({ 'a.js': '' })).dir } }, criteria: [TESTS_PASS] },
      AS_DEVELOPER,
    );
    const { jobId } = (await created.json()) as { jobId: string };
    let rebuilt = 0;
    const counted = await memoryApi({
      executor: new LocalExecutor(),
      mode: 'local',
      sampleRepoRoot: root,
      demo: true,
      beforeReset: async () => {
        rebuilt += 1;
      },
    });
    for (const headers of [AS_AGENT, { ...AS_AGENT, 'X-Acting-Role': 'developer' }, { 'X-Acting-Identity': 'someone', 'X-Acting-Role': 'agent' }, { 'X-Acting-Identity': 'visitor', 'X-Acting-Role': 'viewer' }]) {
      for (const target of [app, counted]) {
        const response = await post(target, '/api/reset', undefined, headers);
        expect(response.status).toBe(403);
        expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(/Only a developer can reset/);
      }
    }
    for (const target of [app, counted]) {
      const anonymous = await post(target, '/api/reset', undefined, {});
      expect([anonymous.status, ((await anonymous.json()) as { error: { code: string } }).error.code]).toEqual([400, 'IDENTITY_HEADER_MISSING']);
    }
    expect(rebuilt).toBe(0);
    expect((await app.request(`/api/jobs/${jobId}`)).status).toBe(200);
  });

  it('knows the agent under any case of its identity, and refuses it before running anything', async () => {
    let rebuilt = 0;
    const counted = await memoryApi({
      executor: new LocalExecutor(),
      mode: 'local',
      sampleRepoRoot: root,
      demo: true,
      beforeReset: async () => {
        rebuilt += 1;
      },
    });
    for (const identity of ['Coding-Agent', 'CODING-AGENT']) {
      const asAgent = { 'X-Acting-Identity': identity, 'X-Acting-Role': 'developer' };
      // A reset is refused before the sample repositories are rebuilt.
      const reset = await post(counted, '/api/reset', undefined, asAgent);
      expect([reset.status, ((await reset.json()) as { error: { message: string } }).error.message]).toEqual([403, expect.stringMatching(/^Only a developer can reset/)]);
      // A task is refused before its base is pinned, which would run git in the repository.
      const task = { spec: { title: 'T', fields: { change: 'x', repository: '/no/such/folder' } }, criteria: [TESTS_PASS] };
      const created = await post(counted, '/api/jobs', task, asAgent);
      expect([created.status, ((await created.json()) as { error: { message: string } }).error.message]).toEqual([403, expect.stringMatching(/^Only a developer writes or changes a task/)]);
      // A verdict is refused by the done-checker's own guard.
      const job = await getJob(counted, 'slug-max-length');
      const verdictResponse = await post(counted, `/api/jobs/${job.id}/claims/${latest(job, 'tests').id}/verdict`, { decision: 'accept', reason: null }, asAgent);
      expect([verdictResponse.status, ((await verdictResponse.json()) as { error: { message: string } }).error.message]).toEqual([403, expect.stringMatching(/^The coding agent \("coding-agent"\) may submit claims but never records a verdict/)]);
    }
    expect(rebuilt).toBe(0);
  });

  it('puts the sample tasks and their repositories back on a demo reset by a developer', async () => {
    const response = await post(app, '/api/reset', undefined, AS_DEVELOPER);
    expect(response.status).toBe(200);
    const job = await getJob(app, 'negative-prices');
    // The fix made above is gone, so the false claim is rejected again.
    expect(latest(job, 'tests').status).toBe('rejected_by_check');
    expect(job.criteria.find((c) => c.id === 'tests')?.claims).toHaveLength(1);
    expect((await getJob(app, 'truncate-helper')).status).toBe('in_review');
  });

  it('has no reset route when demo mode is off', async () => {
    const plain = await memoryApi({ executor: new LocalExecutor(), mode: 'local', sampleRepoRoot: root, demo: false });
    expect(((await (await plain.request('/api/about')).json()) as { demo: boolean }).demo).toBe(false);
    expect((await post(plain, '/api/reset', undefined, AS_DEVELOPER)).status).toBe(404);
  });

  it('answers an unknown task with 404', async () => {
    expect((await app.request('/api/jobs/no-such-task')).status).toBe(404);
  });
});
