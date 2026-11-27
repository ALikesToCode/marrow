import type {
  JobState,
  AppDefinition,
  Claim,
  ClaimInput,
  ActingIdentity,
  CheckResult,
  Id,
  IsoTimestamp,
  AppError,
  CriterionInput,
  CriterionRule,
  FieldDescriptor,
  FieldType,
  SeedJob,
} from './types';
import type {
  SpecCreatedEvent,
  AgentRunStartedEvent,
  AgentRunCompletedEvent,
  ClaimSubmittedEvent,
  CheckResultRecordedEvent,
  CriterionChangedEvent,
  VerdictRecordedEvent,
} from './events';
import { ok, err } from './result';
import type { Result } from './result';
import { isRetired } from './replay';
import { criterionNeedsClaim } from './agent-runner';
import { checkContractAuthor, isAgentIdentity, sameIdentity } from './acting-rules';
import { isIsoDate } from './dates';
import { isBlank } from './text';
import { normaliseVerdictReason } from './verdict-reason';

/**
 * Produce the event that creates a new job, written by `author`.
 *
 * Validates, in order:
 * - `author` may write the done contract (see `checkContractAuthor`): IDENTITY_MISSING,
 *   AGENT_IDENTITY_NOT_PERMITTED or ROLE_NOT_PERMITTED
 * - `appDef.specShape` has at least one field (SPEC_SHAPE_INVALID)
 * - every required field in `specShape` has a value in `spec.fields` (SPEC_SHAPE_INVALID)
 * - each criterion rule names an evidence kind the app registers (UNKNOWN_EVIDENCE_KIND), and its
 *   params are strings, finite numbers or booleans (SPEC_SHAPE_INVALID); when the app declares the
 *   params of that kind's rules (`AppDefinition.ruleParams`), they are only the declared ones, every
 *   required one is given, and each is of its declared type (SPEC_SHAPE_INVALID)
 *
 * A criterion is a wording, or `{ wording, rule }`; a plain wording has no rule. The event records
 * `author.identity` as `createdBy`.
 */
export function createJob(
  appDef: AppDefinition,
  spec: { title: string; fields: Record<string, string | number | boolean> },
  criteria: ReadonlyArray<string | CriterionInput>,
  author: ActingIdentity,
  ids: { jobId: Id; criterionIds: Id[]; eventId: Id },
  now: IsoTimestamp,
): Result<[SpecCreatedEvent], AppError> {
  const refused = checkContractAuthor(appDef, author);
  if (refused !== null) return err(refused);
  return specCreated(
    appDef,
    spec,
    criteria.map((criterion, i) => {
      const { wording, rule } = typeof criterion === 'string' ? { wording: criterion, rule: null } : criterion;
      return { id: ids.criterionIds[i] ?? `criterion-${i}`, wording, rule: rule ?? null };
    }),
    author.identity,
    ids.jobId,
    ids.eventId,
    now,
  );
}

/**
 * Produce the event that creates one of the app's seed jobs. The seed is the app's own data, not a
 * request, so no acting identity is checked; the event records `seed.createdBy`, or no author.
 * The spec and the criterion rules are validated as `createJob` validates them.
 */
export function createSeedJob(
  appDef: AppDefinition,
  seed: SeedJob,
  eventId: Id,
  now: IsoTimestamp,
): Result<[SpecCreatedEvent], AppError> {
  return specCreated(
    appDef,
    seed.spec,
    seed.criteria.map((criterion) => ({ id: criterion.id, wording: criterion.wording, rule: criterion.rule ?? null })),
    seed.createdBy ?? null,
    seed.id,
    eventId,
    now,
  );
}

