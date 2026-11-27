import { describe, expect, it } from 'vitest';
import type { Check } from '@marrow/core';
import { MemoryAdapter } from '../../src/adapters/memory';
import { createApp } from '../../src/factory';
import { makeStaticIdentityProvider } from '../../src/identity';
import { WORDING_1, call, makeServer, newJob } from '../support/http';
import {
  AGENT_IDENTITY,
  OTHER_REVIEWER,
  REVIEWER,
  SEED_JOB_ID,
  VIEWER,
  falseEvidence,
  goodEvidence,
  quoteNotFlagged,
  quotePresent,
  stubApp,
} from '../support/stub-app';

const agent = { identity: 'outside-agent', role: 'agent' };

describe('POST /jobs/:jobId/claims', () => {
  it('runs the checks first and stores a passing claim as awaiting_review', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const criterion = job.criteria[0]!;
    const reply = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: criterion.id, criterionWording: criterion.wording, evidence: goodEvidence() },
    });
    expect(reply.status).toBe(201);
    expect(reply.body).toEqual({ claimId: expect.any(String), claimStatus: 'awaiting_review' });

    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    const claim = state.criteria[0].claims[0];
    expect(claim).toMatchObject({
      id: reply.body.claimId,
      submitterIdentity: 'outside-agent',
      evidence: goodEvidence(),
      expectedChecks: ['quote-present', 'quote-not-flagged'],
      checkResults: [
        { checkName: 'quote-present', passed: true, reason: null },
        { checkName: 'quote-not-flagged', passed: true, reason: null },
      ],
    });
    expect(state.status).toBe('in_review');
  });

  it('stores a claim whose evidence fails a check as rejected_by_check, with the reason', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: falseEvidence() },
    });
    expect(reply.status).toBe(201);
    expect(reply.body.claimStatus).toBe('rejected_by_check');
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria[0].claims[0].checkResults[1]).toEqual({
      checkName: 'quote-not-flagged',
      passed: false,
      reason: 'The quote is not in the document.',
    });
  });

  it('ignores check results sent by the client', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const forged = [
      { checkName: 'quote-present', passed: true, reason: null },
      { checkName: 'quote-not-flagged', passed: true, reason: null },
    ];
    const reply = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: {
        criterionId: job.criteria[0]!.id,
        criterionWording: WORDING_1,
        evidence: { ...falseEvidence(), checkResults: forged },
        checkResults: forged,
        status: 'accepted',
      },
    });
    expect(reply.body.claimStatus).toBe('rejected_by_check');
  });

  it('has no route that accepts check results, events or edits', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const claimed = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: falseEvidence() },
    });
    const claimPath = `/jobs/${job.id}/claims/${claimed.body.claimId}`;
    const result = { checkName: 'quote-not-flagged', passed: true, reason: null };
    for (const [method, path] of [
      ['POST', `${claimPath}/checks`],
      ['POST', `${claimPath}/check-results`],
      ['POST', `/jobs/${job.id}/check-results`],
      ['POST', `/jobs/${job.id}/events`],
      ['PUT', claimPath],
      ['PATCH', claimPath],
      ['DELETE', claimPath],
      ['DELETE', `/jobs/${job.id}`],
    ] as const) {
      const reply = await call(app, method, path, { as: REVIEWER, body: result });
      expect(reply.status, `${method} ${path}`).toBe(404);
    }
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria[0].claims[0].status).toBe('rejected_by_check');
  });

  it('records a check that throws as a failure', async () => {
    const crashing: Check = {
      name: 'crashes',
      run: () => {
        throw new Error('parser crashed');
      },
    };
    const { app } = await makeServer({ appDef: stubApp({ evidenceKinds: { 'quoted-passage': [quotePresent, crashing] } }) });
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    expect(reply.body.claimStatus).toBe('rejected_by_check');
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria[0].claims[0].checkResults[1].reason).toContain('parser crashed');
  });

  it('responds 409 WORDING_MISMATCH when the claim quotes other wording', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0]!.id, criterionWording: 'Something else.', evidence: goodEvidence() },
    });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('WORDING_MISMATCH');
    expect(reply.body.error.message).toMatch(/current wording/);
  });

  it('responds 404 for an unknown job or criterion', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const unknownJob = await call(app, 'POST', '/jobs/missing/claims', {
      as: agent,
      body: { criterionId: 'c', criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    expect([unknownJob.status, unknownJob.body.error.code]).toEqual([404, 'JOB_NOT_FOUND']);
    const unknownCriterion = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: 'missing-criterion', criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    expect([unknownCriterion.status, unknownCriterion.body.error.code]).toEqual([404, 'CRITERION_NOT_FOUND']);
    expect(unknownCriterion.body.error.message).toContain('missing-criterion');
  });

  it('responds 400 UNKNOWN_EVIDENCE_KIND, including for inherited names such as toString', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    for (const kind of ['screenshot', 'toString', '__proto__']) {
      const reply = await call(app, 'POST', `/jobs/${job.id}/claims`, {
        as: agent,
        body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: { evidenceKind: kind, payload: {} } },
      });
      expect([reply.status, reply.body.error.code]).toEqual([400, 'UNKNOWN_EVIDENCE_KIND']);
    }
  });

  it('responds 400 INVALID_REQUEST to a malformed body', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    for (const body of [null, {}, { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1 }, { criterionId: 7 }]) {
      const reply = await call(app, 'POST', `/jobs/${job.id}/claims`, { as: agent, body });
      expect([reply.status, reply.body.error.code]).toEqual([400, 'INVALID_REQUEST']);
    }
  });

  it('responds 400 IDENTITY_MISSING when no identity is acting, or it is too long', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const body = { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() };
    // With no header at all, the cross-site guard refuses the write first.
    const headerless = await call(app, 'POST', `/jobs/${job.id}/claims`, { body });
    expect([headerless.status, headerless.body.error.code]).toEqual([400, 'IDENTITY_HEADER_MISSING']);
    const none = await call(app, 'POST', `/jobs/${job.id}/claims`, { body, as: { identity: '', role: '' } });
    expect([none.status, none.body.error.code]).toEqual([400, 'IDENTITY_MISSING']);
    const long = await call(app, 'POST', `/jobs/${job.id}/claims`, { body, as: { identity: 'x'.repeat(257), role: 'agent' } });
    expect([long.status, long.body.error.code]).toEqual([400, 'IDENTITY_MISSING']);
    const longest = await call(app, 'POST', `/jobs/${job.id}/claims`, { body, as: { identity: 'x'.repeat(256), role: 'agent' } });
    expect(longest.status).toBe(201);
  });

  it('responds 400 IDENTITY_MISSING to an identity of format characters only, from an identity provider that allows one', async () => {
    for (const identity of ['\u200b', ' \u2060\ufeff ', '\u200e']) {
      const app = await createApp(new MemoryAdapter(), stubApp(), makeStaticIdentityProvider(identity, 'agent'));
      // The seed job, since this provider cannot create one: its second criterion has no claim yet.
      const body = { criterionId: 'seed-c2', criterionWording: 'The report lists every session.', evidence: goodEvidence() };
      const reply = await call(app, 'POST', `/jobs/${SEED_JOB_ID}/claims`, { body, as: { identity: 'sent-but-ignored', role: 'agent' } });
      expect([JSON.stringify(identity), reply.status, reply.body.error.code]).toEqual([JSON.stringify(identity), 400, 'IDENTITY_MISSING']);
    }
  });

  it('responds 409 CLAIM_PENDING while the criterion has a claim awaiting review, and CRITERION_SATISFIED once one is accepted', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const body = { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() };
    const first = await call(app, 'POST', `/jobs/${job.id}/claims`, { as: agent, body });
    expect(first.body.claimStatus).toBe('awaiting_review');

    const pending = await call(app, 'POST', `/jobs/${job.id}/claims`, { as: agent, body });
    expect([pending.status, pending.body.error.code]).toEqual([409, 'CLAIM_PENDING']);
    expect(pending.body.error.message).toContain(first.body.claimId);
    expect(pending.body.error.message).toMatch(/Wait for a person to accept or return that claim/);

    await call(app, 'POST', `/jobs/${job.id}/claims/${first.body.claimId}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    const satisfied = await call(app, 'POST', `/jobs/${job.id}/claims`, { as: agent, body });
    expect([satisfied.status, satisfied.body.error.code]).toEqual([409, 'CRITERION_SATISFIED']);

    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.status).toBe('in_review');
    expect(state.criteria[0].claims).toHaveLength(1);
  });

  it('responds 409 JOB_DONE once every criterion is accepted', async () => {
    const { app } = await makeServer();
    const job = await newJob(app, [WORDING_1]);
    const claimed = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: { identity: AGENT_IDENTITY, role: 'agent' },
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    const accepted = await call(app, 'POST', `/jobs/${job.id}/claims/${claimed.body.claimId}/verdict`, {
      as: OTHER_REVIEWER,
      body: { decision: 'accept' },
    });
    expect(accepted.body.status).toBe('done');
    const late = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    expect([late.status, late.body.error.code]).toEqual([409, 'JOB_DONE']);
  });
});

describe('claims on a criterion with a rule', () => {
  const twoKinds = () =>
    stubApp({ evidenceKinds: { 'quoted-passage': [quotePresent, quoteNotFlagged], 'page-count': [quotePresent] } });
  const rule = { evidenceKind: 'quoted-passage', params: { section: 'Summary' } };

  async function ruledJob(app: Awaited<ReturnType<typeof makeServer>>['app']) {
    const created = await call(app, 'POST', '/jobs', {
      as: REVIEWER,
      body: { spec: { title: 'Ruled', fields: { programme: 'P' } }, criteria: [{ wording: WORDING_1, rule }] },
    });
    return (await call(app, 'GET', `/jobs/${created.body.jobId}`)).body;
  }

  it('responds 400 EVIDENCE_KIND_NOT_ALLOWED to evidence of another registered kind, and stores nothing', async () => {
    const { app } = await makeServer({ appDef: twoKinds() });
    const job = await ruledJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0].id, criterionWording: WORDING_1, evidence: { evidenceKind: 'page-count', payload: { quote: 'Twelve pages.' } } },
    });
    expect([reply.status, reply.body.error.code]).toEqual([400, 'EVIDENCE_KIND_NOT_ALLOWED']);
    expect(reply.body.error.message).toContain('"quoted-passage"');
    expect((await call(app, 'GET', `/jobs/${job.id}`)).body.criteria[0].claims).toEqual([]);

    const right = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0].id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    expect(right.status).toBe(201);
  });

  it('keeps the rule when the criterion is reworded', async () => {
    const { app } = await makeServer({ appDef: twoKinds() });
    const job = await ruledJob(app);
    await call(app, 'POST', `/jobs/${job.id}/criteria/${job.criteria[0].id}`, { as: REVIEWER, body: { newWording: 'Reworded.' } });
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect([state.criteria[0].wording, state.criteria[0].rule]).toEqual(['Reworded.', rule]);
  });

  it('runs the checks with the criterion, so a check can read its rule', async () => {
    let section: unknown;
    const readsRule: Check = {
      name: 'reads-rule',
      run: (_evidence, _snapshot, criterion) => {
        section = criterion.rule?.params['section'];
        return { checkName: 'reads-rule', passed: true, reason: null };
      },
    };
    const { app } = await makeServer({ appDef: stubApp({ evidenceKinds: { 'quoted-passage': [quoteNotFlagged, readsRule] } }) });
    const job = await ruledJob(app);
    await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0].id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    expect(section).toBe('Summary');
  });
});

describe('POST /jobs/:jobId/criteria/:criterionId', () => {
  it('changes the wording, retires earlier claims, and requires the new wording from then on', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const criterion = job.criteria[0]!;
    await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: criterion.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    const changed = await call(app, 'POST', `/jobs/${job.id}/criteria/${criterion.id}`, {
      as: REVIEWER,
      body: { newWording: 'The report has an executive summary.' },
    });
    expect(changed).toEqual({ status: 200, body: { criterionId: criterion.id } });

    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria[0].wording).toBe('The report has an executive summary.');
    expect(state.criteria[0].claims[0].status).toBe('retired');

    const old = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: criterion.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    expect([old.status, old.body.error.code]).toEqual([409, 'WORDING_MISMATCH']);
    const fresh = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: criterion.id, criterionWording: 'The report has an executive summary.', evidence: goodEvidence() },
    });
    expect(fresh.body.claimStatus).toBe('awaiting_review');
  });

  it('responds 404 for an unknown job or criterion, and 400 for a blank wording', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const missingJob = await call(app, 'POST', '/jobs/missing/criteria/c1', { as: REVIEWER, body: { newWording: 'New.' } });
    expect([missingJob.status, missingJob.body.error.code]).toEqual([404, 'JOB_NOT_FOUND']);
    const missingCriterion = await call(app, 'POST', `/jobs/${job.id}/criteria/nope`, { as: REVIEWER, body: { newWording: 'New.' } });
    expect([missingCriterion.status, missingCriterion.body.error.code]).toEqual([404, 'CRITERION_NOT_FOUND']);
    const blank = await call(app, 'POST', `/jobs/${job.id}/criteria/${job.criteria[0]!.id}`, { as: REVIEWER, body: { newWording: ' ' } });
    expect([blank.status, blank.body.error.code]).toEqual([400, 'INVALID_REQUEST']);
  });

  it('records who changed the wording', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const criterion = job.criteria[0]!;
    expect(criterion.changedBy).toBeNull();
    await call(app, 'POST', `/jobs/${job.id}/criteria/${criterion.id}`, { as: OTHER_REVIEWER, body: { newWording: 'Reworded.' } });
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria[0].changedBy).toBe(OTHER_REVIEWER.identity);
    expect(state.createdBy).toBe(REVIEWER.identity);
  });

  it.each([
    ['a blank identity', { identity: ' ', role: 'reviewer' }, 400, 'IDENTITY_MISSING'],
    ['the agent identity in a reviewing role', { identity: AGENT_IDENTITY, role: 'reviewer' }, 403, 'AGENT_IDENTITY_NOT_PERMITTED'],
    ['the agent identity in the agent role', { identity: AGENT_IDENTITY.toUpperCase(), role: 'agent' }, 403, 'AGENT_IDENTITY_NOT_PERMITTED'],
    ['a role the gate policy does not allow', VIEWER, 403, 'ROLE_NOT_PERMITTED'],
  ])('refuses %s and leaves the wording as it was', async (_label, as, status, code) => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const criterion = job.criteria[0]!;
    const reply = await call(app, 'POST', `/jobs/${job.id}/criteria/${criterion.id}`, { as, body: { newWording: 'Reworded.' } });
    expect([reply.status, reply.body.error.code]).toEqual([status, code]);
    expect((await call(app, 'GET', `/jobs/${job.id}`)).body.criteria[0].wording).toBe(WORDING_1);
  });

  it('responds 409 JOB_DONE on a done job', async () => {
    const { app } = await makeServer();
    const job = await newJob(app, [WORDING_1]);
    const claimed = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: agent,
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    await call(app, 'POST', `/jobs/${job.id}/claims/${claimed.body.claimId}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    const reply = await call(app, 'POST', `/jobs/${job.id}/criteria/${job.criteria[0]!.id}`, { as: REVIEWER, body: { newWording: 'New.' } });
    expect([reply.status, reply.body.error.code]).toEqual([409, 'JOB_DONE']);
  });
});
