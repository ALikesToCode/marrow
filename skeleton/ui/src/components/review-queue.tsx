import { useEffect, useId, useRef } from 'react';
import type { ApiClient } from '../api-client';
import { defaultClaimHref, fill } from '../format';
import type { ActingAsStore } from '../hooks/use-acting-as';
import { useLabels } from '../hooks/use-labels';
import { lastUpdatedOf, shownData } from '../hooks/use-polled-fetch';
import { useReviewQueue } from '../hooks/use-review-queue';
import type { Decision, EvidenceRenderers, ReviewQueueEntry } from '../types';
import { ActingAsBar } from './acting-as-bar';
import { ClaimRow, focusIsLost } from './claim-row';
import { ErrorBanner } from './error-banner';
import { Heading } from './heading';
import { LastUpdated } from './last-updated';
import { LoadingSpinner } from './loading-spinner';

export interface ReviewQueueProps {
  client: ApiClient;
  /** The store the client's getActingAs reads, shown in the acting-as bar. */
  actingAsStore: ActingAsStore;
  /** Roles offered in the acting-as bar, usually `appDef.gatePolicy.allowedRoles`. */
  allowedRoles: readonly string[];
  evidenceRenderers?: EvidenceRenderers;
  /** Link to one claim on its job's detail screen. Defaults to `/jobs/<id>#<claim anchor>`. */
  claimHref?: (jobId: string, claimId: string) => string;
  /** Defaults to 5 seconds. */
  pollIntervalMs?: number;
}

type OnVerdict = (
  jobId: string,
  claimId: string,
  decision: Decision,
  reason: string | null,
) => Promise<void>;

/**
 * Jobs with claims awaiting review, each claim with its evidence, checks and
 * the verdict form. A job leaves the queue as soon as its last awaiting claim
 * has a verdict.
 */
export function ReviewQueue({
  client,
  actingAsStore,
  allowedRoles,
  evidenceRenderers,
  claimHref = defaultClaimHref,
  pollIntervalMs,
}: ReviewQueueProps) {
  const labels = useLabels();
  const titleId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const refocus = useRef(false);
  const queue = useReviewQueue(
    client,
    pollIntervalMs === undefined ? {} : { intervalMs: pollIntervalMs },
  );
  const shown = shownData(queue);
  const lastUpdatedAt = lastUpdatedOf(queue);

  // A decided claim leaves the queue with its form; move focus to the queue
  // title rather than leave it nowhere.
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    if (focusIsLost()) titleRef.current?.focus();
  }, [queue]);

  const onVerdict: OnVerdict = async (jobId, claimId, decision, reason) => {
    await client.recordVerdict(jobId, claimId, { decision, reason });
    refocus.current = true;
    await queue.refetch();
  };

  return (
    <section className="marrow-ui marrow-screen marrow-review-queue" aria-labelledby={titleId}>
      <h2 id={titleId} ref={titleRef} tabIndex={-1}>
        {labels.reviewQueueTitle}
      </h2>
      <ActingAsBar store={actingAsStore} allowedRoles={allowedRoles} />
      {queue.status === 'loading' && <LoadingSpinner />}
      {queue.status === 'error' && <ErrorBanner message={queue.message} retry={queue.retry} />}
      {queue.status === 'empty' && <p className="marrow-empty">{labels.noPendingReviews}</p>}
      {shown && (
        <ul className="marrow-queue">
          {shown.data.map((entry) => (
            <QueuedJob
              key={entry.job.id}
              entry={entry}
              evidenceRenderers={evidenceRenderers}
              claimHref={claimHref}
              onVerdict={onVerdict}
            />
          ))}
        </ul>
      )}
      {lastUpdatedAt && <LastUpdated at={lastUpdatedAt} />}
    </section>
  );
}

function QueuedJob({
  entry: { job, awaiting },
  evidenceRenderers,
  claimHref,
  onVerdict,
}: {
  entry: ReviewQueueEntry;
  evidenceRenderers: EvidenceRenderers | undefined;
  claimHref: (jobId: string, claimId: string) => string;
  onVerdict: OnVerdict;
}) {
  const labels = useLabels();
  const headingId = useId();
  const count = awaiting.length;

  return (
    <li className="marrow-queue__job">
      <section aria-labelledby={headingId}>
        <header className="marrow-queue__header">
          <Heading level={3} id={headingId}>
            {job.spec.title}
          </Heading>
          <p className="marrow-queue__meta">
            {labels.jobIdLabel}: <code>{job.id}</code>
          </p>
          <p className="marrow-queue__count">
            {fill(count === 1 ? labels.awaitingCountOne : labels.awaitingCountOther, { count })}
          </p>
        </header>
        <ul className="marrow-queue__claims">
          {awaiting.map(({ criterion, claim }) => (
            <li key={claim.id} className="marrow-queue__claim">
              <Heading level={4} className="marrow-criterion__wording">
                {criterion.wording}
              </Heading>
              <ClaimRow
                claim={claim}
                headingLevel={5}
                evidenceRenderers={evidenceRenderers}
                onVerdict={(claimId, decision, reason) =>
                  onVerdict(job.id, claimId, decision, reason)
                }
              />
              <p className="marrow-queue__link">
                <a href={claimHref(job.id, claim.id)}>{labels.openClaimLink}</a>
              </p>
            </li>
          ))}
        </ul>
      </section>
    </li>
  );
}