function specCreated(
  appDef: AppDefinition,
  spec: { title: string; fields: Record<string, string | number | boolean> },
  criteria: Array<{ id: Id; wording: string; rule: CriterionRule | null }>,
  createdBy: string | null,
  jobId: Id,
  eventId: Id,
  now: IsoTimestamp,
): Result<[SpecCreatedEvent], AppError> {
  if (appDef.specShape.length === 0) {
    return err({
      code: 'SPEC_SHAPE_INVALID',
      message: 'spec shape must define at least one field',
    });
  }

  for (const field of appDef.specShape) {
    // Own keys only: an inherited name such as "constructor" is not a field the caller gave.
    if (field.required && !Object.hasOwn(spec.fields, field.name)) {
      return err({
        code: 'SPEC_SHAPE_INVALID',
        message: `required field missing: ${field.name}`,
      });
    }
  }

  for (const [i, criterion] of criteria.entries()) {
    if (criterion.rule === null) continue;
    const refused = checkCriterionRule(appDef, criterion.rule, `criterion ${i + 1} ("${criterion.wording}")`);
    if (refused !== null) return err(refused);
  }

  const event: SpecCreatedEvent = {
    kind: 'spec-created',
    id: eventId,
    occurredAt: now,
    jobId,
    spec: { title: spec.title, fields: { ...spec.fields } },
    criteria: criteria.map(({ id, wording, rule }) => ({
      id,
      wording,
      rule: rule === null ? null : { evidenceKind: rule.evidenceKind, params: { ...rule.params } },
    })),
    createdBy,
  };

  return ok([event]);
}

/**
 * A rule must name an evidence kind the app registers, as an own key (an inherited name such as
 * "toString" is not registered), and its params must be plain values a check can read, and fit
 * the app's declaration of that kind's params when it has one.
 */
function checkCriterionRule(appDef: AppDefinition, rule: CriterionRule, at: string): AppError | null {
  if (typeof rule.evidenceKind !== 'string' || !Object.hasOwn(appDef.evidenceKinds, rule.evidenceKind)) {
    return {
      code: 'UNKNOWN_EVIDENCE_KIND',
      message: `${at}: the rule names evidence kind "${String(rule.evidenceKind)}", which this app does not register; it registers: ${Object.keys(appDef.evidenceKinds).join(', ')}`,
    };
  }
  const params: unknown = rule.params;
  if (params === null || typeof params !== 'object' || Array.isArray(params)) {
    return { code: 'SPEC_SHAPE_INVALID', message: `${at}: the rule's params must be an object` };
  }
  for (const [name, value] of Object.entries(params)) {
    const plain =
      typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
    if (!plain) {
      return {
        code: 'SPEC_SHAPE_INVALID',
        message: `${at}: rule param "${name}" must be a string, a finite number or true or false`,
      };
    }
  }
  const declared = declaredRuleParams(appDef, rule.evidenceKind);
  if (declared === undefined) return null;
  return checkDeclaredParams(rule.evidenceKind, params as Record<string, unknown>, declared, at);
}

/** The params the app declares for rules of this kind, or undefined when it declares none. */
function declaredRuleParams(appDef: AppDefinition, evidenceKind: string): readonly FieldDescriptor[] | undefined {
  const declared = appDef.ruleParams;
  return declared !== undefined && Object.hasOwn(declared, evidenceKind) ? declared[evidenceKind] : undefined;
}

const PARAM_FORMAT: Record<FieldType, string> = {
  string: 'a string with text in it',
  number: 'a finite number',
  boolean: 'true or false',
  date: 'a date in the form YYYY-MM-DD, optionally followed by an ISO 8601 time',
};

function fitsParamType(value: unknown, type: FieldType): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string' && !isBlank(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'date':
      return typeof value === 'string' && isIsoDate(value);
  }
}

/**
 * A rule's params against the app's declaration for its kind: only declared names, each required
 * one present, each of its declared type. A name that differs from a declared one only in case is
 * named in the message, since a check reads params by their exact name.
 */
