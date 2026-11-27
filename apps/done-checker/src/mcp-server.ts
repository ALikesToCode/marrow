// The done-checker MCP server (stdio) for coding agents. It talks to the done-checker API over
// HTTP as the coding agent. Its tools fetch tasks, submit claims and report status. No tool records
// a verdict: a developer accepts or returns every claim that passes the checks.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as z from 'zod';
import { DoneCheckerClient, ServerError, configFromEnv } from './client.ts';
import { EVIDENCE_KINDS, normalisePath } from './evidence.ts';
import { claimIsClear, formatClaim, formatTask, formatTaskLine, kindRefusal, taskStatus } from './report.ts';

const REVIEW_NOTE =
  'A developer reviews every claim that passes the checks and accepts or returns it with a reason. ' +
  'You cannot record a verdict, and passing the checks does not make a task done.';

export const INSTRUCTIONS =
  'The done-checker holds coding tasks written by a developer. Read a task with get_task, do the work, ' +
  'commit it, then claim each done criterion with submit_claim. Each criterion takes one kind of ' +
  'evidence, chosen by the developer: submit_claim claims with it, and the server refuses any other kind. ' +
  "The done-checker does not take your word: it clones the repository's committed work, runs the task's " +
  "own test and build commands in the clone and reads the change from the task's base commit itself, and " +
  `rejects a claim they contradict. Uncommitted changes are not part of a claim. ${REVIEW_NOTE}`;

