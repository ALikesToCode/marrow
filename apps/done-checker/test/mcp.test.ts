import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAMPLE_TASKS } from '../src/app.ts';
import { DoneCheckerClient } from '../src/client.ts';
import { AGENT_IDENTITY } from '../src/evidence.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import { createMcpServer } from '../src/mcp-server.ts';
import { buildSampleRepos } from '../src/sample-repos.ts';
import { listen, memoryApi, returnPendingClaim } from './http-support.ts';
import { cleanUp, tempDir } from './support.ts';

const BIN = fileURLToPath(new URL('../bin/marrow-done-mcp.js', import.meta.url));

let app: Hono;
let client: Client;

beforeAll(async () => {
  const root = await tempDir('done-checker-mcp-');
  await buildSampleRepos(root);
  app = await memoryApi({ executor: new LocalExecutor(), mode: 'local', sampleRepoRoot: root, demo: false });
  const server = createMcpServer(
    new DoneCheckerClient({ baseUrl: 'http://127.0.0.1:8787/api', identity: AGENT_IDENTITY, fetch: async (input, init) => app.request(input, init) }),
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'done-checker-test', version: '1.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});
afterAll(async () => {
  await client.close();
  await cleanUp();
});

type ToolResult = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

async function call(name: string, args: Record<string, unknown> = {}): Promise<ToolResult & { text: string }> {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult;
  return { ...result, text: result.content.map((block) => block.text ?? '').join('\n') };
}

describe('the MCP server', () => {
  it('offers four tools, none of which records a verdict, and says a person reviews', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(['get_status', 'get_task', 'list_tasks', 'submit_claim']);
    for (const tool of tools) {
      expect(tool.name).not.toMatch(/verdict|accept|return|review|approve/);
      expect(tool.description).toMatch(/A developer reviews every claim/);
      expect(tool.description).toMatch(/You cannot record a verdict/);
    }
    expect(client.getInstructions()).toMatch(/does not take your word/);
  });

  it('lists and reads tasks', async () => {
    const list = await call('list_tasks');
    expect(list.structuredContent?.['tasks']).toHaveLength(3);
    const task = await call('get_task', { taskId: 'slug-max-length' });
    expect(task.text).toContain('Files the change must touch: src/slug.js, test/slug.test.js, README.md');
    expect(task.text).toContain('2. [files] The change touches src/slug.js, test/slug.test.js and README.md, and the agent lists exactly the files it changed.\n   proved by: files-changed');
  });

  it("claims with the criterion's own kind when kind is left out, and refuses another kind plainly", async () => {
    const own = await call('submit_claim', { taskId: 'negative-prices', criterionId: '1' });
    expect(own.structuredContent).toMatchObject({ criterionId: 'tests', status: 'rejected_by_check' });
    expect(own.text).toContain('test-command-passes: FAILED');

    const other = await call('submit_claim', { taskId: 'negative-prices', criterionId: 'tests', kind: 'files-changed', files: ['src/price.js', 'test/price.test.js'] });
    expect(other.isError).toBe(true);
    expect(other.text).toBe(
      'Refused: criterion tests ("The tests pass.") takes tests-pass evidence only, not files-changed. The developer chose ' +
        'what proves it, so no claim of another kind is stored or checked. Leave out kind, or pass "tests-pass". (EVIDENCE_KIND_NOT_ALLOWED)',
    );
    const status = await call('get_status', { taskId: 'negative-prices' });
    expect(status.structuredContent).toMatchObject({ clear: false });
  });

  it('returns a claim with failing tests as rejected, with the reason', async () => {
    const result = await call('submit_claim', {
      taskId: 'negative-prices',
      criterionId: 'tests',
      kind: 'tests-pass',
      exitCode: 0,
      note: 'All tests pass.',
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ status: 'rejected_by_check', passedChecks: false });
    expect(result.text).toContain('rejected by a check');
    expect(result.text).toMatch(/Ran `node --test` in a fresh clone of commit [0-9a-f]{12}, the commit the claim names: exit code 1/);
    expect(result.text).toContain("'-$-12.50'");
  });

  it('returns an honest claim as waiting for a developer', async () => {
    await returnPendingClaim(app, 'truncate-helper', 'files');
    const result = await call('submit_claim', {
      taskId: 'truncate-helper',
      criterionId: 'files',
      kind: 'files-changed',
      files: ['src/text.js', 'src/index.js', 'test/text.test.js'],
    });
    const commit = SAMPLE_TASKS.find((task) => task.id === 'truncate-helper')?.commit;
    expect(result.structuredContent).toMatchObject({ status: 'awaiting_review', passedChecks: true, commit });
    expect(result.text).toMatch(/A developer will accept or return this claim/);
    expect(result.text).toContain(`for criterion files, about commit ${String(commit)}: waiting for a developer.`);

    const status = await call('get_status', { taskId: 'truncate-helper' });
    expect(status.structuredContent).toMatchObject({ commits: [commit], criteria: [{ id: 'tests', commit }, { id: 'build', commit }, { id: 'files', commit }] });
    expect(status.text).toContain(`waiting for a developer, about commit ${String(commit)}`);
  });

  it('claims about the commit it is given, and rejects one that another live claim contradicts', async () => {
    await returnPendingClaim(app, 'truncate-helper', 'tests');
    const onBase = await call('submit_claim', { taskId: 'truncate-helper', criterionId: 'tests', commit: 'base' });
    expect(onBase.structuredContent).toMatchObject({ status: 'rejected_by_check', commit: 'af111cad2d62a8e3164ac66c9626941d90d5a644' });
    expect(onBase.text).toMatch(/This claim is about commit af111cad2d62a8e3164ac66c9626941d90d5a644, but claim/);
    const unknown = await call('submit_claim', { taskId: 'truncate-helper', criterionId: 'tests', commit: 'no-such-branch' });
    expect([unknown.isError, unknown.text]).toEqual([true, expect.stringMatching(/There is no commit "no-such-branch"/)]);
  });

  it('reports status, including what needs work', async () => {
    const status = await call('get_status', { taskId: 'negative-prices' });
    expect(status.structuredContent).toMatchObject({ clear: false, done: false });
    expect(status.text).toMatch(/Criterion tests was rejected by a check/);
  });

  it('answers an unknown task or a bad argument as an error result', async () => {
    const missing = await call('get_task', { taskId: 'no-such-task' });
    expect(missing.isError).toBe(true);
    expect(missing.text).toMatch(/JOB_NOT_FOUND/);
    const badKind = await call('submit_claim', { taskId: 'truncate-helper', criterionId: 'tests', kind: 'accepted' });
    expect(badKind.isError).toBe(true);
  });
});

describe('bin/marrow-done-mcp.js over stdio', () => {
  it('serves the tools to a stdio client', async () => {
    const server = await listen(app);
    const stdioClient = new Client({ name: 'done-checker-stdio-test', version: '1.0.0' });
    try {
      await stdioClient.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [BIN],
          env: { PATH: process.env['PATH'] ?? '', MARROW_DONE_URL: server.url },
          stderr: 'pipe',
        }),
      );
      const { tools } = await stdioClient.listTools();
      expect(tools).toHaveLength(4);
      const result = (await stdioClient.callTool({
        name: 'submit_claim',
        arguments: { taskId: 'negative-prices', criterionId: 'tests', kind: 'tests-pass' },
      })) as ToolResult;
      expect(result.structuredContent).toMatchObject({ status: 'rejected_by_check' });
    } finally {
      await stdioClient.close();
      await server.close();
    }
  });
});
