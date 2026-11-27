// The agent once picked which checks ran: on negative-prices it claimed "The tests pass." with
// files-changed evidence, both file checks passed, the claim reached review, and `marrow-done status`
// exited 0 while the tests still failed. Each criterion now takes one evidence kind, set by whoever
// wrote the task, and a claim of any other kind is refused before any check runs.

import type { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SpecCreatedEvent } from '@marrow/core';
import { MemoryAdapter } from '@marrow/server';
import { SAMPLE_TASKS, sampleSeed } from '../src/app.ts';
import { createDoneCheckerApi } from '../src/api.ts';
import { EXIT_NEEDS_WORK, EXIT_OK, EXIT_SERVER, runCli } from '../src/cli.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import { buildSampleRepos } from '../src/sample-repos.ts';
import { AS_AGENT, AS_DEVELOPER, FILES_LISTED, TESTS_PASS, getJob, memoryApi, post } from './http-support.ts';
import { TempRepo, cleanUp, tempDir } from './support.ts';

/** The false claim: the right file list, offered as proof that the tests pass. */
const FILES_FOR_TESTS = {
  criterionId: 'tests',
  criterionWording: 'The tests pass.',
  evidence: { evidenceKind: 'files-changed', payload: { files: ['src/price.js', 'test/price.test.js'] } },
};

let root: string;
let app: Hono;

beforeAll(async () => {
  root = await tempDir('done-checker-rules-');
  await buildSampleRepos(root);
});
beforeEach(async () => {
  app = await memoryApi({ executor: new LocalExecutor(), mode: 'local', sampleRepoRoot: root, demo: false });
});
afterAll(cleanUp);

async function cli(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = '';
  let err = '';
  const code = await runCli(argv, {
    stdout: (text) => (out += `${text}\n`),
    stderr: (text) => (err += `${text}\n`),
    env: { MARROW_DONE_URL: 'http://127.0.0.1:8787/api' },
    fetch: async (input, init) => app.request(input, init),
  });
  return { code, out, err };
}

describe('a claim of another evidence kind than its criterion takes', () => {
  it('is refused by the API, and the tests criterion keeps only its rejected claim', async () => {
    const before = await getJob(app, 'negative-prices');
    expect(before.criteria.map((c) => [c.id, c.rule])).toEqual([
      ['tests', { evidenceKind: 'tests-pass', params: {} }],
      ['files', { evidenceKind: 'files-changed', params: {} }],
    ]);

    const response = await post(app, '/api/jobs/negative-prices/claims', FILES_FOR_TESTS, AS_AGENT);
    expect(response.status).toBe(400);
    const { error } = (await response.json()) as { error: { code: string; message: string } };
    expect(error.code).toBe('EVIDENCE_KIND_NOT_ALLOWED');
    expect(error.message).toMatch(/takes evidence of kind "tests-pass" only; this claim gives "files-changed"/);

    const tests = (await getJob(app, 'negative-prices')).criteria.find((c) => c.id === 'tests');
    expect(tests?.claims.map((c) => c.status)).toEqual(['rejected_by_check']);
  });

  it('is refused through the CLI, and status still exits 1 because the tests fail', async () => {
    const claim = await cli('claim', 'negative-prices', 'tests', '--kind', 'files-changed', '--files', 'src/price.js,test/price.test.js');
    expect(claim.code).toBe(EXIT_SERVER);
    expect(claim.out).toBe('');
    expect(claim.err).toBe(
      'Refused: criterion tests ("The tests pass.") takes tests-pass evidence only, not files-changed. The developer chose ' +
        'what proves it, so no claim of another kind is stored or checked. Leave out --kind to claim it with tests-pass. ' +
        '(EVIDENCE_KIND_NOT_ALLOWED)\n',
    );

    const status = await cli('status', 'negative-prices');
    expect(status.code).toBe(EXIT_NEEDS_WORK);
    expect(status.err).toMatch(/^Criterion tests was rejected by a check: Ran `node --test`/);
  });

  it("claims with the criterion's own kind when --kind is left out, and leaves the claim to its checks", async () => {
    const tests = await cli('claim', 'negative-prices', 'tests', '--json');
    expect(tests.code).toBe(EXIT_NEEDS_WORK);
    expect(JSON.parse(tests.out)).toMatchObject({ status: 'rejected_by_check', evidence: { evidenceKind: 'tests-pass' } });
    expect(tests.err).toMatch(/^Rejected: Ran `node --test` in a fresh clone/);
    // The seed's files claim is still waiting for review, so a second one is refused as pending.
    const files = await cli('claim', 'negative-prices', 'files', '--files', 'src/price.js,test/price.test.js');
    expect(files.code).toBe(EXIT_SERVER);
    expect(files.err).toMatch(/CLAIM_PENDING/);
    expect((await cli('status', 'truncate-helper')).code).toBe(EXIT_OK);
  });
});

