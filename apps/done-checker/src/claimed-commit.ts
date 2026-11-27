// The commit a claim is about, and the rules that tie a task's claims to one commit. Every check
// runs these before it judges anything: the claim names a full commit hash, no other live claim of
// the task names another, and in the clone that commit exists, descends from the task's base and
// holds no symlink that points outside the clone. Without them, each check cloned whatever HEAD was
// when it ran, so one claim could be proven on a commit that weakened the tests and another on a
// commit that changed the right files; and a committed symlink to a file the agent never committed
// let the tests run on that file.
//
// Nothing here imports Node, so it loads in Cloudflare Workers; git runs through a CommandExecutor.

import type { ClaimStatus, Evidence, JobState } from '@marrow/core';
import { commandKey } from './executor.ts';
import type { Clone, CommandExecutor, CommandResult } from './executor.ts';
import { commitOfPayload } from './evidence.ts';
import { describeGitFailure, gitRequest, isCommitHash, sharedDeadline } from './git.ts';
import type { GitLimits } from './git.ts';
import { claimStatusText } from './report.ts';

export type Checked<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Claims that still count: every status but retired, rejected by a check and returned. */
const LIVE_STATUSES: ReadonlySet<ClaimStatus> = new Set<ClaimStatus>(['submitted', 'awaiting_review', 'accepted']);

const HOW_TO_NAME =
  'marrow-done claim and the MCP tool submit_claim fill it in from the repository\'s HEAD, or from --commit / commit; ' +
  'any other client sends "commit": the full hash, in the evidence.';

/**
 * The full hash of the commit a claim is about, or why its checks cannot judge it: the evidence
 * names no commit, or not a full hash, or another live claim of the task (on any criterion) names
 * another commit. `snapshot` is the task as it was before this claim, which is what a check gets.
 */
export function claimedCommit(evidence: Evidence, snapshot: Readonly<JobState>): Checked<string> {
  const named = commitOfPayload(evidence.payload);
  if (named === undefined) {
    return { ok: false, reason: `The claim names no commit, so there is nothing to check. ${HOW_TO_NAME}` };
  }
  if (!isCommitHash(named)) {
    return {
      ok: false,
      reason: `The claim's commit "${named.slice(0, 80)}" is not a full commit hash (40 or 64 lowercase hex characters), so it was not checked. ${HOW_TO_NAME}`,
    };
  }
  for (const criterion of snapshot.criteria) {
    for (const claim of criterion.claims) {
      if (!LIVE_STATUSES.has(claim.status)) continue;
      const theirs = commitOfPayload(claim.evidence.payload);
      if (theirs === named) continue;
      const other = `claim ${claim.id} on criterion ${criterion.id} ("${criterion.wording}"), ${claimStatusText(claim.status)},`;
      const accepted = claim.status === 'accepted';
      if (theirs === undefined || !isCommitHash(theirs)) {
        return {
          ok: false,
          reason:
            `This claim is about commit ${named}, but ${other} names no commit (it was stored before claims had to), ` +
            'so this claim cannot be shown to be about the same work. Every live claim of a task must be about one commit. ' +
            (accepted
              ? 'A developer accepted that claim; only rewording its criterion retires it.'
              : 'A developer must return that claim first.'),
        };
      }
      return {
        ok: false,
        reason:
          `This claim is about commit ${named}, but ${other} is about commit ${theirs}. ` +
          'Every live claim of a task must be about one commit, so that the commit that passed one check is the commit the others checked. ' +
          (accepted
            ? `A developer accepted that claim, so it stays: claim this criterion about commit ${theirs}, or ask a developer to reword that criterion, which retires it.`
            : `Claim this criterion about commit ${theirs}, or ask a developer to return that claim and then claim both about commit ${named}.`),
      };
    }
  }
  return { ok: true, value: named };
}

/** The task's base as the done-checker stores it, a full commit hash, or why it cannot be used. */
export function pinnedBase(baseRef: string | undefined): Checked<string> {
  const base = baseRef?.trim() ?? '';
  if (base === '') {
    return {
      ok: false,
      reason: 'The task has no base commit, so the claim cannot be checked. Write the task again: the done-checker pins its base to a commit hash when a task is written.',
    };
  }
  if (!isCommitHash(base)) {
    return {
      ok: false,
      reason: `The task's base "${base}" is not a pinned commit hash, so the agent could move it. Write the task again: the done-checker pins its base to a commit hash when a task is written.`,
    };
  }
  return { ok: true, value: base };
}

