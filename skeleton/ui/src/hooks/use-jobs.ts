import { isAbort, type ApiClient } from '../api-client';
import type { FetchResult, JobRow, JobState } from '../types';
import { usePolledFetch } from './use-polled-fetch';

export const JOB_LIST_POLL_MS = 30_000;

export interface UseJobsOptions {
  /** Defaults to 30 seconds. */
  intervalMs?: number;
}

/**
 * A row for every job. GET /jobs returns only ids, so each job is then fetched with
 * GET /jobs/:jobId. A job that cannot be read becomes an `unreadable` row with the server's
 * message, so one broken job does not hide the rest. A failed GET /jobs, or an abort, still
 * rejects.
 */
export async function loadJobRows(client: ApiClient, signal: AbortSignal): Promise<JobRow[]> {
  const entries = await client.listJobs({ signal });
  const settled = await Promise.allSettled(entries.map((entry) => client.getJob(entry.id, { signal })));
  return entries.map((entry, i): JobRow => {
    const result = settled[i]!;
    if (result.status === 'fulfilled') return { kind: 'job', id: entry.id, job: result.value };
    if (isAbort(result.reason, signal)) throw result.reason;
    const message = result.reason instanceof Error ? result.reason.message : 'This job could not be read.';
    return { kind: 'unreadable', id: entry.id, createdAt: entry.createdAt, message };
  });
}

/** Every job that could be read in full; jobs that could not are left out. */
export async function loadAllJobs(client: ApiClient, signal: AbortSignal): Promise<JobState[]> {
  return (await loadJobRows(client, signal)).flatMap((row) => (row.kind === 'job' ? [row.job] : []));
}

const isEmptyList = (rows: readonly unknown[]) => rows.length === 0;

/** A row for every job, polled every 30 seconds. `empty` when there are none. */
export function useJobs(client: ApiClient, options: UseJobsOptions = {}): FetchResult<JobRow[]> {
  return usePolledFetch(
    (signal) => loadJobRows(client, signal),
    { intervalMs: options.intervalMs ?? JOB_LIST_POLL_MS, isEmpty: isEmptyList },
    [client],
  );
}
