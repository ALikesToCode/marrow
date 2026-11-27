// The commit a claim is about, and the rules that tie a task's claims to one commit. Every check
// runs these before it judges anything: the claim names a full commit hash, no other live claim of
// the task names another, and in the clone that commit exists and descends from the task's base.
// Without them, each check cloned whatever HEAD was when it ran, so one claim could be proven on a
// commit that weakened the tests and another on a commit that changed the right files.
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

/**
 * Null when the commit in `clone` can be checked against the task's base, otherwise why not: the
 * base must be in the clone, and the claimed commit must be the base or descend from it, so the
 * claim is about work done on top of the task's base. The commands share one timeout.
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
