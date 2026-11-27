import type { ApiClient } from '../api-client';
import type { FetchResult, JobState } from '../types';
import { usePolledFetch } from './use-polled-fetch';

export const JOB_LIST_POLL_MS = 30_000;

export interface UseJobsOptions {
  /** Defaults to 30 seconds. */
  intervalMs?: number;
}

/**
 * Every job's full state. GET /jobs returns only ids, so each job is then
 * fetched with GET /jobs/:jobId.
 */
export async function loadAllJobs(client: ApiClient, signal: AbortSignal): Promise<JobState[]> {
  const entries = await client.listJobs({ signal });
  return Promise.all(entries.map((entry) => client.getJob(entry.id, { signal })));
}

const isEmptyList = (jobs: readonly unknown[]) => jobs.length === 0;

/** All jobs, polled every 30 seconds. `empty` when there are none. */
export function useJobs(client: ApiClient, options: UseJobsOptions = {}): FetchResult<JobState[]> {
  return usePolledFetch(
    (signal) => loadAllJobs(client, signal),
    { intervalMs: options.intervalMs ?? JOB_LIST_POLL_MS, isEmpty: isEmptyList },
    [client],
  );
}
