// The done-checker's whole definition on top of the Marrow skeleton: spec shape, agent runner,
// checks, gate policy, wording and sample data. Compare it with apps/vetting-desk/src/app.ts.
//
// A developer writes a task: what to change, the repository, the test and build commands and the
// files the change must touch. A coding agent claims each criterion is met, about one commit it
// names. The checks below do not trust the claim: they clone exactly that commit into a fresh
// folder, run the commands written in the task there, and read the change from the task's pinned
// base commit themselves. Every live claim of a task must name the same commit, and uncommitted
// changes are not part of a claim. A check can only reject. Every claim that survives waits for a
// developer.

import { err, ok } from '@marrow/core';
import type {
  AgentRunner,
  AppDefinition,
  AppError,
  Check,
  CheckResult,
  ClaimInput,
  Criterion,
  Evidence,
  FieldDescriptor,
  GatePolicy,
  JobState,
  Result,
  SeedDefinition,
} from '@marrow/core';
import sample from '../sample/tasks.json' with { type: 'json' };
import { readChangedFiles } from './changed-files.ts';
import type { ChangedFiles } from './changed-files.ts';
import { claimedCommit, pinnedBase, verifyClaimedCommit } from './claimed-commit.ts';
import { AGENT_IDENTITY, REVIEWER_ROLE, normalisePath, parseFileList } from './evidence.ts';
import type { EvidenceKind } from './evidence.ts';
import { DEFAULT_MAX_OUTPUT_BYTES, DEFAULT_TIMEOUT_MS, tailOf } from './executor.ts';
import type { Clone, CommandExecutor, CommandResult, ResultSource } from './executor.ts';

// ── 1. Spec shape: what the developer writes ──────────────────────────────────────────────────

export const SPEC_SHAPE: FieldDescriptor[] = [
  { name: 'change', type: 'string', required: true },
  { name: 'repository', type: 'string', required: true },
  // Pinned to a full commit hash when the task is written (src/api.ts), so the agent cannot move it.
  { name: 'baseRef', type: 'string', required: false },
  // Runs in the clone before the test or build command, such as `npm ci`.
  { name: 'setupCommand', type: 'string', required: false },
  { name: 'testCommand', type: 'string', required: false },
  { name: 'buildCommand', type: 'string', required: false },
  { name: 'expectedFiles', type: 'string', required: false },
];

// ── 2. Gate policy: only a developer records a verdict, never on their own claim ──────────────
// The agent's role is not listed, so it cannot review. src/api.ts also refuses a verdict sent under
// the agent's identity with any role.

export const GATE_POLICY: GatePolicy = { allowedRoles: [REVIEWER_ROLE], allowSelfReview: false };

// ── 3. Checks: rerun the task's commands and read the change, in a clone of the claimed commit ──

interface CheckDeps {
  executor: CommandExecutor;
  timeoutMs: number;
  maxOutputBytes: number;
}

/**
 * Runs `work` on a fresh clone of the commit the claim names, after the rules every check applies
 * (claimed-commit.ts): the claim names a full hash that no other live claim of the task contradicts,
 * the task's base is pinned, and in the clone the commit descends from the base. Anything else
 * rejects the claim, and the clone is deleted whatever happens.
 */
async function inClaimedCommit(
  name: string,
  commit: string,
  snapshot: Readonly<JobState>,
  deps: CheckDeps,
  bare: boolean,
  work: (clone: Clone, base: string) => Promise<CheckResult>,
): Promise<CheckResult> {
  const base = pinnedBase(specField(snapshot, 'baseRef'));
  if (!base.ok) return rejected(name, base.reason);
  const limits = { timeoutMs: deps.timeoutMs, maxOutputBytes: deps.maxOutputBytes };
  const cloned = await deps.executor.clone({ repository: specField(snapshot, 'repository') ?? '', commit, bare, ...limits });
  if (!cloned.ok) return rejected(name, cloned.reason);
  const { clone } = cloned;
  try {
    const problem = await verifyClaimedCommit(deps.executor, clone, base.value, limits);
    if (problem !== null) return rejected(name, problem);
    return await work(clone, base.value);
  } finally {
    await deps.executor.discard(clone);
  }
}

