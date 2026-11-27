import { commandKey } from './executor.ts';
import type { CommandExecutor, CommandResult, ResultSource } from './executor.ts';

export interface ChangedFiles {
  ok: true;
  /** Paths relative to the repository folder, sorted. */
  files: string[];
  /** The base the committed changes were read from, or null when the task names none. */
  base: string | null;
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

/** A base ref the task may name: a branch, tag or commit, never something git reads as an option. */
const SAFE_REF = /^[A-Za-z0-9._/@{}^~][A-Za-z0-9._/@{}^~-]*$/;

/**
 * Reads which files a change touched, with git, in the task's repository (which must be a work tree):
 * committed changes since the base (`git diff <base>...HEAD`) when the task names a base, plus
 * uncommitted changes to tracked files and new untracked files. Paths are relative to the folder.
 * The base comes from the task spec, never from a claim.
 */
export async function readChangedFiles(
  executor: CommandExecutor,
  repository: string,
  baseRef: string | undefined,
  limits: ChangedFilesLimits,
): Promise<ChangedFiles | ChangedFilesFailure> {
  const base = baseRef?.trim() ?? '';
  if (base !== '' && !SAFE_REF.test(base)) {
    return {
      ok: false,
      reason: `The task's base commit "${base}" is not a plain branch, tag or commit name, so it was not passed to git.`,
    };
  }

  // Outside a work tree, git diff falls back to comparing files outside git; check first.
  const inside = { command: 'git', args: ['rev-parse', '--is-inside-work-tree'], cwd: repository, ...limits };
  const insideResult = await executor.run(inside);
  if (insideResult.error !== null) return { ok: false, reason: `Could not read the diff: ${insideResult.error}` };
  if (insideResult.exitCode !== 0 || insideResult.output.trim() !== 'true') {
    return { ok: false, reason: `The task's repository ${repository} is not a git work tree, so the change cannot be read.` };
  }

  const gitCommands: string[][] = [];
  if (base !== '') gitCommands.push(['diff', '--name-only', '--relative', '--no-color', '-z', `${base}...HEAD`]);
  gitCommands.push(['diff', '--name-only', '--relative', '--no-color', '-z', 'HEAD']);
  gitCommands.push(['ls-files', '--others', '--exclude-standard', '-z']);

  const files = new Set<string>();
  const commands: string[] = [];
  let source: ResultSource = { kind: 'live' };
  for (const args of gitCommands) {
    const request = { command: 'git', args, cwd: repository, ...limits };
    const shown = commandKey(request);
    const result = await executor.run(request);
    source = result.source;
    const problem = describeFailure(shown, result);
    if (problem !== null) return { ok: false, reason: problem };
    commands.push(shown);
    for (const path of result.output.split('\u0000')) {
      if (path !== '') files.add(path);
    }
  }
  return { ok: true, files: [...files].sort(), base: base === '' ? null : base, commands, source };
}

function describeFailure(command: string, result: CommandResult): string | null {
  if (result.error !== null) return `Could not read the diff: ${result.error}`;
  if (result.timedOut) return `\`${command}\` did not finish in time, so the diff could not be read.`;
  if (result.truncated) return `\`${command}\` printed more than the output limit, so the diff could not be read in full.`;
  if (result.exitCode !== 0) {
    const detail = result.output.trim().split('\n').slice(-3).join(' ').trim();
    return `\`${command}\` failed with exit code ${String(result.exitCode)}${detail === '' ? '' : `: ${detail}`}`;
  }
  return null;
}
