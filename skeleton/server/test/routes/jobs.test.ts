import { describe, expect, it } from 'vitest';
import { MemoryAdapter } from '../../src/adapters/memory';
import { createApp } from '../../src/factory';
import { WORDING_1, WORDING_2, call, makeServer, newJob } from '../support/http';
import { AGENT_IDENTITY, REVIEWER, SEED_JOB_ID, VIEWER, stubApp } from '../support/stub-app';

const spec = { title: 'Invented report', fields: { programme: 'Sample programme' } };

describe('POST /jobs', () => {
  it('creates a draft job and returns its id', async () => {
    const { app } = await makeServer();
    const created = await call(app, 'POST', '/jobs', {
      as: REVIEWER,
      body: { spec: { ...spec, fields: { programme: 'P', pages: 12, dueDate: '2026-12-01', urgent: true } }, criteria: [WORDING_1] },
    });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ jobId: expect.any(String), status: 'draft' });
  });

  it.each([
    [{ spec: { title: 'T', fields: {} }, criteria: [WORDING_1] }, "'spec.fields.programme' is required"],
    [{ spec: { title: 'T', fields: { programme: 'P', pages: 'twelve' } }, criteria: [WORDING_1] }, "'spec.fields.pages' has the wrong format. Expected a finite number"],
    [{ spec: { title: 'T', fields: { programme: 'P', dueDate: '2026-02-30' } }, criteria: [WORDING_1] }, "'spec.fields.dueDate' has the wrong format. Expected a date in the form YYYY-MM-DD"],
    [{ spec: { title: 'T', fields: { programme: 'P', urgent: 'yes' } }, criteria: [WORDING_1] }, "'spec.fields.urgent' has the wrong format. Expected true or false"],
    [{ spec: { title: 'T', fields: { programme: 'P', colour: 'red' } }, criteria: [WORDING_1] }, "'spec.fields.colour' is not part of this app's spec"],
    [{ spec: { title: '', fields: { programme: 'P' } }, criteria: [WORDING_1] }, "'spec.title' is missing or blank"],
    [{ spec: { title: 'T', fields: { programme: 'P' } }, criteria: [] }, "'criteria' must list at least one criterion"],
    [{ spec: { title: 'T', fields: { programme: 'P' } }, criteria: [WORDING_1, '  '] }, "'criteria[1]' is missing or blank"],
    [{ criteria: [WORDING_1] }, "'spec' is missing"],
  ])('responds 400 SPEC_SHAPE_INVALID naming the field and the expected format (%#)', async (body, fragment) => {
    const { app } = await makeServer();
    const reply = await call(app, 'POST', '/jobs', { as: REVIEWER, body });
    expect(reply.status).toBe(400);
    expect(reply.body.error.code).toBe('SPEC_SHAPE_INVALID');
    expect(reply.body.error.message).toContain(fragment);
  });

  it('responds 400 INVALID_REQUEST to a body that is not JSON', async () => {
    const { app } = await makeServer();
    const reply = await call(app, 'POST', '/jobs', { as: REVIEWER, rawBody: '{not json' });
    expect(reply.status).toBe(400);
    expect(reply.body.error.code).toBe('INVALID_REQUEST');
  });
});

