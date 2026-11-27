import { describe, expect, it } from 'vitest';
import type { StorageAdapter } from '@marrow/core';
import { MemoryAdapter } from '../../src/adapters/memory';
import { StartupError, createApp } from '../../src/factory';
import { makeStaticIdentityProvider } from '../../src/identity';
import { LAST_RESET_AT_KEY } from '../../src/meta-store';
import { call, makeServer, newJob } from '../support/http';
import { AGENT_IDENTITY, REVIEWER, SEED_JOB_ID, VIEWER, goodEvidence, labels, stubApp, stubSeed } from '../support/stub-app';

const identity = makeStaticIdentityProvider(REVIEWER.identity, REVIEWER.role);

describe('POST /reset', () => {
  it('does not exist without demo: true', async () => {
    const { app } = await makeServer();
    const reply = await call(app, 'POST', '/reset', { as: REVIEWER });
    expect(reply.status).toBe(404);
    const listed = await call(app, 'GET', '/jobs');
    expect(listed.body.jobs).toHaveLength(1);
  });

  it('with demo: true, clears every job, restores the seed jobs and records the reset time in meta', async () => {
    const { app, storage } = await makeServer({ demo: true });
    const created = await newJob(app);
    const seedBefore = (await call(app, 'GET', `/jobs/${SEED_JOB_ID}`)).body;
    await call(app, 'POST', `/jobs/${SEED_JOB_ID}/criteria/seed-c2`, { as: REVIEWER, body: { newWording: 'Changed during the demo.' } });

    const reply = await call(app, 'POST', '/reset', { as: REVIEWER });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ok: true, resetAt: expect.any(String), jobs: [SEED_JOB_ID] });

    const listed = await call(app, 'GET', '/jobs');
    expect(listed.body.jobs.map((job: { id: string }) => job.id)).toEqual([SEED_JOB_ID]);
    expect((await call(app, 'GET', `/jobs/${created.id}`)).status).toBe(404);
    const seedAfter = (await call(app, 'GET', `/jobs/${SEED_JOB_ID}`)).body;
    expect(seedAfter.criteria.map((c: { wording: string }) => c.wording)).toEqual(
      seedBefore.criteria.map((c: { wording: string }) => c.wording),
    );
    expect(seedAfter.criteria[0].claims[0].status).toBe('rejected_by_check');
    expect(await storage.getMeta(LAST_RESET_AT_KEY)).toEqual({ ok: true, value: reply.body.resetAt });
  });

  it.each([
    ['no acting-identity header', undefined, 400, 'IDENTITY_HEADER_MISSING'],
    ['a blank acting identity', { identity: '', role: 'reviewer' }, 400, 'IDENTITY_MISSING'],
    ['the agent identity', { identity: AGENT_IDENTITY, role: 'reviewer' }, 403, 'AGENT_IDENTITY_NOT_PERMITTED'],
    ['a role the gate policy does not allow', VIEWER, 403, 'ROLE_NOT_PERMITTED'],
  ])('with demo: true, refuses a reset from %s and keeps every job', async (_label, as, status, code) => {
    const { app } = await makeServer({ demo: true });
    const created = await newJob(app);
    const reply = await call(app, 'POST', '/reset', { as });
    expect([reply.status, reply.body.error.code]).toEqual([status, code]);
    expect((await call(app, 'GET', `/jobs/${created.id}`)).status).toBe(200);
  });

  it('refuses a write whose state was read before a reset, so the re-seeded log stays readable', async () => {
    // A seed claim waiting for review, whose id changes on every reset.
    const seed = stubSeed();
    seed.jobs[0]!.claims!.push({
      criterionId: 'seed-c2',
      criterionWording: 'The report lists every session.',
      submitterIdentity: 'scripted-agent',
      evidence: goodEvidence(),
    });
    const appDef = stubApp({ seedDefinition: seed });
    const storage = new MemoryAdapter();
    const { app } = await makeServer({ storage, appDef, demo: true });
    const before = (await call(app, 'GET', `/jobs/${SEED_JOB_ID}`)).body;
    const waiting = before.criteria[1].claims[0];
    expect(waiting.status).toBe('awaiting_review');

    // The verdict request reads the job, then a reset lands before its append.
    const append = storage.appendBatch.bind(storage);
    let raced = false;
    storage.appendBatch = async (jobId, events, expectedSeq, lastEventId) => {
      if (!raced && events.some((event) => event.kind === 'verdict-recorded')) {
        raced = true;
        const reset = await call(app, 'POST', '/reset', { as: REVIEWER });
        expect(reset.status).toBe(200);
      }
      return append(jobId, events, expectedSeq, lastEventId);
    };
    const verdict = await call(app, 'POST', `/jobs/${SEED_JOB_ID}/claims/${waiting.id}/verdict`, {
      as: REVIEWER,
      body: { decision: 'accept' },
    });
    expect(raced).toBe(true);
    // Retried against the re-seeded job, where that claim no longer exists.
    expect([verdict.status, verdict.body.error.code]).toEqual([404, 'CLAIM_NOT_FOUND']);
    const after = await call(app, 'GET', `/jobs/${SEED_JOB_ID}`);
    expect(after.status).toBe(200);
    expect(after.body.criteria[1].claims.map((claim: { status: string }) => claim.status)).toEqual(['awaiting_review']);
  });

  it('responds 500 with the reason when a step fails', async () => {
    const storage = new MemoryAdapter();
    const { app } = await makeServer({ storage, demo: true });
    storage.clear = async () => ({ ok: false, error: { code: 'STORAGE_ERROR', message: 'database is locked' } });
    const reply = await call(app, 'POST', '/reset', { as: REVIEWER });
    expect(reply.status).toBe(500);
    expect(reply.body.error.code).toBe('STORAGE_ERROR');
    expect(reply.body.error.message).toContain('Reset failed while clearing the jobs: database is locked.');
    expect(await storage.getMeta(LAST_RESET_AT_KEY)).toEqual({ ok: true, value: null });
  });
});

