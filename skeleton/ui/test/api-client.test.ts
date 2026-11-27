import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from '../src/api-client';
import type { ActingIdentity } from '../src/types';
import { errorResponse, json, mockServer, reportJob } from './fixtures';

describe('createApiClient', () => {
  it('maps every route to its method, path and body', async () => {
    const state = reportJob();
    const server = mockServer({
      'GET /jobs': () => json(200, { jobs: [{ id: 'job-report', createdAt: state.createdAt }] }),
      'GET /jobs/job-report': () => json(200, state),
      'POST /jobs': () => json(201, { jobId: 'job-new', status: 'draft' }),
      'POST /jobs/job-report/runs': () => json(200, state),
      'POST /jobs/job-report/claims': () =>
        json(201, { claimId: 'clm-new', claimStatus: 'awaiting_review' }),
      'POST /jobs/job-report/criteria/crit-summary': () => json(200, { criterionId: 'crit-summary' }),
      'POST /jobs/job-report/claims/clm-summary/verdict': () => json(200, state),
      'POST /reset': () => json(200, { ok: true }),
    });
    const client = createApiClient({ baseUrl: `${server.baseUrl}/`, fetch: server.fetch });

    expect(await client.listJobs()).toEqual([{ id: 'job-report', createdAt: state.createdAt }]);
    expect((await client.getJob('job-report')).id).toBe('job-report');
    expect(
      await client.createJob({
        spec: { title: 'New job', fields: {} },
        criteria: ['One.', { wording: 'Two.', rule: { evidenceKind: 'quoted-passage', params: { section: 'Summary' } } }],
      }),
    ).toEqual({ jobId: 'job-new', status: 'draft' });
    expect((await client.startRun('job-report')).status).toBe('in_review');
    expect(
      await client.submitClaim('job-report', {
        criterionId: 'crit-summary',
        criterionWording: 'The report includes a summary section.',
        evidence: { evidenceKind: 'quoted-passage', payload: { quote: 'Summary.' } },
      }),
    ).toEqual({ claimId: 'clm-new', claimStatus: 'awaiting_review' });
    expect(await client.changeCriterion('job-report', 'crit-summary', 'New wording.')).toEqual({
      criterionId: 'crit-summary',
    });
    expect(
      (await client.recordVerdict('job-report', 'clm-summary', { decision: 'accept', reason: null }))
        .id,
    ).toBe('job-report');
    expect(await client.reset()).toEqual({ ok: true });

    expect(server.calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      'GET /jobs',
      'GET /jobs/job-report',
      'POST /jobs',
      'POST /jobs/job-report/runs',
      'POST /jobs/job-report/claims',
      'POST /jobs/job-report/criteria/crit-summary',
      'POST /jobs/job-report/claims/clm-summary/verdict',
      'POST /reset',
    ]);
    expect(server.calls[2]?.body).toEqual({
      spec: { title: 'New job', fields: {} },
      criteria: ['One.', { wording: 'Two.', rule: { evidenceKind: 'quoted-passage', params: { section: 'Summary' } } }],
    });
    expect(server.calls[5]?.body).toEqual({ newWording: 'New wording.' });
    expect(server.calls[6]?.body).toEqual({ decision: 'accept', reason: null });
    expect(server.calls[2]?.headers.get('Content-Type')).toBe('application/json');
    expect(server.calls[0]?.headers.get('Content-Type')).toBeNull();
  });

  it('encodes ids in paths', async () => {
    const server = mockServer({});
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    await expect(client.getJob('a/b c')).rejects.toBeInstanceOf(ApiError);
    expect(server.calls[0]?.path).toBe('/jobs/a%2Fb%20c');
  });

  it('reads the acting identity at the moment of each request', async () => {
    let acting: ActingIdentity | null = { identity: ' reviewer-a ', role: 'reviewer' };
    const server = mockServer({ 'GET /jobs': () => json(200, { jobs: [] }) });
    const client = createApiClient({
      baseUrl: server.baseUrl,
      fetch: server.fetch,
      getActingAs: () => acting,
    });

    await client.listJobs();
    acting = { identity: 'reviewer-b', role: 'lead' };
    await client.listJobs();
    acting = null;
    await client.listJobs();

    const sent = server.calls.map((c) => [
      c.headers.get('X-Acting-Identity'),
      c.headers.get('X-Acting-Role'),
    ]);
    expect(sent).toEqual([
      ['reviewer-a', 'reviewer'],
      ['reviewer-b', 'lead'],
      [null, null],
    ]);
  });

  it('sends the acting-identity header on every POST, run included, even with no identity chosen', async () => {
    const state = reportJob();
    const server = mockServer({
      'POST /jobs': () => json(201, { jobId: 'job-new', status: 'draft' }),
      'POST /jobs/job-report/runs': () => json(200, state),
      'POST /jobs/job-report/claims': () => json(201, { claimId: 'clm-new', claimStatus: 'awaiting_review' }),
      'POST /jobs/job-report/criteria/crit-summary': () => json(200, { criterionId: 'crit-summary' }),
      'POST /jobs/job-report/claims/clm-summary/verdict': () => json(200, state),
      'POST /reset': () => json(200, { ok: true }),
      'GET /jobs': () => json(200, { jobs: [] }),
    });
    // No getActingAs at all, as an app that has not chosen anyone yet.
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    await client.createJob({ spec: { title: 'T', fields: {} }, criteria: ['One.'] });
    await client.startRun('job-report');
    await client.submitClaim('job-report', {
      criterionId: 'crit-summary',
      criterionWording: 'The report includes a summary section.',
      evidence: { evidenceKind: 'quoted-passage', payload: {} },
    });
    await client.changeCriterion('job-report', 'crit-summary', 'New wording.');
    await client.recordVerdict('job-report', 'clm-summary', { decision: 'accept', reason: null });
    await client.reset();
    await client.listJobs();

    const posts = server.calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(6);
    for (const post of posts) expect(post.headers.get('X-Acting-Identity'), post.path).toBe('');
    // A read sends no identity it was not given.
    expect(server.calls.at(-1)?.headers.get('X-Acting-Identity')).toBeNull();
  });

  it('refuses an identity that cannot travel in a header, without calling the server', async () => {
    const server = mockServer({ 'GET /jobs': () => json(200, { jobs: [] }) });
    const client = createApiClient({
      baseUrl: server.baseUrl,
      fetch: server.fetch,
      getActingAs: () => ({ identity: 'reviewerā', role: 'reviewer' }),
    });
    await expect(client.listJobs()).rejects.toMatchObject({ code: 'IDENTITY_HEADER_INVALID' });
    expect(server.calls).toHaveLength(0);
  });

  it('turns the server error envelope into an ApiError with its code and message', async () => {
    const server = mockServer({
      'POST /jobs/job-report/claims/clm-summary/verdict': () =>
        errorResponse(
          403,
          'SELF_REVIEW_FORBIDDEN',
          'You submitted this evidence, so you cannot review it. Ask another reviewer.',
        ),
    });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    const failure = client.recordVerdict('job-report', 'clm-summary', {
      decision: 'return',
      reason: 'Not found.',
    });
    await expect(failure).rejects.toMatchObject({
      name: 'ApiError',
      code: 'SELF_REVIEW_FORBIDDEN',
      status: 403,
      message: 'You submitted this evidence, so you cannot review it. Ask another reviewer.',
    });
  });

  it('keeps the job state that comes with a failed agent run', async () => {
    const state = reportJob();
    const server = mockServer({
      'POST /jobs/job-report/runs': () =>
        json(500, {
          error: { code: 'AGENT_RUN_ERROR', message: 'The agent stopped: no script entry.' },
          jobState: state,
        }),
    });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    const error = await client.startRun('job-report').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('AGENT_RUN_ERROR');
    expect((error as ApiError).body).toMatchObject({ jobState: { id: 'job-report' } });
  });

  it('explains errors that do not come in the envelope', async () => {
    const server = mockServer({
      'GET /jobs': () => new Response('<html>Bad gateway</html>', { status: 502 }),
      'GET /jobs/job-report': () => json(200, { unexpected: true }),
    });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    await expect(client.listJobs()).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 502 });
    await expect(client.getJob('job-report')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('reports a network failure, and lets an abort through unchanged', async () => {
    const offline = createApiClient({
      baseUrl: '/api',
      fetch: () => Promise.reject(new TypeError('fetch failed')),
    });
    await expect(offline.listJobs()).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
      message: 'Could not reach the server. Check that it is running, then try again.',
    });

    const controller = new AbortController();
    const aborting = createApiClient({
      baseUrl: '/api',
      fetch: () => {
        controller.abort();
        return Promise.reject(new DOMException('aborted', 'AbortError'));
      },
    });
    const error = await aborting.listJobs({ signal: controller.signal }).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ApiError);
    expect((error as Error).name).toBe('AbortError');
  });
});
