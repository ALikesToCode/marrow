import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { stat } from 'node:fs/promises';
import type { CommandExecutor, CommandRequest, CommandResult } from './executor.ts';

/**
 * Runs commands on this machine with child processes, for the local server.
 *
 * The checks pass only commands written in the task spec (and fixed git commands), never anything
 * from a claim's evidence. Each command runs in the task's repository folder, in its own process
 * group so that a timeout stops everything it started, and only the end of its output is kept.
 */
export class LocalExecutor implements CommandExecutor {
  async run(request: CommandRequest): Promise<CommandResult> {
    const started = Date.now();
    const folder = await describeFolder(request.cwd);
    if (folder !== null) return notRun(folder, started);

    return new Promise<CommandResult>((resolve) => {
      const output = new OutputTail(request.maxOutputBytes);
      let timedOut = false;
      let spawnError: string | null = null;
      let settled = false;
      let child: ChildProcess;

      try {
        const options = {
          cwd: request.cwd,
          detached: true,
          env: commandEnv(),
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

      const timer = setTimeout(() => {
        timedOut = true;
        stopGroup(child);
      }, request.timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => output.push(chunk));
      child.on('error', (error) => {
        spawnError = `The command could not start: ${error.message}`;
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          exitCode: timedOut || spawnError !== null ? null : code,
          timedOut,
          output: output.text(),
          truncated: output.truncated,
          durationMs: Date.now() - started,
          error: spawnError,
          source: { kind: 'live' },
        });
      });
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
    output: '',
    truncated: false,
    durationMs: Date.now() - started,
    error,
    source: { kind: 'live' },
  };
}

/** The server's environment, with colour turned off so output tails stay readable. */
function commandEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1' };
  // A command started from inside a node:test run would otherwise report to that run.
  delete env['NODE_TEST_CONTEXT'];
  delete env['FORCE_COLOR'];
  return env;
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
