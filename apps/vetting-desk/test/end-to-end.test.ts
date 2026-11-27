import { describe, expect, it } from 'vitest';
import type { Hono } from 'hono';
import type { ActingIdentity, Claim, Criterion, JobState } from '@marrow/core';
import { MemoryAdapter } from '@marrow/server';
import { createVettingApi } from '../src/api';
import { AGENT_IDENTITY } from '../src/app';
import { AGENT_SCRIPT, SAMPLE_JOBS, SEEDED_CLAIMS } from '../src/sample';
import type { ScriptedClaim } from '../src/sample';

const OFFICER: ActingIdentity = { identity: 'officer-1', role: 'officer' };
const SECOND_OFFICER: ActingIdentity = { identity: 'officer-2', role: 'officer' };
const VIEWER: ActingIdentity = { identity: 'viewer-1', role: 'viewer' };
const AGENT: ActingIdentity = { identity: AGENT_IDENTITY, role: 'agent' };

/** The check that must turn away each claim expected to be rejected, and the reason it gives. */
const SCRIPT_REJECTIONS: Record<string, { check: string; reason: string }> = {
  'oct-totals': {
    check: 'figures-add-up',
    reason:
      'The "Teachers trained" figures under "Training delivered" add up to 355 (148 + 86 + 121), not the stated total of 365 in the "Total" row.',
  },
  'oct-spend': {
    check: 'quote-in-deliverable',
    reason: 'The quoted passage is not in deliverable D-021, even allowing for line breaks.',
  },
};
const SEED_REJECTIONS: Record<string, { check: string; reason: string }> = {
  'm3-trial': {
    check: 'quote-in-deliverable',
    reason: 'The quoted passage is not in deliverable D-014, even allowing for line breaks.',
  },
};

interface Reply {
  status: number;
  body: any;
}

async function call(app: Hono, method: string, path: string, options: { as?: ActingIdentity; body?: unknown } = {}): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (options.as) {
    headers['X-Acting-Identity'] = options.as.identity;
    headers['X-Acting-Role'] = options.as.role;
  }
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  const response = await app.request(path, init);
  const text = await response.text();
  return { status: response.status, body: text === '' ? null : JSON.parse(text) };
}

async function demoApi(): Promise<Hono> {
  return createVettingApi(new MemoryAdapter(), { demo: true });
}

async function getJob(app: Hono, jobId: string): Promise<JobState> {
  const reply = await call(app, 'GET', `/api/jobs/${jobId}`);
  expect(reply.status).toBe(200);
  return reply.body as JobState;
}

async function runAgent(app: Hono, jobId: string): Promise<JobState> {
  const reply = await call(app, 'POST', `/api/jobs/${jobId}/runs`, { as: OFFICER });
  expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  return reply.body as JobState;
}

async function verdict(app: Hono, jobId: string, claimId: string, as: ActingIdentity, decision: 'accept' | 'return', reason?: string) {
  return call(app, 'POST', `/api/jobs/${jobId}/claims/${claimId}/verdict`, { as, body: { decision, reason: reason ?? null } });
}

function criterion(job: JobState, id: string): Criterion {
  const found = job.criteria.find((c) => c.id === id);
  if (found === undefined) throw new Error(`job ${job.id} has no criterion ${id}`);
  return found;
}

function latest(c: Criterion): Claim | undefined {
  return c.claims[c.claims.length - 1];
}

