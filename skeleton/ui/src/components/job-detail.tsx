import { useEffect, useId, useRef, useState } from 'react';
import { ApiError, type ApiClient } from '../api-client';
import { criterionStatus } from '../derive';
import { claimAnchorId, criterionAnchorId, formatDateTime, labelFor } from '../format';
import type { ActingAsStore } from '../hooks/use-acting-as';
import { useJob } from '../hooks/use-job';
import { useLabels } from '../hooks/use-labels';
import { lastUpdatedOf, shownData } from '../hooks/use-polled-fetch';
import type { Claim, Criterion, Decision, EvidenceRenderers, JobState } from '../types';
import { ActingAsBar } from './acting-as-bar';
import { ClaimRow } from './claim-row';
import { ErrorBanner } from './error-banner';
import { Heading } from './heading';
import { LastUpdated } from './last-updated';
import { LoadingSpinner } from './loading-spinner';
import { StatusBadge } from './status-badge';

export interface JobDetailProps {
  client: ApiClient;
  jobId: string;
  /** The store the client's getActingAs reads, shown in the acting-as bar. */
  actingAsStore: ActingAsStore;
  /** Roles offered in the acting-as bar, usually `appDef.gatePolicy.allowedRoles`. */
  allowedRoles: readonly string[];
  evidenceRenderers?: EvidenceRenderers;
  /**
   * Focus this claim once the job has loaded. Without it, a URL fragment made
   * by claimAnchorId (as in links from the review queue) is used.
   */
  focusClaimId?: string;
  /** Defaults to 5 seconds. Polling stops when the job is done. */
  pollIntervalMs?: number;
}

type OnVerdict = (claimId: string, decision: Decision, reason: string | null) => Promise<void>;

/**
 * One job: its spec, agent run, every criterion with its status, and every
 * claim with its evidence, checks and verdict. Claims awaiting review carry
 * the verdict form.
 */
export function JobDetail({
  client,
  jobId,
  actingAsStore,
  allowedRoles,
  evidenceRenderers,
  focusClaimId,
  pollIntervalMs,
}: JobDetailProps) {
  const labels = useLabels();
  const titleId = useId();
  const job = useJob(
    client,
    jobId,
    pollIntervalMs === undefined ? {} : { intervalMs: pollIntervalMs },
  );
  const shown = shownData(job);
  const lastUpdatedAt = lastUpdatedOf(job);
  const focused = useRef<string | undefined>(undefined);

  useEffect(() => {
    const target = focusClaimId ? claimAnchorId(focusClaimId) : anchorFromHash();
    if (!target || !shown || focused.current === target) return;
    const element = document.getElementById(target);
    if (!element) return;
    focused.current = target;
    element.focus();
  }, [focusClaimId, shown]);

  const onVerdict: OnVerdict = async (claimId, decision, reason) => {
    await client.recordVerdict(jobId, claimId, { decision, reason });
    await job.refetch();
  };

  return (
    <section className="marrow-ui marrow-screen marrow-job-detail" aria-labelledby={titleId}>
      <header className="marrow-job-detail__header">
        {shown && <p className="marrow-kicker">{labels.jobDetailTitle}</p>}
        <Heading level={2} id={titleId}>
          {shown ? shown.data.spec.title : labels.jobDetailTitle}
        </Heading>
        {shown && (
          <p className="marrow-job-detail__status">
            {labels.statusLabel}: <StatusBadge status={shown.data.status} />
          </p>
        )}
        {lastUpdatedAt && <LastUpdated at={lastUpdatedAt} />}
        <ActingAsBar store={actingAsStore} allowedRoles={allowedRoles} />
      </header>
      {job.status === 'loading' && <LoadingSpinner />}
      {job.status === 'error' && <ErrorBanner message={job.message} retry={job.retry} />}
      {shown && (
        <JobBody
          job={shown.data}
          client={client}
          refetch={job.refetch}
          evidenceRenderers={evidenceRenderers}
          onVerdict={onVerdict}
        />
      )}
    </section>
  );
}

