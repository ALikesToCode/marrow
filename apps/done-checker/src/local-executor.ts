import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Clone, CloneRequest, CloneResult, CommandExecutor, CommandRequest, CommandResult } from './executor.ts';
import { describeGitFailure, gitRequest, isCommitHash, sharedDeadline } from './git.ts';

/** How long a stopped command may take to close its output before the executor answers anyway. */
export const DEFAULT_GRACE_MS = 1000;

export interface LocalExecutorOptions {
  /** After a timeout stops the process group, how long to wait for the output to close. */
  graceMs?: number;
}

/**
 * Runs commands on this machine with child processes, for the local server.
 *
 * The checks pass only commands written in the task spec (and fixed git commands), never anything
 * from a claim's evidence. They run them in a clone made by `clone`, not in the agent's folder.
 * Each command runs in its own process group, and only the end of its
 * output is kept. At the timeout the whole group is killed. A process that left the group (with
 * `setsid`, say) is out of reach and may keep running; it may also hold the output open, so the
 * executor waits a short grace period for the output to close and then answers anyway.
 */
export class LocalExecutor implements CommandExecutor {
  readonly #graceMs: number;
  /** The clone folders this executor made and has not discarded yet. */
  readonly #clones = new Set<string>();

  constructor(options: LocalExecutorOptions = {}) {
    this.#graceMs = options.graceMs ?? DEFAULT_GRACE_MS;
  }