/**
 * Runs the task's test or build command in a fresh clone of the commit the claim names, after the
 * task's setup command if it has one, and rejects on any exit code but 0. The commands and the
 * repository come from the task spec. The rest of the claim's evidence (what the agent says it
 * ran) is not read.
 */
function commandCheck(
  name: string,
  field: 'testCommand' | 'buildCommand',
  what: 'test' | 'build',
  deps: CheckDeps,
): Check {
  return {
    name,
    async run(evidence, snapshot, criterion) {
      const notTaken = kindNotTaken(name, evidence, criterion);
      if (notTaken !== null) return notTaken;
      const commit = claimedCommit(evidence, snapshot);
      if (!commit.ok) return rejected(name, commit.reason);
      const command = specField(snapshot, field);
      if (command === undefined) {
        return rejected(name, `The task names no ${what} command, so this claim cannot be checked. Add a ${what} command to the task.`);
      }
      const limits = { timeoutMs: deps.timeoutMs, maxOutputBytes: deps.maxOutputBytes };
      return inClaimedCommit(name, commit.value, snapshot, deps, false, async (clone) => {
        const setup = specField(snapshot, 'setupCommand');
        if (setup !== undefined) {
          const prepared = await deps.executor.run({ command: setup, cwd: clone.dir, ...limits });
          const problem = judgeSetup(setup, command, prepared, clone, deps.timeoutMs);
          if (problem !== null) return rejected(name, problem);
        }
        const result = await deps.executor.run({ command, cwd: clone.dir, ...limits });
        return judgeRun(name, command, result, clone, deps.timeoutMs);
      });
    },
  };
}

function judgeRun(name: string, command: string, result: CommandResult, clone: Clone, timeoutMs: number): CheckResult {
  if (result.error !== null) return rejected(name, `\`${command}\` did not run. ${result.error}`);
  const how = describeRun(command, result.source, clone);
  const note = committedOnlyNote(result.source);
  if (result.timedOut) {
    return rejected(name, `${how}: it did not finish within ${seconds(timeoutMs)} seconds. ${stoppedNote(result)}${note}${outputTail(result, 30)}`);
  }
  if (result.exitCode !== 0) {
    return rejected(name, `${how}: exit code ${String(result.exitCode)}, so the claim is rejected.${note}${outputTail(result, 30)}`);
  }
  return passed(name, `${how}: exit code 0.${note}${outputTail(result, 6)}`);
}

/** Null when the setup command succeeded, otherwise the reason the claim is rejected. */
function judgeSetup(setup: string, command: string, result: CommandResult, clone: Clone, timeoutMs: number): string | null {
  const skipped = `so \`${command}\` was not run and the claim is rejected.`;
  if (result.error !== null) return `The setup command \`${setup}\` did not run, ${skipped} ${result.error}`;
  const how = `The setup command \`${setup}\`, run ${where(result.source, clone)},`;
  if (result.timedOut) {
    return `${how} did not finish within ${seconds(timeoutMs)} seconds, ${skipped} ${stoppedNote(result)}${outputTail(result, 30)}`;
  }
  if (result.exitCode !== 0) return `${how} failed with exit code ${String(result.exitCode)}, ${skipped}${outputTail(result, 30)}`;
  return null;
}

function stoppedNote(result: CommandResult): string {
  return result.leftRunning
    ? 'Its process group was stopped, but a process it started had left the group and still held its output open, so that process may still be running.'
    : 'It was stopped, with every process in its process group.';
}

/**
 * Rejects when a file the task names is not touched by the change. The list comes from the task.
 */
function namedFilesCheck(deps: CheckDeps): Check {
  const name = 'named-files-touched';
  return {
    name,
    async run(evidence, snapshot, criterion) {
      const notTaken = kindNotTaken(name, evidence, criterion);
      if (notTaken !== null) return notTaken;
      const commit = claimedCommit(evidence, snapshot);
      if (!commit.ok) return rejected(name, commit.reason);
      const named = parseFileList(specField(snapshot, 'expectedFiles'));
      if (named.length === 0) {
        return passed(name, 'The task names no files the change must touch, so there was nothing to compare here.');
      }
      return inClaimedCommit(name, commit.value, snapshot, deps, true, async (clone, base) => {
        const diff = await readChangedFiles(deps.executor, clone, base, deps);
        if (!diff.ok) return rejected(name, diff.reason);
        const untouched = named.filter((file) => !diff.files.includes(file));
        const lines = [describeDiff(diff), `Named in the task: ${listFiles(named)}`, `Changed: ${listFiles(diff.files)}`];
        if (untouched.length > 0) {
          return rejected(name, [`The change does not touch ${listFiles(untouched)}, which the task names.`, ...lines].join('\n'));
        }
        return passed(name, [`The change touches every file the task names.`, ...lines].join('\n'));
      });
    },
  };
}