function checkDeclaredParams(
  evidenceKind: string,
  params: Record<string, unknown>,
  declared: readonly FieldDescriptor[],
  at: string,
): AppError | null {
  const names = declared.map((descriptor) => descriptor.name);
  for (const name of Object.keys(params)) {
    if (names.includes(name)) continue;
    if (names.length === 0) {
      return { code: 'SPEC_SHAPE_INVALID', message: `${at}: the rule gives the param "${name}", but a "${evidenceKind}" rule takes no params` };
    }
    const near = names.find((known) => known.trim().toLowerCase() === name.trim().toLowerCase());
    const hint = near === undefined ? '' : ` (did you mean "${near}"?)`;
    return {
      code: 'SPEC_SHAPE_INVALID',
      message: `${at}: the rule gives the param "${name}", which a "${evidenceKind}" rule does not take${hint}; it takes: ${names.join(', ')}`,
    };
  }
  for (const descriptor of declared) {
    if (!Object.hasOwn(params, descriptor.name)) {
      if (!descriptor.required) continue;
      return {
        code: 'SPEC_SHAPE_INVALID',
        message: `${at}: a "${evidenceKind}" rule needs the param "${descriptor.name}", ${PARAM_FORMAT[descriptor.type]}`,
      };
    }
    if (!fitsParamType(params[descriptor.name], descriptor.type)) {
      return {
        code: 'SPEC_SHAPE_INVALID',
        message: `${at}: rule param "${descriptor.name}" must be ${PARAM_FORMAT[descriptor.type]}`,
      };
    }
  }
  return null;
}

/**
 * Produce the event that starts an agent run.
 *
 * Guards:
 * - `state.status === 'done'` → JOB_DONE
 * - `state.status === 'running'` → RUN_IN_PROGRESS, unless `options.staleRunAfterMs` is given and
 *   the current run started more than that many milliseconds before `now`. A run whose process
 *   died, or whose completion could not be stored, would otherwise block the job for good. The
 *   event then records the start time of the run it replaces.
 */
export function startRun(
  state: JobState,
  id: Id,
  now: IsoTimestamp,
  options: { staleRunAfterMs?: number } = {},
): Result<[AgentRunStartedEvent], AppError> {
  if (state.status === 'done') {
    return err({ code: 'JOB_DONE', message: 'job is already done' });
  }

  let replaces: IsoTimestamp | null = null;
  if (state.status === 'running') {
    const startedAt = state.runStartedAt ?? '';
    const limit = options.staleRunAfterMs;
    const elapsed = Date.parse(now) - Date.parse(startedAt);
    if (limit === undefined || !(elapsed > limit)) {
      const after = limit === undefined ? '' : `; a new run can replace it once it has run for more than ${describeDuration(limit)}`;
      return err({
        code: 'RUN_IN_PROGRESS',
        message: `an agent run is already in progress, started at ${startedAt}${after}`,
      });
    }
    replaces = startedAt;
  }

  const event: AgentRunStartedEvent = {
    kind: 'agent-run-started',
    id,
    occurredAt: now,
    jobId: state.id,
    ...(replaces !== null ? { replacesRunStartedAt: replaces } : {}),
  };

  return ok([event]);
}

/** "10 minutes", "90 seconds", "250 ms": a run limit in words. */
function describeDuration(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return ms === 60_000 ? '1 minute' : `${ms / 60_000} minutes`;
  if (ms >= 1000 && ms % 1000 === 0) return ms === 1000 ? '1 second' : `${ms / 1000} seconds`;
  return `${ms} ms`;
}

/**
 * Produce the event that marks an agent run as completed.
 * Pass `errorText` as null for a successful run, or a string describing the error.
 *
 * Guard:
 * - `state.status === 'done'` → JOB_DONE (reviewers may finish the job while a run is still going;
 *   a done job records nothing more)
 */
export function completeRun(
  state: JobState,
  errorText: string | null,
  id: Id,
  now: IsoTimestamp,
): Result<[AgentRunCompletedEvent], AppError> {
  if (state.status === 'done') {
    return err({ code: 'JOB_DONE', message: 'job is already done' });
  }

  const event: AgentRunCompletedEvent = {
    kind: 'agent-run-completed',
    id,
    occurredAt: now,
    jobId: state.id,
    ...(errorText !== null ? { error: errorText } : {}),
  };

  return ok([event]);
}

/**
 * Produce the event for a claim submitted by an agent.
 *
 * Validations:
 * - job not done (JOB_DONE)
 * - criterion exists (CRITERION_NOT_FOUND)
 * - criterion wording matches what was given (WORDING_MISMATCH)
 * - the evidence is of the kind the criterion's rule names, when it has one
 *   (EVIDENCE_KIND_NOT_ALLOWED)
 * - criterion is not already satisfied (CRITERION_SATISFIED)
 * - the criterion's latest live claim is not still waiting for its checks or its review
 *   (CLAIM_PENDING); a claim can follow one that was rejected by a check, returned or retired
 * - evidence kind is registered in appDef (UNKNOWN_EVIDENCE_KIND)
 */
