import { commandKey } from './executor.ts';
import type { Clone, CommandExecutor, ResultSource } from './executor.ts';
import { describeFailure } from './claimed-commit.ts';
import { gitRequest } from './git.ts';

export interface ChangedFiles {
  ok: true;
  /** Paths relative to the repository's top folder, sorted. A renamed file shows both paths. */
  files: string[];
  /** The task's pinned base commit. */
  base: string;
  /** The commit the change was read up to: the commit the claim names. */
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
 * Reads which files a claim's commit changed: every file that differs between the task's pinned
 * base commit and the commit the claim names, in a fresh clone that holds it (see
 * claimed-commit.ts, which checks first that the commit descends from the base). It runs
 * `git diff --no-renames --name-only <base> <commit>`, so a moved file shows both its old and its
 * new path. Uncommitted changes are not part of the claim and never count. The base comes from the
 * task spec, where it was pinned to a hash when the task was written, never from a claim.
 */
export async function readChangedFiles(
  executor: CommandExecutor,
  clone: Clone,
  base: string,
  limits: ChangedFilesLimits,
): Promise<ChangedFiles | ChangedFilesFailure> {
  const args = ['diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--name-only', '--no-color', '-z', base, clone.commit];
  const result = await executor.run(gitRequest(args, clone.dir, limits));
  const problem = describeFailure(args, result, clone.commit, false);
  if (problem !== null) return { ok: false, reason: problem };
  const files = new Set(result.output.split('\u0000').filter((path) => path !== ''));
  return { ok: true, files: [...files].sort(), base, commit: clone.commit, commands: [commandKey({ command: 'git', args })], source: result.source };
}