/**
 * Rejects when the agent's list of changed files differs from the real diff, in either direction.
 */
function claimedFilesCheck(deps: CheckDeps): Check {
  const name = 'claimed-files-match-diff';
  return {
    name,
    async run(evidence, snapshot, criterion) {
      const notTaken = kindNotTaken(name, evidence, criterion);
      if (notTaken !== null) return notTaken;
      const commit = claimedCommit(evidence, snapshot);
      if (!commit.ok) return rejected(name, commit.reason);
      const claimed = claimedFiles(evidence);
      if (claimed === null) {
        return rejected(name, 'The claim does not list the files the agent changed. Send them as "files": a list of paths relative to the repository.');
      }
      return inClaimedCommit(name, commit.value, snapshot, deps, true, async (clone, base) => {
        const diff = await readChangedFiles(deps.executor, clone, base, deps);
        if (!diff.ok) return rejected(name, diff.reason);
        const notChanged = claimed.filter((file) => !diff.files.includes(file));
        const notListed = diff.files.filter((file) => !claimed.includes(file));
        const lines = [describeDiff(diff), `Listed by the agent: ${listFiles(claimed)}`, `Changed: ${listFiles(diff.files)}`];
        if (notChanged.length > 0 || notListed.length > 0) {
          const problems: string[] = [];
          if (notChanged.length > 0) {
            problems.push(
              `The agent lists ${listFiles(notChanged)}, which the change does not touch. Only the commit the claim names counts: an uncommitted change is not part of the claim.`,
            );
          }
          if (notListed.length > 0) problems.push(`The change touches ${listFiles(notListed)}, which the agent does not list.`);
          return rejected(name, [...problems, ...lines].join('\n'));
        }
        return passed(name, ["The agent's list matches the change.", ...lines].join('\n'));
      });
    },
  };
}

/**
 * Rejects unless the criterion's rule names the claim's evidence kind. Marrow already refuses a
 * claim of another kind than the rule names. A criterion with no rule, in a task stored before
 * criteria had rules, would take any kind, so the agent could choose which checks prove it.
 */
function kindNotTaken(name: string, evidence: Evidence, criterion: Readonly<Criterion>): CheckResult | null {
  if (criterion.rule?.evidenceKind === evidence.evidenceKind) return null;
  if (criterion.rule === null) {
    return rejected(
      name,
      'This criterion names no evidence kind, so the agent could choose which checks prove it. The task was stored ' +
        'before each criterion had to name its kind: a developer must write it again and choose what proves each criterion.',
    );
  }
  return rejected(name, `This criterion takes ${criterion.rule.evidenceKind} evidence only, not ${evidence.evidenceKind}.`);
}

function claimedFiles(evidence: Evidence): string[] | null {
  const payload = evidence.payload;
  if (payload === null || typeof payload !== 'object' || !('files' in payload)) return null;
  const files = (payload as { files: unknown }).files;
  if (!Array.isArray(files) || !files.every((file) => typeof file === 'string')) return null;
  return [...new Set(files.map(normalisePath).filter((file) => file !== ''))];
}

// ── 4. Agent runner: a scripted demo agent ────────────────────────────────────────────────────
// A real coding agent claims through the marrow-done CLI or the MCP server. This runner is only for
// the "Run the demo agent" button on the sample tasks: it claims again, with its scripted evidence,
// each criterion whose latest claim was rejected, returned or retired, or that has no claim yet.
// The evidence is of the kind the criterion's rule names: the developer chose it, not the agent.
// Its claims are about the sample's agent commit, as the seeded claims are, whatever HEAD is now.

export class DemoAgentRunner implements AgentRunner {
  readonly #script: ReadonlyMap<string, ReadonlyMap<string, Evidence>>;