export function submitClaim(
  state: JobState,
  appDef: AppDefinition,
  input: ClaimInput,
  submitterIdentity: string,
  expectedChecks: string[],
  ids: { claimId: Id; eventId: Id },
  now: IsoTimestamp,
): Result<[ClaimSubmittedEvent], AppError> {
  if (state.status === 'done') {
    return err({ code: 'JOB_DONE', message: 'job is already done' });
  }

  const criterion = state.criteria.find((c) => c.id === input.criterionId);
  if (criterion === undefined) {
    return err({
      code: 'CRITERION_NOT_FOUND',
      message: `criterion not found: ${input.criterionId}`,
    });
  }

  if (criterion.wording !== input.criterionWording) {
    return err({
      code: 'WORDING_MISMATCH',
      message: `criterion wording does not match: expected "${criterion.wording}", got "${input.criterionWording}"`,
    });
  }

  // The person who wrote the criterion chose what proves it; the agent may not offer other proof.
  if (criterion.rule !== null && input.evidence.evidenceKind !== criterion.rule.evidenceKind) {
    return err({
      code: 'EVIDENCE_KIND_NOT_ALLOWED',
      message: `criterion ${criterion.id} takes evidence of kind "${criterion.rule.evidenceKind}" only; this claim gives "${input.evidence.evidenceKind}"`,
    });
  }

  // One claim at a time per criterion, and none once it is accepted: otherwise a job could turn
  // done with a claim still waiting for a verdict that can no longer be recorded.
  if (criterion.satisfied) {
    return err({
      code: 'CRITERION_SATISFIED',
      message: `criterion ${criterion.id} already has an accepted claim, so it needs no more evidence`,
    });
  }
  if (!criterionNeedsClaim(criterion)) {
    const pending = criterion.claims.filter((c) => c.status !== 'retired').at(-1);
    const waitingFor = pending?.status === 'submitted' ? 'its checks' : 'review';
    return err({
      code: 'CLAIM_PENDING',
      message: `criterion ${criterion.id} already has claim ${pending?.id ?? ''} waiting for ${waitingFor}`,
    });
  }

  // Own keys only: an inherited name such as "toString" is not a registered evidence kind.
  if (!Object.hasOwn(appDef.evidenceKinds, input.evidence.evidenceKind)) {
    return err({
      code: 'UNKNOWN_EVIDENCE_KIND',
      message: `unknown evidence kind: ${input.evidence.evidenceKind}`,
    });
  }

  if (expectedChecks.length === 0) {
    return err({
      code: 'ZERO_CLAIMS',
      message: 'expectedChecks must not be empty; every claim must have at least one registered check',
    });
  }

  const seen = new Set<string>();
  for (const name of expectedChecks) {
    if (seen.has(name)) {
      return err({
        code: 'CHECK_ALREADY_RECORDED',
        message: `duplicate check name in expectedChecks: "${name}"`,
      });
    }
    seen.add(name);
  }

  const event: ClaimSubmittedEvent = {
    kind: 'claim-submitted',
    id: ids.eventId,
    occurredAt: now,
    jobId: state.id,
    claimId: ids.claimId,
    criterionId: input.criterionId,
    criterionWording: input.criterionWording,
    submitterIdentity,
    evidence: input.evidence,
    expectedChecks,
  };

  return ok([event]);
}

/**
 * Produce the event recording the result of a mechanical check on a claim.
 *
 * Validation:
 * - claim must exist across all criteria (CLAIM_NOT_FOUND)
 */