describe('POST /jobs with criterion rules', () => {
  const rule = { evidenceKind: 'quoted-passage', params: { section: 'Summary', minimumWords: 20, exact: false } };

  it('takes criteria as wordings or as { wording, rule }, and stores each rule', async () => {
    const { app } = await makeServer();
    const created = await call(app, 'POST', '/jobs', {
      as: REVIEWER,
      body: { spec, criteria: [{ wording: WORDING_1, rule }, WORDING_2, { wording: 'The report names its author.' }] },
    });
    expect(created.status).toBe(201);
    const state = (await call(app, 'GET', `/jobs/${created.body.jobId}`)).body;
    expect(state.criteria.map((c: { wording: string; rule: unknown }) => [c.wording, c.rule])).toEqual([
      [WORDING_1, rule],
      [WORDING_2, null],
      ['The report names its author.', null],
    ]);
  });

  it('takes a rule without params as a rule with no params', async () => {
    const { app } = await makeServer();
    const created = await call(app, 'POST', '/jobs', {
      as: REVIEWER,
      body: { spec, criteria: [{ wording: WORDING_1, rule: { evidenceKind: 'quoted-passage' } }] },
    });
    const state = (await call(app, 'GET', `/jobs/${created.body.jobId}`)).body;
    expect(state.criteria[0].rule).toEqual({ evidenceKind: 'quoted-passage', params: {} });
  });

  it('responds 400 UNKNOWN_EVIDENCE_KIND to a rule naming a kind the app does not register', async () => {
    const { app } = await makeServer();
    for (const evidenceKind of ['screenshot', 'toString']) {
      const reply = await call(app, 'POST', '/jobs', {
        as: REVIEWER,
        body: { spec, criteria: [{ wording: WORDING_1, rule: { evidenceKind, params: {} } }] },
      });
      expect([reply.status, reply.body.error.code]).toEqual([400, 'UNKNOWN_EVIDENCE_KIND']);
      expect(reply.body.error.message).toContain(evidenceKind);
    }
  });

  it.each([
    [{ wording: ' ' }, "'criteria[0].wording' is missing or blank"],
    [{ wording: WORDING_1, rules: {} }, "'criteria[0].rules' is not a criterion field"],
    [{ wording: WORDING_1, rule: 'quoted-passage' }, "'criteria[0].rule' must be an object"],
    [{ wording: WORDING_1, rule: { evidenceKind: '' } }, "'criteria[0].rule.evidenceKind' is missing or blank"],
    [{ wording: WORDING_1, rule: { evidenceKind: 'quoted-passage', params: [1] } }, "'criteria[0].rule.params' must be an object"],
    [{ wording: WORDING_1, rule: { evidenceKind: 'quoted-passage', params: { depth: { deep: 1 } } } }, "'criteria[0].rule.params.depth' has the wrong format"],
    [{ wording: WORDING_1, rule: { evidenceKind: 'quoted-passage', extra: 1 } }, "'criteria[0].rule.extra' is not a rule field"],
    [42, "'criteria[0]' must be a wording or an object with a wording"],
  ])('responds 400 SPEC_SHAPE_INVALID to a malformed criterion (%#)', async (criterion, fragment) => {
    const { app } = await makeServer();
    const reply = await call(app, 'POST', '/jobs', { as: REVIEWER, body: { spec, criteria: [criterion] } });
    expect([reply.status, reply.body.error.code]).toEqual([400, 'SPEC_SHAPE_INVALID']);
    expect(reply.body.error.message).toContain(fragment);
  });
});