  constructor(script: Readonly<Record<string, Readonly<Record<string, Evidence>>>>) {
    this.#script = new Map(Object.entries(script).map(([jobId, claims]) => [jobId, new Map(Object.entries(claims))]));
  }

  async run(snapshot: Readonly<JobState>): Promise<Result<ClaimInput[], AppError>> {
    const plan = this.#script.get(snapshot.id);
    if (plan === undefined) {
      return err({
        code: 'AGENT_RUN_ERROR',
        message: 'The demo agent only knows the sample tasks. A coding agent claims this task itself, with the marrow-done CLI or the MCP server',
      });
    }
    const claims: ClaimInput[] = [];
    for (const criterion of snapshot.criteria) {
      const scripted = plan.get(criterion.id);
      if (scripted !== undefined && needsClaim(criterion)) {
        const evidenceKind = criterion.rule?.evidenceKind ?? scripted.evidenceKind;
        claims.push({ criterionId: criterion.id, criterionWording: criterion.wording, evidence: { ...scripted, evidenceKind } });
      }
    }
    if (claims.length === 0) {
      return err({
        code: 'AGENT_RUN_ERROR',
        message: 'Every criterion already has a claim that is waiting for review or accepted, so the demo agent made no new claim',
      });
    }
    return ok(claims);
  }
}

function needsClaim(criterion: Readonly<Criterion>): boolean {
  const latest = criterion.claims.at(-1);
  return latest === undefined || ['rejected_by_check', 'returned', 'retired'].includes(latest.status);
}

// ── 5. Wording ────────────────────────────────────────────────────────────────────────────────

export const LABELS: Record<string, string> = {
  jobListTitle: 'Tasks',
  jobDetailTitle: 'Task',
  reviewQueueTitle: 'Claims waiting for a developer',
  noPendingReviews: 'No claim is waiting for review. A claim that fails a check never reaches this queue.',
  claimSubmittedLabel: 'Checks running',
  claimRejectedByCheckLabel: 'Rejected by a check',
  claimAwaitingReviewLabel: 'Waiting for a developer',
  claimAcceptedLabel: 'Accepted by a developer',
  claimReturnedLabel: 'Returned by a developer',
  noJobs: 'No tasks yet.',
  specHeading: 'The task',
  criteriaHeading: 'Done criteria',
  noClaimsForCriterion: 'The agent has not claimed this criterion yet.',
  runHeading: 'Demo agent',
  // Shown whenever the task's record holds no run, whoever made its claims: the sample data, a coding
  // agent through the CLI or MCP server, or a run cut off by a reset. So it says only what the record shows.
  runNotStarted: 'No run of the demo agent is recorded for this task.',
  startRunButton: 'Run the demo agent',
  startingRun: 'The demo agent is claiming. The checks run before anything is stored…',
  runInProgress: 'The demo agent is running. This page updates on its own.',
  lastRunErrorLabel: 'The last demo agent run ended with:',
  evidenceHeading: "The agent's evidence",
  checksHeading: 'What the checks found',
  returnReasonHint: 'Say what is wrong, so the agent can fix it and claim again.',
  'field.change': 'What to change',
  'field.repository': 'Repository',
  'field.baseRef': 'Base commit',
  'field.setupCommand': 'Setup command',
  'field.testCommand': 'Test command',
  'field.buildCommand': 'Build command',
  'field.expectedFiles': 'Files the change must touch',
  'check.test-command-passes': 'Test command, run by the checker',
  'check.build-command-passes': 'Build command, run by the checker',
  'check.named-files-touched': 'Files named in the task are touched',
  'check.claimed-files-match-diff': "The agent's file list matches the diff",
  ruleEvidenceKindLabel: 'Proved by',
  // A criterion with no rule, in a task stored before each criterion had to name its kind.
  ruleAnyEvidenceKind: 'No kind named, so every check rejects a claim on it. Write the task again.',
  'evidenceKind.tests-pass': 'Tests pass',
  'evidenceKind.build-passes': 'Build passes',
  'evidenceKind.files-changed': 'Files changed',
};

// ── 6. Sample data: invented tasks on an invented library (see sample/README.md) ──────────────

interface SampleClaim {
  criterionId: string;
  /** Claimed as evidence of the kind the criterion takes. */
  payload: Record<string, unknown>;
  expect: 'review' | 'rejected';
  why?: string;
}

