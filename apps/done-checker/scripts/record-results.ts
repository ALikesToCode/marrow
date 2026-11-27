// Records the results the hosted demo replays. It builds the sample repositories in a temporary
// folder and runs the real checks on every criterion of every sample task, the checks of the kind
// the criterion takes, with the real local executor: each check clones the repository, runs the
// task's commands in the clone and reads the change there. Every claim is about the sample's agent
// commit, as the seeded claims are. Every command the checks ran, and the commit each clone held,
// is written to sample/recorded-results.json.
//
//   pnpm --filter @marrow/done-checker record
//
// Nothing in that file is written by hand. Run this again whenever the sample or the checks change.

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Criterion, Evidence, JobState, SeedJob } from '@marrow/core';
import { SAMPLE_TASKS, createDoneCheckerApp } from '../src/app.ts';
import { commandKey } from '../src/executor.ts';
import type { Clone, CloneRequest, CloneResult, CommandExecutor, CommandRequest, CommandResult } from '../src/executor.ts';
import { LocalExecutor } from '../src/local-executor.ts';
import type { RecordedClone, Recording, RecordingFile } from '../src/recorded-executor.ts';
import { buildSampleReposInTemp } from '../src/sample-repos.ts';

const OUTPUT = fileURLToPath(new URL('../sample/recorded-results.json', import.meta.url));

/** Passes everything to the local executor and keeps what came back, keyed as the demo looks it up. */
class RecordingExecutor implements CommandExecutor {
  readonly recordings: Recording[] = [];
  readonly clones: RecordedClone[] = [];
  readonly #inner = new LocalExecutor();
  readonly #root: string;
  /** Each live clone folder, and the sample repository it is a copy of. */
  readonly #cloneOf = new Map<string, string>();

  constructor(root: string) {
    this.#root = realpathSync(root);
  }

  async clone(request: CloneRequest): Promise<CloneResult> {
    const repository = this.#repositoryName(request.repository);
    const cloned = await this.#inner.clone(request);
    if (!cloned.ok) throw new Error(`cloning ${repository} failed: ${cloned.reason}`);
    const known = this.clones.find((clone) => clone.repository === repository);
    if (known === undefined) this.clones.push({ repository, commit: cloned.clone.commit });
    else if (known.commit !== cloned.clone.commit) throw new Error(`${repository} moved from ${known.commit} to ${cloned.clone.commit} while recording`);
    this.#cloneOf.set(cloned.clone.dir, repository);
    return cloned;
  }

  async discard(clone: Clone): Promise<void> {
    this.#cloneOf.delete(clone.dir);
    await this.#inner.discard(clone);
  }

  async run(request: CommandRequest): Promise<CommandResult> {
    const repository = this.#cloneOf.get(request.cwd);
    if (repository === undefined) throw new Error(`${commandKey(request)} ran outside a clone, in ${request.cwd}`);
    const result = await this.#inner.run(request);
    if (result.error !== null) throw new Error(`${commandKey(request)} did not run in the clone of ${repository}: ${result.error}`);
    const command = commandKey(request);
    // Both file checks read the same change; one recording of each command is enough.
    if (!this.recordings.some((r) => r.repository === repository && r.command === command)) {
      this.recordings.push({
        repository,
        command,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        leftRunning: result.leftRunning,
        output: scrub(result.output, [
          // Temporary and home folder names are machine details; keep them out of the recording.
          [request.cwd, '/clone'],
          [this.#root, '/sample-repos'],
          [homedir(), '~'],
        ]),
        truncated: result.truncated,
        durationMs: result.durationMs,
        error: null,
      });
    }
    return result;
  }

  #repositoryName(path: string): string {
    const real = realpathSync(path);
    if (!real.startsWith(`${this.#root}/`)) throw new Error(`${path} is not a sample repository`);
    return real.slice(this.#root.length + 1);
  }
}

function scrub(text: string, hide: Array<[string, string]>): string {
  let scrubbed = text;
  for (const [from, to] of hide) scrubbed = scrubbed.split(from).join(to);
  return scrubbed;
}

/** A seeded criterion as the checks see it, before any claim. */
function criterionOf(seeded: SeedJob['criteria'][number]): Criterion {
  return { id: seeded.id, wording: seeded.wording, rule: seeded.rule ?? null, claims: [], satisfied: false, changedBy: null };
}

/** A job as the checks see it right after the sample seed is stored. */
function snapshotOf(job: SeedJob): JobState {
  return {
    id: job.id,
    spec: job.spec,
    criteria: job.criteria.map(criterionOf),
    status: 'draft',
    createdAt: new Date().toISOString(),
    runStartedAt: null,
    runCompletedAt: null,
    lastRunError: null,
    createdBy: job.createdBy ?? null,
  };
}

const { root } = await buildSampleReposInTemp();
const recorder = new RecordingExecutor(root);
try {
  const appDef = createDoneCheckerApp({ executor: recorder, sampleRepoRoot: root });
  for (const job of appDef.seedDefinition.jobs) {
    const snapshot = snapshotOf(job);
    // Every criterion, claimed or not, with the checks of the one kind it takes: no claim of any
    // other kind can be made on it, so none needs a recording.
    for (const criterion of snapshot.criteria) {
      const kind = criterion.rule?.evidenceKind;
      if (kind === undefined) throw new Error(`${job.id}: criterion ${criterion.id} names no evidence kind`);
      const claimed = job.claims?.find((claim) => claim.criterionId === criterion.id);
      const commit = SAMPLE_TASKS.find((task) => task.id === job.id)?.commit ?? '';
      const evidence: Evidence = claimed?.evidence ?? { evidenceKind: kind, payload: kind === 'files-changed' ? { files: [], commit } : { commit } };
      for (const check of appDef.evidenceKinds[kind] ?? []) {
        const result = await check.run(evidence, snapshot, criterion);
        console.log(`${job.id}\t${criterion.id}\t${check.name}\t${result.passed ? 'passed' : 'rejected'}`);
      }
    }
  }

  const file: RecordingFile = {
    note:
      'Results recorded by scripts/record-results.ts, which runs the real checks with the local executor on the invented ' +
      "sample repositories: each check clones the commit the claim names (the sample's agent commit), checks it against " +
      'the base and for symlinks out of the clone, and runs the commands in the clone. /clone stands for that temporary ' +
      'clone folder. The hosted demo replays these and says so; it never runs commands.',
    recordedAt: new Date().toISOString(),
    recordedWith: `node ${process.version}, ${execFileSync('git', ['--version'], { encoding: 'utf8' }).trim()}`,
    clones: recorder.clones,
    results: recorder.recordings,
  };
  await writeFile(OUTPUT, `${JSON.stringify(file, null, 2)}\n`);
  console.log(`Recorded ${recorder.recordings.length} results and ${recorder.clones.length} clones for ${SAMPLE_TASKS.length} sample tasks in ${OUTPUT}.`);
} finally {
  await rm(root, { recursive: true, force: true });
}
