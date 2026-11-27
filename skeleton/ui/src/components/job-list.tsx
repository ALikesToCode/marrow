import { useId, useMemo, useState } from 'react';
import type { ApiClient } from '../api-client';
import { defaultJobHref, fill, shortId } from '../format';
import { useJobs } from '../hooks/use-jobs';
import { useLabels } from '../hooks/use-labels';
import { lastUpdatedOf, shownData } from '../hooks/use-polled-fetch';
import type { JobRow, JobState, JobStatus } from '../types';
import { ErrorBanner } from './error-banner';
import { Heading } from './heading';
import { LastUpdated } from './last-updated';
import { LoadingSpinner } from './loading-spinner';
import { StatusBadge } from './status-badge';

export interface JobListProps {
  client: ApiClient;
  /** Link to a job's detail screen. Defaults to `/jobs/<id>`. */
  jobHref?: (jobId: string) => string;
  /** Defaults to 30 seconds. */
  pollIntervalMs?: number;
}

type SortKey = 'title' | 'status';
type Sort = { key: SortKey; direction: 'ascending' | 'descending' } | null;

const STATUS_ORDER: readonly JobStatus[] = ['draft', 'running', 'in_review', 'done'];

/** Every job with its id, title and status, updated every 30 seconds. */
export function JobList({ client, jobHref = defaultJobHref, pollIntervalMs }: JobListProps) {
  const labels = useLabels();
  const titleId = useId();
  const jobs = useJobs(client, pollIntervalMs === undefined ? {} : { intervalMs: pollIntervalMs });
  const shown = shownData(jobs);
  const lastUpdatedAt = lastUpdatedOf(jobs);

  return (
    <section className="marrow-ui marrow-screen marrow-job-list" aria-labelledby={titleId}>
      <Heading level={2} id={titleId}>
        {labels.jobListTitle}
      </Heading>
      {jobs.status === 'loading' && <LoadingSpinner />}
      {jobs.status === 'error' && <ErrorBanner message={jobs.message} retry={jobs.retry} />}
      {jobs.status === 'empty' && <p className="marrow-empty">{labels.noJobs}</p>}
      {shown && <JobTable rows={shown.data} jobHref={jobHref} labelledBy={titleId} />}
      {lastUpdatedAt && <LastUpdated at={lastUpdatedAt} />}
    </section>
  );
}

function JobTable({
  rows: given,
  jobHref,
  labelledBy,
}: {
  rows: readonly JobRow[];
  jobHref: (jobId: string) => string;
  labelledBy: string;
}) {
  const labels = useLabels();
  const [sort, setSort] = useState<Sort>(null);

  // Sorting orders the jobs that were read; rows that could not be read follow them.
  const rows = useMemo(() => {
    if (!sort) return given;
    const factor = sort.direction === 'ascending' ? 1 : -1;
    const byTitle = (a: JobState, b: JobState) => a.spec.title.localeCompare(b.spec.title);
    const read = given.flatMap((row) => (row.kind === 'job' ? [row] : []));
    const unreadable = given.filter((row) => row.kind === 'unreadable');
    read.sort(({ job: a }, { job: b }) => {
      const primary =
        sort.key === 'title'
          ? byTitle(a, b)
          : STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status);
      return factor * (primary !== 0 ? primary : byTitle(a, b));
    });
    return [...read, ...unreadable];
  }, [given, sort]);

  function toggle(key: SortKey) {
    setSort((current) =>
      current?.key === key && current.direction === 'ascending'
        ? { key, direction: 'descending' }
        : { key, direction: 'ascending' },
    );
  }

  function sortHeader(key: SortKey, text: string) {
    const active = sort?.key === key ? sort.direction : undefined;
    return (
      <th scope="col" aria-sort={active}>
        <button type="button" className="marrow-sort" onClick={() => toggle(key)}>
          {text}
          <span className="marrow-sort__icon" aria-hidden="true">
            {active === 'ascending' ? ' ▲' : active === 'descending' ? ' ▼' : ' ↕'}
          </span>
        </button>
      </th>
    );
  }

  return (
    <table className="marrow-table" aria-labelledby={labelledBy}>
      <thead>
        <tr>
          <th scope="col">{labels.jobIdColumn}</th>
          {sortHeader('title', labels.jobTitleColumn)}
          {sortHeader('status', labels.jobStatusColumn)}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) =>
          row.kind === 'unreadable' ? (
            <tr key={row.id} data-status="unreadable">
              <td>
                <code title={row.id}>{shortId(row.id)}</code>
              </td>
              <td colSpan={2} className="marrow-job-list__unreadable">
                {fill(labels.jobUnreadable, { message: row.message })}
              </td>
            </tr>
          ) : (
            <tr key={row.id} data-status={row.job.status}>
              <td>
                <code title={row.id}>{shortId(row.id)}</code>
              </td>
              <td>
                <a href={jobHref(row.id)}>{row.job.spec.title}</a>
              </td>
              <td>
                <StatusBadge status={row.job.status} />
              </td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}