function JobBody({
  job,
  client,
  refetch,
  evidenceRenderers,
  onVerdict,
}: {
  job: JobState;
  client: ApiClient;
  refetch: () => Promise<void>;
  evidenceRenderers: EvidenceRenderers | undefined;
  onVerdict: OnVerdict;
}) {
  const labels = useLabels();
  const fields = Object.entries(job.spec.fields);

  return (
    <div className="marrow-job-detail__body">
      <dl className="marrow-meta">
        <div>
          <dt>{labels.jobIdLabel}</dt>
          <dd>
            <code>{job.id}</code>
          </dd>
        </div>
        <div>
          <dt>{labels.createdByLabel}</dt>
          <dd>{job.createdBy ?? labels.authorNotRecorded}</dd>
        </div>
      </dl>


      {job.criteria.length > 0 && <Overview criteria={job.criteria} />}

      <RunPanel job={job} client={client} refetch={refetch} />

      {fields.length > 0 && (
        <section className="marrow-job-detail__section marrow-job-detail__spec">
          <Heading level={3}>{labels.specHeading}</Heading>
          <dl className="marrow-fields">
            {fields.map(([name, value]) => (
              <div key={name}>
                <dt>{labelFor(labels, 'field', name)}</dt>
                <dd>{String(value)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}

      <section className="marrow-job-detail__section marrow-job-detail__criteria">
        <Heading level={3}>{labels.criteriaHeading}</Heading>
        {job.criteria.length === 0 ? (
          <p className="marrow-empty">{labels.noCriteria}</p>
        ) : (
          <ol className="marrow-criteria">
            {job.criteria.map((criterion) => (
              <li key={criterion.id}>
                <CriterionBlock
                  criterion={criterion}
                  evidenceRenderers={evidenceRenderers}
                  onVerdict={onVerdict}
                />
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

/**
 * Every criterion in one short list with its status, and for one turned away by a check, the
 * checks that failed. Each links to the criterion below, where the claims and the form are.
 */
function Overview({ criteria }: { criteria: readonly Criterion[] }) {
  const labels = useLabels();
  const headingId = useId();
  return (
    <section className="marrow-job-detail__section marrow-overview" aria-labelledby={headingId}>
      <Heading level={3} id={headingId}>
        {labels.overviewHeading}
      </Heading>
      <ol className="marrow-overview__list">
        {criteria.map((criterion) => {
          const status = criterionStatus(criterion);
          const failed =
            status === 'rejected_by_check'
              ? (latestCountingClaim(criterion)?.checkResults ?? []).filter((result) => !result.passed)
              : [];
          return (
            <li key={criterion.id} className="marrow-overview__item" data-status={status}>
              <a
                className="marrow-overview__link"
                href={`#${encodeURIComponent(criterionAnchorId(criterion.id))}`}
              >
                {criterion.wording}
              </a>
              <StatusBadge status={status} />
              {failed.length > 0 && (
                <p className="marrow-overview__why">
                  {labels.overviewFailedChecks}{' '}
                  {failed.map((result) => labelFor(labels, 'check', result.checkName)).join('; ')}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The claim that sets an unsatisfied criterion's status: its latest one that still counts. */
function latestCountingClaim(criterion: Criterion): Claim | undefined {
  for (let i = criterion.claims.length - 1; i >= 0; i--) {
    const claim = criterion.claims[i];
    if (claim && claim.status !== 'retired') return claim;
  }
  return undefined;
}

function CriterionBlock({
  criterion,
  evidenceRenderers,
  onVerdict,
}: {
  criterion: Criterion;
  evidenceRenderers: EvidenceRenderers | undefined;
  onVerdict: OnVerdict;
}) {
  const labels = useLabels();
  const headingId = useId();
  return (
    <section
      className="marrow-criterion"
      id={criterionAnchorId(criterion.id)}
      aria-labelledby={headingId}
    >
      <Heading level={4} id={headingId} className="marrow-criterion__wording">
        {criterion.wording}
      </Heading>
      <p className="marrow-criterion__status">
        {labels.statusLabel}: <StatusBadge status={criterionStatus(criterion)} />
      </p>
      <div className="marrow-criterion__rule-box">
        <p className="marrow-criterion__rule">
          {labels.ruleEvidenceKindLabel}:{' '}
          {criterion.rule
            ? labelFor(labels, 'evidenceKind', criterion.rule.evidenceKind)
            : labels.ruleAnyEvidenceKind}
        </p>
        {criterion.rule && Object.keys(criterion.rule.params).length > 0 && (
          <ul className="marrow-criterion__params" aria-label={labels.ruleParamsLabel}>
            {Object.entries(criterion.rule.params).map(([name, value]) => (
              <li key={name}>
                <code>{name}</code>: {String(value)}
              </li>
            ))}
          </ul>
        )}
      </div>
      {typeof criterion.changedBy === 'string' && (
        <p className="marrow-criterion__changed-by">
          {labels.criterionChangedByLabel} {criterion.changedBy}
        </p>
      )}
      {criterion.claims.length === 0 ? (
        <p className="marrow-empty">{labels.noClaimsForCriterion}</p>
      ) : (
        <ul className="marrow-claims">
          {criterion.claims.map((claim) => (
            <li key={claim.id}>
              <ClaimRow
                claim={claim}
                anchor
                headingLevel={5}
                evidenceRenderers={evidenceRenderers}
                onVerdict={onVerdict}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type RunPhase = { kind: 'idle' } | { kind: 'starting' } | { kind: 'error'; message: string };

function RunPanel({
  job,
  client,
  refetch,
}: {
  job: JobState;
  client: ApiClient;
  refetch: () => Promise<void>;
}) {
  const labels = useLabels();
  const [phase, setPhase] = useState<RunPhase>({ kind: 'idle' });
  const canStart = job.status === 'draft' || job.status === 'in_review';
  // A run whose process died, or whose end could not be stored, leaves the job running. The
  // server lets a new run replace it only once it is older than the server's limit, which the API
  // does not expose, so the screen offers the button and shows the server's answer. Not while a
  // run started from this screen is still going.
  const canReplace = job.status === 'running' && phase.kind !== 'starting';

  async function start() {
    if (phase.kind === 'starting') return;
    setPhase({ kind: 'starting' });
    try {
      await client.startRun(job.id);
      setPhase({ kind: 'idle' });
    } catch (error) {
      // A failed agent run is recorded on the job and shown from its state below.
      if (error instanceof ApiError && error.code === 'AGENT_RUN_ERROR') {
        setPhase({ kind: 'idle' });
      } else {
        setPhase({
          kind: 'error',
          message: error instanceof Error ? error.message : 'The run did not start. Try again.',
        });
      }
    }
    await refetch();
  }

  return (
    <section className="marrow-job-detail__section marrow-run">
      <Heading level={3}>{labels.runHeading}</Heading>
      {job.runStartedAt ? (
        <dl className="marrow-meta">
          <div>
            <dt>{labels.runStartedAtLabel}</dt>
            <dd>
              <time dateTime={job.runStartedAt}>{formatDateTime(job.runStartedAt)}</time>
            </dd>
          </div>
          {job.runCompletedAt && (
            <div>
              <dt>{labels.runCompletedAtLabel}</dt>
              <dd>
                <time dateTime={job.runCompletedAt}>{formatDateTime(job.runCompletedAt)}</time>
              </dd>
            </div>
          )}
        </dl>
      ) : (
        <p>{labels.runNotStarted}</p>
      )}
      {job.status === 'running' && <p>{labels.runInProgress}</p>}
      {job.lastRunError && (
        <p className="marrow-run__error">
          <strong>{labels.lastRunErrorLabel}</strong> {job.lastRunError}
        </p>
      )}
      {canStart && (
        <button
          type="button"
          className={
            job.status === 'draft' ? 'marrow-button marrow-button--primary' : 'marrow-button'
          }
          onClick={() => void start()}
        >
          {labels.startRunButton}
        </button>
      )}
      {canReplace && (
        <div className="marrow-run__replace">
          <p className="marrow-hint">{labels.replaceRunHint}</p>
          <button type="button" className="marrow-button" onClick={() => void start()}>
            {labels.replaceRunButton}
          </button>
        </div>
      )}
      <p className="marrow-run__status" role="status">
        {phase.kind === 'starting' ? labels.startingRun : ''}
      </p>
      {phase.kind === 'error' && (
        <p className="marrow-run__error" role="alert">
          {phase.message}
        </p>
      )}
    </section>
  );
}

function anchorFromHash(): string | undefined {
  if (typeof location === 'undefined' || location.hash.length < 2) return undefined;
  let hash: string;
  try {
    hash = decodeURIComponent(location.hash.slice(1));
  } catch {
    return undefined;
  }
  return hash.startsWith(claimAnchorId('')) ? hash : undefined;
}