type ToolText = { content: Array<{ type: 'text'; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean };

export function createMcpServer(client: DoneCheckerClient): McpServer {
  const server = new McpServer({ name: 'marrow-done-checker', version: '0.1.0' }, { instructions: INSTRUCTIONS });

  server.registerTool(
    'list_tasks',
    {
      title: 'List tasks',
      description: `List the coding tasks a developer wrote, with each task's id, status and title. ${REVIEW_NOTE}`,
      annotations: { readOnlyHint: true },
    },
    () =>
      guarded(async () => {
        const tasks = await client.listTasks();
        return text(tasks.length === 0 ? 'No tasks yet.' : tasks.map(formatTaskLine).join('\n'), {
          tasks: tasks.map((task) => ({ id: task.id, title: task.spec.title, status: task.status })),
        });
      }),
  );

  server.registerTool(
    'get_task',
    {
      title: 'Read a task',
      description:
        'Read one task as the developer wrote it: what to change, the repository, the test and build ' +
        'commands, the files the change must touch, and each done criterion with the evidence kind that ' +
        `proves it and the status of its latest claim. Read it before you claim. ${REVIEW_NOTE}`,
      inputSchema: { taskId: z.string().min(1).describe('The task id, from list_tasks') },
      annotations: { readOnlyHint: true },
    },
    ({ taskId }) =>
      guarded(async () => {
        const task = await client.getTask(taskId);
        return text(formatTask(task), { task });
      }),
  );

  server.registerTool(
    'submit_claim',
    {
      title: 'Claim a criterion is met',
      description:
        'Claim that one done criterion of a task is met. Each criterion takes one evidence kind, chosen by ' +
        'the developer and shown by get_task; leave kind out to claim with it. A claim of any other kind ' +
        'is refused (EVIDENCE_KIND_NOT_ALLOWED) before any check runs, and nothing is stored. Commit your ' +
        'work first: the checks read only committed work, in a fresh clone of the repository. The ' +
        "done-checker checks the claim before storing it: for tests-pass and build-passes it runs the task's " +
        'setup command and then its test or build command in the clone and rejects the claim on a failing ' +
        "exit code; for files-changed it lists every file that differs between the task's base commit and " +
        'HEAD (a moved file counts under both paths) and rejects the claim if a file the task names is ' +
        'untouched or your list differs. What you report about your own run is shown to the developer but ' +
        `never used by the checks. ${REVIEW_NOTE}`,
      inputSchema: {
        taskId: z.string().min(1).describe('The task id'),
        criterionId: z.string().min(1).describe('The criterion id from get_task, or its number (1 for the first)'),
        kind: z
          .enum(EVIDENCE_KINDS)
          .optional()
          .describe('Leave it out to use the kind the criterion takes, as get_task shows it. Any other kind is refused.'),
        files: z
          .array(z.string())
          .optional()
          .describe('For files-changed: every file you changed, relative to the repository'),
        note: z.string().max(1000).optional().describe('A short note for the developer'),
        exitCode: z.number().int().optional().describe('The exit code you saw when you ran the command yourself'),
        outputTail: z.string().max(4000).optional().describe('The last lines of output you saw'),
      },
    },
    (args) =>
      guarded(async () => {
        const found = await client.getCriterion(args.taskId, args.criterionId);
        const kind = args.kind ?? found.criterion.rule?.evidenceKind;
        if (kind === undefined) return failure(`Criterion ${found.criterion.id} names no evidence kind, so give one as kind.`);
        const payload: Record<string, unknown> = {};
        if (args.note !== undefined) payload['note'] = args.note;
        if (kind === 'files-changed') {
          payload['files'] = (args.files ?? []).map(normalisePath).filter((file) => file !== '');
        } else {
          if (args.exitCode !== undefined) payload['exitCode'] = args.exitCode;
          if (args.outputTail !== undefined) payload['outputTail'] = args.outputTail;
        }
        let submitted;
        try {
          submitted = await client.submitClaim(args.taskId, found.criterion, { evidenceKind: kind, payload });
        } catch (thrown: unknown) {
          if (!(thrown instanceof ServerError) || thrown.code !== 'EVIDENCE_KIND_NOT_ALLOWED') throw thrown;
          return failure(kindRefusal(found.criterion, kind, (takes) => `Leave out kind, or pass "${takes}".`));
        }
        const { criterion, claim } = submitted;
        return text(formatClaim(criterion, claim), {
          claimId: claim.id,
          criterionId: criterion.id,
          status: claim.status,
          passedChecks: claimIsClear(claim),
          checks: claim.checkResults,
        });
      }),
  );

  server.registerTool(
    'get_status',
    {
      title: 'Task status',
      description:
        'Show where each done criterion of a task stands: no claim yet, rejected by a check (with the ' +
        "reason), waiting for a developer, or accepted or returned (with the developer's reason). " +
        `Only a developer's acceptance of every criterion makes a task done. ${REVIEW_NOTE}`,
      inputSchema: { taskId: z.string().min(1).describe('The task id') },
      annotations: { readOnlyHint: true },
    },
    ({ taskId }) =>
      guarded(async () => {
        const task = await client.getTask(taskId);
        const status = taskStatus(task);
        const summary = status.done
          ? 'Done: a developer accepted every criterion.'
          : status.clear
            ? 'Every criterion has a claim that passed its checks. A developer decides the rest.'
            : `Needs work:\n${status.problems.map((p) => `- ${p}`).join('\n')}`;
        return text([...status.lines, '', summary].join('\n'), {
          taskId: task.id,
          status: task.status,
          clear: status.clear,
          done: status.done,
          problems: status.problems,
        });
      }),
  );

  return server;
}

function text(body: string, structured: Record<string, unknown>): ToolText {
  return { content: [{ type: 'text', text: body }], structuredContent: structured };
}

function failure(message: string): ToolText {
  return { content: [{ type: 'text', text: message }], isError: true };
}

async function guarded(work: () => Promise<ToolText>): Promise<ToolText> {
  try {
    return await work();
  } catch (thrown: unknown) {
    return failure(thrown instanceof ServerError ? `${thrown.message} (${thrown.code})` : String(thrown));
  }
}

/** Entry point for bin/marrow-done-mcp.js: serve the tools over stdio. */
export async function main(): Promise<void> {
  const server = createMcpServer(new DoneCheckerClient(configFromEnv(process.env)));
  await server.connect(new StdioServerTransport());
}
