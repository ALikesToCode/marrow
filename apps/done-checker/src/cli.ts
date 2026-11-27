// marrow-done: the done-checker CLI for scripts and agent hooks. It talks to the server over HTTP as
// the coding agent. It can list and show tasks, submit claims (the server runs the checks) and
// report status. It has no verdict command: only a developer accepts or returns a claim.
//
// Exit codes, for hooks:
//   0  every claim (or the claim just made) passed its checks: waiting for a developer, or accepted
//   1  something needs work: a check rejected a claim, a developer returned one, or a criterion
//      has no claim yet; the reason is printed
//   2  the command line was wrong
//   3  the server could not be reached or refused the request, such as a claim of another
//      evidence kind than the criterion takes

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import type { Evidence } from '@marrow/core';
import { DoneCheckerClient, ServerError, configFromEnv } from './client.ts';
import type { ClientConfig } from './client.ts';
import { EVIDENCE_KINDS, isEvidenceKind, normalisePath } from './evidence.ts';
import { tailOf } from './executor.ts';
import { commitToClaim } from './local-commit.ts';
import { claimIsClear, formatClaim, formatTask, formatTaskLine, kindRefusal, noKindProblem, taskStatus } from './report.ts';

export const EXIT_OK = 0;
export const EXIT_NEEDS_WORK = 1;
export const EXIT_USAGE = 2;
export const EXIT_SERVER = 3;

export const USAGE = `marrow-done: check a coding agent's done claims against the task a developer wrote.

Usage:
  marrow-done list
  marrow-done show <task>
  marrow-done claim <task> <criterion> [--kind <kind>] [options]
  marrow-done status <task>

<criterion> is a criterion id or its number (1 for the first). Each criterion takes one kind of
evidence, set by the developer and shown by "show": ${EVIDENCE_KINDS.join(', ')}.

Claim options:
  --kind <kind>          the evidence kind; leave it out to use the one the criterion takes. The
                         server refuses any other kind (EVIDENCE_KIND_NOT_ALLOWED, exit code 3).
  --commit <rev>         the commit the claim is about: a full hash, or a branch, tag or commit
                         name read in the task's repository. Default: the repository's HEAD.
  --files <paths>        files you changed, comma-separated (files-changed claims; repeatable)
  --note <text>          a short note for the developer
  --exit-code <n>        the exit code you saw when you ran the command yourself
  --output-file <path>   a file holding the output you saw; its last lines are attached

The server does not use your --exit-code or output: it clones exactly the commit the claim names,
runs the task's own commands in the clone and reads the change there. Commit before you claim:
uncommitted changes are not part of a claim, and a commit that holds a symlink pointing outside the
repository is rejected. Every live claim of a task must be about the same commit: a check rejects a
claim about another commit than a claim waiting for review or accepted. A claim that passes waits
for a developer, who accepts or returns it.

Options:
  --server <url>         the API, default $MARROW_DONE_URL or http://127.0.0.1:8787/api
  --json                 print JSON instead of text

Exit codes: 0 all clear, 1 needs work, 2 usage error, 3 server error.`;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: Readonly<Record<string, string | undefined>>;
  fetch?: ClientConfig['fetch'];
}

