import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Criterion, JobState } from '@marrow/core';
import { commandKey } from '../src/executor.ts';
import type { Clone, CloneRequest, CloneResult, CommandExecutor, CommandRequest, CommandResult } from '../src/executor.ts';

const run = promisify(execFile);

/** Temporary folders made by a test file, removed by `cleanUp`. */
const made: string[] = [];

export async function tempDir(prefix = 'done-checker-test-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

export async function cleanUp(): Promise<void> {
  await Promise.all(made.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
}

/** A real git repository in a temporary folder, ignoring the person's own git config. */
export class TempRepo {
  readonly dir: string;

  private constructor(dir: string) {
    this.dir = dir;
  }

  /** An existing repository, such as a sample repository. */
  static open(dir: string): TempRepo {
    return new TempRepo(dir);
  }

  /** Creates the repository with `files` as its first commit, tagged `base`. */
  static async create(files: Record<string, string>): Promise<TempRepo> {
    const repo = new TempRepo(await tempDir('done-checker-repo-'));
    await repo.git('init', '--quiet', '--initial-branch=main');
    await repo.write(files);
    await repo.commit('Base');
    await repo.git('tag', 'base');
    return repo;
  }

  async write(files: Record<string, string>): Promise<void> {
    for (const [path, content] of Object.entries(files)) {
      const full = join(this.dir, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content);
    }
  }

  async commit(message: string): Promise<void> {
    await this.git('add', '--all');
    await this.git('commit', '--quiet', '--message', message);
  }

  async git(...args: string[]): Promise<string> {
    const { stdout } = await run('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: this.dir,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CEILING_DIRECTORIES: dirname(this.dir),
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid',
      },
    });
    return stdout;
  }
}

/** The commit the fake tests' claims name, and so the commit their FakeExecutor clones hold. */
export const FAKE_HEAD = 'c'.repeat(40);
/** The base commit of the fake tests' tasks. */
export const FAKE_BASE = 'a'.repeat(40);

/**
 * The git commands every check runs on the claimed commit before judging it. Unless a test scripts
 * them, FakeExecutor answers them as for a commit that descends from the base and holds no symlink.
 */
function commitCheckAnswer(request: CommandRequest): Partial<CommandResult> | undefined {
  if (request.command !== 'git' || request.args === undefined) return undefined;
  const [verb, flag] = request.args;
  if (verb === 'cat-file' && flag === '-e') return { exitCode: 0, output: '' };
  if (verb === 'merge-base' && flag === '--is-ancestor') return { exitCode: 0, output: '' };
  if (verb === 'ls-tree') return { exitCode: 0, output: '' };
  return undefined;
}

/**
 * An executor that returns scripted results and remembers every request. Its clones make no
 * folder: each is named /fake-clones/<n>, holds the commit it was asked for, and is listed in
 * `clones` and `discarded`.
 */
export class FakeExecutor implements CommandExecutor {
  readonly requests: CommandRequest[] = [];
  readonly clones: CloneRequest[] = [];
  readonly discarded: string[] = [];
  readonly #results = new Map<string, Partial<CommandResult>>();

  async clone(request: CloneRequest): Promise<CloneResult> {
    this.clones.push(request);
    return { ok: true, clone: { dir: `/fake-clones/${this.clones.length}`, commit: request.commit, source: { kind: 'live' } } };
  }

  /** The task's own commands among the requests: everything but git. */
  get taskCommands(): CommandRequest[] {
    return this.requests.filter((request) => request.command !== 'git');
  }

  async discard(clone: Clone): Promise<void> {
    this.discarded.push(clone.dir);
  }

  /** Scripts the result for a command line, as `commandKey` writes it. */
  on(command: string, result: Partial<CommandResult>): this {
    this.#results.set(command, result);
    return this;
  }

  async run(request: CommandRequest): Promise<CommandResult> {
    this.requests.push(request);
    const scripted = this.#results.get(commandKey(request)) ?? commitCheckAnswer(request);
    return {
      exitCode: 0,
      timedOut: false,
      leftRunning: false,
      output: '',
      truncated: false,
      durationMs: 1,
      error: null,
      source: { kind: 'live' },
      ...(scripted ?? { exitCode: 127, output: `fake: no result scripted for ${commandKey(request)}` }),
    };
  }
}

/**
 * A criterion that takes `evidenceKind`, for calling a check directly. The checks reject a claim
 * whose kind the criterion's rule does not name.
 */
export function criterionTaking(evidenceKind: string | null): Criterion {
  const rule = evidenceKind === null ? null : { evidenceKind, params: {} };
  return { id: 'c1', wording: 'A criterion.', rule, claims: [], satisfied: false, changedBy: null };
}

/** Evidence of `kind` about `commit` (FAKE_HEAD unless given), with the rest of the payload. */
export function evidenceAbout(kind: string, payload: Record<string, unknown> = {}, commit = FAKE_HEAD) {
  return { evidenceKind: kind, payload: { commit, ...payload } };
}

/** A job snapshot with the given spec fields, as a check receives it. */
export function snapshotWith(fields: Record<string, string>): JobState {
  return {
    id: 'job-1',
    spec: { title: 'A task', fields: { change: 'Change something.', ...fields } },
    criteria: [],
    status: 'draft',
    createdAt: '2026-11-27T00:00:00.000Z',
    createdBy: null,
    runStartedAt: null,
    runCompletedAt: null,
    lastRunError: null,
  };
}
