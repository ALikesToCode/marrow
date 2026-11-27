import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, type ApiClient } from '../src/api-client';
import { buildReviewQueue, criterionStatus } from '../src/derive';
import { useJob } from '../src/hooks/use-job';
import { useJobs } from '../src/hooks/use-jobs';
import { useReviewQueue } from '../src/hooks/use-review-queue';
import type { JobState } from '../src/types';
import {
  claim,
  criterion,
  doneJob,
  draftJob,
  errorResponse,
  jobRoutes,
  json,
  mockServer,
  reportJob,
} from './fixtures';

function clientFor(jobs: () => JobState[]) {
  const server = mockServer(jobRoutes(jobs));
  return { server, client: createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch }) };
}

/** A client whose calls resolve in microtasks only, for fake-timer tests. */
function fakeClient(getJob: (id: string) => JobState, ids: string[]): ApiClient {
  return {
    listJobs: vi.fn(async () => ids.map((id) => ({ id, createdAt: '2026-11-20T09:00:00.000Z' }))),
    getJob: vi.fn(async (id: string) => getJob(id)),
  } as unknown as ApiClient;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('useJobs', () => {
  it('goes from loading to ok, with every job and the time of the fetch', async () => {
    const { client } = clientFor(() => [reportJob(), doneJob()]);
    const { result } = renderHook(() => useJobs(client));
    expect(result.current.status).toBe('loading');

    await waitFor(() => expect(result.current.status).toBe('ok'));
    if (result.current.status !== 'ok') throw new Error('not ok');
    expect(result.current.data.map((j) => j.id)).toEqual(['job-report', 'job-module']);
    expect(result.current.lastUpdatedAt).toBeInstanceOf(Date);
  });

  it('keeps every readable job when one cannot be read, and marks that one with its error', async () => {
    const server = mockServer({
      ...jobRoutes(() => [reportJob(), doneJob()]),
      'GET /jobs': () =>
        json(200, {
          jobs: [
            { id: 'job-report', createdAt: reportJob().createdAt },
            { id: 'job-broken', createdAt: '2026-11-20T09:05:00.000Z' },
            { id: 'job-module', createdAt: doneJob().createdAt },
          ],
        }),
      'GET /jobs/job-broken': () => errorResponse(500, 'REPLAY_ERROR', "The job's stored record is damaged."),
    });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    const { result } = renderHook(() => useJobs(client));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    if (result.current.status !== 'ok') throw new Error('not ok');
    expect(result.current.data.map((row) => [row.id, row.kind])).toEqual([
      ['job-report', 'job'],
      ['job-broken', 'unreadable'],
      ['job-module', 'job'],
    ]);
    const broken = result.current.data[1];
    expect(broken?.kind === 'unreadable' && broken.message).toBe("The job's stored record is damaged.");

    const queue = renderHook(() => useReviewQueue(client));
    await waitFor(() => expect(queue.result.current.status).toBe('ok'));
    if (queue.result.current.status !== 'ok') throw new Error('not ok');
    expect(queue.result.current.data.map((entry) => entry.job.id)).toEqual(['job-report']);
  });

  it('is empty when there are no jobs', async () => {
    const { client } = clientFor(() => []);
    const { result } = renderHook(() => useJobs(client));
    await waitFor(() => expect(result.current.status).toBe('empty'));
  });

  it('polls every 30 seconds by default', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const client = fakeClient(() => reportJob(), ['job-report']);
    const { result } = renderHook(() => useJobs(client));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.current.status).toBe('ok');
    expect(client.listJobs).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(29_000));
    expect(client.listJobs).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(client.listJobs).toHaveBeenCalledTimes(2);
  });

  it('shows the error with a retry that recovers', async () => {
    let failing = true;
    const server = mockServer({
      'GET /jobs': () =>
        failing
          ? errorResponse(500, 'STORAGE_ERROR', 'The job store could not be read. Try again.')
          : json(200, { jobs: [] }),
    });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    const { result } = renderHook(() => useJobs(client));

    await waitFor(() => expect(result.current.status).toBe('error'));
    if (result.current.status !== 'error') throw new Error('not error');
    expect(result.current.message).toBe('The job store could not be read. Try again.');

    failing = false;
    act(() => {
      if (result.current.status === 'error') result.current.retry();
    });
    expect(result.current.status).toBe('loading');
    await waitFor(() => expect(result.current.status).toBe('empty'));
  });
});