describe('POST /jobs with rule params the app declares', () => {
  const declaring = () =>
    stubApp({
      ruleParams: {
        'quoted-passage': [
          { name: 'section', type: 'string', required: true },
          { name: 'minimumWords', type: 'number', required: false },
        ],
      },
    });
  const create = (app: Awaited<ReturnType<typeof makeServer>>['app'], params: Record<string, unknown>) =>
    call(app, 'POST', '/jobs', {
      as: REVIEWER,
      body: { spec, criteria: [{ wording: WORDING_1, rule: { evidenceKind: 'quoted-passage', params } }] },
    });

  it('takes a rule with the declared params, and stores nothing for one that breaks the declaration', async () => {
    const { app } = await makeServer({ appDef: declaring() });
    expect((await create(app, { section: 'Summary', minimumWords: 20 })).status).toBe(201);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ Section: 'Expenditure against budget' }, 'the rule gives the param "Section", which a "quoted-passage" rule does not take (did you mean "section"?); it takes: section, minimumWords.'],
      [{ minimumWords: 20 }, 'a "quoted-passage" rule needs the param "section", a string with text in it.'],
      [{ section: 'Summary', minimumWords: '20' }, 'rule param "minimumWords" must be a finite number.'],
    ];
    for (const [params, fragment] of cases) {
      const reply = await create(app, params);
      expect([reply.status, reply.body.error.code], JSON.stringify(params)).toEqual([400, 'SPEC_SHAPE_INVALID']);
      expect(reply.body.error.message, JSON.stringify(params)).toContain(fragment);
    }
    const listed = await call(app, 'GET', '/jobs');
    expect(listed.body.jobs).toHaveLength(2);
  });

  it('refuses to start when a seed rule breaks the declaration, naming the job and the param', async () => {
    const appDef = declaring();
    appDef.seedDefinition.jobs[0]!.criteria[1]!.rule = { evidenceKind: 'quoted-passage', params: { Section: 'Summary' } };
    await expect(makeServer({ appDef })).rejects.toMatchObject({
      name: 'StartupError',
      code: 'SEED_INVALID',
      message: expect.stringMatching(/seed job "seed-report-1".*"Section".*did you mean "section"/),
    });
  });
});

describe('POST /jobs needs a person who may review', () => {
  const body = { spec, criteria: [WORDING_1] };

  it('records the acting identity as the author of the job', async () => {
    const { app } = await makeServer();
    const created = await call(app, 'POST', '/jobs', { as: REVIEWER, body });
    expect(created.status).toBe(201);
    const state = (await call(app, 'GET', `/jobs/${created.body.jobId}`)).body;
    expect(state.createdBy).toBe(REVIEWER.identity);
  });

  it.each([
    ['a blank identity', { identity: '', role: 'reviewer' }, 400, 'IDENTITY_MISSING'],
    ['an identity over 256 characters', { identity: 'x'.repeat(257), role: 'reviewer' }, 400, 'IDENTITY_MISSING'],
    ['the agent identity in a reviewing role', { identity: AGENT_IDENTITY, role: 'reviewer' }, 403, 'AGENT_IDENTITY_NOT_PERMITTED'],
    ['the agent identity spelt differently', { identity: ` ${AGENT_IDENTITY.toUpperCase()} `, role: 'agent' }, 403, 'AGENT_IDENTITY_NOT_PERMITTED'],
    ['a role the gate policy does not allow', VIEWER, 403, 'ROLE_NOT_PERMITTED'],
  ])('refuses %s and stores nothing', async (_label, as, status, code) => {
    const { app } = await makeServer();
    const reply = await call(app, 'POST', '/jobs', { as, body });
    expect([reply.status, reply.body.error.code]).toEqual([status, code]);
    expect((await call(app, 'GET', '/jobs')).body.jobs).toHaveLength(1);
  });

  it('checks who is acting before it reads the body', async () => {
    const { app } = await makeServer();
    const reply = await call(app, 'POST', '/jobs', { as: VIEWER, body: { criteria: [] } });
    expect([reply.status, reply.body.error.code]).toEqual([403, 'ROLE_NOT_PERMITTED']);
  });
});

