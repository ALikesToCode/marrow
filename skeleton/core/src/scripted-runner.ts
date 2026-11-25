import type { AgentRunner, JobState, ClaimInput, Evidence, AppError } from './types';
import { ok, err } from './result';
import type { Result } from './result';

/**
 * ScriptedRunner takes a fixed map of criterionId → Evidence.
 * run() maps each criterion in the snapshot to its scripted evidence.
 * Returns CLAIM_NOT_FOUND if any criterion ID is missing from the script.
 */
export class ScriptedRunner implements AgentRunner {
  #script: Readonly<Record<string, Evidence>>;

  constructor(script: Record<string, Evidence>) {
    this.#script = { ...script };
  }

  async run(snapshot: Readonly<JobState>): Promise<Result<ClaimInput[], AppError>> {
    const claims: ClaimInput[] = [];
    for (const criterion of snapshot.criteria) {
      const evidence = this.#script[criterion.id];
      if (evidence === undefined) {
        return err({
          code: 'CLAIM_NOT_FOUND',
          message: `No scripted evidence for criterion ${criterion.id}. Add it to the script map.`,
        });
      }
      claims.push({
        criterionId: criterion.id,
        criterionWording: criterion.wording,
        evidence,
      });
    }
    return ok(claims);
  }
}