  /**
   * Copies one commit of the repository into a new temporary folder. `git clone --no-local` copies
   * objects through git's own transfer instead of copying the agent's .git folder; the clone gets a
   * fresh config and no hooks (`--template=`), and fetches branches and tags only, never
   * `refs/replace`, the stash or any other ref. The named commit must be in that history. A clone
   * with a work tree then has exactly that commit checked out, detached, and HEAD is read back to
   * confirm it. Uncommitted changes, untracked files and ignored folders such as node_modules are
   * not copied. Every git command here shares the one timeout.
   */
  async clone(request: CloneRequest): Promise<CloneResult> {
    const repository = request.repository.trim();
    const commit = request.commit.trim();
    if (!isCommitHash(commit)) {
      return { ok: false, reason: `"${commit.slice(0, 80)}" is not a full commit hash, so no commit of ${repository} was copied.` };
    }
    const folder = await describeFolder(repository);
    if (folder !== null) return { ok: false, reason: folder };
    const left = sharedDeadline({ timeoutMs: request.timeoutMs, maxOutputBytes: request.maxOutputBytes });
    const tooSlow = `Copying commit ${commit} of ${repository} did not finish within ${Math.round(request.timeoutMs / 1000)} seconds.`;

    // realpath, so that paths in command output match the folder (macOS links /var to /private/var).
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'marrow-done-clone-')));
    const dir = join(parent, 'repo');
    const fail = async (reason: string): Promise<CloneResult> => {
      await removeFolder(parent);
      return { ok: false, reason };
    };

    const args = ['clone', '--no-local', '--quiet', '--template=', request.bare ? '--bare' : '--no-checkout', '--', repository, dir];
    const cloned = await this.run(gitRequest(args, parent, left()));
    if (cloned.error !== null) return fail(`Could not copy the committed work of ${repository}: ${cloned.error}`);
    if (cloned.timedOut) return fail(tooSlow);
    if (cloned.exitCode !== 0) {
      return fail(
        `Could not copy the committed work of ${repository} with git clone (${describeGitFailure(cloned)}). ` +
          'The repository must be the top folder of a git repository (the folder that holds .git).',
      );
    }

    const present = await this.run(gitRequest(['cat-file', '-e', `${commit}^{commit}`], dir, left()));
    if (present.error !== null) return fail(`Could not read the clone of ${repository}: ${present.error}`);
    if (present.timedOut) return fail(tooSlow);
    if (present.exitCode !== 0) {
      return fail(
        `There is no commit ${commit} in the committed work of ${repository}: a clone copies its branches and tags, and none of them reaches that commit. ` +
          'Claim a commit that is on a branch or tag of the repository.',
      );
    }

    if (!request.bare) {
      // `<hash>^{commit}` cannot name a branch, so a branch the agent named like the hash is not checked out instead.
      const checkout = await this.run(gitRequest(['checkout', '--quiet', '--force', '--detach', `${commit}^{commit}`], dir, left()));
      if (checkout.error !== null) return fail(`Could not check out commit ${commit} in the clone of ${repository}: ${checkout.error}`);
      if (checkout.timedOut) return fail(tooSlow);
      if (checkout.exitCode !== 0) return fail(`Could not check out commit ${commit} in the clone of ${repository} (${describeGitFailure(checkout)}).`);
      const head = await this.run(gitRequest(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], dir, left()));
      if (head.timedOut) return fail(tooSlow);
      if (head.exitCode !== 0 || head.output.trim() !== commit) {
        return fail(`The clone of ${repository} has ${head.output.trim() || 'no commit'} checked out, not commit ${commit}, so nothing was run.`);
      }
    }
    this.#clones.add(dir);
    return { ok: true, clone: { dir, commit, source: { kind: 'live' } } };
  }

  async discard(clone: Clone): Promise<void> {
    if (!this.#clones.delete(clone.dir)) return;
    await removeFolder(dirname(clone.dir));
  }

  async run(request: CommandRequest): Promise<CommandResult> {
    const started = Date.now();
    const folder = await describeFolder(request.cwd);
    if (folder !== null) return notRun(folder, started);
    const graceMs = this.#graceMs;

    return new Promise<CommandResult>((resolve) => {
      const output = new OutputTail(request.maxOutputBytes);
      let timedOut = false;
      let spawnError: string | null = null;
      let settled = false;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      let child: ChildProcess;

      try {
        const options = {
          cwd: request.cwd,
          detached: true,
          env: commandEnv(request.env),
          stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
        };
        child =
          request.args === undefined
            ? spawn(request.command, { ...options, shell: true })
            : spawn(request.command, [...request.args], { ...options, shell: false });
      } catch (thrown: unknown) {
        resolve(notRun(`The command could not start: ${messageOf(thrown)}`, started));
        return;
      }

      const finish = (code: number | null, leftRunning: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(graceTimer);
        if (leftRunning) {
          // Stop reading, so a process that escaped the group cannot hold this request open.
          child.stdout?.destroy();
          child.stderr?.destroy();
        }
        resolve({
          exitCode: timedOut || spawnError !== null ? null : code,
          timedOut,
          leftRunning,
          output: output.text(),
          truncated: output.truncated,
          durationMs: Date.now() - started,
          error: spawnError,
          source: { kind: 'live' },
        });
      };

      const timer = setTimeout(() => {
        timedOut = true;
        stopGroup(child);
        // The output closes once every process holding it has ended. One that left the group is not
        // stopped and can hold it open for as long as it runs, so answer after a short grace period.
        graceTimer = setTimeout(() => finish(null, true), graceMs);
      }, request.timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      child.on('error', (error) => {
        spawnError = `The command could not start: ${error.message}`;
      });
      child.on('close', (code) => finish(code, false));
    });
  }
}

/** Null when the folder exists, otherwise the reason the command cannot run there. */
async function describeFolder(path: string): Promise<string | null> {
  if (path.trim() === '') return 'The task names no repository folder.';
  try {
    const info = await stat(path);
    return info.isDirectory() ? null : `The repository path ${path} is not a folder.`;
  } catch {
    return `The repository folder ${path} does not exist on this machine.`;
  }
}

function notRun(error: string, started: number): CommandResult {
  return {
    exitCode: null,
    timedOut: false,
    leftRunning: false,
    output: '',
    truncated: false,
    durationMs: Date.now() - started,
    error,
    source: { kind: 'live' },
  };
}

/**
 * The server's environment, with colour turned off so output tails stay readable, and without any
 * inherited GIT_* variable (GIT_DIR, say, would point every git command at another repository).
 * Then the request's own variables.
 */
function commandEnv(extra: Readonly<Record<string, string>> | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NO_COLOR: '1' };
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith('GIT_') && name !== 'NO_COLOR') env[name] = value;
  }
  // A command started from inside a node:test run would otherwise report to that run.
  delete env['NODE_TEST_CONTEXT'];
  delete env['FORCE_COLOR'];
  return { ...env, ...extra };
}

/** Deletes a temporary folder. A folder that cannot be removed is left; the check still answers. */
async function removeFolder(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 2 });
  } catch {
    // Nothing the check can do about it; the folder is under the system's temporary folder.
  }
}

function stopGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

function messageOf(thrown: unknown): string {
  return thrown instanceof Error ? thrown.message : String(thrown);
}

/** Keeps the last `limit` bytes of everything pushed into it. */
class OutputTail {
  readonly #limit: number;
  #chunks: Buffer[] = [];
  #size = 0;
  truncated = false;

  constructor(limit: number) {
    this.#limit = Math.max(1, limit);
  }

  push(chunk: Buffer): void {
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    if (this.#size > this.#limit * 2) this.#compact();
  }

  text(): string {
    this.#compact();
    const text = Buffer.concat(this.#chunks).toString('utf8');
    // A cut through a multi-byte character leaves a replacement character at the start.
    return this.truncated ? text.replace(/^�+/, '') : text;
  }

  #compact(): void {
    if (this.#size <= this.#limit) return;
    const all = Buffer.concat(this.#chunks);
    const kept = all.subarray(all.length - this.#limit);
    this.#chunks = [Buffer.from(kept)];
    this.#size = kept.length;
    this.truncated = true;
  }
}