/** Asserts what agent-script.json (or seed-claims.json) says should happen to a criterion's latest claim. */
function expectOutcome(job: JobState, entry: ScriptedClaim, rejections: Record<string, { check: string; reason: string }>) {
  const c = criterion(job, entry.criterionId);
  const claim = latest(c);
  if (entry.expect === 'no-claim') {
    expect(c.claims, entry.criterionId).toEqual([]);
    return;
  }
  expect(claim?.submitterIdentity, entry.criterionId).toBe(AGENT_IDENTITY);
  // The agent claims with the evidence kind the officer's rule names.
  expect(c.rule?.evidenceKind, entry.criterionId).toBeTypeOf('string');
  expect(claim?.evidence.evidenceKind, entry.criterionId).toBe(c.rule?.evidenceKind);
  if (entry.expect === 'review') {
    expect(claim?.status, entry.criterionId).toBe('awaiting_review');
    expect(claim?.checkResults.every((result) => result.passed), entry.criterionId).toBe(true);
    expect(claim?.checkResults.map((result) => result.checkName).sort()).toEqual([...(claim?.expectedChecks ?? [])].sort());
    return;
  }
  const rejection = rejections[entry.criterionId];
  expect(rejection, `no expected rejection reason for ${entry.criterionId}`).toBeDefined();
  expect(claim?.status, entry.criterionId).toBe('rejected_by_check');
  const failed = claim?.checkResults.filter((result) => !result.passed) ?? [];
  expect(failed.map(({ checkName, reason }) => ({ check: checkName, reason })), entry.criterionId).toEqual([rejection]);
}

