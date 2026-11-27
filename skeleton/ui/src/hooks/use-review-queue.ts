import type { ApiClient } from '../api-client';
import { buildReviewQueue } from '../derive';
import type { FetchResult, ReviewQueueEntry } from '../types';
import { loadAllJobs } from './use-jobs';
import { usePolledFetch } from './use-polled-fetch';

export const REVIEW_QUEUE_POLL_MS = 5_000;

export interface UseReviewQueueOptions {
  /** Defaults to 5 seconds. */
  intervalMs?: number;
}

const isEmptyQueue = (entries: readonly ReviewQueueEntry[]) => entries.length === 0;

/**
 * Jobs with claims awaiting review, polled every 5 seconds. `empty` when
 * nothing awaits review. Call `refetch` after recording a verdict.
 */
export function useReviewQueue(
  client: ApiClient,
  options: UseReviewQueueOptions = {},
): FetchResult<ReviewQueueEntry[]> {
  return usePolledFetch(
    async (signal) => buildReviewQueue(await loadAllJobs(client, signal)),
    { intervalMs: options.intervalMs ?? REVIEW_QUEUE_POLL_MS, isEmpty: isEmptyQueue },
    [client],
  );
}
