import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAMPLE_TASKS } from '../src/app.ts';
import { EXIT_NEEDS_WORK, EXIT_OK, EXIT_SERVER, EXIT_USAGE, runCli } from '../src/cli.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import { buildSampleRepos } from '../src/sample-repos.ts';
import { listen, memoryApi, returnPendingClaim } from './http-support.ts';
import { cleanUp, tempDir } from './support.ts';

const BIN = fileURLToPath(new URL('../bin/marrow-done.js', import.meta.url));
const runFile = promisify(execFile);

let app: Hono;

beforeAll(async () => {
  const root = await tempDir('done-checker-cli-');
  await buildSampleRepos(root);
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

describe('marrow-done', () => {
  it('lists and shows tasks', async () => {
    const list = await cli('list');
    expect(list.code).toBe(EXIT_OK);
    expect(list.out).toMatch(/^negative-prices\tin review\tShow negative prices/m);
    const show = await cli('show', 'negative-prices');
    expect(show.code).toBe(EXIT_OK);
    expect(show.out).toContain('Test command: node --test');
    expect(show.out).toContain('1. [tests] The tests pass.\n   proved by: tests-pass\n   rejected by a check');
  });

  it('exits 1 with the reason when a check rejects a claim that the tests pass', async () => {
    const result = await cli('claim', 'negative-prices', 'tests', '--kind', 'tests-pass', '--exit-code', '0', '--note', 'All tests pass.');
    expect(result.code).toBe(EXIT_NEEDS_WORK);
    expect(result.out).toContain('rejected by a check');
    expect(result.out).toContain('test-command-passes: FAILED');
    expect(result.err).toMatch(/^Rejected: Ran `node --test` in a fresh clone of commit [0-9a-f]{12}, the commit the claim names: exit code 1/);
  });

  it('exits 0 when a claim passes every check, and says a developer decides', async () => {
    await returnPendingClaim(app, 'truncate-helper', 'files');
    const result = await cli('claim', 'truncate-helper', '3', '--kind', 'files-changed', '--files', 'src/text.js,src/index.js', '--files', 'test/text.test.js');
    expect(result.code).toBe(EXIT_OK);
    expect(result.out).toContain('waiting for a developer');
    expect(result.out).toContain('you cannot record the verdict');
  });

  it('exits 1 when the files claimed do not match the diff', async () => {
    const result = await cli('claim', 'slug-max-length', 'files', '--kind', 'files-changed', '--files', 'src/slug.js');
    expect(result.code).toBe(EXIT_NEEDS_WORK);
    expect(result.err).toMatch(/does not touch README\.md/);
  });

  it('reports status with an exit code a hook can use', async () => {
    const clear = await cli('status', 'truncate-helper');
    expect(clear.code).toBe(EXIT_OK);
    expect(clear.out).toContain('All clear');
    const needsWork = await cli('status', 'negative-prices');
    expect(needsWork.code).toBe(EXIT_NEEDS_WORK);
    expect(needsWork.err).toMatch(/^Criterion tests was rejected by a check: Ran `node --test`/);
    const json = await cli('status', 'negative-prices', '--json');
    expect(JSON.parse(json.out)).toMatchObject({ clear: false, done: false });
  });

  it('claims about HEAD by default, shows each claim\'s commit, and rejects a claim about another commit', async () => {
    const sample = SAMPLE_TASKS.find((task) => task.id === 'truncate-helper');
    const show = await cli('show', 'truncate-helper');
    expect(show.out).toContain(`1. [tests] The tests pass.\n   proved by: tests-pass\n   waiting for a developer, about commit ${String(sample?.commit)}`);
    expect(show.out).toContain(`The live claims are about commit ${String(sample?.commit)}. A new claim must be about that commit too.`);

    await returnPendingClaim(app, 'truncate-helper', 'build');
    // The base is a commit too, but the task's live claims are about the sample commit.
    const onBase = await cli('claim', 'truncate-helper', 'build', '--commit', 'base');
    expect(onBase.code).toBe(EXIT_NEEDS_WORK);
    expect(onBase.out).toMatch(/^Claim .* for criterion build, about commit af111cad2d62a8e3164ac66c9626941d90d5a644: rejected by a check\./);
    expect(onBase.err).toMatch(new RegExp(`^Rejected: This claim is about commit af111cad2d62a8e3164ac66c9626941d90d5a644, but claim .* is about commit ${String(sample?.commit)}\\.`));

    const unknown = await cli('claim', 'truncate-helper', 'build', '--commit', 'no-such-branch');
    expect([unknown.code, unknown.err]).toEqual([EXIT_USAGE, expect.stringMatching(/^Could not read the commit to claim: There is no commit "no-such-branch"/)]);

    const onHead = await cli('claim', 'truncate-helper', 'build', '--json');
    expect(onHead.code).toBe(EXIT_OK);
    expect(JSON.parse(onHead.out)).toMatchObject({ status: 'awaiting_review', evidence: { payload: { commit: sample?.commit } } });
  });

  it('has no verdict command', async () => {
    for (const command of ['accept', 'return', 'verdict', 'review']) {
      const result = await cli(command, 'truncate-helper', 'tests');
      expect(result.code).toBe(EXIT_USAGE);
      expect(result.err).toMatch(/Unknown command/);
    }
    const help = await cli('--help');
    expect(help.out).not.toMatch(/^\s+marrow-done (accept|return|verdict)/m);
  });

  it('exits 2 on a wrong command line', async () => {
    expect((await cli()).code).toBe(EXIT_USAGE);
    expect((await cli('claim', 'truncate-helper', 'tests', '--kind', 'bogus')).err).toMatch(/--kind must be one of/);
    expect((await cli('claim', 'truncate-helper', 'files', '--kind', 'files-changed')).err).toMatch(/needs --files/);
    // With no --kind, the claim takes the criterion's own kind, files-changed here.
    const noFiles = await cli('claim', 'truncate-helper', 'files');
    expect([noFiles.code, noFiles.err]).toEqual([EXIT_USAGE, expect.stringMatching(/^A files-changed claim needs --files/)]);
    expect((await cli('show', '--bogus')).code).toBe(EXIT_USAGE);
  });

  it('exits 3 when the server is unreachable or refuses', async () => {
    const unknown = await cli('show', 'no-such-task');
    expect(unknown.code).toBe(EXIT_SERVER);
    expect(unknown.err).toMatch(/JOB_NOT_FOUND/);
    const criterion = await cli('claim', 'truncate-helper', '9', '--kind', 'tests-pass');
    expect(criterion.code).toBe(EXIT_SERVER);

    let err = '';
    const code = await runCli(['list'], {
      stdout: () => {},
      stderr: (text) => (err += text),
      env: {},
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    expect(code).toBe(EXIT_SERVER);
    expect(err).toMatch(/Could not reach the done-checker at http:\/\/127\.0\.0\.1:8787\/api/);
  });

  it('attaches the end of an output file to the claim', async () => {
    const file = join(await tempDir(), 'out.txt');
    await writeFile(file, `${Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')}\n`);
    await returnPendingClaim(app, 'truncate-helper', 'tests');
    const result = await cli('claim', 'truncate-helper', 'tests', '--kind', 'tests-pass', '--output-file', file, '--json');
    const claim = JSON.parse(result.out) as { evidence: { payload: { outputTail: string } } };
    expect(claim.evidence.payload.outputTail.split('\n')).toHaveLength(20);
    expect(claim.evidence.payload.outputTail).toMatch(/line 39$/);
  });
});

describe('bin/marrow-done.js under plain Node', () => {
  it('talks to a real server and exits 1 on a rejected claim, 0 on a clear status', async () => {
    const server = await listen(app);
    try {
      const env = { ...process.env, MARROW_DONE_URL: server.url };
      const rejected = await runFile(process.execPath, [BIN, 'claim', 'negative-prices', 'tests', '--kind', 'tests-pass'], { env }).catch(
        (error: { code: number; stderr: string }) => error,
      );
      expect('code' in rejected ? rejected.code : 0).toBe(EXIT_NEEDS_WORK);
      expect(rejected.stderr).toMatch(/^Rejected: /);

      const clear = await runFile(process.execPath, [BIN, 'status', 'truncate-helper'], { env });
      expect(clear.stdout).toContain('All clear');
    } finally {
      await server.close();
    }
  });
});
