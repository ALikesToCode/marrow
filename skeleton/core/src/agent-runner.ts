// AgentRunner interface is defined in ./types and re-exported from index.ts.
// This module also holds the rule a runner uses to decide which criteria to claim.
import type { Criterion } from './types';

export type { AgentRunner } from './types';

/** Number of claims on the criterion that are not retired (made against its current wording). */
export function liveClaimCount(criterion: Readonly<Criterion>): number {
  return criterion.claims.filter((claim) => claim.status !== 'retired').length;
}

/**
 * Whether a criterion needs a new claim from the agent.
 *
 * - A satisfied criterion never does.
 * - A criterion with no live (non-retired) claim does.
 * - Otherwise it does only when its latest live claim was returned or rejected by a check; a claim
 *   that is submitted or awaiting review is still pending.
 */
export function criterionNeedsClaim(criterion: Readonly<Criterion>): boolean {
  if (criterion.satisfied) return false;
  const live = criterion.claims.filter((claim) => claim.status !== 'retired');
  const latest = live[live.length - 1];
  return latest === undefined || latest.status === 'returned' || latest.status === 'rejected_by_check';
}