/** The most `git ls-tree -r` output read for one commit, about 200,000 files; a longer listing rejects the claim. */
export const MAX_TREE_LISTING_BYTES = 16 * 1024 * 1024;
/** The most symlinks a commit may hold, since each target is read with its own git command. */
export const MAX_SYMLINKS = 1000;
/** The longest symlink target read; a longer one rejects the claim. Linux allows 4,095 bytes. */
const MAX_LINK_TARGET_BYTES = 4096;
/** Symlinks followed while resolving one target before it counts as a loop, as on Linux. */
const MAX_LINK_HOPS = 40;

/**
 * Null when the commit in `clone` can be checked against the task's base, otherwise why not: the
 * base must be in the clone; the claimed commit must be the base or descend from it, so the claim
 * is about work done on top of the task's base; and the commit must hold no symlink that resolves
 * outside the clone (see `escapingLinks`). The commands share one timeout.
 */
export async function verifyClaimedCommit(executor: CommandExecutor, clone: Clone, base: string, limits: GitLimits): Promise<string | null> {
  const left = sharedDeadline(limits);
  const commit = clone.commit;

  const presentArgs = ['cat-file', '-e', `${base}^{commit}`];
  const present = await executor.run(gitRequest(presentArgs, clone.dir, left()));
  const presentProblem = describeFailure(presentArgs, present, commit, true);
  if (presentProblem !== null) return presentProblem;
  if (present.exitCode !== 0) {
    return `The task's base commit ${base} is not in the repository's committed work (the branches and tags a clone copies), so commit ${commit} cannot be checked against it.`;
  }

  const ancestorArgs = ['merge-base', '--is-ancestor', base, commit];
  const ancestor = await executor.run(gitRequest(ancestorArgs, clone.dir, left()));
  const ancestorProblem = describeFailure(ancestorArgs, ancestor, commit, true);
  if (ancestorProblem !== null) return ancestorProblem;
  // merge-base --is-ancestor exits 0 when it is, 1 when it is not, and with another code on an error.
  if (ancestor.exitCode === 1) {
    return `Commit ${commit} does not descend from the task's base commit ${base}, so it is not work done on top of the task's base. Claim a commit made after the base.`;
  }
  if (ancestor.exitCode !== 0) return `\`${commandKey({ command: 'git', args: ancestorArgs })}\` failed with ${describeGitFailure(ancestor)}`;

  return symlinkProblem(executor, clone, left);
}

/** Null when no symlink in the claimed commit resolves outside the clone, otherwise the reason, naming each one. */
async function symlinkProblem(executor: CommandExecutor, clone: Clone, left: () => GitLimits): Promise<string | null> {
  const commit = clone.commit;
  const listArgs = ['ls-tree', '-r', '-z', '--full-tree', commit];
  const listed = await executor.run(gitRequest(listArgs, clone.dir, { ...left(), maxOutputBytes: MAX_TREE_LISTING_BYTES }));
  const listProblem = describeFailure(listArgs, listed, commit, false);
  if (listProblem !== null) return listProblem;
  const entries = parseTreeListing(listed.output);
  if (entries === null) return `\`${commandKey({ command: 'git', args: listArgs })}\` printed a file list that could not be read, so commit ${commit} could not be checked for symlinks.`;

  const linked = entries.filter((entry) => entry.mode === '120000');
  if (linked.length === 0) return null;
  if (linked.length > MAX_SYMLINKS) {
    return `Commit ${commit} holds ${linked.length} symlinks, more than the ${MAX_SYMLINKS} the done-checker reads, so it was not checked for symlinks that point outside the clone.`;
  }
  const targets = new Map<string, string>();
  const links = new Map<string, string>();
  for (const entry of linked) {
    let target = targets.get(entry.object);
    if (target === undefined) {
      const readArgs = ['cat-file', 'blob', entry.object];
      const read = await executor.run(gitRequest(readArgs, clone.dir, { ...left(), maxOutputBytes: MAX_LINK_TARGET_BYTES }));
      const readProblem = describeFailure(readArgs, read, commit, false);
      if (readProblem !== null) return `${readProblem} (reading where the symlink ${entry.path} points)`;
      target = read.output;
      targets.set(entry.object, target);
    }
    links.set(entry.path, target);
  }
  const escapes = escapingLinks(links);
  if (escapes.length === 0) return null;
  const shown = escapes.slice(0, 10).map((escape) => `${escape.path} -> ${escape.target} (${ESCAPE_TEXT[escape.why]})`);
  const more = escapes.length > 10 ? `, and ${escapes.length - 10} more` : '';
  return (
    `Commit ${commit} holds ${escapes.length === 1 ? 'a symlink that points' : 'symlinks that point'} outside the clone, so a check could ` +
    `run on files that were never committed: ${shown.join('; ')}${more}. Commit the files themselves. A symlink that stays inside the ` +
    'repository is fine.'
  );
}

