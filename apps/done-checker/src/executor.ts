// How the checks run commands. The checks see only this interface, so the same checks run with the
// local executor (child processes) and with the recorded executor (the hosted demo, which cannot run
// commands). Nothing here imports Node, so it loads in Cloudflare Workers.

export interface CommandRequest {
  /**
   * Without `args`: a command line from the task spec, run by the shell. With `args`: a program run
   * directly with those arguments and no shell (used for the git commands).
   */
  command: string;
  args?: readonly string[];
  /** The folder to run in: a clone made by `clone`, or for pinning a base, the task's repository. */
  cwd: string;
  timeoutMs: number;
  /** Output beyond this many bytes is dropped from the start; the end is kept. */
  maxOutputBytes: number;
  /**
   * Extra environment variables, set after the local executor has dropped every inherited `GIT_*`
   * variable. The git commands use them to switch off what a repository's own settings can run.
   */
  env?: Readonly<Record<string, string>>;
}

/**
 * A fresh copy of one commit of a task's repository, made for one check and discarded after it. The
 * checks run the task's commands and read the change here, never in the agent's own folder, so
 * uncommitted and ignored files, and the repository's git settings, play no part. A committed
 * symlink can still point out of the copy; the checks reject such a commit (claimed-commit.ts).
 */
export interface Clone {
  /** The folder the copy is in. */
  dir: string;
  /** The full hash of the commit the copy holds: the one the request named. */
  commit: string;
  source: ResultSource;
}

export interface CloneRequest {
  /** The task's repository: the top folder of a git repository. */
  repository: string;
  /**
   * The full hash of the commit to copy: the commit the claim names. It must be in the history a
   * clone copies (the repository's branches and tags). A clone with a work tree has it checked out.
   */
  commit: string;
  /** True for a copy with no work tree, which is enough to read the change. */
  bare: boolean;
  /** The whole copy, every git command it takes, must finish within this time. */
  timeoutMs: number;
  maxOutputBytes: number;
}

export type CloneResult = { ok: true; clone: Clone } | { ok: false; reason: string };

export type ResultSource =
  | { kind: 'live' }
  | { kind: 'recorded'; recordedAt: string };

export interface CommandResult {
  /** Null when the command was stopped (timeout) or never started. */
  exitCode: number | null;
  timedOut: boolean;
  /**
   * True when the command was stopped at its timeout but something still held its output open after
   * its process group was stopped: a process it started had left the group and may still be running.
   */
  leftRunning: boolean;
  /** Standard output and standard error interleaved, at most maxOutputBytes, the end kept. */
  output: string;
  truncated: boolean;
  durationMs: number;
  /** Why the command could not run at all, such as a missing folder. Null when it ran. */
  error: string | null;
  /** Whether this result comes from a run just now or from a recording. */
  source: ResultSource;
}

export interface CommandExecutor {
  run(request: CommandRequest): Promise<CommandResult>;
  /** Copies one commit of a task's repository into a new folder. */
  clone(request: CloneRequest): Promise<CloneResult>;
  /** Deletes a copy made by `clone`. Never fails; a copy it did not make is left alone. */
  discard(clone: Clone): Promise<void>;
}

export const DEFAULT_TIMEOUT_MS = 120_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

/** The text a recording is keyed by and a person reads: the command line as written. */
export function commandKey(request: Pick<CommandRequest, 'command' | 'args'>): string {
  return request.args === undefined ? request.command : [request.command, ...request.args].join(' ');
}

/** The last lines of some output, at most maxLines lines and maxChars characters. */
export function tailOf(output: string, maxLines = 15, maxChars = 1500): string {
  const lines = output.replace(/\r\n?/g, '\n').replace(/\s+$/, '').split('\n');
  let tail = lines.slice(-maxLines).join('\n');
  if (tail.length > maxChars) tail = `…${tail.slice(tail.length - maxChars + 1)}`;
  return tail;
}
