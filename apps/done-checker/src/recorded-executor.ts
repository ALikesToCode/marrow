import { commandKey } from './executor.ts';
import type { CommandExecutor, CommandRequest, CommandResult } from './executor.ts';

/** One command result captured by `scripts/record-results.ts` from a real local run. */
export interface Recording {
  /** The sample task's repository, relative to the folder the sample repositories were built in. */
  repository: string;
  /** The command line, as `commandKey` writes it. */
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  /** Absent in recordings made before the field existed; read as false. */
  leftRunning?: boolean;
  output: string;
  truncated: boolean;
  durationMs: number;
  error: string | null;
}

export interface RecordingFile {
  note: string;
  recordedAt: string;
  recordedWith: string;
  results: Recording[];
}

/**
 * Replays recorded results instead of running commands, for the hosted demo on Cloudflare Workers,
 * which cannot start processes. Every result it returns is marked as recorded, with the time of the
 * recording, so a check never presents it as a run made just now. A command with no recording comes
 * back as not run, with a reason that says so.
 */
export class RecordedExecutor implements CommandExecutor {
  readonly #byKey = new Map<string, Recording>();
  readonly #recordedAt: string;
  readonly #repoRoot: string;

  /** @param repoRoot the folder name the seed tasks' repositories sit under, such as "recorded-sample" */
  constructor(file: RecordingFile, repoRoot: string) {
    this.#recordedAt = file.recordedAt;
    this.#repoRoot = repoRoot.replace(/\/+$/, '');
    for (const recording of file.results) {
      this.#byKey.set(keyOf(recording.repository, recording.command), recording);
    }
  }

  async run(request: CommandRequest): Promise<CommandResult> {
    const source = { kind: 'recorded' as const, recordedAt: this.#recordedAt };
    const repository = this.#relative(request.cwd);
    const command = commandKey(request);
    const recording = repository === null ? undefined : this.#byKey.get(keyOf(repository, command));
    if (recording === undefined) {
      return {
        exitCode: null,
        timedOut: false,
        leftRunning: false,
        output: '',
        truncated: false,
        durationMs: 0,
        error:
          `The hosted demo has no recorded result for \`${command}\` in ${request.cwd}. ` +
          'It replays recorded runs of the sample tasks only and cannot run commands. ' +
          "Run the done-checker locally to run this task's commands.",
        source,
      };
    }
    return {
      exitCode: recording.exitCode,
      timedOut: recording.timedOut,
      leftRunning: recording.leftRunning ?? false,
      output: recording.output,
      truncated: recording.truncated,
      durationMs: recording.durationMs,
      error: recording.error,
      source,
    };
  }

  #relative(cwd: string): string | null {
    const prefix = `${this.#repoRoot}/`;
    return cwd.startsWith(prefix) ? cwd.slice(prefix.length) : null;
  }
}

function keyOf(repository: string, command: string): string {
  return `${repository}\u0000${command}`;
}
