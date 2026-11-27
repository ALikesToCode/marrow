import type { Result } from './result';
import type { JobEvent } from './events';

/** ISO 8601 UTC timestamp string, e.g. "2024-01-01T00:00:00.000Z" */
export type IsoTimestamp = string;

/** Opaque string identifier */
export type Id = string;

export type ErrorCode =
  | 'JOB_NOT_FOUND'
  | 'JOB_DONE'
  | 'CRITERION_NOT_FOUND'
  | 'CLAIM_NOT_FOUND'
  | 'WORDING_MISMATCH'
  | 'CRITERION_RETIRED'
  | 'CLAIM_NOT_AWAITING_REVIEW'
  | 'CLAIM_ALREADY_DECIDED'
  | 'SELF_REVIEW_FORBIDDEN'
  | 'ROLE_NOT_PERMITTED'
  | 'IDENTITY_MISSING'
  | 'VERDICT_REASON_INVALID'
  | 'SPEC_SHAPE_INVALID'
  | 'ZERO_CLAIMS'
  | 'UNKNOWN_EVIDENCE_KIND'
  | 'UNKNOWN_EVENT_KIND'
  | 'REPLAY_ERROR'
  | 'STORAGE_ERROR'
  | 'RUN_IN_PROGRESS'
  | 'RUN_SUPERSEDED'
  | 'LABEL_MISSING'
  | 'APP_DEFINITION_INVALID'
  | 'SEED_INVALID'
  | 'CONFLICT'
  | 'AGENT_RUN_ERROR'
  | 'CHECK_NOT_EXPECTED'
  | 'CHECK_ALREADY_RECORDED'
  | 'CRITERION_SATISFIED'
  | 'CLAIM_PENDING'
  | 'AGENT_IDENTITY_NOT_PERMITTED'
  | 'EVIDENCE_KIND_NOT_ALLOWED';

export interface AppError {
  code: ErrorCode;
  message: string;
}

// ── Field descriptor (spec shape) ─────────────────────────────────────────

export type FieldType = 'string' | 'number' | 'boolean' | 'date';

export interface FieldDescriptor {
  name: string;
  type: FieldType;
  required: boolean;
}

// ── Evidence ────────────────────────────────────────────────────────────────

export interface Evidence {
  evidenceKind: string;
  payload: unknown;
}

// ── Check result ────────────────────────────────────────────────────────────

export interface CheckResult {
  checkName: string;
  passed: boolean;
  reason: string | null;
}

// ── Verdict ─────────────────────────────────────────────────────────────────

export interface Verdict {
  decision: 'accept' | 'return';
  reviewerIdentity: string;
  reason: string | null;
  selfReviewed: boolean;
  recordedAt: IsoTimestamp;
}

// ── Claim ───────────────────────────────────────────────────────────────────

export type ClaimStatus =
  | 'submitted'
  | 'rejected_by_check'
  | 'awaiting_review'
  | 'accepted'
  | 'returned'
  | 'retired';

export interface Claim {
  id: Id;
  criterionId: Id;
  criterionWording: string;
  submitterIdentity: string;
  evidence: Evidence;
  expectedChecks: string[];
  checkResults: CheckResult[];
  verdict: Verdict | null;
  status: ClaimStatus;
  submittedAt: IsoTimestamp;
}

// ── Criterion ───────────────────────────────────────────────────────────────

/**
 * What a criterion takes as proof: evidence of one registered kind, with parameters the app's
 * checks read (a file path, a minimum count, a command name). The person who writes the criterion
 * sets the rule; a claim of any other kind is refused, so the agent cannot pick a weaker check.
 */
export interface CriterionRule {
  evidenceKind: string;
  params: Record<string, string | number | boolean>;
}

/** A criterion as the person writing a job gives it. A plain string is a wording with no rule. */
export interface CriterionInput {
  wording: string;
  rule?: CriterionRule | null;
}

export interface Criterion {
  id: Id;
  wording: string;
  /** The evidence kind and parameters this criterion takes; null takes any registered kind. */
  rule: CriterionRule | null;
  claims: Claim[];
  satisfied: boolean;
  /** Who last changed the wording; null while it is as the contract was written, or not recorded. */
  changedBy: string | null;
}

