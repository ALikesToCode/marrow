import { commandKey } from './executor.ts';
import type { CommandExecutor, CommandResult, ResultSource } from './executor.ts';
import { describeGitFailure, gitRequest, isCommitHash } from './git.ts';

export interface ChangedFiles {
  ok: true;
  /** Paths relative to the repository's top folder, sorted. A renamed file shows both paths. */
  files: string[];
  /** The task's pinned base commit. */
  base: string;
  /** The commit the change was read up to: the repository's HEAD when it was cloned. */
  commit: string;
  /** The git commands that produced the list, as a person would type them. */
  commands: string[];
  source: ResultSource;
}

export interface ChangedFilesFailure {
  ok: false;
  reason: string;
}

export interface ChangedFilesLimits {
  timeoutMs: number;
  maxOutputBytes: number;
}

/**
 * Reads which files the agent's committed work changed: every file that differs between the task's
 * pinned base commit and the repository's HEAD. It reads them in a fresh clone, with
 * `git diff --no-renames --name-only <base> <HEAD>`, so a moved file shows both its old and its new
 * path. Uncommitted changes are not part of the claim and never count. The base comes from the
 * task spec, where it was pinned to a hash when the task was written, never from a claim.
 */
export async function readChangedFiles(
  executor: CommandExecutor,
  repository: string,
  baseRef: string | undefined,
  limits: ChangedFilesLimits,
): Promise<ChangedFiles | ChangedFilesFailure> {
  const base = baseRef?.trim() ?? '';
  if (base === '') {
    return {
      ok: false,
      reason: 'The task has no base commit, so the change cannot be read. Write the task again: the done-checker pins its base to a commit hash when a task is written.',
    };
  }
  if (!isCommitHash(base)) {
    return {
      ok: false,
      reason: `The task's base "${base}" is not a pinned commit hash, so the agent could move it. Write the task again: the done-checker pins its base to a commit hash when a task is written.`,
    };
  }

  const cloned = await executor.clone({ repository, bare: true, ...limits });
  if (!cloned.ok) return { ok: false, reason: cloned.reason };
  const { clone } = cloned;
  try {
    const presentArgs = ['cat-file', '-e', `${base}^{commit}`];
    const present = await executor.run(gitRequest(presentArgs, clone.dir, limits));
    const presentProblem = describeFailure(commandKey({ command: 'git', args: presentArgs }), present, true);
    if (presentProblem !== null) return { ok: false, reason: presentProblem };
    if (present.exitCode !== 0) {
      return {
        ok: false,
        reason: `The task's base commit ${base} is not in the history of the repository's committed work (HEAD is ${clone.commit}), so the change cannot be read.`,
      };
    }

    const args = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--name-only', '--no-color', '-z', base, clone.commit];
    const shown = commandKey({ command: 'git', args });
    const result = await executor.run(gitRequest(args, clone.dir, limits));
    const problem = describeFailure(shown, result, false);
    if (problem !== null) return { ok: false, reason: problem };
    const files = new Set(result.output.split('\u0000').filter((path) => path !== ''));
    return { ok: true, files: [...files].sort(), base, commit: clone.commit, commands: [shown], source: result.source };
  } finally {
    await executor.discard(clone);
  }
}

/** Why a git command gave no usable answer, or null. With `anyExit`, a non-zero exit is the caller's to judge. */
function describeFailure(command: string, result: CommandResult, anyExit: boolean): string | null {
  if (result.error !== null) return `Could not read the diff: ${result.error}`;
  if (result.timedOut) return `\`${command}\` did not finish in time, so the diff could not be read.`;
  if (result.truncated) return `\`${command}\` printed more than the output limit, so the diff could not be read in full.`;
  if (!anyExit && result.exitCode !== 0) return `\`${command}\` failed with ${describeGitFailure(result)}`;
  return null;
}