export function recordCheckResult(
  state: JobState,
  claimId: Id,
  checkResult: CheckResult,
  id: Id,
  now: IsoTimestamp,
): Result<[CheckResultRecordedEvent], AppError> {
  // Locate the claim and its criterion.
  let found:
    | {
        claim: Claim;
        criterionWording: string;
      }
    | null = null;
  for (const criterion of state.criteria) {
    const claim = criterion.claims.find((c) => c.id === claimId);
    if (claim !== undefined) {
      found = { claim, criterionWording: criterion.wording };
      break;
    }
  }

  if (found === null) {
    return err({
      code: 'CLAIM_NOT_FOUND',
      message: `claim not found: ${claimId}`,
    });
  }

  // A retired claim cannot receive further check results.
  if (isRetired(found.claim, found.criterionWording)) {
    return err({
      code: 'CRITERION_RETIRED',
      message: `claim ${claimId} is retired; check results are not accepted for retired claims`,
    });
  }

  // A claim that already has a verdict cannot receive further check results.
  if (found.claim.verdict !== null) {
    return err({
      code: 'CLAIM_ALREADY_DECIDED',
      message: `claim ${claimId} already has a recorded verdict; no further check results may be recorded`,
    });
  }

  // The check name must be one of the claim's expected checks.
  if (!found.claim.expectedChecks.includes(checkResult.checkName)) {
    return err({
      code: 'CHECK_NOT_EXPECTED',
      message: `check "${checkResult.checkName}" is not expected for claim ${claimId}; expected: ${found.claim.expectedChecks.join(', ')}`,
    });
  }

  // Each expected check may be recorded at most once.
  if (
    found.claim.checkResults.some((r) => r.checkName === checkResult.checkName)
  ) {
    return err({
      code: 'CHECK_ALREADY_RECORDED',
      message: `check "${checkResult.checkName}" already has a recorded result for claim ${claimId}`,
    });
  }

  const event: CheckResultRecordedEvent = {
    kind: 'check-result-recorded',
    id,
    occurredAt: now,
    jobId: state.id,
    claimId,
    checkResult,
  };

  return ok([event]);
}

/**
 * Produce the event that changes the wording of a criterion, changed by `author`.
 *
 * Validations, in order:
 * - `author` may write the done contract (see `checkContractAuthor`): IDENTITY_MISSING,
 *   AGENT_IDENTITY_NOT_PERMITTED or ROLE_NOT_PERMITTED
 * - job not done (JOB_DONE)
 * - criterion exists (CRITERION_NOT_FOUND)
 *
 * The event records `author.identity` as `changedBy`.
 */
export function changeCriterion(
  state: JobState,
  appDef: AppDefinition,
  criterionId: Id,
  newWording: string,
  author: ActingIdentity,
  id: Id,
  now: IsoTimestamp,
): Result<[CriterionChangedEvent], AppError> {
  const refused = checkContractAuthor(appDef, author);
  if (refused !== null) return err(refused);

  if (state.status === 'done') {
    return err({ code: 'JOB_DONE', message: 'job is already done' });
  }

  const criterion = state.criteria.find((c) => c.id === criterionId);
  if (criterion === undefined) {
    return err({
      code: 'CRITERION_NOT_FOUND',
      message: `criterion not found: ${criterionId}`,
    });
  }

  const event: CriterionChangedEvent = {
    kind: 'criterion-changed',
    id,
    occurredAt: now,
    jobId: state.id,
    criterionId,
    previousWording: criterion.wording,
    newWording,
    changedBy: author.identity,
  };

  return ok([event]);
}

/**
 * Produce the event that records a reviewer's verdict on a claim.
 *
 * Validations (in order):
 * 1. Job is not done (JOB_DONE), even for a claim still awaiting review
 * 2. Claim exists (CLAIM_NOT_FOUND)
 * 3. Claim has no verdict yet: accepted or returned (CLAIM_ALREADY_DECIDED)
 * 4. Claim status is 'awaiting_review'; submitted, rejected by a check or retired (CLAIM_NOT_AWAITING_REVIEW)
 * 5. actingIdentity.identity shows something: not empty, nor only spaces and format characters
 *    such as the zero-width space (IDENTITY_MISSING)
 * 5a. actingIdentity.identity is not the app's agent identity, compared as `sameIdentity`
 *     compares, whatever the role (AGENT_IDENTITY_NOT_PERMITTED)
 * 6. actingIdentity.role is in appDef.gatePolicy.allowedRoles (ROLE_NOT_PERMITTED)
 * 7. Self-review forbidden when allowSelfReview is false (SELF_REVIEW_FORBIDDEN). The reviewer is
 *    the submitter when `sameIdentity` says so, and `selfReviewed` is recorded from the same test.
 * 8. Reason length rules, once the spaces and format characters at either end are trimmed: return
 *    requires 1–1000 chars; accept allows null or ≤ 1000 chars (VERDICT_REASON_INVALID). The reason
 *    is recorded trimmed; a blank accept reason is recorded as null (see `normaliseVerdictReason`).
 */
