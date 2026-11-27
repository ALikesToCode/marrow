import type {
  AppError,
  Claim,
  ClaimStatus,
  Criterion,
  JobState,
  JobStatus,
} from './types';
import type {
  JobEvent,
  SpecCreatedEvent,
  CriterionChangedEvent,
  AgentRunStartedEvent,
  AgentRunCompletedEvent,
  ClaimSubmittedEvent,
  CheckResultRecordedEvent,
  VerdictRecordedEvent,
} from './events';
import { ok, err } from './result';
import type { Result } from './result';
import { sameIdentity } from './acting-rules';
import { isBlank } from './text';
import { normaliseVerdictReason } from './verdict-reason';

export const EMPTY_STATE: JobState = {
  id: '',
  spec: { title: '', fields: {} },
  criteria: [],
  status: 'draft',
  createdAt: '',
  createdBy: null,
  runStartedAt: null,
  runCompletedAt: null,
  lastRunError: null,
};

/**
 * A copy of the state that the event handlers may change freely: every object and array they
 * write to is new. Evidence payloads are shared, because nothing in core writes to them.
 */
function cloneState(state: Readonly<JobState>): JobState {
  return {
    ...state,
    spec: { title: state.spec.title, fields: { ...state.spec.fields } },
    criteria: state.criteria.map((criterion) => ({
      ...criterion,
      claims: criterion.claims.map((claim) => ({
        ...claim,
        expectedChecks: [...claim.expectedChecks],
        checkResults: claim.checkResults.map((result) => ({ ...result })),
        verdict: claim.verdict === null ? null : { ...claim.verdict },
      })),
    })),
  };
}

function emptyState(): JobState {
  return cloneState(EMPTY_STATE);
}

// ── Claim status derivation ───────────────────────────────────────────────

/**
 * A claim's status from its own record and its criterion's current wording.
 *
 * Retirement is permanent: a claim retired by a criterion change stays retired even when the
 * criterion later gets its old wording back. Proof of one wording is not proof of another, and a
 * person changed the contract after the claim was made.
 */
export function deriveClaimStatus(
  claim: Readonly<Claim>,
  criterionWording: string,
): ClaimStatus {
  if (isRetired(claim, criterionWording)) return 'retired';
  if (claim.verdict !== null) {
    return claim.verdict.decision === 'accept' ? 'accepted' : 'returned';
  }
  // A failing result anywhere → rejected
  if (claim.checkResults.some((r) => !r.passed)) return 'rejected_by_check';
  // Every expected check name must have a passing result (match by name, not by count)
  const passedNames = new Set(
    claim.checkResults.filter((r) => r.passed).map((r) => r.checkName),
  );
  if (claim.expectedChecks.every((name) => passedNames.has(name))) {
    return 'awaiting_review';
  }
  return 'submitted';
}

/** Retired by an earlier criterion change, or made against wording the criterion no longer has. */
export function isRetired(claim: Readonly<Claim>, criterionWording: string): boolean {
  return claim.status === 'retired' || claim.criterionWording !== criterionWording;
}

// ── Job status derivation ─────────────────────────────────────────────────

export function deriveJobStatus(state: Readonly<JobState>): JobStatus {
  const allSatisfied = state.criteria.every((c) => c.satisfied);
  if (state.criteria.length > 0 && allSatisfied) return 'done';
  if (state.runStartedAt !== null && state.runCompletedAt === null) {
    return 'running';
  }
  const anyClaim = state.criteria.some((c) => c.claims.length > 0);
  if (anyClaim) return 'in_review';
  return 'draft';
}

function finalize(state: JobState): JobState {
  for (const criterion of state.criteria) {
    criterion.satisfied = criterion.claims.some((c) => c.status === 'accepted');
  }
  state.status = deriveJobStatus(state);
  return state;
}

function findCriterion(
  state: JobState,
  criterionId: string,
): Result<Criterion, AppError> {
  const criterion = state.criteria.find((c) => c.id === criterionId);
  if (criterion === undefined) {
    return err({
      code: 'CRITERION_NOT_FOUND',
      message: `criterion not found: ${criterionId}`,
    });
  }
  return ok(criterion);
}

function findClaim(
  state: JobState,
  claimId: string,
): Result<{ claim: Claim; criterion: Criterion }, AppError> {
  for (const criterion of state.criteria) {
    const claim = criterion.claims.find((c) => c.id === claimId);
    if (claim !== undefined) return ok({ claim, criterion });
  }
  return err({
    code: 'CLAIM_NOT_FOUND',
    message: `claim not found: ${claimId}`,
  });
}

