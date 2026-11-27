// The git commands the checks run, and the settings they run with. Nothing here imports Node, so it
// loads in Cloudflare Workers; the commands themselves run through a CommandExecutor.
//
// The agent works in the task's repository, so everything in it is the agent's: its refs, its
// config, its index and its hooks. The checks therefore read the change in a fresh clone (see
// LocalExecutor.clone), and every git command they run uses the settings below, which a
// repository cannot override.

import type { CommandExecutor, CommandRequest, CommandResult } from './executor.ts';

export interface GitLimits {
  timeoutMs: number;
  maxOutputBytes: number;
}

/**
 * Environment for every git command the checks run. It ignores the system and global git config,
 * ignores replace refs (`git replace`), never prompts, and through GIT_CONFIG_COUNT (the same level
 * as `git -c`, above any repository's config) turns off the fsmonitor hook and every other hook.
 * With core.warnAmbiguousRefs off, a branch the agent names like a commit hash adds no warning to
 * the output; git reads a full hash as the object it names either way.
 */
export const HARDENED_GIT_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_NO_REPLACE_OBJECTS: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  ...gitConfigEnv({
    'core.fsmonitor': 'false',
    'core.hooksPath': '/dev/null',
    'advice.detachedHead': 'false',
    'core.warnAmbiguousRefs': 'false',
  }),
};

function gitConfigEnv(settings: Record<string, string>): Record<string, string> {
  const entries = Object.entries(settings);
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(entries.length) };
  entries.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

/**
 * A git command with the hardened settings, run with no shell. Git never looks for a repository
 * above `cwd`'s parent, so a folder that is not itself a repository fails instead of falling
 * through to one that contains it.
 */
export function gitRequest(args: readonly string[], cwd: string, limits: GitLimits): CommandRequest {
  return {
    command: 'git',
    args,
    cwd,
    ...limits,
    env: { ...HARDENED_GIT_ENV, GIT_CEILING_DIRECTORIES: parentOf(cwd) },
  };
}

/** A full SHA-1 or SHA-256 commit hash, as the done-checker stores a task's base. */
export function isCommitHash(value: string): boolean {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
}

/** A ref a person may name: a branch, tag or commit, never something git reads as an option. */
const SAFE_REF = /^[A-Za-z0-9._/@{}^~][A-Za-z0-9._/@{}^~-]*$/;

export type PinResult = { ok: true; commit: string } | { ok: false; reason: string };

/**
 * Resolves the base a developer names when writing a task to a full commit hash, once, so the
 * agent cannot move it later (by moving a tag or branch, say). With no base named, the base is the
 * repository's HEAD at that moment: the change is then everything committed after the task was
 * written. This is the one git command the server runs in the task's repository itself, with the
 * hardened settings.
 */
export async function pinBase(
  executor: CommandExecutor,
  repository: string,
  baseRef: string | undefined,
  limits: GitLimits,
): Promise<PinResult> {
  return resolveCommit(executor, repository, baseRef, limits, {
    noun: 'base commit',
    noCommitYet: (folder) => `The repository ${folder} has no commit yet, so there is no base to start from. Commit first, or name a base commit.`,
  });
}

/**
 * Resolves the commit a claim is about, in the task's repository, for the CLI and the MCP server:
 * the named branch, tag or commit, or HEAD when none is named. They send the full hash; the
 * server never resolves a name itself.
 */
export async function resolveClaimCommit(
  executor: CommandExecutor,
  repository: string,
  ref: string | undefined,
  limits: GitLimits,
): Promise<PinResult> {
  return resolveCommit(executor, repository, ref, limits, {
    noun: 'commit',
    noCommitYet: (folder) => `The repository ${folder} has no commit yet, so there is no committed work to claim. Commit first.`,
  });
}

interface ResolveWording {
  /** What is being read, such as "base commit". */
  noun: string;
  /** Why a repository with no commit has nothing to resolve. */
  noCommitYet: (folder: string) => string;
}

/** `ref` (HEAD when blank) as a full commit hash, read with `git rev-parse` in `repository` itself. */
async function resolveCommit(
  executor: CommandExecutor,
  repository: string,
  ref: string | undefined,
  limits: GitLimits,
  wording: ResolveWording,
): Promise<PinResult> {
  const folder = repository.trim();
  if (folder === '') return { ok: false, reason: 'The task names no repository folder.' };
  if (!folder.startsWith('/')) {
    return { ok: false, reason: `The repository "${folder}" is not a full path. Give the full path of the repository's top folder, such as /home/you/project.` };
  }
  const named = ref?.trim() ?? '';
  const name = named === '' ? 'HEAD' : named;
  if (!SAFE_REF.test(name)) {
    return { ok: false, reason: `The ${wording.noun} "${name}" is not a plain branch, tag or commit name, so it was not passed to git.` };
  }

  const result = await executor.run(gitRequest(['rev-parse', '--verify', '--quiet', `${name}^{commit}`], folder, limits));
  if (result.error !== null) return { ok: false, reason: result.error };
  if (result.timedOut) return { ok: false, reason: `Reading the ${wording.noun} in ${folder} did not finish in time.` };
  const hash = result.output.trim();
  if (result.exitCode === 0 && isCommitHash(hash)) return { ok: true, commit: hash };
  if (/not a git repository/i.test(result.output)) {
    return { ok: false, reason: `${folder} is not the top folder of a git repository (the folder that holds .git).` };
  }
  // With --verify --quiet, git exits with 1 and prints nothing when the name resolves to no commit.
  if (result.exitCode === 1) {
    if (named === '') return { ok: false, reason: wording.noCommitYet(folder) };
    return { ok: false, reason: `There is no commit "${named}" in ${folder}. Name a branch, tag or commit that exists there.` };
  }
  return { ok: false, reason: `Could not read the ${wording.noun} in ${folder}: ${describeGitFailure(result)}` };
}

/**
 * Limits for a run of git commands that share one time budget, `limits.timeoutMs` in all: each
 * call gives the time left. A phase of many commands thus takes no longer than one command may.
 */
export function sharedDeadline(limits: GitLimits): () => GitLimits {
  const deadline = Date.now() + limits.timeoutMs;
  return () => ({ timeoutMs: Math.max(1, deadline - Date.now()), maxOutputBytes: limits.maxOutputBytes });
}

/** The last lines of a failed git command, for a reason. */
export function describeGitFailure(result: CommandResult): string {
  const detail = result.output.trim().split('\n').slice(-3).join(' ').trim();
  return `exit code ${String(result.exitCode)}${detail === '' ? '' : `: ${detail}`}`;
}

/** The parent of an absolute path, without Node's path module. */
function parentOf(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  const cut = trimmed.lastIndexOf('/');
  return cut <= 0 ? '/' : trimmed.slice(0, cut);
}