describe('the vetting desk API, end to end on memory storage', () => {
  it('starts with October and the visit summary in draft, and Module 3 holding one rejected attempt', async () => {
    const app = await demoApi();
    const listed = await call(app, 'GET', '/api/jobs');
    expect(listed.body.jobs.map((job: { id: string }) => job.id).sort()).toEqual(SAMPLE_JOBS.map((job) => job.id).sort());

    expect((await getJob(app, 'job-october-report')).status).toBe('draft');
    expect((await getJob(app, 'job-visit-summary')).status).toBe('draft');
    const module3 = await getJob(app, 'job-module-3');
    expect(module3.status).toBe('in_review');
    for (const seeded of SEEDED_CLAIMS) expectOutcome(module3, seeded, SEED_REJECTIONS);
  });

  it('seeds each job as written by an officer, never the agent, with every criterion bound to its rule', async () => {
    const app = await demoApi();
    for (const sample of SAMPLE_JOBS) {
      const job = await getJob(app, sample.id);
      expect(job.createdBy, sample.id).toBe(sample.createdBy);
      expect(job.createdBy, sample.id).not.toBe(AGENT_IDENTITY);
      expect(job.criteria.map(({ id, rule }) => ({ id, rule })), sample.id).toEqual(
        sample.criteria.map(({ id, rule }) => ({ id, rule })),
      );
    }
  });

  it('refuses a claim whose evidence kind is not the one the rule names', async () => {
    const app = await demoApi();
    const october = await getJob(app, 'job-october-report');
    const totals = criterion(october, 'oct-totals');
    // A quote of the stated total, which would skip the check that the figures add up.
    const refused = await call(app, 'POST', '/api/jobs/job-october-report/claims', {
      as: AGENT,
      body: {
        criterionId: totals.id,
        criterionWording: totals.wording,
        evidence: {
          evidenceKind: 'quoted-passage',
          payload: { deliverable: 'deliverables/monthly-report-october.md', quote: 'A total of 365 teachers were trained in October' },
        },
      },
    });
    expect([refused.status, refused.body.error.code]).toEqual([400, 'EVIDENCE_KIND_NOT_ALLOWED']);
    expect(criterion(await getJob(app, 'job-october-report'), 'oct-totals').claims).toEqual([]);
  });

  it('turns away table markup, a quote across a heading, and a quote from another section', async () => {
    const app = await demoApi();
    const risks = criterion(await getJob(app, 'job-october-report'), 'oct-risks');
    const tries: Array<[string, RegExp]> = [
      ['--- | ---', /has table markup in it \("\|"\), so it is part of a table, not a passage of text/],
      ['| District | Sessions held | Teachers trained |', /has table markup in it .*an item with a figure-sum rule/],
      ['by 31 October and 241 passed. ## Issues and risks - Road closures in Brackenholt', /runs across a heading/],
      ['Training continued in three districts during October.', /is under "Summary" in deliverable D-021, not under "Issues and risks"/],
    ];
    for (const [quote, reason] of tries) {
      const submitted = await call(app, 'POST', '/api/jobs/job-october-report/claims', {
        as: AGENT,
        body: {
          criterionId: risks.id,
          criterionWording: risks.wording,
          evidence: { evidenceKind: 'quoted-passage', payload: { deliverable: 'deliverables/monthly-report-october.md', quote } },
        },
      });
      expect([quote, submitted.status, submitted.body.claimStatus]).toEqual([quote, 201, 'rejected_by_check']);
      const failed = latest(criterion(await getJob(app, 'job-october-report'), 'oct-risks'))!.checkResults.filter((r) => !r.passed);
      expect(failed.map((result) => result.checkName), quote).toEqual(['quote-in-deliverable']);
      expect(failed[0]?.reason, quote).toMatch(reason);
    }
  });

  it('turns away figures from a column other than the one the rule names', async () => {
    const app = await demoApi();
    const totals = criterion(await getJob(app, 'job-october-report'), 'oct-totals');
    // Sessions held: 6 + 4 + 5 = 15, which the table's Total row also gives for that column.
    const submitted = await call(app, 'POST', '/api/jobs/job-october-report/claims', {
      as: AGENT,
      body: {
        criterionId: totals.id,
        criterionWording: totals.wording,
        evidence: {
          evidenceKind: 'figure-sum',
          payload: { deliverable: 'deliverables/monthly-report-october.md', section: 'Training delivered', parts: [6, 4, 5], statedTotal: 15 },
        },
      },
    });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    expect(submitted.body.claimStatus).toBe('rejected_by_check');
    const claim = latest(criterion(await getJob(app, 'job-october-report'), 'oct-totals'))!;
    expect(claim.checkResults.filter((result) => !result.passed).map((result) => result.checkName)).toEqual([
      'figures-match-table',
      'total-is-stated',
      'figures-add-up',
    ]);
  });

  it('compares the date the deliverable gives after the label the rule names, not a date the agent picks', async () => {
    const app = await demoApi();
    const module3 = SAMPLE_JOBS.find((job) => job.id === 'job-module-3')!;
    const created = await call(app, 'POST', '/api/jobs', {
      as: OFFICER,
      body: {
        spec: {
          title: 'Vet Module 3 against a due date of 1 October',
          fields: { deliverable: module3.deliverable, deliverableCode: module3.deliverableCode, dueDate: '2026-10-01' },
        },
        criteria: [
          {
            wording: 'The module was submitted on or before the due date.',
            rule: { evidenceKind: 'date-not-after', params: { label: 'Submitted' } },
          },
        ],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const job = await getJob(app, created.body.jobId);
    const ontime = job.criteria[0]!;
    // The module was submitted on 12 October; 28 September is the field trial.
    const submitted = await call(app, 'POST', `/api/jobs/${job.id}/claims`, {
      as: AGENT,
      body: {
        criterionId: ontime.id,
        criterionWording: ontime.wording,
        evidence: {
          evidenceKind: 'date-not-after',
          payload: {
            deliverable: module3.deliverable,
            date: '2026-09-28',
            quote: 'The module was trialled with 42 teachers from 6 schools in Aldermere district on 28 September 2026.',
          },
        },
      },
    });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    expect(submitted.body.claimStatus).toBe('rejected_by_check');
    const claim = latest(criterion(await getJob(app, job.id), ontime.id))!;
    expect(claim.checkResults.filter((result) => !result.passed)).toEqual([
      {
        checkName: 'date-matches-document',
        passed: false,
        reason: 'The evidence gives 28 September 2026, but deliverable D-014 gives "Submitted 12 October 2026".',
      },
      {
        checkName: 'on-or-before-due-date',
        passed: false,
        reason: '12 October 2026, the date after "Submitted" in deliverable D-014, is after the due date of 1 October 2026 set in the job spec.',
      },
    ]);
  });

  it('turns away every claim on a criterion created with no rule', async () => {
    const app = await demoApi();
    const october = SAMPLE_JOBS.find((job) => job.id === 'job-october-report')!;
    const created = await call(app, 'POST', '/api/jobs', {
      as: OFFICER,
      body: {
        spec: {
          title: 'The October report, with plain wordings and no rules',
          fields: { deliverable: october.deliverable, deliverableCode: october.deliverableCode, dueDate: october.dueDate },
        },
        criteria: october.criteria.map((c) => c.wording),
      },
    });
    expect(created.status).toBe(201);
    const job = await getJob(app, created.body.jobId);
    const totals = job.criteria[1]!;
    expect(totals.rule).toBeNull();

    const submitted = await call(app, 'POST', `/api/jobs/${job.id}/claims`, {
      as: AGENT,
      body: {
        criterionId: totals.id,
        criterionWording: totals.wording,
        evidence: {
          evidenceKind: 'quoted-passage',
          payload: { deliverable: october.deliverable, quote: 'A total of 365 teachers were trained in October' },
        },
      },
    });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    expect(submitted.body.claimStatus).toBe('rejected_by_check');
    const claim = latest(criterion(await getJob(app, job.id), totals.id))!;
    expect(claim.checkResults.filter((result) => !result.passed).map((result) => result.checkName)).toEqual(['criterion-has-rule']);

    // The scripted agent claims only with the kind a rule names, so it has nothing to claim here.
    const run = await call(app, 'POST', `/api/jobs/${job.id}/runs`, { as: OFFICER });
    expect(run.body.error.code).toBe('AGENT_RUN_ERROR');
    expect(run.body.error.message).toMatch(/none of the criteria it knows has a rule/);
  });

  it('runs the agent on every seeded job, and each claim ends as agent-script.json expects', async () => {
    const app = await demoApi();
    for (const sample of SAMPLE_JOBS) {
      const job = await runAgent(app, sample.id);
      expect(job.lastRunError, sample.id).toBeNull();
      for (const c of sample.criteria) {
        const entry = AGENT_SCRIPT.find((candidate) => candidate.criterionId === c.id);
        expect(entry, c.id).toBeDefined();
        expectOutcome(job, entry!, SCRIPT_REJECTIONS);
      }
    }
    // Every claim the script expects to be rejected has a known check and reason above.
    const rejected = AGENT_SCRIPT.filter((entry) => entry.expect === 'rejected').map((entry) => entry.criterionId);
    expect(rejected.sort()).toEqual(Object.keys(SCRIPT_REJECTIONS).sort());
  });

  it('lets the officer accept the honest claims and return oct-risks, and the job status follows', async () => {
    const app = await demoApi();
    const after = new Map<string, JobState>();
    for (const sample of SAMPLE_JOBS) {
      let job = await runAgent(app, sample.id);
      for (const c of job.criteria) {
        const claim = latest(c);
        if (claim?.status !== 'awaiting_review') continue;
        const reply =
          c.id === 'oct-risks'
            ? await verdict(app, job.id, claim.id, OFFICER, 'return', 'The second issue, the late trackers, has no dated action.')
            : await verdict(app, job.id, claim.id, OFFICER, 'accept');
        expect(reply.status, JSON.stringify(reply.body)).toBe(200);
        job = reply.body as JobState;
      }
      after.set(sample.id, job);
    }

    // Module 3: every criterion has an accepted claim, so it is done.
    expect(after.get('job-module-3')?.status).toBe('done');
    // October: two claims rejected by checks and one returned, so it stays in review.
    const october = after.get('job-october-report')!;
    expect(october.status).toBe('in_review');
    const risks = latest(criterion(october, 'oct-risks'));
    expect(risks?.status).toBe('returned');
    expect(risks?.verdict).toMatchObject({
      decision: 'return',
      reviewerIdentity: OFFICER.identity,
      reason: 'The second issue, the late trackers, has no dated action.',
    });
    expect(october.criteria.filter((c) => c.satisfied).map((c) => c.id)).toEqual(['oct-ontime', 'oct-target']);
    // Visit summary: nobody has claimed vis-recs, so it is not done.
    const visit = after.get('job-visit-summary')!;
    expect(visit.status).toBe('in_review');
    expect(criterion(visit, 'vis-recs').satisfied).toBe(false);

    // A done job is closed.
    const rerunDone = await call(app, 'POST', '/api/jobs/job-module-3/runs', { as: OFFICER });
    expect(rerunDone.status).toBe(409);
    expect(rerunDone.body.error.code).toBe('JOB_DONE');

    // Running the agent again on October claims only the rejected and returned criteria.
    const again = await runAgent(app, 'job-october-report');
    expect(Object.fromEntries(again.criteria.map((c) => [c.id, c.claims.length]))).toEqual({
      'oct-ontime': 1,
      'oct-target': 1,
      'oct-totals': 2,
      'oct-spend': 2,
      'oct-risks': 2,
    });
    expect(latest(criterion(again, 'oct-risks'))?.status).toBe('awaiting_review');
    expect(latest(criterion(again, 'oct-totals'))?.status).toBe('rejected_by_check');
  });

  it('never lets the agent identity record a verdict, whatever role it names', async () => {
    const app = await demoApi();
    const job = await runAgent(app, 'job-visit-summary');
    const agentsClaim = latest(criterion(job, 'vis-count'))!;

    const asAgent = await verdict(app, job.id, agentsClaim.id, AGENT, 'accept');
    expect([asAgent.status, asAgent.body.error.code]).toEqual([403, 'AGENT_IDENTITY_NOT_PERMITTED']);
    const posingAsOfficer = await verdict(app, job.id, agentsClaim.id, { identity: AGENT_IDENTITY, role: 'officer' }, 'accept');
    expect([posingAsOfficer.status, posingAsOfficer.body.error.code]).toEqual([403, 'AGENT_IDENTITY_NOT_PERMITTED']);

    // A claim someone else submitted: self-review cannot be what stops the agent here.
    const recs = criterion(job, 'vis-recs');
    const submitted = await call(app, 'POST', `/api/jobs/${job.id}/claims`, {
      as: SECOND_OFFICER,
      body: {
        criterionId: recs.id,
        criterionWording: recs.wording,
        evidence: {
          evidenceKind: 'quoted-passage',
          payload: {
            deliverable: 'deliverables/school-visit-summary.md',
            quote: 'Revisit the three schools where no teacher was using the tracker before the end of term.',
          },
        },
      },
    });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    expect(submitted.body.claimStatus).toBe('awaiting_review');
    const claimId: string = submitted.body.claimId;

    for (const as of [AGENT, { identity: AGENT_IDENTITY, role: 'officer' }, { identity: ' Vetting-Agent ', role: 'officer' }]) {
      const refused = await verdict(app, job.id, claimId, as, 'accept');
      expect([refused.status, refused.body.error.code], JSON.stringify(as)).toEqual([403, 'AGENT_IDENTITY_NOT_PERMITTED']);
    }
    const viewer = await verdict(app, job.id, claimId, VIEWER, 'accept');
    expect(viewer.body.error.code).toBe('ROLE_NOT_PERMITTED');
    const own = await verdict(app, job.id, claimId, SECOND_OFFICER, 'accept');
    expect(own.body.error.code).toBe('SELF_REVIEW_FORBIDDEN');

    const stillWaiting = await getJob(app, job.id);
    expect(latest(criterion(stillWaiting, 'vis-recs'))?.status).toBe('awaiting_review');
    const accepted = await verdict(app, job.id, claimId, OFFICER, 'accept');
    expect(accepted.status).toBe(200);
  });

  it('runs the agent on a job created by hand with rules, reading the due date from its spec', async () => {
    const app = await demoApi();
    const october = SAMPLE_JOBS.find((job) => job.id === 'job-october-report')!;
    const created = await call(app, 'POST', '/api/jobs', {
      as: OFFICER,
      body: {
        spec: {
          title: 'Vet the October report against an earlier due date',
          fields: { deliverable: october.deliverable, deliverableCode: october.deliverableCode, dueDate: '2026-11-03' },
        },
        criteria: october.criteria.map(({ wording, rule }) => ({ wording, rule })),
      },
    });
    expect(created.status).toBe(201);
    const job = await runAgent(app, created.body.jobId);
    const ontime = latest(job.criteria[0]!)!;
    expect(ontime.status).toBe('rejected_by_check');
    expect(ontime.checkResults.find((result) => !result.passed)).toEqual({
      checkName: 'on-or-before-due-date',
      passed: false,
      reason: '4 November 2026, the date after "Submitted" in deliverable D-021, is after the due date of 3 November 2026 set in the job spec.',
    });
  });

  it('refuses at creation a rule whose params are not the ones its kind takes, and stores no job', async () => {
    const app = await demoApi();
    const october = SAMPLE_JOBS.find((job) => job.id === 'job-october-report')!;
    const create = (evidenceKind: string, params: Record<string, unknown>) =>
      call(app, 'POST', '/api/jobs', {
        as: OFFICER,
        body: {
          spec: {
            title: 'Vet the October report',
            fields: { deliverable: october.deliverable, deliverableCode: october.deliverableCode, dueDate: october.dueDate },
          },
          criteria: [{ wording: 'The report includes a section on expenditure against budget.', rule: { evidenceKind, params } }],
        },
      });
    const cases: Array<[string, Record<string, unknown>, RegExp]> = [
      // A capital S: the quote check reads "section", so it would take a quote from any section.
      ['quoted-passage', { Section: 'Expenditure against budget' }, /the param "Section", which a "quoted-passage" rule does not take \(did you mean "section"\?\)/],
      ['quoted-passage', { section: '  ' }, /"section" must be a string with text in it/],
      ['figure-sum', { section: 'Training delivered', totalRow: 'Total' }, /a "figure-sum" rule needs the param "column"/],
      ['figure-sum', { section: 'Training delivered', column: 7, totalRow: 'Total' }, /"column" must be a string with text in it/],
      ['figure-sum', { section: 'Training delivered', column: 'Teachers trained', total: 'Total' }, /"total", which a "figure-sum" rule does not take; it takes: section, column, totalRow, totalPhrase/],
      ['date-not-after', {}, /a "date-not-after" rule needs the param "label"/],
    ];
    for (const [kind, params, message] of cases) {
      const reply = await create(kind, params);
      expect([reply.status, reply.body.error.code], JSON.stringify(params)).toEqual([400, 'SPEC_SHAPE_INVALID']);
      expect(reply.body.error.message, JSON.stringify(params)).toMatch(message);
    }
    expect((await call(app, 'GET', '/api/jobs')).body.jobs).toHaveLength(SAMPLE_JOBS.length);
    expect((await create('quoted-passage', { section: 'Expenditure against budget' })).status).toBe(201);
    expect((await create('quoted-passage', {})).status).toBe(201);
  });

  it('resets to the sample jobs in demo mode, reports demo mode, and answers unknown paths in JSON', async () => {
    const app = await demoApi();
    await runAgent(app, 'job-october-report');
    const reset = await call(app, 'POST', '/api/reset', { as: OFFICER });
    expect(reset.status).toBe(200);
    expect((await getJob(app, 'job-october-report')).status).toBe('draft');

    expect((await call(app, 'GET', '/api/info')).body).toEqual({ app: 'vetting-desk', demo: true });
    const missing = await call(app, 'GET', '/api/no-such-route');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');

    const noDemo = await createVettingApi(new MemoryAdapter(), { demo: false });
    expect((await call(noDemo, 'POST', '/api/reset', { as: OFFICER })).status).toBe(404);
  });
});