describe('GET /jobs and GET /jobs/:jobId', () => {
  it('lists the seed job and created jobs with their creation time', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const listed = await call(app, 'GET', '/jobs');
    expect(listed.status).toBe(200);
    expect(listed.body.jobs).toEqual(
      expect.arrayContaining([
        { id: SEED_JOB_ID, createdAt: expect.any(String) },
        { id: job.id, createdAt: job.createdAt },
      ]),
    );
  });

  it('returns the full state derived from the log', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    expect(job).toMatchObject({
      status: 'draft',
      spec: { title: 'Invented report', fields: { programme: 'Sample programme' } },
      criteria: [
        { wording: WORDING_1, claims: [], satisfied: false },
        { wording: WORDING_2, claims: [], satisfied: false },
      ],
      runStartedAt: null,
      lastRunError: null,
    });
  });

  it('includes claims, check results and verdicts for a seeded job', async () => {
    const { app } = await makeServer();
    const seed = await call(app, 'GET', `/jobs/${SEED_JOB_ID}`);
    expect(seed.status).toBe(200);
    expect(seed.body.status).toBe('in_review');
    expect(seed.body.criteria[0].claims[0]).toMatchObject({
      status: 'rejected_by_check',
      checkResults: [
        { checkName: 'quote-present', passed: true },
        { checkName: 'quote-not-flagged', passed: false, reason: 'The quote is not in the document.' },
      ],
      verdict: null,
    });
  });

  it('responds 404 JOB_NOT_FOUND naming the missing id', async () => {
    const { app } = await makeServer();
    const reply = await call(app, 'GET', '/jobs/no-such-job');
    expect(reply.status).toBe(404);
    expect(reply.body.error.code).toBe('JOB_NOT_FOUND');
    expect(reply.body.error.message).toContain('no-such-job');
  });

  it('lets any identity, or none, read jobs', async () => {
    const { app } = await makeServer();
    expect((await call(app, 'GET', '/jobs')).status).toBe(200);
    expect((await call(app, 'GET', `/jobs/${SEED_JOB_ID}`, { as: { identity: 'any-agent', role: 'agent' } })).status).toBe(200);
  });

  it('responds 500 STORAGE_ERROR when storage fails', async () => {
    const storage = new MemoryAdapter();
    const { app } = await makeServer({ storage });
    storage.listJobs = async () => ({ ok: false, error: { code: 'STORAGE_ERROR', message: 'disk unavailable' } });
    const reply = await call(app, 'GET', '/jobs');
    expect(reply.status).toBe(500);
    expect(reply.body.error).toEqual({
      code: 'STORAGE_ERROR',
      message: expect.stringContaining('Disk unavailable.'),
    });
  });

  it('responds 500 REPLAY_ERROR when a stored log cannot be replayed', async () => {
    const storage = new MemoryAdapter();
    const { app } = await makeServer({ storage });
    await storage.appendBatch('broken', [{ kind: 'agent-run-started', id: 'e1', occurredAt: '2026-11-01T00:00:00.000Z', jobId: 'broken' }], 0);
    await storage.appendBatch('broken', [{ kind: 'claim-submitted', id: 'e2', occurredAt: '2026-11-01T00:00:00.000Z', jobId: 'broken', claimId: 'x', criterionId: 'none', criterionWording: 'w', submitterIdentity: 'a', evidence: { evidenceKind: 'k', payload: null }, expectedChecks: ['c'] }], 1);
    const reply = await call(app, 'GET', '/jobs/broken');
    expect(reply.status).toBe(500);
    expect(reply.body.error.code).toBe('REPLAY_ERROR');
  });
});

describe('every request', () => {
  it('calls the identity provider on every request', async () => {
    let calls = 0;
    const app = await createApp(new MemoryAdapter(), stubApp(), () => {
      calls += 1;
      return REVIEWER;
    });
    await call(app, 'GET', '/jobs');
    await call(app, 'GET', `/jobs/${SEED_JOB_ID}`);
    await call(app, 'GET', '/nowhere');
    expect(calls).toBe(3);
  });

  it('answers an unknown path with a 404 error body', async () => {
    const { app } = await makeServer();
    const reply = await call(app, 'GET', '/nowhere');
    expect(reply.status).toBe(404);
    expect(reply.body.error.code).toBe('NOT_FOUND');
  });

  it('answers an unexpected failure with a 500 error body', async () => {
    const app = await createApp(new MemoryAdapter(), stubApp(), () => {
      throw new Error('identity service down');
    });
    const reply = await call(app, 'GET', '/jobs');
    expect(reply.status).toBe(500);
    expect(reply.body.error.code).toBe('INTERNAL_ERROR');
    expect(reply.body.error.message).toContain('identity service down');
  });
});
