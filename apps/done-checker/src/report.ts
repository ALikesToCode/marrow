// Plain-text views of tasks and claims for the CLI and the MCP server. Like client.ts, this file
// runs under plain Node.

import type { Claim, ClaimStatus, Criterion, JobState } from '@marrow/core';
import { commitOfPayload } from './evidence.ts';

const STATUS_TEXT: Record<ClaimStatus, string> = {
  submitted: 'checks did not finish',
  rejected_by_check: 'rejected by a check',
  awaiting_review: 'waiting for a developer',
  accepted: 'accepted by a developer',
  returned: 'returned by a developer',
  retired: 'retired (the criterion was reworded)',
};

const TASK_STATUS_TEXT: Record<JobState['status'], string> = {
  draft: 'no claims yet',
  running: 'demo agent running',
  in_review: 'in review',
  done: 'done',
};

export function claimStatusText(status: ClaimStatus): string {
  return STATUS_TEXT[status];
}

/** The claim that counts for a criterion now: its latest claim that is not retired. */
export function currentClaim(criterion: Criterion): Claim | undefined {
  return criterion.claims.filter((claim) => claim.status !== 'retired').at(-1);
}

/** A claim is fine for a hook when it passed every check: waiting for a developer, or accepted. */
export function claimIsClear(claim: Claim): boolean {
  return claim.status === 'awaiting_review' || claim.status === 'accepted';
}

/** The commit a claim names, as its evidence gives it, or null when it names none. */
export function claimCommit(claim: Claim): string | null {
  return commitOfPayload(claim.evidence.payload) ?? null;
}

/** "about commit <hash>", or what to say when the claim names none. */
export function commitText(claim: Claim): string {
  const commit = claimCommit(claim);
  return commit === null ? 'names no commit' : `about commit ${commit}`;
}

/**
 * The commits the task's live claims name (any status but retired, rejected or returned). The
 * checks keep this to one commit, so a new claim must be about it. Older records may hold more.
 */
export function liveCommits(task: JobState): string[] {
  const live = new Set<string>();
  for (const criterion of task.criteria) {
    for (const claim of criterion.claims) {
      if (claim.status === 'submitted' || claim.status === 'awaiting_review' || claim.status === 'accepted') {
        live.add(claimCommit(claim) ?? '(no commit named)');
      }
    }
  }
  return [...live];
}

export interface TaskStatus {
  /** True when every criterion's current claim is waiting for a developer or accepted. */
  clear: boolean;
  done: boolean;
  /** The commits the live claims are about: one, or none before the first claim passes its checks. */
  commits: string[];
  /** One line per criterion. */
  lines: string[];
  /** What stops `clear`, one short sentence each. */
  problems: string[];
}

/** The evidence kind a criterion takes, as its rule names it. */
export function kindText(criterion: Criterion): string {
  return criterion.rule?.evidenceKind ?? 'no kind named, so every check rejects a claim on it';
}

/**
 * Why a criterion with no rule (in a task stored before each criterion had to name its kind) can
 * never be claimed: every check rejects a new claim on it, and a claim stored on it earlier may be
 * of a kind the agent chose.
 */
export function noKindProblem(criterion: Criterion): string {
  return `Criterion ${criterion.id} names no evidence kind, so no claim on it can pass its checks. A developer must write the task again.`;
}

/**
 * Why the server refused a claim of another kind than the criterion takes
 * (EVIDENCE_KIND_NOT_ALLOWED), with `how` to claim it right.
 */
export function kindRefusal(criterion: Criterion, given: string, how: (kind: string) => string): string {
  const takes = criterion.rule?.evidenceKind;
  const fix = takes === undefined ? '' : ` ${how(takes)}`;
  return (
    `Refused: criterion ${criterion.id} ("${criterion.wording}") takes ${takes ?? 'another'} evidence only, not ${given}. ` +
    `The developer chose what proves it, so no claim of another kind is stored or checked.${fix} (EVIDENCE_KIND_NOT_ALLOWED)`
  );
}

