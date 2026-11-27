import { describe, expect, it } from 'vitest';
import type { JobEvent } from '@marrow/core';
import { MemoryAdapter } from '../src/adapters/memory';
import { appendToJob, loadJob } from '../src/job-store';
import { WORDING_1, makeServer, newJob } from './support/http';

describe('appendToJob', () => {
  it('stores events that apply to the job as read, and returns the state they lead to', async () => {
    const storage = new MemoryAdapter();
    const { app } = await makeServer({ storage });
    const job = await newJob(app, [WORDING_1]);
    const loaded = await loadJob(storage, job.id);
    if (!loaded.ok) throw new Error(loaded.error.message);
    const started: JobEvent = { kind: 'agent-run-started', id: 'evt-start', occurredAt: '2026-11-27T10:00:00.000Z', jobId: job.id };
    const appended = await appendToJob(storage, job.id, loaded.value, [started]);
    expect(appended.ok && appended.value.status).toBe('running');
  });

  it('refuses a batch that would leave the log unreadable, and stores none of it', async () => {
    const storage = new MemoryAdapter();
    const { app } = await makeServer({ storage });
    const job = await newJob(app, [WORDING_1]);
    const loaded = await loadJob(storage, job.id);
    if (!loaded.ok) throw new Error(loaded.error.message);
    const started: JobEvent = { kind: 'agent-run-started', id: 'evt-start', occurredAt: '2026-11-27T10:00:00.000Z', jobId: job.id };
    const verdictOnNothing: JobEvent = {
      kind: 'verdict-recorded',
      id: 'evt-verdict',
      occurredAt: '2026-11-27T10:00:00.000Z',
      jobId: job.id,
      claimId: 'no-such-claim',
      verdict: { decision: 'accept', reviewerIdentity: 'officer-a', reason: null, selfReviewed: false, recordedAt: '2026-11-27T10:00:00.000Z' },
    };
    const appended = await appendToJob(storage, job.id, loaded.value, [started, verdictOnNothing]);
    expect(!appended.ok && appended.error.code).toBe('REPLAY_ERROR');
    expect(!appended.ok && appended.error.message).toContain('event 2 of 2');
    const read = await storage.readEvents(job.id);
    expect(read.ok && read.value.length).toBe(loaded.value.seq);
  });
});