describe('useJob', () => {
  it('polls every 5 seconds while the job is not done, then stops', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let current = reportJob();
    const client = fakeClient(() => current, ['job-report']);
    const { result } = renderHook(() => useJob(client, 'job-report'));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(client.getJob).toHaveBeenCalledTimes(1);

    current = { ...current, status: 'done' };
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(client.getJob).toHaveBeenCalledTimes(2);
    expect(result.current.status === 'ok' && result.current.data.status).toBe('done');

    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(client.getJob).toHaveBeenCalledTimes(2);
  });

  it('refetch fetches at once and resolves after the new state is shown', async () => {
    let current = reportJob();
    const { client, server } = clientFor(() => [current]);
    const { result } = renderHook(() => useJob(client, 'job-report', { intervalMs: 60_000 }));
    await waitFor(() => expect(result.current.status).toBe('ok'));

    current = { ...current, spec: { ...current.spec, title: 'Renamed sample' } };
    await act(() => result.current.refetch());
    expect(result.current.status === 'ok' && result.current.data.spec.title).toBe(
      'Renamed sample',
    );
    expect(server.calls.filter((c) => c.path === '/jobs/job-report')).toHaveLength(2);
  });

  it('keeps the last good data when a later fetch fails', async () => {
    let fail = false;
    const client = {
      getJob: vi.fn(async () => {
        if (fail) throw new ApiError('NETWORK_ERROR', 0, 'Could not reach the server.');
        return reportJob();
      }),
    } as unknown as ApiClient;
    const { result } = renderHook(() => useJob(client, 'job-report', { intervalMs: 60_000 }));
    await waitFor(() => expect(result.current.status).toBe('ok'));

    fail = true;
    await act(() => result.current.refetch());
    expect(result.current.status).toBe('error');
    if (result.current.status !== 'error') throw new Error('not error');
    expect(result.current.message).toBe('Could not reach the server.');
    expect(result.current.previous?.data.id).toBe('job-report');
  });
});

describe('useReviewQueue', () => {
  it('lists only jobs with claims awaiting review', async () => {
    const { client } = clientFor(() => [reportJob(), doneJob(), draftJob()]);
    const { result } = renderHook(() => useReviewQueue(client));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    if (result.current.status !== 'ok') throw new Error('not ok');
    expect(result.current.data.map((entry) => entry.job.id)).toEqual(['job-report']);
    expect(result.current.data[0]?.awaiting.map((a) => a.claim.id)).toEqual(['clm-summary']);
  });

  it('is empty when nothing awaits review', async () => {
    const { client } = clientFor(() => [doneJob(), draftJob()]);
    const { result } = renderHook(() => useReviewQueue(client));
    await waitFor(() => expect(result.current.status).toBe('empty'));
  });
});

describe('derived status', () => {
  it("shows a criterion's latest claim that still counts", () => {
    const [summary, totals, dates] = reportJob().criteria;
    expect(summary && criterionStatus(summary)).toBe('awaiting_review');
    expect(totals && criterionStatus(totals)).toBe('rejected_by_check');
    // The latest claim is returned; the older retired claim does not set the status.
    expect(dates && criterionStatus(dates)).toBe('returned');
    const draft = draftJob().criteria[0];
    expect(draft && criterionStatus(draft)).toBe('no_claim');
  });

  it('shows a satisfied criterion as accepted, whatever claim came after the accepted one', () => {
    const accepted = claim({ id: 'clm-ok', criterionId: 'crit-x', criterionWording: 'X.', status: 'accepted' });
    for (const later of ['awaiting_review', 'returned', 'rejected_by_check', 'submitted'] as const) {
      const satisfied = criterion({
        id: 'crit-x',
        wording: 'X.',
        satisfied: true,
        claims: [accepted, claim({ id: 'clm-later', criterionId: 'crit-x', criterionWording: 'X.', status: later })],
      });
      expect(criterionStatus(satisfied), later).toBe('accepted');
    }
  });

  it('shows no claim when every claim was retired', () => {
    const dates = reportJob().criteria[2];
    if (!dates) throw new Error('missing criterion');
    const onlyRetired = { ...dates, claims: dates.claims.slice(0, 1) };
    expect(criterionStatus(onlyRetired)).toBe('no_claim');
  });

  it('builds the queue from awaiting claims only', () => {
    expect(buildReviewQueue([doneJob()])).toEqual([]);
  });
});
