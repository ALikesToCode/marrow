import type { CriterionStatus } from '../derive';
import { useLabels, type Labels } from '../hooks/use-labels';
import type { ClaimStatus, JobStatus } from '../types';

export type BadgeStatus = JobStatus | ClaimStatus | CriterionStatus;

const ICONS: Record<BadgeStatus, string> = {
  draft: '○',
  running: '◔',
  in_review: '◑',
  done: '●',
  submitted: '…',
  rejected_by_check: '✗',
  awaiting_review: '?',
  accepted: '✓',
  returned: '↩',
  retired: '⊘',
  no_claim: '–',
};

export function statusText(status: BadgeStatus, labels: Labels): string {
  switch (status) {
    case 'draft':
      return labels.jobDraftLabel;
    case 'running':
      return labels.jobRunningLabel;
    case 'in_review':
      return labels.jobInReviewLabel;
    case 'done':
      return labels.jobDoneLabel;
    case 'submitted':
      return labels.claimSubmittedLabel;
    case 'rejected_by_check':
      return labels.claimRejectedByCheckLabel;
    case 'awaiting_review':
      return labels.claimAwaitingReviewLabel;
    case 'accepted':
      return labels.claimAcceptedLabel;
    case 'returned':
      return labels.claimReturnedLabel;
    case 'retired':
      return labels.claimRetiredLabel;
    case 'no_claim':
      return labels.criterionNoClaimLabel;
  }
}

/**
 * A job, claim or criterion status. The text is always shown; the icon and
 * colour only repeat it.
 */
export function StatusBadge({ status }: { status: BadgeStatus }) {
  const labels = useLabels();
  return (
    <span className={`marrow-badge marrow-badge--${status}`} data-status={status}>
      <span className="marrow-badge__icon" aria-hidden="true">
        {ICONS[status]}
      </span>
      <span className="marrow-badge__text">{statusText(status, labels)}</span>
    </span>
  );
}