export async function runCli(argv: readonly string[], io: CliIo): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        kind: { type: 'string' },
        commit: { type: 'string' },
        files: { type: 'string', multiple: true },
        note: { type: 'string' },
        'exit-code': { type: 'string' },
        'output-file': { type: 'string' },
        server: { type: 'string' },
        json: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (thrown: unknown) {
    return usage(io, thrown instanceof Error ? thrown.message : String(thrown));
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (values.help || command === 'help') {
    io.stdout(USAGE);
    return EXIT_OK;
  }

  const config = configFromEnv(io.env);
  if (values.server !== undefined) config.baseUrl = values.server;
  if (io.fetch !== undefined) config.fetch = io.fetch;
  const client = new DoneCheckerClient(config);
  const print = (text: string, json: unknown) => io.stdout(values.json ? JSON.stringify(json, null, 2) : text);

  try {
    switch (command) {
      case 'list': {
        if (rest.length !== 0) return usage(io, 'list takes no arguments.');
        const tasks = await client.listTasks();
        print(tasks.length === 0 ? 'No tasks yet.' : tasks.map(formatTaskLine).join('\n'), tasks);
        return EXIT_OK;
      }
      case 'show': {
        const [taskId] = rest;
        if (taskId === undefined || rest.length !== 1) return usage(io, 'show needs one task id.');
        const task = await client.getTask(taskId);
        print(formatTask(task), task);
        return EXIT_OK;
      }
      case 'status': {
        const [taskId] = rest;
        if (taskId === undefined || rest.length !== 1) return usage(io, 'status needs one task id.');
        const task = await client.getTask(taskId);
        const status = taskStatus(task);
        const summary = status.done
          ? 'Done: a developer accepted every criterion.'
          : status.clear
            ? 'All clear: every criterion has a claim that passed its checks. A developer decides the rest.'
            : `Needs work:\n${status.problems.map((p) => `- ${p}`).join('\n')}`;
        print([formatTask(task), '', summary].join('\n'), { task, ...status });
        if (!status.clear) io.stderr(status.problems[0] ?? 'This task needs work.');
        return status.clear ? EXIT_OK : EXIT_NEEDS_WORK;
      }
      case 'claim': {
        const [taskId, criterionRef] = rest;
        if (taskId === undefined || criterionRef === undefined || rest.length !== 2) {
          return usage(io, 'claim needs a task id and a criterion.');
        }
        if (values.kind !== undefined && !isEvidenceKind(values.kind)) return usage(io, `--kind must be one of: ${EVIDENCE_KINDS.join(', ')}.`);
        const { task, criterion } = await client.getCriterion(taskId, criterionRef);
        const kind = values.kind ?? criterion.rule?.evidenceKind;
        if (kind === undefined) {
          io.stderr(noKindProblem(criterion));
          return EXIT_NEEDS_WORK;
        }
        const evidence = await evidenceFrom(kind, values);
        if (typeof evidence === 'string') return usage(io, evidence);
        const commit = await commitToClaim(task, values.commit);
        if (!commit.ok) {
          // A name that resolves to nothing is a usage error; an unreadable HEAD means commit first.
          if (values.commit !== undefined) return usage(io, commit.reason);
          io.stderr(`${commit.reason} Commit your work first, or pass --commit with the full hash.`);
          return EXIT_NEEDS_WORK;
        }
        (evidence.payload as Record<string, unknown>)['commit'] = commit.commit;
        let submitted;
        try {
          submitted = await client.submitClaim(taskId, criterion, evidence);
        } catch (thrown: unknown) {
          if (!(thrown instanceof ServerError) || thrown.code !== 'EVIDENCE_KIND_NOT_ALLOWED') throw thrown;
          io.stderr(kindRefusal(criterion, kind, (takes) => `Leave out --kind to claim it with ${takes}.`));
          return EXIT_SERVER;
        }
        const { claim } = submitted;
        print(formatClaim(submitted.criterion, claim), claim);
        if (claimIsClear(claim)) return EXIT_OK;
        const reason = claim.checkResults.find((result) => !result.passed)?.reason ?? 'The checks did not pass.';
        io.stderr(`Rejected: ${reason.split('\n')[0] ?? reason}`);
        return EXIT_NEEDS_WORK;
      }
      default:
        return usage(io, command === undefined ? 'Name a command.' : `Unknown command "${command}".`);
    }
  } catch (thrown: unknown) {
    if (thrown instanceof ServerError) {
      io.stderr(`${thrown.message} (${thrown.code})`);
      return EXIT_SERVER;
    }
    throw thrown;
  }
}

type ClaimFlags = {
  files?: string[] | undefined;
  note?: string | undefined;
  'exit-code'?: string | undefined;
  'output-file'?: string | undefined;
};

/** Builds evidence of `kind` from the flags, or returns what is wrong with them. */
async function evidenceFrom(kind: string, flags: ClaimFlags): Promise<Evidence | string> {
  const payload: Record<string, unknown> = {};
  if (flags.note !== undefined) payload['note'] = flags.note;
  if (kind === 'files-changed') {
    const files = (flags.files ?? []).flatMap((value) => value.split(',')).map(normalisePath).filter((f) => f !== '');
    if (files.length === 0) return 'A files-changed claim needs --files with the files you changed.';
    payload['files'] = files;
    return { evidenceKind: kind, payload };
  }
  if (flags.files !== undefined) return '--files belongs to files-changed claims only.';
  if (flags['exit-code'] !== undefined) {
    if (!/^-?\d+$/.test(flags['exit-code'])) return '--exit-code must be a whole number.';
    payload['exitCode'] = Number(flags['exit-code']);
  }
  if (flags['output-file'] !== undefined) {
    try {
      payload['outputTail'] = tailOf(await readFile(flags['output-file'], 'utf8'), 20);
    } catch {
      return `Could not read --output-file ${flags['output-file']}.`;
    }
  }
  return { evidenceKind: kind, payload };
}

function usage(io: CliIo, problem: string): number {
  io.stderr(`${problem}\n\n${USAGE}`);
  return EXIT_USAGE;
}

/** Entry point for bin/marrow-done.js. */
export async function main(argv: readonly string[]): Promise<number> {
  return runCli(argv, {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    env: process.env,
  });
}