describe('writing a task', () => {
  async function jobCount(): Promise<number> {
    return ((await (await app.request('/api/jobs')).json()) as { jobs: unknown[] }).jobs.length;
  }

  it('stores the kind each criterion takes, and the server holds a claim to it', async () => {
    const repo = await TempRepo.create({ 'check.js': 'process.exit(1);\n' });
    const created = await post(
      app,
      '/api/jobs',
      { spec: { title: 'T', fields: { change: 'Make check.js pass.', repository: repo.dir, testCommand: 'node check.js' } }, criteria: [TESTS_PASS, FILES_LISTED] },
      AS_DEVELOPER,
    );
    expect(created.status).toBe(201);
    const job = await getJob(app, ((await created.json()) as { jobId: string }).jobId);
    expect(job.criteria.map((c) => c.rule)).toEqual([
      { evidenceKind: 'tests-pass', params: {} },
      { evidenceKind: 'files-changed', params: {} },
    ]);

    const tests = job.criteria[0]!;
    const claim = (evidenceKind: string, payload: unknown) =>
      post(app, `/api/jobs/${job.id}/claims`, { criterionId: tests.id, criterionWording: tests.wording, evidence: { evidenceKind, payload } }, AS_AGENT);
    const wrongKind = await claim('files-changed', { files: [] });
    expect(wrongKind.status).toBe(400);
    expect(((await wrongKind.json()) as { error: { code: string } }).error.code).toBe('EVIDENCE_KIND_NOT_ALLOWED');
    const ownKind = await claim('tests-pass', { exitCode: 0 });
    expect(((await ownKind.json()) as { claimStatus: string }).claimStatus).toBe('rejected_by_check');
  });

  it('refuses a criterion that names no evidence kind, or gives its rule params, before touching the repository', async () => {
    const before = await jobCount();
    const cases: Array<[unknown[], RegExp]> = [
      [['The tests pass.'], /^Criterion 1 \("The tests pass\."\) names no evidence kind, so the agent could choose which checks prove it\./],
      [[{ wording: 'The tests pass.' }], /^Criterion 1 \("The tests pass\."\) names no evidence kind/],
      [[{ wording: 'The tests pass.', rule: null }], /^Criterion 1 \("The tests pass\."\) names no evidence kind/],
      [[TESTS_PASS, 'The build passes.'], /^Criterion 2 \("The build passes\."\) names no evidence kind/],
      [[{ wording: 'The tests pass.', rule: { evidenceKind: 'tests-pass', params: { command: 'true' } } }], /has rule params, but the done-checker's checks take none/],
    ];
    for (const [criteria, reason] of cases) {
      // A repository that does not exist: the refusal comes before the base is pinned.
      const response = await post(app, '/api/jobs', { spec: { title: 'T', fields: { change: 'x', repository: '/no/such/folder' } }, criteria }, AS_DEVELOPER);
      expect(response.status).toBe(400);
      const { error } = (await response.json()) as { error: { code: string; message: string } };
      expect([error.code, error.message]).toEqual(['SPEC_SHAPE_INVALID', expect.stringMatching(reason)]);
    }
    expect(await jobCount()).toBe(before);
  });

  it('leaves a kind the done-checker does not have to Marrow, which refuses it', async () => {
    const repo = await TempRepo.create({ 'a.txt': 'a\n' });
    const response = await post(
      app,
      '/api/jobs',
      { spec: { title: 'T', fields: { change: 'x', repository: repo.dir } }, criteria: [{ wording: 'Looks good.', rule: { evidenceKind: 'looks-good' } }] },
      AS_DEVELOPER,
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('UNKNOWN_EVIDENCE_KIND');
  });
});

describe('a task stored before each criterion named its kind', () => {
  it('lets no claim on it reach review, so the old trick fails there too', async () => {
    // The log a done-checker of before this change wrote for negative-prices: criteria with no rule.
    const seeded = sampleSeed(root).jobs.find((job) => job.id === SAMPLE_TASKS[0]?.id);
    if (seeded === undefined) throw new Error('no negative-prices seed');
    const old: SpecCreatedEvent = {
      kind: 'spec-created',
      id: 'old-spec',
      occurredAt: '2026-11-20T00:00:00.000Z',
      jobId: 'old-task',
      spec: seeded.spec,
      criteria: seeded.criteria.map(({ id, wording }) => ({ id, wording })),
    };
    const storage = new MemoryAdapter();
    expect((await storage.appendBatch('old-task', [old], 0, null)).ok).toBe(true);
    app = await createDoneCheckerApi({ storage, executor: new LocalExecutor(), mode: 'local', sampleRepoRoot: root, demo: false });

    const response = await post(app, '/api/jobs/old-task/claims', FILES_FOR_TESTS, AS_AGENT);
    expect(response.status).toBe(201);
    expect(((await response.json()) as { claimStatus: string }).claimStatus).toBe('rejected_by_check');
    const claim = (await getJob(app, 'old-task')).criteria.find((c) => c.id === 'tests')?.claims.at(-1);
    expect(claim?.checkResults.map((r) => r.reason)).toEqual([
      expect.stringMatching(/^This criterion names no evidence kind, so the agent could choose which checks prove it\./),
      expect.stringMatching(/^This criterion names no evidence kind/),
    ]);
    expect((await cli('status', 'old-task')).code).toBe(EXIT_NEEDS_WORK);
  });
});
