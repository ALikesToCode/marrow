import { describe, expect, it } from 'vitest';
import { MemoryAdapter } from '../../src/adapters/memory';
import { createApp } from '../../src/factory';
import { makeStaticIdentityProvider } from '../../src/identity';
import { WORDING_1, call, makeServer, newJob } from '../support/http';
import { AGENT_IDENTITY, REVIEWER, SEED_JOB_ID, goodEvidence, stubApp } from '../support/stub-app';

/**
 * A page on another site can make a browser send a form or a simple POST, but not one with a
 * custom header unless the server answers a CORS preflight. So every write must carry
 * X-Acting-Identity, and the server answers no preflight.
 */
describe('writes from another site', () => {
  function headerless(body?: unknown): RequestInit {
    const init: RequestInit = { method: 'POST' };
    if (body !== undefined) {
      // text/plain is what a cross-site form or simple fetch can send without a preflight.
      init.headers = { 'Content-Type': 'text/plain' };
      init.body = JSON.stringify(body);
    }
    return init;
  }

  it('refuses every write without an X-Acting-Identity header, with 400 IDENTITY_HEADER_MISSING, and stores nothing', async () => {
    const { app, storage } = await makeServer({ demo: true });
    const job = await newJob(app, [WORDING_1]);
    const before = await storage.readEvents(job.id);
    const seedBefore = await storage.readEvents(SEED_JOB_ID);
    const criterion = job.criteria[0]!;
    const writes: Array<[string, unknown]> = [
      ['/jobs', { spec: { title: 'T', fields: { programme: 'P' } }, criteria: ['C'] }],
      [`/jobs/${job.id}/runs`, undefined],
      [`/jobs/${job.id}/claims`, { criterionId: criterion.id, criterionWording: WORDING_1, evidence: goodEvidence() }],
      [`/jobs/${job.id}/criteria/${criterion.id}`, { newWording: 'Changed from another site.' }],
      [`/jobs/${SEED_JOB_ID}/claims/any-claim/verdict`, { decision: 'accept' }],
      ['/reset', undefined],
    ];
    for (const [path, body] of writes) {
      const response = await app.request(path, headerless(body));
      const reply = (await response.json()) as { error: { code: string; message: string } };
      expect([response.status, reply.error.code], path).toEqual([400, 'IDENTITY_HEADER_MISSING']);
      expect(reply.error.message).toContain('X-Acting-Identity');
    }
    expect(await storage.readEvents(job.id)).toEqual(before);
    expect(await storage.readEvents(SEED_JOB_ID)).toEqual(seedBefore);
    expect((await call(app, 'GET', '/jobs')).body.jobs).toHaveLength(2);
  });

  it('lets a write with the header through to the route, which still checks the identity', async () => {
    const { app } = await makeServer();
    const job = await newJob(app, [WORDING_1]);
    const blank = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: { identity: '', role: '' },
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    expect([blank.status, blank.body.error.code]).toEqual([400, 'IDENTITY_MISSING']);
    const run = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: { identity: '', role: '' } });
    expect(run.status).toBe(200);
  });

  it('requires the header under an identity provider that does not read it', async () => {
    const app = await createApp(new MemoryAdapter(), stubApp(), makeStaticIdentityProvider(REVIEWER.identity, REVIEWER.role));
    const response = await app.request(`/jobs/${SEED_JOB_ID}/runs`, { method: 'POST' });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe('IDENTITY_HEADER_MISSING');
    const sent = await call(app, 'POST', `/jobs/${SEED_JOB_ID}/runs`, { as: { identity: AGENT_IDENTITY, role: 'ignored' } });
    expect(sent.status).not.toBe(400);
  });

  it('answers no CORS preflight and sends no CORS headers', async () => {
    const { app } = await makeServer();
    const preflight = await app.request('/jobs', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://elsewhere.example',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'x-acting-identity, content-type',
      },
    });
    expect(preflight.ok).toBe(false);
    const read = await app.request('/jobs', { headers: { Origin: 'https://elsewhere.example' } });
    for (const response of [preflight, read]) {
      for (const name of response.headers.keys()) expect(name.toLowerCase()).not.toMatch(/^access-control-/);
    }
  });
});