export interface SampleTask {
  id: string;
  title: string;
  /** The invented developer who wrote the task; never the agent. */
  createdBy: string;
  change: string;
  testCommand?: string;
  buildCommand?: string;
  expectedFiles?: string;
  /** A full commit hash: the sample repositories are built the same way every time. */
  baseRef?: string;
  /**
   * The full hash of the agent's commit in the sample repository, built the same way every time.
   * Every sample claim, and every claim of the demo agent, is about this commit.
   */
  commit: string;
  setupCommand?: string;
  /** Each criterion with the one evidence kind that proves it, as the developer set it. */
  criteria: Array<{ id: string; wording: string; evidenceKind: EvidenceKind }>;
  claims: SampleClaim[];
}

export const SAMPLE_TASKS: readonly SampleTask[] = (sample as { tasks: SampleTask[] }).tasks;

/** The sample tasks as seed jobs, with each repository under `repoRoot`, and the agent's claims. */
export function sampleSeed(repoRoot: string): SeedDefinition {
  return {
    jobs: SAMPLE_TASKS.map((task) => ({
      id: task.id,
      spec: { title: task.title, fields: sampleFields(task, repoRoot) },
      createdBy: task.createdBy,
      criteria: task.criteria.map(({ id, wording, evidenceKind }) => ({ id, wording, rule: { evidenceKind, params: {} } })),
      claims: task.claims.map((claim) => ({
        criterionId: claim.criterionId,
        criterionWording: task.criteria.find((criterion) => criterion.id === claim.criterionId)?.wording ?? '',
        submitterIdentity: AGENT_IDENTITY,
        evidence: sampleEvidence(task, claim),
      })),
    })),
  };
}

export function sampleRepository(repoRoot: string, taskId: string): string {
  return `${repoRoot.replace(/\/+$/, '')}/${taskId}`;
}

function sampleFields(task: SampleTask, repoRoot: string): Record<string, string> {
  const fields: Record<string, string> = { change: task.change, repository: sampleRepository(repoRoot, task.id) };
  for (const name of ['baseRef', 'setupCommand', 'testCommand', 'buildCommand', 'expectedFiles'] as const) {
    const value = task[name];
    if (value !== undefined) fields[name] = value;
  }
  return fields;
}

/** A sample claim's payload, about the sample's agent commit, as evidence of the kind its criterion takes. */
function sampleEvidence(task: SampleTask, claim: SampleClaim): Evidence {
  const criterion = task.criteria.find((c) => c.id === claim.criterionId);
  if (criterion === undefined) throw new Error(`Sample task ${task.id} claims criterion ${claim.criterionId}, which it does not have.`);
  return { evidenceKind: criterion.evidenceKind, payload: { ...claim.payload, commit: task.commit } };
}

function demoScript(): Record<string, Record<string, Evidence>> {
  return Object.fromEntries(
    SAMPLE_TASKS.map((task) => [task.id, Object.fromEntries(task.claims.map((claim) => [claim.criterionId, sampleEvidence(task, claim)]))]),
  );
}

// ── How long the checks can take ──────────────────────────────────────────────────────────────

/**
 * The most timeouts one claim's checks can wait through, by evidence kind. Each phase of a check is
 * bounded by one timeout: copying the commit (LocalExecutor.clone, whose git commands share one),
 * checking it against the base and for symlinks (verifyClaimedCommit, likewise), then the setup
 * command and the test or build command, or reading the diff. The checks of a kind run one after
 * another; files-changed has two, each with its own copy.
 */
export const TIMEOUTS_PER_CLAIM: Readonly<Record<EvidenceKind, number>> = {
  'tests-pass': 4,
  'build-passes': 4,
  'files-changed': 6,
};

/**
 * The longest one run of the demo agent can wait on its checks, if every phase runs to its timeout
 * and nothing is written to the task meanwhile: it claims each criterion of a sample task at most
 * once (it knows no other task), so the worst is the sample task whose criteria take the most
 * timeouts in all. For truncate-helper, tests, build and files: 4 + 4 + 6 = 14 timeouts, 28 minutes
 * at the default 120 seconds.
 */
