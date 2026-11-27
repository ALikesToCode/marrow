// The agent once picked which checks ran: on negative-prices it claimed "The tests pass." with
// files-changed evidence, both file checks passed, the claim reached review, and `marrow-done status`
// exited 0 while the tests still failed. Each criterion now takes one evidence kind, set by whoever
// wrote the task, and a claim of any other kind is refused before any check runs.

import type { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EXIT_NEEDS_WORK, EXIT_OK, EXIT_SERVER, runCli } from '../src/cli.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import { buildSampleRepos } from '../src/sample-repos.ts';
import { AS_AGENT, getJob, memoryApi, post } from './http-support.ts';
import { cleanUp, tempDir } from './support.ts';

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
    expect(claim.err).toMatch(/EVIDENCE_KIND_NOT_ALLOWED/);

    const status = await cli('status', 'negative-prices');
    expect(status.code).toBe(EXIT_NEEDS_WORK);
    expect(status.err).toMatch(/^Criterion tests was rejected by a check: Ran `node --test`/);
  });

  it("leaves a claim of the criterion's own kind to its checks", async () => {
    const files = await cli('claim', 'negative-prices', 'files', '--kind', 'files-changed', '--files', 'src/price.js,test/price.test.js');
    // The seed's files claim is still waiting for review, so this one is refused as pending.
    expect(files.code).toBe(EXIT_SERVER);
    expect(files.err).toMatch(/CLAIM_PENDING/);
    const tests = await cli('claim', 'negative-prices', 'tests', '--kind', 'tests-pass');
    expect(tests.code).toBe(EXIT_NEEDS_WORK);
    expect(tests.out).toContain('test-command-passes: FAILED');
    expect((await cli('status', 'truncate-helper')).code).toBe(EXIT_OK);
  });
});