// ── Job ─────────────────────────────────────────────────────────────────────

export type JobStatus = 'draft' | 'running' | 'in_review' | 'done';

export interface JobSpec {
  title: string;
  fields: Record<string, string | number | boolean>;
}

export interface JobState {
  id: Id;
  spec: JobSpec;
  criteria: Criterion[];
  status: JobStatus;
  createdAt: IsoTimestamp;
  /** Who wrote the done contract; null when no author was recorded. */
  createdBy: string | null;
  runStartedAt: IsoTimestamp | null;
  runCompletedAt: IsoTimestamp | null;
  lastRunError: string | null;
}

// ── Gate policy ─────────────────────────────────────────────────────────────

export interface GatePolicy {
  allowedRoles: string[];
  allowSelfReview: boolean;
}

// ── Agent runner ────────────────────────────────────────────────────────────

export interface ClaimInput {
  criterionId: Id;
  criterionWording: string;
  evidence: Evidence;
}

export interface AgentRunner {
  run(snapshot: Readonly<JobState>): Promise<Result<ClaimInput[], AppError>>;
}

// ── Identity ────────────────────────────────────────────────────────────────

export interface ActingIdentity {
  identity: string;
  role: string;
}

// ── Seed definition ─────────────────────────────────────────────────────────

export interface SeedClaim {
  criterionId: Id;
  criterionWording: string;
  submitterIdentity: string;
  evidence: Evidence;
}

export interface SeedJob {
  id: Id;
  spec: JobSpec;
  criteria: Array<{ id: Id; wording: string; rule?: CriterionRule | null }>;
  claims?: SeedClaim[];
  /** The person named as the author of the sample contract. Recorded as no author when absent. */
  createdBy?: string;
}

export interface SeedDefinition {
  jobs: SeedJob[];
}

// ── Check ───────────────────────────────────────────────────────────────────

/**
 * A check on one claim's evidence. `criterion` is the criterion the claim is on, so a check can
 * read the parameters of its rule.
 */
export type CheckFn = (
  evidence: Evidence,
  snapshot: Readonly<JobState>,
  criterion: Readonly<Criterion>,
) => Promise<CheckResult> | CheckResult;

export interface Check {
  name: string;
  run: CheckFn;
}

export interface AppDefinition {
  specShape: FieldDescriptor[];
  agentRunner: AgentRunner;
  agentIdentity: string;
  evidenceKinds: Record<string, Check[]>;
  /**
   * The params a criterion rule takes, by evidence kind. A rule for a kind listed here may give only
   * the params named, must give each required one, and each of its declared type: a string with
   * text in it, a finite number, true or false, or a date (YYYY-MM-DD, optionally with an ISO 8601
   * time). createJob and createSeedJob refuse any other rule with SPEC_SHAPE_INVALID, so a job
   * created through the API and a seed job are held to the same declaration. An empty list means
   * the kind's rules take no params.
   *
   * A kind left out takes any params that are strings, finite numbers or booleans, as before; its
   * checks must then refuse the params they cannot use.
   */
  ruleParams?: Record<string, FieldDescriptor[]>;
  gatePolicy: GatePolicy;
  labels: Record<string, string>;
  seedDefinition: SeedDefinition;
}

// ── Storage adapter ────────────────────────────────────────────────────────

export type ListEntry = { id: Id; createdAt: IsoTimestamp };

export interface StorageAdapter {
  /**
   * Appends `events` as one atomic batch, at sequence numbers from `expectedSeq`. Returns CONFLICT,
   * writing nothing, unless the log holds exactly `expectedSeq` events and, when
   * `expectedLastEventId` is given, its last event has that id. The id catches a log that was
   * replaced since it was read (a demo reset) and has the same length again. Pass null for a new
   * log.
   */
  appendBatch(
    jobId: Id,
    events: JobEvent[],
    expectedSeq: number,
    expectedLastEventId?: Id | null,
  ): Promise<Result<void, AppError>>;

  readEvents(jobId: Id): Promise<Result<JobEvent[], AppError>>;
  listJobs(): Promise<Result<ListEntry[], AppError>>;
  clear(): Promise<Result<void, AppError>>;
}
