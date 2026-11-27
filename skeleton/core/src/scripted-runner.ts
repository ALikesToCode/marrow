import type { AgentRunner, JobState, ClaimInput, Evidence, AppError } from './types';
import { criterionNeedsClaim, liveClaimCount } from './agent-runner';
import { ok, err } from './result';
import type { Result } from './result';

/**
 * What the script says for one criterion:
 * - one `Evidence`, used for every attempt;
 * - a list of attempts, used in order: the attempt index is the number of earlier live claims on
 *   the criterion, clamped to the last entry;
 * - `null`: the agent makes no claim for this criterion.
 */
export type ScriptEntry = Evidence | readonly Evidence[] | null;

/**
 * ScriptedRunner takes a fixed map of criterionId → ScriptEntry.
 * run() claims only the criteria that need a claim (see `criterionNeedsClaim`): a criterion that is
 * satisfied, or whose latest live claim is submitted or awaiting review, is skipped. When nothing
 * needs a claim, run() returns ok([]).
 * Returns CLAIM_NOT_FOUND if any criterion ID is missing from the script, whatever its state, or if
 * its entry is an empty list of attempts.
 */
export class ScriptedRunner implements AgentRunner {
  #script: Readonly<Record<string, ScriptEntry>>;

  constructor(script: Record<string, ScriptEntry>) {
    this.#script = { ...script };
  }

  async run(snapshot: Readonly<JobState>): Promise<Result<ClaimInput[], AppError>> {
    const claims: ClaimInput[] = [];
    for (const criterion of snapshot.criteria) {
      // Own keys only: a criterion id such as "toString" must not find an inherited value.
      const entry = Object.hasOwn(this.#script, criterion.id) ? this.#script[criterion.id] : undefined;
      if (entry === undefined) {
        return err({
          code: 'CLAIM_NOT_FOUND',
          message: `No scripted evidence for criterion ${criterion.id}. Add it to the script map, or set it to null for no claim.`,
        });
      }
      if (entry !== null && isAttemptList(entry) && entry.length === 0) {
        return err({
          code: 'CLAIM_NOT_FOUND',
          message: `The script entry for criterion ${criterion.id} is an empty list of attempts. Add at least one attempt, or set it to null for no claim.`,
        });
      }
      if (entry === null || !criterionNeedsClaim(criterion)) continue;

      const evidence = isAttemptList(entry)
        ? entry[Math.min(liveClaimCount(criterion), entry.length - 1)]!
        : entry;
      claims.push({
        criterionId: criterion.id,
        criterionWording: criterion.wording,
        evidence,
      });
    }
    return ok(claims);
  }
}

function isAttemptList(entry: Evidence | readonly Evidence[]): entry is readonly Evidence[] {
  return Array.isArray(entry);
}
