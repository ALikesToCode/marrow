import type { Check, CheckResult, Criterion, Evidence, JobState } from '@marrow/core';
import { describeThrown, readOnlyCopy } from './plain-data';

/**
 * Run every check for a claim's evidence, in order, before anything is written.
 *
 * Checks can only reject. A result counts as passing only when the check returned an object with
 * `passed: true`. A check that throws, rejects, or returns anything else is recorded as a failure
 * with a reason, so a broken check can never move a claim towards review.
 *
 * The recorded `checkName` always comes from `check.name`, never from what the check returned.
 * Each check receives a frozen copy of the evidence, the snapshot and the criterion the claim is
 * on (whose rule carries the params the person set), so it cannot change the evidence that is
 * stored or the state the server holds.
 */
export async function runChecks(
  checks: readonly Check[],
  evidence: Evidence,
  snapshot: Readonly<JobState>,
  criterion: Readonly<Criterion>,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    results.push(await runOneCheck(check, evidence, snapshot, criterion));
  }
  return results;
}

async function runOneCheck(
  check: Check,
  evidence: Evidence,
  snapshot: Readonly<JobState>,
  criterion: Readonly<Criterion>,
): Promise<CheckResult> {
  let returned: unknown;
  try {
    returned = await check.run(readOnlyCopy(evidence), readOnlyCopy(snapshot), readOnlyCopy(criterion));
  } catch (thrown: unknown) {
    return {
      checkName: check.name,
      passed: false,
      reason: `The check "${check.name}" stopped with an error: ${describeThrown(thrown)}`,
    };
  }

  if (returned === null || typeof returned !== 'object') {
    return invalidResult(check.name);
  }
  const { passed, reason } = returned as { passed?: unknown; reason?: unknown };

  if (passed === true) {
    return {
      checkName: check.name,
      passed: true,
      reason: typeof reason === 'string' && reason !== '' ? reason : null,
    };
  }
  if (passed === false) {
    return {
      checkName: check.name,
      passed: false,
      reason:
        typeof reason === 'string' && reason.trim() !== ''
          ? reason
          : `The check "${check.name}" failed without giving a reason.`,
    };
  }
  return invalidResult(check.name);
}

function invalidResult(checkName: string): CheckResult {
  return {
    checkName,
    passed: false,
    reason: `The check "${checkName}" returned an invalid result, so it is counted as failed.`,
  };
}
