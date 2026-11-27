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
  /** The task's repository folder. */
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