export function taskStatus(task: JobState): TaskStatus {
  const lines: string[] = [];
  const problems: string[] = [];
  task.criteria.forEach((criterion, index) => {
    const claim = currentClaim(criterion);
    const label = `${index + 1}. [${criterion.id}] ${criterion.wording}\n   proved by: ${kindText(criterion)}`;
    lines.push(`${label}\n   ${claim === undefined ? 'no claim yet' : `${claimStatusText(claim.status)}, ${commitText(claim)}`}`);
    // A developer's acceptance stands; until then, a criterion with no kind cannot be met.
    if (criterion.rule === null && !criterion.satisfied) {
      problems.push(noKindProblem(criterion));
    } else if (claim === undefined) {
      problems.push(`Criterion ${criterion.id} has no claim yet.`);
    } else if (claim.status === 'rejected_by_check') {
      problems.push(`Criterion ${criterion.id} was rejected by a check: ${firstLine(failedReasons(claim)[0] ?? 'no reason given')}`);
    } else if (claim.status === 'returned') {
      problems.push(`Criterion ${criterion.id} was returned by ${claim.verdict?.reviewerIdentity ?? 'a developer'}: ${claim.verdict?.reason ?? 'no reason given'}`);
    } else if (claim.status === 'submitted') {
      problems.push(`Criterion ${criterion.id} has a claim whose checks did not finish.`);
    }
  });
  const clear = problems.length === 0 && task.criteria.length > 0;
  return { clear, done: task.status === 'done', commits: liveCommits(task), lines, problems };
}

/** The reasons of the checks a claim failed. */
export function failedReasons(claim: Claim): string[] {
  return claim.checkResults.filter((result) => !result.passed).map((result) => result.reason ?? `${result.checkName} failed`);
}

/** A claim with every check result, for a person or an agent to read. */
export function formatClaim(criterion: Criterion, claim: Claim): string {
  const out = [`Claim ${claim.id} for criterion ${criterion.id}, ${commitText(claim)}: ${claimStatusText(claim.status)}.`];
  for (const result of claim.checkResults) {
    out.push(`- ${result.checkName}: ${result.passed ? 'passed' : 'FAILED'}`);
    if (result.reason !== null) out.push(indent(result.reason, '    '));
  }
  if (claim.status === 'awaiting_review') {
    out.push('Every check passed. A developer will accept or return this claim; you cannot record the verdict.');
  } else if (claim.status === 'rejected_by_check') {
    out.push('A check rejected this claim, so it will not reach the developer. Fix the work, then claim again.');
  }
  if (claim.verdict !== null) {
    out.push(`Verdict by ${claim.verdict.reviewerIdentity}: ${claim.verdict.decision}${claim.verdict.reason === null ? '' : `. ${claim.verdict.reason}`}`);
  }
  return out.join('\n');
}

/** The task as the developer wrote it, with where each criterion stands. */
export function formatTask(task: JobState): string {
  const fields = task.spec.fields;
  const out = [`${task.spec.title}`, `Task id: ${task.id}`, `Status: ${TASK_STATUS_TEXT[task.status]}`];
  const shown: Array<[string, string]> = [
    ['change', 'What to change'],
    ['repository', 'Repository'],
    ['baseRef', 'Base commit'],
    ['setupCommand', 'Setup command'],
    ['testCommand', 'Test command'],
    ['buildCommand', 'Build command'],
    ['expectedFiles', 'Files the change must touch'],
  ];
  for (const [name, label] of shown) {
    const value = fields[name];
    if (value !== undefined && String(value).trim() !== '') out.push(`${label}: ${String(value)}`);
  }
  const status = taskStatus(task);
  out.push('', 'Done criteria:', ...status.lines);
  const commits = liveCommitsText(status.commits);
  if (commits !== null) out.push('', commits);
  return out.join('\n');
}

/** What a new claim must be about, from the commits of the task's live claims, or null when it has none. */
export function liveCommitsText(commits: readonly string[]): string | null {
  if (commits.length === 0) return null;
  if (commits.length === 1) return `The live claims are about commit ${commits[0]}. A new claim must be about that commit too.`;
  return `The live claims are about more than one commit (${commits.join(', ')}), so no new claim passes its checks until a developer returns, or rewords to retire, the claims about all but one.`;
}

export function formatTaskLine(task: JobState): string {
  return `${task.id}\t${TASK_STATUS_TEXT[task.status]}\t${task.spec.title}`;
}

function firstLine(text: string): string {
  return text.split('\n')[0] ?? text;
}

function indent(text: string, prefix: string): string {
  return text
    .split('\n')
    .map((line) => `${prefix}${line}`)
    .join('\n');
}
