import { err, ok } from '@marrow/core';
import type { AgentRunner, AppError, ClaimInput, Criterion, JobState, Result } from '@marrow/core';
import type { SampleJob, ScriptedClaim } from './sample';

/**
 * The scripted demo agent. It needs no model and no key: for each criterion it submits the evidence
 * written in `sample/agent-script.json`, and adds the deliverable named in the job spec, so the
 * evidence says which document it quotes. It claims with the evidence kind the criterion's rule
 * names, never one of its own choosing, and makes no claim for a criterion that has no rule.
 *
 * On each run it claims only criteria that need a claim: those with no claim yet, or whose latest
 * claim was rejected by a check, returned by the officer, or retired by a change of wording.
 * It never claims a criterion that is accepted or still waiting for the officer.
 *
 * A criterion is found in the script by its id. A job created by hand gets new criterion ids, so
 * a criterion whose id is not in the script is matched by its wording instead.
 */
export class ScriptedVettingAgent implements AgentRunner {
  readonly #byId: ReadonlyMap<string, ScriptedClaim>;
  readonly #byWording: ReadonlyMap<string, ScriptedClaim>;

  constructor(script: readonly ScriptedClaim[], jobs: readonly SampleJob[]) {
    this.#byId = new Map(script.map((entry) => [entry.criterionId, entry]));
    const byWording = new Map<string, ScriptedClaim>();
    for (const job of jobs) {
      for (const criterion of job.criteria) {
        const entry = this.#byId.get(criterion.id);
        if (entry !== undefined) byWording.set(criterion.wording, entry);
      }
    }
    this.#byWording = byWording;
  }

  async run(snapshot: Readonly<JobState>): Promise<Result<ClaimInput[], AppError>> {
    const deliverable = snapshot.spec.fields['deliverable'];
    const claims: ClaimInput[] = [];
    let scripted = 0;
    let withoutRule = 0;
    for (const criterion of snapshot.criteria) {
      const entry = this.#byId.get(criterion.id) ?? this.#byWording.get(criterion.wording);
      if (entry === undefined || entry.expect === 'no-claim') continue;
      if (criterion.rule === null) {
        withoutRule++;
        continue;
      }
      scripted++;
      if (!needsClaim(criterion)) continue;
      claims.push({
        criterionId: criterion.id,
        criterionWording: criterion.wording,
        evidence: { evidenceKind: criterion.rule.evidenceKind, payload: { deliverable, ...entry.payload } },
      });
    }
    if (claims.length > 0) return ok(claims);
    return err({ code: 'AGENT_RUN_ERROR', message: nothingToClaim(scripted, withoutRule) });
  }
}

function nothingToClaim(scripted: number, withoutRule: number): string {
  if (scripted > 0) {
    return 'There was nothing for the agent to claim. Every criterion it can speak to is accepted or waiting for the officer.';
  }
  if (withoutRule > 0) {
    return 'The agent claims only with the evidence a criterion\'s rule names, and none of the criteria it knows has a rule.';
  }
  return 'The scripted agent has nothing to say about these criteria. It only knows the sample checklists.';
}

/** True when the criterion has no claim that still stands: none yet, or the latest was turned away. */
export function needsClaim(criterion: Readonly<Criterion>): boolean {
  if (criterion.satisfied) return false;
  const latest = [...criterion.claims].reverse().find((claim) => claim.status !== 'retired');
  return latest === undefined || latest.status === 'rejected_by_check' || latest.status === 'returned';
}