// ── Event application ─────────────────────────────────────────────────────

function applySpecCreated(
  state: Readonly<JobState>,
  event: SpecCreatedEvent,
): Result<JobState, AppError> {
  if (state.id !== '') {
    return err({
      code: 'CONFLICT',
      message: 'spec-created applied to a job that already exists',
    });
  }
  const next: JobState = {
    id: event.jobId,
    spec: { title: event.spec.title, fields: { ...event.spec.fields } },
    criteria: event.criteria.map((c) => ({
      id: c.id,
      wording: c.wording,
      // A copy, so the state shares nothing with the event it came from.
      rule: c.rule == null ? null : { evidenceKind: c.rule.evidenceKind, params: { ...c.rule.params } },
      claims: [],
      satisfied: false,
      changedBy: null,
    })),
    status: 'draft',
    createdAt: event.occurredAt,
    createdBy: event.createdBy ?? null,
    runStartedAt: null,
    runCompletedAt: null,
    lastRunError: null,
  };
  return ok(next);
}

function applyCriterionChanged(
  state: Readonly<JobState>,
  event: CriterionChangedEvent,
): Result<JobState, AppError> {
  const next = cloneState(state);
  const found = findCriterion(next, event.criterionId);
  if (!found.ok) return found;
  const criterion = found.value;
  // Changing to the same wording changes nothing, so it retires nothing.
  if (criterion.wording === event.newWording) return ok(finalize(next));
  criterion.wording = event.newWording;
  criterion.changedBy = event.changedBy ?? null;
  // Every claim that exists at this point is retired, whatever wording it was made against, and
  // stays retired for good.
  for (const claim of criterion.claims) claim.status = 'retired';
  return ok(finalize(next));
}

function applyRunStarted(
  state: Readonly<JobState>,
  event: AgentRunStartedEvent,
): Result<JobState, AppError> {
  const next = cloneState(state);
  next.runStartedAt = event.occurredAt;
  next.runCompletedAt = null;
  // The error belongs to the run before this one.
  next.lastRunError = null;
  next.status = deriveJobStatus(next);
  return ok(next);
}

function applyRunCompleted(
  state: Readonly<JobState>,
  event: AgentRunCompletedEvent,
): Result<JobState, AppError> {
  const next = cloneState(state);
  next.runCompletedAt = event.occurredAt;
  next.lastRunError = event.error ?? null;
  return ok(finalize(next));
}

function applyClaimSubmitted(
  state: Readonly<JobState>,
  event: ClaimSubmittedEvent,
): Result<JobState, AppError> {
  const next = cloneState(state);
  const found = findCriterion(next, event.criterionId);
  if (!found.ok) return found;
  const claim: Claim = {
    id: event.claimId,
    criterionId: event.criterionId,
    criterionWording: event.criterionWording,
    submitterIdentity: event.submitterIdentity,
    evidence: event.evidence,
    expectedChecks: [...event.expectedChecks],
    checkResults: [],
    verdict: null,
    status: 'submitted',
    submittedAt: event.occurredAt,
  };
  found.value.claims.push(claim);
  return ok(finalize(next));
}

function applyCheckResult(
  state: Readonly<JobState>,
  event: CheckResultRecordedEvent,
): Result<JobState, AppError> {
  const next = cloneState(state);
  const found = findClaim(next, event.claimId);
  if (!found.ok) return found;
  const { claim, criterion } = found.value;

  // A retired claim cannot receive further check results.
  if (isRetired(claim, criterion.wording)) {
    return err({
      code: 'CRITERION_RETIRED',
      message: `claim ${claim.id} is retired; check results are not accepted for retired claims`,
    });
  }

  // A claim that already has a verdict cannot receive further check results.
  if (claim.verdict !== null) {
    return err({
      code: 'CLAIM_ALREADY_DECIDED',
      message: `claim ${claim.id} already has a recorded verdict; no further check results may be recorded`,
    });
  }

  // The check name must be one of the claim's expected checks.
  if (!claim.expectedChecks.includes(event.checkResult.checkName)) {
    return err({
      code: 'CHECK_NOT_EXPECTED',
      message: `check "${event.checkResult.checkName}" is not expected for claim ${claim.id}; expected: ${claim.expectedChecks.join(', ')}`,
    });
  }

  // Each expected check may be recorded at most once.
  if (
    claim.checkResults.some(
      (r) => r.checkName === event.checkResult.checkName,
    )
  ) {
    return err({
      code: 'CHECK_ALREADY_RECORDED',
      message: `check "${event.checkResult.checkName}" already has a recorded result for claim ${claim.id}`,
    });
  }

  claim.checkResults = [...claim.checkResults, { ...event.checkResult }];
  claim.status = deriveClaimStatus(claim, criterion.wording);
  return ok(finalize(next));
}

