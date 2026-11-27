import { applyEvent, err, ok, recordCheckResult, submitClaim } from '@marrow/core';
import type {
  AppDefinition,
  AppError,
  Claim,
  ClaimInput,
  Evidence,
  Id,
  IsoTimestamp,
  JobEvent,
  JobState,
  Result,
} from '@marrow/core';
import { runChecks } from './check-runner';
import { describeThrown, jsonClone } from './plain-data';

export interface ClaimBatch {
  claimId: Id;
  /** The claim-submitted event followed by one check-result-recorded event per check. */
  events: JobEvent[];
  /** The job state after applying `events`. */
  state: JobState;
}

/**
 * Builds the events for one claim: core's `submitClaim`, then every registered check, then core's
 * `recordCheckResult` for each result. Nothing is written here; the caller appends `events` as one
 * atomic batch. Check results come only from the server's own check run, never from a client.
 */
export async function buildClaimBatch(
  state: JobState,
  appDef: AppDefinition,
  input: ClaimInput,
  submitterIdentity: string,
  makeId: () => Id,
  now: IsoTimestamp,
): Promise<Result<ClaimBatch, AppError>> {
  const kind = input.evidence.evidenceKind;
  // Own keys only: an inherited name such as "toString" is not a registered evidence kind.
  if (!Object.hasOwn(appDef.evidenceKinds, kind)) {
    return err({
      code: 'UNKNOWN_EVIDENCE_KIND',
      message: `unknown evidence kind "${kind}"; this app accepts: ${Object.keys(appDef.evidenceKinds).join(', ')}`,
    });
  }
  const checks = appDef.evidenceKinds[kind] ?? [];

  let evidence: Evidence;
  try {
    // Store exactly what the checks see: evidence in its JSON form.
    evidence = jsonClone({ evidenceKind: kind, payload: input.evidence.payload ?? null });
  } catch (thrown: unknown) {
    return err({
      code: 'STORAGE_ERROR',
      message: `the evidence cannot be stored as JSON: ${describeThrown(thrown)}`,
    });
  }

  const claimId = makeId();
  const submitted = submitClaim(
    state,
    appDef,
    { criterionId: input.criterionId, criterionWording: input.criterionWording, evidence },
    submitterIdentity,
    checks.map((check) => check.name),
    { claimId, eventId: makeId() },
    now,
  );
  if (!submitted.ok) return submitted;
  const [claimEvent] = submitted.value;
  const afterClaim = applyEvent(state, claimEvent);
  if (!afterClaim.ok) return afterClaim;

  // submitClaim found the criterion, so it is there.
  const criterion = state.criteria.find((c) => c.id === input.criterionId)!;
  const results = await runChecks(checks, evidence, state, criterion);

  const events: JobEvent[] = [claimEvent];
  let current = afterClaim.value;
  for (const result of results) {
    const recorded = recordCheckResult(current, claimId, result, makeId(), now);
    if (!recorded.ok) return recorded;
    const [resultEvent] = recorded.value;
    const applied = applyEvent(current, resultEvent);
    if (!applied.ok) return applied;
    events.push(resultEvent);
    current = applied.value;
  }
  return ok({ claimId, events, state: current });
}

export function findClaim(state: Readonly<JobState>, claimId: Id): Claim | undefined {
  for (const criterion of state.criteria) {
    const claim = criterion.claims.find((c) => c.id === claimId);
    if (claim !== undefined) return claim;
  }
  return undefined;
}