export function demoRunWorstCaseMs(timeoutMs = DEFAULT_TIMEOUT_MS): number {
  const perTask = SAMPLE_TASKS.map((task) => task.criteria.reduce((sum, criterion) => sum + TIMEOUTS_PER_CLAIM[criterion.evidenceKind], 0));
  return Math.max(0, ...perTask) * timeoutMs;
}

// ── The definition ────────────────────────────────────────────────────────────────────────────

export interface DoneCheckerOptions {
  /** Runs the task commands: the local executor, or the recorded one for the hosted demo. */
  executor: CommandExecutor;
  /** Where the sample tasks' repositories are, for the seed jobs. */
  sampleRepoRoot: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export function createDoneCheckerApp(options: DoneCheckerOptions): AppDefinition {
  const deps: CheckDeps = {
    executor: options.executor,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxOutputBytes: options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
  };
  const evidenceKinds: Record<EvidenceKind, Check[]> = {
    'tests-pass': [commandCheck('test-command-passes', 'testCommand', 'test', deps)],
    'build-passes': [commandCheck('build-command-passes', 'buildCommand', 'build', deps)],
    'files-changed': [namedFilesCheck(deps), claimedFilesCheck(deps)],
  };
  return {
    specShape: SPEC_SHAPE,
    agentRunner: new DemoAgentRunner(demoScript()),
    agentIdentity: AGENT_IDENTITY,
    evidenceKinds,
    gatePolicy: GATE_POLICY,
    labels: LABELS,
    seedDefinition: sampleSeed(options.sampleRepoRoot),
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────────────────────────

function specField(snapshot: Readonly<JobState>, name: string): string | undefined {
  const value = snapshot.spec.fields[name];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function passed(checkName: string, reason: string): CheckResult {
  return { checkName, passed: true, reason };
}

function rejected(checkName: string, reason: string): CheckResult {
  return { checkName, passed: false, reason };
}

/** Says plainly whether the command ran just now, and where, or a recording was replayed. */
function describeRun(command: string, source: ResultSource, clone: Clone): string {
  if (source.kind === 'recorded') {
    return `Replayed a recorded run of \`${command}\` (recorded ${dayOf(source.recordedAt)} by the local done-checker on the sample repository; the hosted demo does not run commands)`;
  }
  return `Ran \`${command}\` ${where(source, clone)}`;
}

function where(source: ResultSource, clone: Clone): string {
  return source.kind === 'recorded' ? 'in the recorded run' : `in a fresh clone of commit ${shortHash(clone.commit)}, the commit the claim names`;
}

/**
 * What a run in the clone does and does not rule out. The clone holds only the claimed commit, and
 * the checks rejected it if it held a symlink out of the clone, but the commands run as the server
 * does, so code they run can still reach files elsewhere by full path, and the network.
 */
function committedOnlyNote(source: ResultSource): string {
  return source.kind === 'recorded'
    ? ''
    : '\nOnly that commit counts: the clone leaves out uncommitted changes and ignored files such as node_modules, and the ' +
        'commit holds no symlink that points outside the clone. Code the command runs can still read files outside the clone ' +
        'by their full path, and use the network.';
}

function describeDiff(diff: ChangedFiles): string {
  if (diff.source.kind === 'recorded') {
    return `Replayed git results recorded ${dayOf(diff.source.recordedAt)} by the local done-checker (the hosted demo does not run git).`;
  }
  return (
    `Read the change in a fresh clone: every file that differs between the task's base commit ${shortHash(diff.base)} ` +
    `and commit ${shortHash(diff.commit)}, the commit the claim names (git diff --no-renames, so a moved file shows both paths). ` +
    'Uncommitted changes are not part of the claim.'
  );
}

function outputTail(result: CommandResult, lines: number): string {
  const tail = tailOf(result.output, lines, 2500);
  if (tail === '') return ' It printed nothing.';
  return `\nLast lines of output${result.truncated ? ' (earlier output was cut)' : ''}:\n${tail}`;
}

function listFiles(files: readonly string[]): string {
  if (files.length === 0) return '(none)';
  const shown = files.slice(0, 25).join(', ');
  return files.length > 25 ? `${shown} and ${files.length - 25} more` : shown;
}

function shortHash(hash: string): string {
  return hash.slice(0, 12);
}

function seconds(ms: number): number {
  return Math.round(ms / 1000);
}

function dayOf(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}/.exec(iso)?.[0] ?? iso;
}
