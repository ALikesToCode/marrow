import type { ClaimStatus, Criterion, JobState, ReviewQueueEntry } from './types';

/** A criterion's displayed status: its latest claim that still counts, or `no_claim`. */
export type CriterionStatus = Exclude<ClaimStatus, 'retired'> | 'no_claim';

/**
 * A satisfied criterion shows `accepted`: it has an accepted claim, and a later claim cannot undo
 * that. Otherwise, the status of the most recent claim for the criterion's current wording.
 * Retired claims stay on screen but do not set the criterion's status; a criterion whose claims
 * are all retired shows `no_claim`.
 */
export function criterionStatus(criterion: Criterion): CriterionStatus {
  if (criterion.satisfied) return 'accepted';
  for (let i = criterion.claims.length - 1; i >= 0; i--) {
    const claim = criterion.claims[i];
    if (claim && claim.status !== 'retired') return claim.status;
  }
  return 'no_claim';
}

/**
 * Jobs with at least one claim awaiting review, each with those claims. A done job is left out:
 * it takes no more verdicts, so nothing on it can be reviewed.
 */
export function buildReviewQueue(jobs: readonly JobState[]): ReviewQueueEntry[] {
  const entries: ReviewQueueEntry[] = [];
  for (const job of jobs) {
    if (job.status === 'done') continue;
    const awaiting = job.criteria.flatMap((criterion) =>
      criterion.claims
        .filter((claim) => claim.status === 'awaiting_review')
        .map((claim) => ({ criterion, claim })),
    );
    if (awaiting.length > 0) entries.push({ job, awaiting });
  }
  return entries;
}