/**
 * Applies a verdict under the same guards recordVerdict uses, so a log can never hold a verdict
 * that the command would have refused: the job is not done, the claim exists and is awaiting
 * review, a reviewer is named (not only spaces and format characters), the reason keeps the
 * reason rules, and the self-review flag says truly whether the reviewer is the submitter, compared
 * as `sameIdentity` compares. The gate policy itself (roles, whether self-review is allowed) belongs to the app
 * and is not in the log, so it is enforced by the command only.
 */
function applyVerdict(
  state: Readonly<JobState>,
  event: VerdictRecordedEvent,
): Result<JobState, AppError> {
  if (state.status === 'done') {
    return err({ code: 'JOB_DONE', message: 'the job is already done, so it takes no more verdicts' });
  }
  const next = cloneState(state);
  const found = findClaim(next, event.claimId);
  if (!found.ok) return found;
  const { claim } = found.value;
  if (claim.status === 'accepted' || claim.status === 'returned') {
    return err({
      code: 'CLAIM_ALREADY_DECIDED',
      message: `claim ${claim.id} is already ${claim.status}; a claim with a verdict cannot be reviewed again`,
    });
  }
  if (claim.status !== 'awaiting_review') {
    return err({
      code: 'CLAIM_NOT_AWAITING_REVIEW',
      message: `claim ${claim.id} is not awaiting review; its status is ${claim.status}`,
    });
  }
  const reviewer = event.verdict.reviewerIdentity;
  if (typeof reviewer !== 'string' || isBlank(reviewer)) {
    return err({ code: 'IDENTITY_MISSING', message: `the verdict on claim ${claim.id} names no reviewer` });
  }
  const reason = normaliseVerdictReason(event.verdict.decision, event.verdict.reason);
  if (!reason.ok) {
    return err({ code: reason.error.code, message: `the verdict on claim ${claim.id} breaks the reason rules: ${reason.error.message}` });
  }
  if (event.verdict.selfReviewed !== sameIdentity(reviewer, claim.submitterIdentity)) {
    return err({
      code: 'SELF_REVIEW_FORBIDDEN',
      message: event.verdict.selfReviewed
        ? `the verdict on claim ${claim.id} is marked as a self-review, but its reviewer did not submit the claim`
        : `the verdict on claim ${claim.id} is by the claim's own submitter but is not marked as a self-review`,
    });
  }
  found.value.claim.verdict = { ...event.verdict };
  found.value.claim.status = deriveClaimStatus(
    found.value.claim,
    found.value.criterion.wording,
  );
  return ok(finalize(next));
}

export function applyEvent(
  state: Readonly<JobState>,
  event: JobEvent,
): Result<JobState, AppError> {
  switch (event.kind) {
    case 'spec-created':
      return applySpecCreated(state, event);
    case 'criterion-changed':
      return applyCriterionChanged(state, event);
    case 'agent-run-started':
      return applyRunStarted(state, event);
    case 'agent-run-completed':
      return applyRunCompleted(state, event);
    case 'claim-submitted':
      return applyClaimSubmitted(state, event);
    case 'check-result-recorded':
      return applyCheckResult(state, event);
    case 'verdict-recorded':
      return applyVerdict(state, event);
    default: {
      const kind = (event as { kind: string }).kind;
      return err({
        code: 'UNKNOWN_EVENT_KIND',
        message: `unknown event kind: ${kind}`,
      });
    }
  }
}

export function replayLog(events: JobEvent[]): Result<JobState, AppError> {
  let state: JobState = emptyState();
  for (let i = 0; i < events.length; i++) {
    const event: JobEvent | undefined = events[i];
    if (event === undefined) {
      return err({
        code: 'REPLAY_ERROR',
        message: `event at index ${i} is missing`,
      });
    }
    const result = applyEvent(state, event);
    if (!result.ok) {
      return err({
        code: 'REPLAY_ERROR',
        message: `event at index ${i} (kind: ${event.kind}) was rejected: ${result.error.message}`,
      });
    }
    state = result.value;
  }
  return ok(state);
}
