import { describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import type { ActingIdentity } from '@marrow/core';
import type { ServerEnv } from '../../src/job-store';
import { WORDING_1, WORDING_2, WORDING_3, call, makeServer, newJob } from '../support/http';
import { AGENT_IDENTITY, OTHER_REVIEWER, REVIEWER, VIEWER, falseEvidence, goodEvidence, stubApp } from '../support/stub-app';

const agent: ActingIdentity = { identity: AGENT_IDENTITY, role: 'agent' };

async function claimOn(
  app: Hono<ServerEnv>,
  jobId: string,
  criterionId: string,
  wording: string,
  as: ActingIdentity = agent,
  evidence = goodEvidence(),
): Promise<string> {
  const reply = await call(app, 'POST', `/jobs/${jobId}/claims`, {
    as,
    body: { criterionId, criterionWording: wording, evidence },
  });
  if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
  return reply.body.claimId;
}

describe('POST /jobs/:jobId/claims/:claimId/verdict', () => {
  it('records an accept and returns the full job state; the job is done only when every criterion is accepted', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const first = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    const second = await claimOn(app, job.id, job.criteria[1]!.id, WORDING_2);

    const one = await call(app, 'POST', `/jobs/${job.id}/claims/${first}/verdict`, {
      as: REVIEWER,
      body: { decision: 'accept', reason: 'Quote checked against page 2.' },
    });
    expect(one.status).toBe(200);
    expect(one.body.status).toBe('in_review');
    expect(one.body.criteria[0].satisfied).toBe(true);
    expect(one.body.criteria[0].claims[0].verdict).toMatchObject({
      decision: 'accept',
      reviewerIdentity: REVIEWER.identity,
      reason: 'Quote checked against page 2.',
      selfReviewed: false,
    });

    const two = await call(app, 'POST', `/jobs/${job.id}/claims/${second}/verdict`, {
      as: REVIEWER,
      body: { decision: 'accept' },
    });
    expect(two.body.status).toBe('done');
    expect(two.body.criteria[1].claims[0].verdict.reason).toBeNull();
  });

  it('records a return with its reason, and a new claim can follow', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const claimId = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    const returned = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, {
      as: REVIEWER,
      body: { decision: 'return', reason: 'The quote is from the draft, not the final report.' },
    });
    expect(returned.status).toBe(200);
    expect(returned.body.criteria[0].claims[0]).toMatchObject({
      status: 'returned',
      verdict: { decision: 'return', reason: 'The quote is from the draft, not the final report.' },
    });
    const again = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence('A passage from the final report.') },
    });
    expect(again.body.claimStatus).toBe('awaiting_review');
  });

  it('responds 403 SELF_REVIEW_FORBIDDEN when a person reviews their own claim, and refuses the agent first as the agent', async () => {
    const { app } = await makeServer({ appDef: stubApp({ gatePolicy: { allowedRoles: ['reviewer', 'agent'], allowSelfReview: false } }) });
    const job = await newJob(app);
    const byAgent = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    const agentReview = await call(app, 'POST', `/jobs/${job.id}/claims/${byAgent}/verdict`, {
      as: agent,
      body: { decision: 'accept' },
    });
    expect(agentReview.status).toBe(403);
    expect(agentReview.body.error.code).toBe('AGENT_IDENTITY_NOT_PERMITTED');

    const byPerson = await claimOn(app, job.id, job.criteria[1]!.id, WORDING_2, REVIEWER);
    const personReview = await call(app, 'POST', `/jobs/${job.id}/claims/${byPerson}/verdict`, {
      as: REVIEWER,
      body: { decision: 'accept' },
    });
    expect([personReview.status, personReview.body.error.code]).toEqual([403, 'SELF_REVIEW_FORBIDDEN']);

    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria.every((c: { claims: { verdict: unknown }[] }) => c.claims[0]!.verdict === null)).toBe(true);
  });

  it('responds 403 AGENT_IDENTITY_NOT_PERMITTED to the agent identity on someone else\'s claim, whatever role, case or spacing it sends', async () => {
    const { app } = await makeServer({ appDef: stubApp({ gatePolicy: { allowedRoles: ['reviewer', 'agent'], allowSelfReview: true } }) });
    const job = await newJob(app);
    const claimId = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1, REVIEWER);
    for (const as of [agent, { identity: AGENT_IDENTITY, role: 'reviewer' }, { identity: ` ${AGENT_IDENTITY.toUpperCase()} `, role: 'reviewer' }]) {
      const reply = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as, body: { decision: 'accept' } });
      expect([reply.status, reply.body.error.code], JSON.stringify(as)).toEqual([403, 'AGENT_IDENTITY_NOT_PERMITTED']);
      expect(reply.body.error.message).toMatch(/never records a verdict/);
    }
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria[0].claims[0].verdict).toBeNull();
    const person = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as: OTHER_REVIEWER, body: { decision: 'accept' } });
    expect(person.status).toBe(200);
  });

  it('counts a review by the submitter under another case or spacing as a self-review', async () => {
    const sameButWritten = { identity: ` ${REVIEWER.identity.toUpperCase()} `, role: 'reviewer' };
    const refusing = await makeServer({ appDef: stubApp({ gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: false } }) });
    const job = await newJob(refusing.app);
    const claimId = await claimOn(refusing.app, job.id, job.criteria[0]!.id, WORDING_1, REVIEWER);
    const refused = await call(refusing.app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as: sameButWritten, body: { decision: 'accept' } });
    expect([refused.status, refused.body.error.code]).toEqual([403, 'SELF_REVIEW_FORBIDDEN']);

    const allowing = await makeServer({ appDef: stubApp({ gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: true } }) });
    const other = await newJob(allowing.app);
    const otherClaim = await claimOn(allowing.app, other.id, other.criteria[0]!.id, WORDING_1, REVIEWER);
    const recorded = await call(allowing.app, 'POST', `/jobs/${other.id}/claims/${otherClaim}/verdict`, { as: sameButWritten, body: { decision: 'accept' } });
    expect(recorded.status).toBe(200);
    expect(recorded.body.criteria[0].claims[0].verdict).toMatchObject({ selfReviewed: true });
  });

  it('records a self-review with selfReviewed: true when the gate policy allows it', async () => {
    const { app } = await makeServer({ appDef: stubApp({ gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: true } }) });
    const job = await newJob(app);
    const claimId = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1, REVIEWER);
    const reply = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    expect(reply.status).toBe(200);
    expect(reply.body.criteria[0].claims[0].verdict).toMatchObject({ reviewerIdentity: REVIEWER.identity, selfReviewed: true });
  });

  it('responds 403 ROLE_NOT_PERMITTED for a role outside the gate policy, naming the allowed roles', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const claimId = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    const reply = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as: VIEWER, body: { decision: 'accept' } });
    expect(reply.status).toBe(403);
    expect(reply.body.error.code).toBe('ROLE_NOT_PERMITTED');
    expect(reply.body.error.message).toContain('"viewer" is not permitted to record verdicts');
    expect(reply.body.error.message).toContain('reviewer');
  });

  it('responds 400 IDENTITY_MISSING without an acting identity, or with one over 256 characters', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const claimId = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    for (const as of [{ identity: '', role: 'reviewer' }, { identity: 'r'.repeat(257), role: 'reviewer' }]) {
      const reply = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as, body: { decision: 'accept' } });
      expect([reply.status, reply.body.error.code]).toEqual([400, 'IDENTITY_MISSING']);
    }
    // With no header at all, the cross-site guard refuses the write first.
    const headerless = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { body: { decision: 'accept' } });
    expect([headerless.status, headerless.body.error.code]).toEqual([400, 'IDENTITY_HEADER_MISSING']);
  });

  it.each([
    [{ decision: 'return' }],
    [{ decision: 'return', reason: '' }],
    [{ decision: 'return', reason: '   ' }],
    [{ decision: 'return', reason: 'x'.repeat(1001) }],
    [{ decision: 'accept', reason: 'x'.repeat(1001) }],
    [{ decision: 'accept', reason: 12 }],
  ])('responds 400 VERDICT_REASON_INVALID to %j', async (body) => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const claimId = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    const reply = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as: REVIEWER, body });
    expect([reply.status, reply.body.error.code]).toEqual([400, 'VERDICT_REASON_INVALID']);
  });

  it('accepts reasons of exactly 1000 characters', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const a = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    const b = await claimOn(app, job.id, job.criteria[1]!.id, WORDING_2);
    const reason = 'x'.repeat(1000);
    expect((await call(app, 'POST', `/jobs/${job.id}/claims/${a}/verdict`, { as: REVIEWER, body: { decision: 'return', reason } })).status).toBe(200);
    expect((await call(app, 'POST', `/jobs/${job.id}/claims/${b}/verdict`, { as: REVIEWER, body: { decision: 'accept', reason } })).status).toBe(200);
  });

  it('responds 400 INVALID_REQUEST to a decision other than accept or return', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const claimId = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    for (const body of [{ decision: 'approve' }, {}, { decision: 'ACCEPT' }]) {
      const reply = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as: REVIEWER, body });
      expect([reply.status, reply.body.error.code]).toEqual([400, 'INVALID_REQUEST']);
    }
  });

  it('responds 409 CLAIM_ALREADY_DECIDED for a decided claim and CLAIM_NOT_AWAITING_REVIEW for a rejected or retired one', async () => {
    const { app } = await makeServer();
    const job = await newJob(app, [WORDING_1, WORDING_2, WORDING_3]);
    const decided = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    await call(app, 'POST', `/jobs/${job.id}/claims/${decided}/verdict`, { as: REVIEWER, body: { decision: 'return', reason: 'Wrong page.' } });
    const accepted = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    await call(app, 'POST', `/jobs/${job.id}/claims/${accepted}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    const rejected = await claimOn(app, job.id, job.criteria[2]!.id, WORDING_3, agent, falseEvidence());
    const retired = await claimOn(app, job.id, job.criteria[1]!.id, WORDING_2);
    await call(app, 'POST', `/jobs/${job.id}/criteria/${job.criteria[1]!.id}`, { as: REVIEWER, body: { newWording: 'Reworded.' } });

    for (const [claimId, status, code] of [
      [decided, 'returned', 'CLAIM_ALREADY_DECIDED'],
      [accepted, 'accepted', 'CLAIM_ALREADY_DECIDED'],
      [rejected, 'rejected by check', 'CLAIM_NOT_AWAITING_REVIEW'],
      [retired, 'retired', 'CLAIM_NOT_AWAITING_REVIEW'],
    ] as const) {
      const reply = await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as: OTHER_REVIEWER, body: { decision: 'accept' } });
      expect([reply.status, reply.body.error.code]).toEqual([409, code]);
      expect(reply.body.error.message).toContain(`This claim is ${status}`);
    }
  });

  it('responds 404 for an unknown job or claim', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const noJob = await call(app, 'POST', '/jobs/missing/claims/c/verdict', { as: REVIEWER, body: { decision: 'accept' } });
    expect([noJob.status, noJob.body.error.code]).toEqual([404, 'JOB_NOT_FOUND']);
    const noClaim = await call(app, 'POST', `/jobs/${job.id}/claims/missing-claim/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    expect([noClaim.status, noClaim.body.error.code]).toEqual([404, 'CLAIM_NOT_FOUND']);
    expect(noClaim.body.error.message).toContain('missing-claim');
  });

  it('responds 409 JOB_DONE to a verdict on a done job, even for a claim still awaiting review', async () => {
    const { app, storage } = await makeServer();
    const job = await newJob(app, [WORDING_1]);
    const first = await claimOn(app, job.id, job.criteria[0]!.id, WORDING_1);
    // The server now refuses a second claim while the first awaits review, so the spare claim is
    // written into the log directly, as a log stored before that rule can hold it.
    const spare = 'spare-claim';
    const read = await storage.readEvents(job.id);
    if (!read.ok) throw new Error(read.error.message);
    const at = '2026-11-01T00:00:00.000Z';
    const appended = await storage.appendBatch(
      job.id,
      [
        { kind: 'claim-submitted', id: 'spare-e1', occurredAt: at, jobId: job.id, claimId: spare, criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, submitterIdentity: AGENT_IDENTITY, evidence: goodEvidence(), expectedChecks: ['quote-present', 'quote-not-flagged'] },
        { kind: 'check-result-recorded', id: 'spare-e2', occurredAt: at, jobId: job.id, claimId: spare, checkResult: { checkName: 'quote-present', passed: true, reason: null } },
        { kind: 'check-result-recorded', id: 'spare-e3', occurredAt: at, jobId: job.id, claimId: spare, checkResult: { checkName: 'quote-not-flagged', passed: true, reason: null } },
      ],
      read.value.length,
    );
    expect(appended.ok).toBe(true);
    const done = await call(app, 'POST', `/jobs/${job.id}/claims/${first}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    expect(done.body.status).toBe('done');
    expect(done.body.criteria[0].claims[1].status).toBe('awaiting_review');
    const late = await call(app, 'POST', `/jobs/${job.id}/claims/${spare}/verdict`, { as: REVIEWER, body: { decision: 'return', reason: 'Late.' } });
    expect([late.status, late.body.error.code]).toEqual([409, 'JOB_DONE']);
  });
});
