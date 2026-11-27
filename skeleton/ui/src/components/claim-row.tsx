import { useEffect, useId, useRef } from 'react';
import { claimAnchorId, fill, formatDateTime, labelFor, shortId } from '../format';
import { useLabels } from '../hooks/use-labels';
import type { Claim, Decision, EvidenceRenderers } from '../types';
import { EvidenceSlot } from './evidence-slot';
import { Heading } from './heading';
import { StatusBadge } from './status-badge';
import { VerdictForm } from './verdict-form';

export interface ClaimRowProps {
  claim: Claim;
  evidenceRenderers?: EvidenceRenderers | undefined;
  /** Records a verdict. When given, a claim awaiting review shows the verdict form. */
  onVerdict?: ((claimId: string, decision: Decision, reason: string | null) => Promise<void>) | undefined;
  /** Level of the claim's heading. Its sections use the next level. Defaults to 4. */
  headingLevel?: number | undefined;
  /** Give the row the id from claimAnchorId(claim.id), so links can point at it. */
  anchor?: boolean | undefined;
}

/**
 * One claim: who submitted it and when, its evidence, every check result, its
 * verdict with the reason, and the verdict form while it awaits review.
 */
export function ClaimRow({
  claim,
  evidenceRenderers,
  onVerdict,
  headingLevel = 4,
  anchor = false,
}: ClaimRowProps) {
  const labels = useLabels();
  const headingId = useId();
  const sub = headingLevel + 1;
  const missingChecks = claim.expectedChecks.filter(
    (name) => !claim.checkResults.some((result) => result.checkName === name),
  );
  const verdict = claim.verdict;
  const articleRef = useRef<HTMLElement>(null);
  const previousStatus = useRef(claim.status);

  // When a verdict replaces the form, the focused button goes away; keep the
  // reviewer's place by focusing the claim instead of leaving focus nowhere.
  useEffect(() => {
    const was = previousStatus.current;
    previousStatus.current = claim.status;
    if (was === 'awaiting_review' && claim.status !== 'awaiting_review' && focusIsLost()) {
      articleRef.current?.focus();
    }
  }, [claim.status]);

  return (
    <article
      ref={articleRef}
      className="marrow-claim"
      data-status={claim.status}
      id={anchor ? claimAnchorId(claim.id) : undefined}
      tabIndex={-1}
      aria-labelledby={headingId}
    >
      <header className="marrow-claim__header">
        <Heading level={headingLevel} id={headingId} className="marrow-claim__title">
          {fill(labels.claimHeading, { id: shortId(claim.id) })}
        </Heading>
        <StatusBadge status={claim.status} />
      </header>

      {claim.status === 'retired' && (
        <div className="marrow-claim__retired">
          <p>{labels.retiredNote}</p>
          <blockquote className="marrow-claim__old-wording">{claim.criterionWording}</blockquote>
        </div>
      )}

      <dl className="marrow-meta">
        <div>
          <dt>{labels.submittedByLabel}</dt>
          <dd>{claim.submitterIdentity}</dd>
        </div>
        <div>
          <dt>{labels.submittedAtLabel}</dt>
          <dd>
            <time dateTime={claim.submittedAt}>{formatDateTime(claim.submittedAt)}</time>
          </dd>
        </div>
      </dl>

      <section className="marrow-claim__section">
        <Heading level={sub}>{labels.evidenceHeading}</Heading>
        <EvidenceSlot evidence={claim.evidence} renderers={evidenceRenderers} />
      </section>

      <section className="marrow-claim__section">
        <Heading level={sub}>{labels.checksHeading}</Heading>
        {claim.checkResults.length === 0 && missingChecks.length === 0 ? (
          <p>{labels.noChecks}</p>
        ) : (
          <ul className="marrow-checks">
            {claim.checkResults.map((result, index) => (
              <li
                key={`${result.checkName}-${index}`}
                className={`marrow-check marrow-check--${result.passed ? 'passed' : 'failed'}`}
              >
                <span className="marrow-check__icon" aria-hidden="true">
                  {result.passed ? '✓' : '✗'}
                </span>{' '}
                <span className="marrow-check__name">
                  {labelFor(labels, 'check', result.checkName)}
                </span>
                {': '}
                <strong className="marrow-check__result">
                  {result.passed ? labels.checkPassed : labels.checkFailed}
                </strong>
                {result.reason && (
                  <span className="marrow-check__reason">
                    <span className="marrow-visually-hidden">. </span>
                    {result.reason}
                  </span>
                )}
              </li>
            ))}
            {missingChecks.map((name) => (
              <li key={`missing-${name}`} className="marrow-check marrow-check--pending">
                <span className="marrow-check__icon" aria-hidden="true">
                  –
                </span>{' '}
                <span className="marrow-check__name">{labelFor(labels, 'check', name)}</span>
                {': '}
                <strong className="marrow-check__result">{labels.checkNotRecorded}</strong>
              </li>
            ))}
          </ul>
        )}
      </section>

      {verdict && (
        <section className="marrow-claim__section marrow-claim__verdict">
          <Heading level={sub}>{labels.verdictHeading}</Heading>
          {verdict.selfReviewed && (
            <p className="marrow-self-reviewed">
              <strong className="marrow-flag">{labels.selfReviewedLabel}</strong>{' '}
              {labels.selfReviewedNote}
            </p>
          )}
          <dl className="marrow-meta">
            <div>
              <dt>{labels.decisionLabel}</dt>
              <dd>{verdict.decision === 'accept' ? labels.verdictAccepted : labels.verdictReturned}</dd>
            </div>
            <div>
              <dt>{labels.reviewerLabel}</dt>
              <dd>{verdict.reviewerIdentity}</dd>
            </div>
            <div>
              <dt>{labels.recordedAtLabel}</dt>
              <dd>
                <time dateTime={verdict.recordedAt}>{formatDateTime(verdict.recordedAt)}</time>
              </dd>
            </div>
            <div>
              <dt>{labels.reasonLabel}</dt>
              <dd className="marrow-claim__reason">{verdict.reason ?? labels.noReasonGiven}</dd>
            </div>
          </dl>
        </section>
      )}

      {claim.status === 'awaiting_review' && onVerdict && (
        <VerdictForm onSubmit={(decision, reason) => onVerdict(claim.id, decision, reason)} />
      )}
    </article>
  );
}

/** True when nothing has focus, as after the focused element was removed. */
export function focusIsLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}
