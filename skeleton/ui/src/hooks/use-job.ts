import type { ApiClient } from '../api-client';
import type { FetchResult, JobState } from '../types';
import { usePolledFetch } from './use-polled-fetch';

export const JOB_DETAIL_POLL_MS = 5_000;

export interface UseJobOptions {
  /** Defaults to 5 seconds. */
  intervalMs?: number;
}

const notDone = (job: JobState) => job.status !== 'done';

/**
 * One job's full state, polled every 5 seconds until the job is done. Call
 * `refetch` after recording a verdict to show it at once.
 */
export function useJob(
  client: ApiClient,
  jobId: string,
  options: UseJobOptions = {},
): FetchResult<JobState> {
  return usePolledFetch(
    (signal) => client.getJob(jobId, { signal }),
    { intervalMs: options.intervalMs ?? JOB_DETAIL_POLL_MS, keepPolling: notDone },
    [client, jobId],
  );
}