export function recordVerdict(
  state: JobState,
  appDef: AppDefinition,
  claimId: Id,
  actingIdentity: ActingIdentity,
  decision: 'accept' | 'return',
  reason: string | null,
  id: Id,
  now: IsoTimestamp,
): Result<[VerdictRecordedEvent], AppError> {
  // 1. A done job accepts no more verdicts
  if (state.status === 'done') {
    return err({ code: 'JOB_DONE', message: 'job is already done' });
  }

  // 2. Find claim
  let foundClaim: { criterionWording: string; submitterIdentity: string; status: string } | null =
    null;
  for (const criterion of state.criteria) {
    const claim = criterion.claims.find((c) => c.id === claimId);
    if (claim !== undefined) {
      foundClaim = {
        criterionWording: criterion.wording,
        submitterIdentity: claim.submitterIdentity,
        status: claim.status,
      };
      break;
    }
  }

  if (foundClaim === null) {
    return err({
      code: 'CLAIM_NOT_FOUND',
      message: `claim not found: ${claimId}`,
    });
  }

  // 3. A decided claim keeps its verdict
  if (foundClaim.status === 'accepted' || foundClaim.status === 'returned') {
    return err({
      code: 'CLAIM_ALREADY_DECIDED',
      message: `claim is already ${foundClaim.status}; a claim with a verdict cannot be reviewed again`,
    });
  }

  // 4. Claim must be awaiting review
  if (foundClaim.status !== 'awaiting_review') {
    return err({
      code: 'CLAIM_NOT_AWAITING_REVIEW',
      message: `claim is not awaiting review; current status: ${foundClaim.status}`,
    });
  }

  // 5. Identity must show something: spaces and format characters only are no identity
  if (isBlank(actingIdentity.identity)) {
    return err({
      code: 'IDENTITY_MISSING',
      message: 'reviewer identity must not be empty',
    });
  }

  // 5a. The agent never opens the gate, whatever role it names: a person decides every claim.
  if (isAgentIdentity(appDef.agentIdentity, actingIdentity.identity)) {
    return err({
      code: 'AGENT_IDENTITY_NOT_PERMITTED',
      message: `"${actingIdentity.identity.trim()}" is the agent identity; the agent may submit claims but never records a verdict`,
    });
  }

  // 6. Role must be allowed
  if (!appDef.gatePolicy.allowedRoles.includes(actingIdentity.role)) {
    return err({
      code: 'ROLE_NOT_PERMITTED',
      message: `role not permitted to review: ${actingIdentity.role}`,
    });
  }

  // 7. Self-review check, comparing identities as the agent rule does: " Alice" is "alice".
  const selfReviewed = sameIdentity(actingIdentity.identity, foundClaim.submitterIdentity);
  if (!appDef.gatePolicy.allowSelfReview && selfReviewed) {
    return err({
      code: 'SELF_REVIEW_FORBIDDEN',
      message: 'reviewer must not be the same person who submitted the claim',
    });
  }

  // 8. Reason validation, on the reason without the spaces and format characters around it: a
  //    reason of only those is no reason.
  const checkedReason = normaliseVerdictReason(decision, reason);
  if (!checkedReason.ok) return checkedReason;
  const recordedReason = checkedReason.value;

  const event: VerdictRecordedEvent = {
    kind: 'verdict-recorded',
    id,
    occurredAt: now,
    jobId: state.id,
    claimId,
    verdict: {
      decision,
      reviewerIdentity: actingIdentity.identity,
      reason: recordedReason,
      selfReviewed,
      recordedAt: now,
    },
  };

  return ok([event]);
}