interface TreeEntry {
  mode: string;
  object: string;
  path: string;
}

/** The entries of `git ls-tree -r -z` output (`<mode> <type> <object>\t<path>`, each ended by NUL), or null when one is malformed. */
export function parseTreeListing(output: string): TreeEntry[] | null {
  const entries: TreeEntry[] = [];
  for (const record of output.split('\u0000')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    const meta = tab < 0 ? [] : record.slice(0, tab).split(' ');
    const [mode, , object] = meta;
    if (meta.length !== 3 || mode === undefined || object === undefined || !/^[0-7]{6}$/.test(mode) || !/^[0-9a-f]+$/.test(object)) return null;
    entries.push({ mode, object, path: record.slice(tab + 1) });
  }
  return entries;
}

export type EscapeKind = 'absolute' | 'parent' | 'loop';

const ESCAPE_TEXT: Record<EscapeKind, string> = {
  absolute: 'an absolute path',
  parent: 'it leaves the repository with ..',
  loop: 'it never resolves: the symlinks it passes through form a loop',
};

export interface LinkEscape {
  path: string;
  target: string;
  why: EscapeKind;
}

/**
 * The symlinks in `links` (path in the repository → target, as committed) that resolve outside the
 * repository's top folder: an absolute target, or a relative one that climbs above the top with
 * `..`, either directly or through other symlinks in the same commit, which are followed as the
 * file system follows them (so `sub/x -> ..` with `e -> sub/x/../..` escapes, though the text of
 * `e`'s target stays inside). A target that never resolves (a loop) counts too. A target inside the
 * repository is fine, even one the commit does not hold, such as a file the setup command makes.
 * Names are compared exactly, as on a case-sensitive file system.
 */
export function escapingLinks(links: ReadonlyMap<string, string>): LinkEscape[] {
  const escapes: LinkEscape[] = [];
  for (const [path, target] of [...links].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const why = resolveLink(path, target, links);
    if (why !== null) escapes.push({ path, target, why });
  }
  return escapes;
}

/** Where the symlink at `path` leads: null when it stays inside the repository, otherwise how it escapes. */
function resolveLink(path: string, target: string, links: ReadonlyMap<string, string>): EscapeKind | null {
  const resolved = path.split('/').filter((part) => part !== '');
  resolved.pop();
  if (target.startsWith('/')) return 'absolute';
  let pending = target.split('/');
  let hops = 0;
  while (pending.length > 0) {
    const [part, ...rest] = pending;
    pending = rest;
    if (part === undefined || part === '' || part === '.') continue;
    if (part === '..') {
      if (resolved.length === 0) return 'parent';
      resolved.pop();
      continue;
    }
    resolved.push(part);
    const next = links.get(resolved.join('/'));
    if (next === undefined) continue;
    hops += 1;
    if (hops > MAX_LINK_HOPS) return 'loop';
    if (next.startsWith('/')) return 'absolute';
    // Replace the symlink by its target, read from the folder that holds it.
    resolved.pop();
    pending = [...next.split('/'), ...pending];
  }
  return null;
}

/** Why a git command gave no usable answer, or null. With `anyExit`, a non-zero exit is the caller's to judge. */
export function describeFailure(args: readonly string[], result: CommandResult, commit: string, anyExit: boolean): string | null {
  const command = commandKey({ command: 'git', args });
  if (result.error !== null) return `Could not check commit ${commit}: ${result.error}`;
  if (result.timedOut) return `\`${command}\` did not finish in time, so commit ${commit} could not be checked.`;
  if (result.truncated) return `\`${command}\` printed more than the output limit, so commit ${commit} could not be checked in full.`;
  if (!anyExit && result.exitCode !== 0) return `\`${command}\` failed with ${describeGitFailure(result)}`;
  return null;
}
