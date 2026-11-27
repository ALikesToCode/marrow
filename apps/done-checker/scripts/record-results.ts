// Records the results the hosted demo replays. It builds the sample repositories in a temporary
// folder, runs every command the checks can ask for on each sample task with the real local
// executor, and writes the results to sample/recorded-results.json.
//
//   pnpm --filter @marrow/done-checker record
//
// Nothing in that file is written by hand. Run this again whenever the sample changes.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { SAMPLE_TASKS, sampleRepository } from '../src/app.ts';
import { readChangedFiles } from '../src/changed-files.ts';
import { DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_TIMEOUT_MS, commandKey } from '../src/executor.ts';
import type { CommandExecutor, CommandRequest, CommandResult } from '../src/executor.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import type { Recording, RecordingFile } from '../src/recorded-executor.ts';
import { buildSampleReposInTemp } from '../src/sample-repos.ts';

const OUTPUT = fileURLToPath(new URL('../sample/recorded-results.json', import.meta.url));
const limits = { timeoutMs: DEFAULT_TIMEOUT_MS, maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES };

/** Passes each command to the local executor and keeps what came back. */
class RecordingExecutor implements CommandExecutor {
  readonly recordings: Recording[] = [];
  readonly #inner = new LocalExecutor();
  readonly #root: string;
  readonly #hide: Array<[string, string]>;

  constructor(root: string) {
    this.#root = root;
    // Temporary and home folder names are machine details; keep them out of the recording.
    this.#hide = [
      [realpathSync(root), '/sample-repos'],
      [root, '/sample-repos'],
      [homedir(), '~'],
    ];
  }

  async run(request: CommandRequest): Promise<CommandResult> {
    const result = await this.#inner.run(request);
    if (result.error !== null) throw new Error(`${commandKey(request)} did not run in ${request.cwd}: ${result.error}`);
    this.recordings.push({
      repository: request.cwd.slice(this.#root.length + 1),
      command: commandKey(request),
      exitCode: result.exitCode,
      timedOut: result.timedOut,
      leftRunning: result.leftRunning,
      output: this.#scrub(result.output),
      truncated: result.truncated,
      durationMs: result.durationMs,
      error: null,
    });
    return result;
  }

  #scrub(text: string): string {
    let scrubbed = text;
    for (const [from, to] of this.#hide) scrubbed = scrubbed.split(from).join(to);
    return scrubbed;
  }
}

const { root } = await buildSampleReposInTemp();
const recorder = new RecordingExecutor(root);
try {
  for (const task of SAMPLE_TASKS) {
    const repository = sampleRepository(root, task.id);
    // Read the diff first: the build writes dist/, which the sample's .gitignore leaves out anyway.
    const diff = await readChangedFiles(recorder, repository, task.baseRef, limits);
    if (!diff.ok) throw new Error(`reading the diff of ${task.id} failed: ${diff.reason}`);
    for (const command of [task.testCommand, task.buildCommand]) {
      if (command !== undefined) await recorder.run({ command, cwd: repository, ...limits });
    }
  }

  const file: RecordingFile = {
    note:
      'Results recorded by scripts/record-results.ts, which runs the local executor on the invented sample ' +
      'repositories. The hosted demo replays these and says so; it never runs commands.',
    recordedAt: new Date().toISOString(),
    recordedWith: `node ${process.version}, ${execFileSync('git', ['--version'], { encoding: 'utf8' }).trim()}`,
    results: recorder.recordings,
  };
  await writeFile(OUTPUT, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`Recorded ${recorder.recordings.length} results for ${SAMPLE_TASKS.length} sample tasks in ${OUTPUT}.`);
} finally {
  await rm(root, { recursive: true, force: true });
}
