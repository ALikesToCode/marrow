// A demo agent run left marked running (its server died, say) may be replaced once it is stale. The
// limit must be longer than a live run can take, or a second run starts beside one still running.

import { describe, expect, it } from 'vitest';
import type { JobEvent } from '@marrow/core';
import { DEFAULT_STALE_RUN_AFTER_MS, MAX_WRITE_ATTEMPTS, MemoryAdapter } from '@marrow/server';
import { SAMPLE_TASKS, TIMEOUTS_PER_CLAIM, demoRunWorstCaseMs } from '../src/app.ts';
import { createDoneCheckerApi, staleRunLimitMs } from '../src/api.ts';
import { DEFAULT_TIMEOUT_MS } from '../src/executor.ts';
import { AS_DEVELOPER, getJob, post } from './http-support.ts';
import { FakeExecutor } from './support.ts';

const MINUTE = 60_000;

describe('the stale-run limit', () => {
  it('covers the longest demo agent run, every phase of every check at its timeout and every write retried', () => {
    // Each sample task's criteria, in timeouts: the most any claim of that kind can wait through.
    const perTask = SAMPLE_TASKS.map((task) => task.criteria.reduce((sum, c) => sum + TIMEOUTS_PER_CLAIM[c.evidenceKind], 0));
    expect(Math.max(...perTask)).toBe(14);
    expect(demoRunWorstCaseMs(DEFAULT_TIMEOUT_MS)).toBe(28 * MINUTE);

    const limit = staleRunLimitMs('local', DEFAULT_TIMEOUT_MS);
    expect(limit).toBe(140 * MINUTE);
    expect(limit).toBeGreaterThan(demoRunWorstCaseMs(DEFAULT_TIMEOUT_MS) * MAX_WRITE_ATTEMPTS);
    expect(limit).toBeGreaterThan(DEFAULT_STALE_RUN_AFTER_MS);
    // It follows the timeout the checks use.
    expect(staleRunLimitMs('local', 30_000)).toBeGreaterThan(demoRunWorstCaseMs(30_000) * MAX_WRITE_ATTEMPTS);
    // Replays take milliseconds, so the hosted demo keeps the skeleton's default.
    expect(staleRunLimitMs('recorded', DEFAULT_TIMEOUT_MS)).toBeUndefined();
  });

  it('is what the local server holds a run to: one 30 minutes old still blocks a new run, one older than the limit does not', async () => {
    const storage = new MemoryAdapter();
    const app = await createDoneCheckerApi({ storage, executor: new FakeExecutor(), mode: 'local', sampleRepoRoot: '/no/sample/repos', demo: false });
    const startRunAt = async (jobId: string, minutesAgo: number) => {
      const events = await storage.readEvents(jobId);
      if (!events.ok) throw new Error(events.error.message);
      const started: JobEvent = {
        kind: 'agent-run-started',
        id: `run-${minutesAgo}`,
        occurredAt: new Date(Date.now() - minutesAgo * MINUTE).toISOString(),
        jobId,
      };
      const appended = await storage.appendBatch(jobId, [started], events.value.length, events.value.at(-1)?.id ?? null);
      if (!appended.ok) throw new Error(appended.error.message);
      return started.occurredAt;
    };

    // The skeleton's default would have let a new run replace this one after 10 minutes.
    await startRunAt('negative-prices', 30);
    const blocked = await post(app, '/api/jobs/negative-prices/runs', undefined, AS_DEVELOPER);
    const { error } = (await blocked.json()) as { error: { code: string; message: string } };
    expect([blocked.status, error.code]).toEqual([409, 'RUN_IN_PROGRESS']);
    expect(error.message).toMatch(/a new run can replace it once it has run for more than 140 minutes/);

    const stale = await startRunAt('slug-max-length', 141);
    expect((await getJob(app, 'slug-max-length')).runStartedAt).toBe(stale);
    const replaced = await post(app, '/api/jobs/slug-max-length/runs', undefined, AS_DEVELOPER);
    expect(((await replaced.json()) as { error?: { code: string } }).error?.code).not.toBe('RUN_IN_PROGRESS');
    const after = (await getJob(app, 'slug-max-length')).runStartedAt;
    expect(after).not.toBeNull();
    expect(after).not.toBe(stale);
  });
});