describe('createApp start-up', () => {
  it('stores the seed jobs before it returns', async () => {
    const storage = new MemoryAdapter();
    await createApp(storage, stubApp(), identity);
    const listed = await storage.listJobs();
    expect(listed.ok && listed.value.map((job) => job.id)).toEqual([SEED_JOB_ID]);
  });

  it('does not duplicate seed jobs when started again on the same storage', async () => {
    const storage = new MemoryAdapter();
    await createApp(storage, stubApp(), identity);
    const before = await storage.readEvents(SEED_JOB_ID);
    await createApp(storage, stubApp(), identity);
    expect(await storage.readEvents(SEED_JOB_ID)).toEqual(before);
  });

  it('fails to start for an app definition that core rejects', async () => {
    const withoutLabel = labels();
    delete withoutLabel['reviewQueueTitle'];
    await expect(createApp(new MemoryAdapter(), stubApp({ labels: withoutLabel }), identity)).rejects.toMatchObject({
      name: 'StartupError',
      code: 'LABEL_MISSING',
      message: expect.stringContaining('reviewQueueTitle'),
    });
    await expect(
      createApp(new MemoryAdapter(), stubApp({ evidenceKinds: { 'quoted-passage': [] } }), identity),
    ).rejects.toThrow(/Evidence kind 'quoted-passage' has no checks/);
  });

  it('fails to start with APP_DEFINITION_INVALID, not LABEL_MISSING, for a definition problem that is not a label', async () => {
    for (const overrides of [
      { evidenceKinds: { 'quoted-passage': [] } },
      { agentRunner: undefined as never },
      { gatePolicy: { allowedRoles: [], allowSelfReview: false } },
    ]) {
      await expect(createApp(new MemoryAdapter(), stubApp(overrides), identity)).rejects.toMatchObject({
        name: 'StartupError',
        code: 'APP_DEFINITION_INVALID',
      });
    }
  });

  it('fails to start without an agent identity', async () => {
    for (const agentIdentity of [' ', '\u200b', ' \ufeff ']) {
      await expect(createApp(new MemoryAdapter(), stubApp({ agentIdentity }), identity), JSON.stringify(agentIdentity)).rejects.toBeInstanceOf(StartupError);
    }
  });

  it('fails to start when no seed claim fails a check, and says what is missing', async () => {
    const seed = stubSeed();
    seed.jobs[0]!.claims![0]!.evidence = goodEvidence();
    const storage = new MemoryAdapter();
    await expect(createApp(storage, stubApp({ seedDefinition: seed }), identity)).rejects.toMatchObject({
      code: 'SEED_INVALID',
      message: expect.stringContaining('no claim that a check rejects'),
    });
    expect(await storage.listJobs()).toEqual({ ok: true, value: [] });
  });

  it('fails to start when the seed is missing required fields, naming them', async () => {
    const seed = stubSeed();
    delete (seed.jobs[0] as { id?: string }).id;
    await expect(createApp(new MemoryAdapter(), stubApp({ seedDefinition: seed }), identity)).rejects.toThrow(/jobs\[0\]\.id/);
  });

  it('fails to start in demo mode when storage cannot record the reset time', async () => {
    const memory = new MemoryAdapter();
    const withoutMeta: StorageAdapter = {
      appendBatch: (...args) => memory.appendBatch(...args),
      readEvents: (jobId) => memory.readEvents(jobId),
      listJobs: () => memory.listJobs(),
      clear: () => memory.clear(),
    };
    await expect(createApp(withoutMeta, stubApp(), identity, { demo: true })).rejects.toThrow(/demo reset needs/);
    await expect(createApp(withoutMeta, stubApp(), identity)).resolves.toBeDefined();
  });

  it('fails to start when storage refuses the seed jobs', async () => {
    const storage = new MemoryAdapter();
    storage.appendBatch = async () => ({ ok: false, error: { code: 'STORAGE_ERROR', message: 'read-only database' } });
    await expect(createApp(storage, stubApp(), identity)).rejects.toThrow(/read-only database/);
  });
});
