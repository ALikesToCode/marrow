import { describe, expect, it } from 'vitest';
import type { AppError, Id, JobEvent, Result } from '@marrow/core';
import { MemoryAdapter } from '../../src/adapters/memory';
import { MAX_WRITE_ATTEMPTS } from '../../src/job-store';
import { WORDING_1, WORDING_2, WORDING_3, call, makeServer, newJob } from '../support/http';
import { REVIEWER, goodEvidence } from '../support/stub-app';

/**
 * Memory storage that lets a test slip a competing write in just before an append, the way a
 * second request would. The competing event changes a criterion to the same wording, which is a
 * valid event that leaves the job's meaning unchanged.
 */
class RacingStorage extends MemoryAdapter {
  racesLeft = 0;
  alwaysConflict = false;
  appendCalls = 0;

  override async appendBatch(jobId: Id, events: JobEvent[], expectedSeq: number): Promise<Result<void, AppError>> {
    this.appendCalls += 1;
    if (this.alwaysConflict) {
      return { ok: false, error: { code: 'CONFLICT', message: 'someone else wrote first' } };
    }
    if (this.racesLeft > 0 && expectedSeq > 0) {
      this.racesLeft -= 1;
      const read = await this.readEvents(jobId);
      const first = read.ok ? read.value[0] : undefined;
      if (first?.kind === 'spec-created' && first.criteria[0] !== undefined) {
        const { id, wording } = first.criteria[0];
        await super.appendBatch(
          jobId,
          [
            {
              kind: 'criterion-changed',
              id: `competing-${this.appendCalls}`,
              occurredAt: '2026-11-01T00:00:00.000Z',
              jobId,
              criterionId: id,
              previousWording: wording,
              newWording: wording,
            },
          ],
          expectedSeq,
        );
      }
    }
    return super.appendBatch(jobId, events, expectedSeq);
  }
}

describe('CONFLICT retry', () => {
  it('re-reads and retries a claim after another write lands first, keeping both writes', async () => {
    const storage = new RacingStorage();
    const { app } = await makeServer({ storage });
    const job = await newJob(app, [WORDING_1]);
    storage.racesLeft = MAX_WRITE_ATTEMPTS - 1;
    storage.appendCalls = 0;

    const reply = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: { identity: 'outside-agent', role: 'agent' },
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    expect(reply.status).toBe(201);
    expect(reply.body.claimStatus).toBe('awaiting_review');
    const events = await storage.readEvents(job.id);
    expect(events.ok && events.value.map((e) => e.kind)).toEqual([
      'spec-created',
      'criterion-changed',
      'criterion-changed',
      'criterion-changed',
      'claim-submitted',
      'check-result-recorded',
      'check-result-recorded',
    ]);
  });

  it(`responds 409 CONFLICT after ${MAX_WRITE_ATTEMPTS} attempts that all conflict, for every write route`, async () => {
    const storage = new RacingStorage();
    const { app } = await makeServer({ storage });
    const job = await newJob(app, [WORDING_1, WORDING_2]);
    const claimed = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: { identity: 'outside-agent', role: 'agent' },
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    storage.alwaysConflict = true;

    const writes = [
      () => call(app, 'POST', '/jobs', { as: REVIEWER, body: { spec: { title: 'T', fields: { programme: 'P' } }, criteria: ['C'] } }),
      () =>
        call(app, 'POST', `/jobs/${job.id}/claims`, {
          as: { identity: 'outside-agent', role: 'agent' },
          body: { criterionId: job.criteria[1]!.id, criterionWording: WORDING_2, evidence: goodEvidence() },
        }),
      () => call(app, 'POST', `/jobs/${job.id}/claims/${claimed.body.claimId}/verdict`, { as: REVIEWER, body: { decision: 'accept' } }),
      () => call(app, 'POST', `/jobs/${job.id}/criteria/${job.criteria[0]!.id}`, { as: REVIEWER, body: { newWording: 'New.' } }),
      () => call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER }),
    ];
    for (const write of writes) {
      storage.appendCalls = 0;
      const reply = await write();
      expect(reply.status).toBe(409);
      expect(reply.body.error.code).toBe('CONFLICT');
      expect(reply.body.error.message).toMatch(/Reload the job and try again/);
      expect(storage.appendCalls).toBe(MAX_WRITE_ATTEMPTS);
    }
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria[0].claims).toHaveLength(1);
  });

  it('stores every one of three claims submitted at the same moment on different criteria', async () => {
    const { app, storage } = await makeServer();
    const job = await newJob(app, [WORDING_1, WORDING_2, WORDING_3]);
    const submit = (identity: string, index: number) =>
      call(app, 'POST', `/jobs/${job.id}/claims`, {
        as: { identity, role: 'agent' },
        body: { criterionId: job.criteria[index]!.id, criterionWording: job.criteria[index]!.wording, evidence: goodEvidence() },
      });
    const replies = await Promise.all([submit('agent-one', 0), submit('agent-two', 1), submit('agent-three', 2)]);
    expect(replies.map((r) => r.status)).toEqual([201, 201, 201]);
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria.map((c: { claims: { submitterIdentity: string }[] }) => c.claims.map((claim) => claim.submitterIdentity))).toEqual([
      ['agent-one'],
      ['agent-two'],
      ['agent-three'],
    ]);
    const events = await storage.readEvents(job.id);
    expect(events.ok && events.value.length).toBe(1 + 3 * 3);
  });

  it('stores one of three claims submitted at the same moment on one criterion, and refuses the others', async () => {
    const { app } = await makeServer();
    const job = await newJob(app, [WORDING_1]);
    const submit = (identity: string) =>
      call(app, 'POST', `/jobs/${job.id}/claims`, {
        as: { identity, role: 'agent' },
        body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() },
      });
    const replies = await Promise.all([submit('agent-one'), submit('agent-two'), submit('agent-three')]);
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(replies.filter((r) => r.status === 409).map((r) => r.body.error.code)).toEqual(['CLAIM_PENDING', 'CLAIM_PENDING']);
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria[0].claims).toHaveLength(1);
  });
});
