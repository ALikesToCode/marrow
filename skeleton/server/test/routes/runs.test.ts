import { describe, expect, it } from 'vitest';
import { ScriptedRunner, err, ok } from '@marrow/core';
import type { AgentRunner, JobEvent } from '@marrow/core';
import { MemoryAdapter } from '../../src/adapters/memory';
import { WORDING_1, call, makeServer, newJob } from '../support/http';
import { AGENT_IDENTITY, REVIEWER, SEED_JOB_ID, falseEvidence, goodEvidence, stubApp } from '../support/stub-app';

async function kinds(storage: MemoryAdapter, jobId: string): Promise<JobEvent['kind'][]> {
  const events = await storage.readEvents(jobId);
  if (!events.ok) throw new Error(events.error.message);
  return events.value.map((event) => event.kind);
}

function gatedRunner(): { runner: AgentRunner; release: () => void; started: Promise<void> } {
  let release!: () => void;
  let markStarted!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  return {
    release,
    started,
    runner: {
      run: async (snapshot) => {
        markStarted();
        await gate;
        return ok(snapshot.criteria.map((c) => ({ criterionId: c.id, criterionWording: c.wording, evidence: goodEvidence() })));
      },
    },
  };
}

describe('POST /jobs/:jobId/runs', () => {
  it('starts the run, submits each claim under the agent identity through the checks, then completes the run', async () => {
    const { app, storage } = await makeServer();
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('in_review');
    expect(reply.body.runStartedAt).not.toBeNull();
    expect(reply.body.runCompletedAt).not.toBeNull();
    expect(reply.body.lastRunError).toBeNull();
    for (const criterion of reply.body.criteria) {
      expect(criterion.claims[0]).toMatchObject({ submitterIdentity: AGENT_IDENTITY, status: 'awaiting_review' });
      expect(criterion.claims[0].checkResults).toHaveLength(2);
    }
    expect(await kinds(storage, job.id)).toEqual([
      'spec-created',
      'agent-run-started',
      'claim-submitted',
      'check-result-recorded',
      'check-result-recorded',
      'claim-submitted',
      'check-result-recorded',
      'check-result-recorded',
      'agent-run-completed',
    ]);
  });

  it('runs scripted false evidence through the checks, which reject it', async () => {
    const appDef = stubApp({ agentRunner: { run: async (s) => new ScriptedRunner(Object.fromEntries(s.criteria.map((c) => [c.id, falseEvidence()]))).run(s) } });
    const { app } = await makeServer({ appDef });
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(reply.status).toBe(200);
    expect(reply.body.criteria.map((c: { claims: { status: string }[] }) => c.claims[0]!.status)).toEqual([
      'rejected_by_check',
      'rejected_by_check',
    ]);
  });

  it('passes the runner a read-only snapshot', async () => {
    let frozen = false;
    const appDef = stubApp({
      agentRunner: {
        run: async (snapshot) => {
          frozen = Object.isFrozen(snapshot) && Object.isFrozen(snapshot.criteria[0]);
          return new ScriptedRunner({ [snapshot.criteria[0]!.id]: goodEvidence() }).run(snapshot);
        },
      },
    });
    const { app } = await makeServer({ appDef });
    const job = await newJob(app, [WORDING_1]);
    await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(frozen).toBe(true);
  });

  it('records a runner error in agent-run-completed and responds 500 AGENT_RUN_ERROR with the job state', async () => {
    const appDef = stubApp({ agentRunner: { run: async () => err({ code: 'CLAIM_NOT_FOUND', message: 'No scripted evidence for criterion x.' }) } });
    const { app, storage } = await makeServer({ appDef });
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(reply.status).toBe(500);
    expect(reply.body.error.code).toBe('AGENT_RUN_ERROR');
    expect(reply.body.error.message).toContain('No scripted evidence for criterion x.');
    expect(reply.body.jobState.status).toBe('draft');
    expect(reply.body.jobState.lastRunError).toContain('No scripted evidence for criterion x.');
    expect(await kinds(storage, job.id)).toEqual(['spec-created', 'agent-run-started', 'agent-run-completed']);
  });

  it('records a runner that throws the same way', async () => {
    const appDef = stubApp({
      agentRunner: {
        run: async () => {
          throw new Error('model endpoint unreachable');
        },
      },
    });
    const { app, storage } = await makeServer({ appDef });
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(reply.status).toBe(500);
    expect(reply.body.error.code).toBe('AGENT_RUN_ERROR');
    expect(reply.body.jobState.lastRunError).toContain('model endpoint unreachable');
    expect(await kinds(storage, job.id)).toEqual(['spec-created', 'agent-run-started', 'agent-run-completed']);
    expect((await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER })).status).toBe(500);
  });

  it('responds 400 ZERO_CLAIMS when the runner returns no claims, appending no claim events', async () => {
    const appDef = stubApp({ agentRunner: { run: async () => ok([]) } });
    const { app, storage } = await makeServer({ appDef });
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(reply.status).toBe(400);
    expect(reply.body.error.code).toBe('ZERO_CLAIMS');
    expect(reply.body.error.message).toMatch(/at least one claim is required/);
    expect(reply.body.error.message).toMatch(/check the agent runner or its script, then start a new run\.$/);
    expect(reply.body.jobState.lastRunError).toMatch(/no claims/);
    expect(await kinds(storage, job.id)).toEqual(['spec-created', 'agent-run-started', 'agent-run-completed']);
  });

  it('responds 400 ZERO_CLAIMS saying nothing is left to claim when every criterion is accepted or waiting for review', async () => {
    const { app, storage } = await makeServer();
    const job = await newJob(app);
    const first = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    await call(app, 'POST', `/jobs/${job.id}/claims/${first.body.criteria[0].claims[0].id}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    const before = await kinds(storage, job.id);

    const again = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect([again.status, again.body.error.code]).toEqual([400, 'ZERO_CLAIMS']);
    expect(again.body.error.message).toBe(
      'The agent returned no claims because nothing is left to claim: every criterion is accepted or has a claim waiting for review. Review the waiting claims, and start a new run if one is returned.',
    );
    expect(again.body.jobState.lastRunError).toMatch(/nothing is left to claim/);
    expect(again.body.jobState.criteria.map((c: { claims: unknown[] }) => c.claims.length)).toEqual([1, 1]);
    expect(await kinds(storage, job.id)).toEqual([...before, 'agent-run-started', 'agent-run-completed']);
  });

  it('responds 400 ZERO_CLAIMS without blaming the runner when its script makes no claim for a criterion', async () => {
    const agentRunner: AgentRunner = {
      run: async (s) => new ScriptedRunner({ [s.criteria[0]!.id]: goodEvidence(), [s.criteria[1]!.id]: null }).run(s),
    };
    const { app } = await makeServer({ appDef: stubApp({ agentRunner }) });
    const job = await newJob(app);
    const first = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(first.status).toBe(200);
    expect(first.body.criteria.map((c: { claims: unknown[] }) => c.claims.length)).toEqual([1, 0]);

    const again = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect([again.status, again.body.error.code]).toEqual([400, 'ZERO_CLAIMS']);
    expect(again.body.error.message).toBe(
      'The agent returned no claims; at least one claim is required. A criterion still needs a claim: it has none, or its latest claim was returned or rejected by a check. If the agent should claim it, check the agent runner or its script, then start a new run.',
    );
  });

  it('claims again only the criterion whose claim was returned', async () => {
    const { app } = await makeServer();
    const job = await newJob(app);
    const first = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    const returned = first.body.criteria[0].claims[0].id;
    await call(app, 'POST', `/jobs/${job.id}/claims/${returned}/verdict`, { as: REVIEWER, body: { decision: 'return', reason: 'Quote the final report.' } });
    const second = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(second.status).toBe(200);
    expect(second.body.criteria.map((c: { claims: { status: string }[] }) => c.claims.map((claim) => claim.status))).toEqual([
      ['returned', 'awaiting_review'],
      ['awaiting_review'],
    ]);
  });

  it('treats a malformed runner result, or a claim the server refuses, as a run error and still completes the run', async () => {
    const cases: AgentRunner[] = [
      { run: async () => ({ ok: true, value: 'not a list' }) as never },
      { run: async () => undefined as never },
      { run: async () => ok([{ criterionId: 'c' } as never]) },
      { run: async (s) => ok([{ criterionId: s.criteria[0]!.id, criterionWording: 'Stale wording.', evidence: goodEvidence() }]) },
    ];
    for (const agentRunner of cases) {
      const { app, storage } = await makeServer({ appDef: stubApp({ agentRunner }) });
      const job = await newJob(app);
      const reply = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
      expect(reply.status).toBe(500);
      expect(reply.body.error.code).toBe('AGENT_RUN_ERROR');
      expect(reply.body.jobState.runCompletedAt).not.toBeNull();
      expect((await kinds(storage, job.id)).at(-1)).toBe('agent-run-completed');
    }
  });

  it('keeps claims stored before a later claim was refused', async () => {
    const agentRunner: AgentRunner = {
      run: async (s) =>
        ok([
          { criterionId: s.criteria[0]!.id, criterionWording: s.criteria[0]!.wording, evidence: goodEvidence() },
          { criterionId: 'no-such-criterion', criterionWording: 'x', evidence: goodEvidence() },
        ]),
    };
    const { app } = await makeServer({ appDef: stubApp({ agentRunner }) });
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(reply.status).toBe(500);
    expect(reply.body.error.message).toContain('claim 2 of 2 (criterion "no-such-criterion") was refused: CRITERION_NOT_FOUND');
    expect(reply.body.jobState.criteria[0].claims).toHaveLength(1);
    expect(reply.body.jobState.status).toBe('in_review');
  });

  it('responds 409 RUN_IN_PROGRESS to a second run while the first is still running', async () => {
    const gated = gatedRunner();
    const { app } = await makeServer({ appDef: stubApp({ agentRunner: gated.runner }) });
    const job = await newJob(app);
    const first = call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    await gated.started;
    expect((await call(app, 'GET', `/jobs/${job.id}`)).body.status).toBe('running');
    const second = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('RUN_IN_PROGRESS');
    expect(second.body.error.message).toMatch(/Wait for the current run to finish/);
    gated.release();
    expect((await first).status).toBe(200);
  });

  it('lets exactly one of two simultaneous run requests start', async () => {
    const gated = gatedRunner();
    const { app } = await makeServer({ appDef: stubApp({ agentRunner: gated.runner }) });
    const job = await newJob(app);
    const both = Promise.all([call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER }), call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER })]);
    await gated.started;
    gated.release();
    const statuses = (await both).map((reply) => reply.status).sort();
    expect(statuses).toEqual([200, 409]);
  });

  it('allows a new run after a claim is returned', async () => {
    const { app } = await makeServer();
    const job = await newJob(app, [WORDING_1]);
    const first = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    const claimId = first.body.criteria[0].claims[0].id;
    await call(app, 'POST', `/jobs/${job.id}/claims/${claimId}/verdict`, { as: REVIEWER, body: { decision: 'return', reason: 'Quote the final report.' } });
    const second = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(second.status).toBe(200);
    expect(second.body.criteria[0].claims.map((c: { status: string }) => c.status)).toEqual(['returned', 'awaiting_review']);
  });

  it('responds 409 JOB_DONE for a done job and 404 for an unknown job', async () => {
    const { app } = await makeServer();
    const job = await newJob(app, [WORDING_1]);
    const run = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    await call(app, 'POST', `/jobs/${job.id}/claims/${run.body.criteria[0].claims[0].id}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    const again = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect([again.status, again.body.error.code]).toEqual([409, 'JOB_DONE']);
    const missing = await call(app, 'POST', '/jobs/missing/runs', { as: REVIEWER });
    expect([missing.status, missing.body.error.code]).toEqual([404, 'JOB_NOT_FOUND']);
  });

  it('records nothing more when reviewers finish the job during the run', async () => {
    const gated = gatedRunner();
    const { app, storage } = await makeServer({ appDef: stubApp({ agentRunner: gated.runner }) });
    const job = await newJob(app, [WORDING_1]);
    const claimed = await call(app, 'POST', `/jobs/${job.id}/claims`, {
      as: { identity: 'outside-agent', role: 'agent' },
      body: { criterionId: job.criteria[0]!.id, criterionWording: WORDING_1, evidence: goodEvidence() },
    });
    const run = call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    await gated.started;
    await call(app, 'POST', `/jobs/${job.id}/claims/${claimed.body.claimId}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    gated.release();
    const reply = await run;
    expect(reply.body.error.code).toBe('AGENT_RUN_ERROR');
    expect(reply.body.jobState.status).toBe('done');
    const stored = await kinds(storage, job.id);
    expect(stored.at(-1)).toBe('verdict-recorded');
  });
});

describe('a run whose job is reset while it runs', () => {
  it('stores none of its claims on the re-seeded job, records nothing more, and says why', async () => {
    const gated = gatedRunner();
    const { app, storage } = await makeServer({ demo: true, appDef: stubApp({ agentRunner: gated.runner }) });
    const fresh = await kinds(storage, SEED_JOB_ID);
    const run = call(app, 'POST', `/jobs/${SEED_JOB_ID}/runs`, { as: REVIEWER });
    await gated.started;
    expect((await call(app, 'POST', '/reset', { as: REVIEWER })).status).toBe(200);
    gated.release();

    const reply = await run;
    expect([reply.status, reply.body.error.code]).toEqual([409, 'RUN_SUPERSEDED']);
    expect(reply.body.error.message).toContain('the job was replaced since this run started (a demo reset puts the sample jobs back)');
    expect(reply.body.jobState).toMatchObject({ id: SEED_JOB_ID, runStartedAt: null });

    // The same job and criterion ids, but only the seed's own events: no claim from the old run.
    expect(await kinds(storage, SEED_JOB_ID)).toEqual(fresh);
    const after = (await call(app, 'GET', `/jobs/${SEED_JOB_ID}`)).body;
    expect([after.status, after.runStartedAt]).toEqual(['in_review', null]);
    expect(after.criteria.map((c: { claims: { submitterIdentity: string }[] }) => c.claims.length)).toEqual([1, 0]);
  });

  it('says the job is gone when the reset removed it', async () => {
    const gated = gatedRunner();
    const { app } = await makeServer({ demo: true, appDef: stubApp({ agentRunner: gated.runner }) });
    const job = await newJob(app);
    const run = call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    await gated.started;
    expect((await call(app, 'POST', '/reset', { as: REVIEWER })).status).toBe(200);
    gated.release();

    const reply = await run;
    expect([reply.status, reply.body.error.code]).toEqual([409, 'RUN_SUPERSEDED']);
    expect(reply.body.error.message).toContain('the job was removed since this run started');
    expect(reply.body.jobState).toBeUndefined();
    expect((await call(app, 'GET', `/jobs/${job.id}`)).status).toBe(404);
  });
});

describe('a run that stays running', () => {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Storage whose appends of agent-run-completed fail `times` times with STORAGE_ERROR. */
  function failingCompletion(times: number): MemoryAdapter {
    const storage = new MemoryAdapter();
    const append = storage.appendBatch.bind(storage);
    let left = times;
    storage.appendBatch = async (jobId, events, expectedSeq) => {
      if (left > 0 && events.some((event) => event.kind === 'agent-run-completed')) {
        left -= 1;
        return { ok: false, error: { code: 'STORAGE_ERROR', message: 'database is locked' } };
      }
      return append(jobId, events, expectedSeq);
    };
    return storage;
  }

  it('retries the completion when storing it fails, so the run still ends', async () => {
    const storage = failingCompletion(2);
    const { app } = await makeServer({ storage });
    const job = await newJob(app);
    const reply = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('in_review');
    expect((await kinds(storage, job.id)).at(-1)).toBe('agent-run-completed');
  });

  it('refuses a new run while the stuck one is younger than staleRunAfterMs, and allows one after', async () => {
    const storage = failingCompletion(Number.POSITIVE_INFINITY);
    const { app } = await makeServer({ storage, appDef: stubApp({ agentRunner: { run: async () => ok([]) } }) });
    const job = await newJob(app);
    const stuck = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect([stuck.status, stuck.body.error.code]).toEqual([500, 'STORAGE_ERROR']);
    expect((await call(app, 'GET', `/jobs/${job.id}`)).body.status).toBe('running');

    // The default limit is ten minutes.
    const refused = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect([refused.status, refused.body.error.code]).toEqual([409, 'RUN_IN_PROGRESS']);
    expect(refused.body.error.message).toContain('10 minutes');

    // A second server on the same storage with a short limit lets a new run replace it.
    const shared = await makeServer({ storage, staleRunAfterMs: 5 });
    await pause(20);
    const replaced = await call(shared.app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(replaced.body.error?.code).not.toBe('RUN_IN_PROGRESS');
    const events = await storage.readEvents(job.id);
    const starts = events.ok ? events.value.filter((event) => event.kind === 'agent-run-started') : [];
    expect(starts).toHaveLength(2);
    expect(starts[1]).toMatchObject({ replacesRunStartedAt: stuck.body.jobState.runStartedAt });
  });

  it('does not let a replaced run that finishes late complete the run that replaced it', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    const agentRunner: AgentRunner = {
      run: async (snapshot) => {
        calls += 1;
        if (calls === 1) {
          markStarted();
          await gate;
        }
        return ok(snapshot.criteria.filter((c) => c.claims.length === 0).map((c) => ({ criterionId: c.id, criterionWording: c.wording, evidence: goodEvidence() })));
      },
    };
    const { app, storage } = await makeServer({ appDef: stubApp({ agentRunner }), staleRunAfterMs: 5 });
    const job = await newJob(app, [WORDING_1]);
    const first = call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    await started;
    await pause(20);
    const second = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(second.status).toBe(200);
    release();
    expect((await first).body.error.code).toBe('RUN_SUPERSEDED');
    const stored = await kinds(storage, job.id);
    expect(stored.filter((kind) => kind === 'agent-run-completed')).toHaveLength(1);
    expect(stored.at(-1)).toBe('agent-run-completed');
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.status).toBe('in_review');
  });

  it('stops a run replaced as stale from writing claims after the newer run has completed', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => (markStarted = resolve));
    // The first run claims the second criterion; the run that replaces it claims the first.
    const agentRunner: AgentRunner = {
      run: async (snapshot) => {
        calls += 1;
        const mine = calls;
        if (mine === 1) {
          markStarted();
          await gate;
        }
        const target = snapshot.criteria[mine === 1 ? 1 : 0]!;
        return ok([{ criterionId: target.id, criterionWording: target.wording, evidence: goodEvidence() }]);
      },
    };
    const { app, storage } = await makeServer({ appDef: stubApp({ agentRunner }), staleRunAfterMs: 5 });
    const job = await newJob(app);
    const first = call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    await started;
    await pause(20);
    const second = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect([second.status, second.body.status]).toEqual([200, 'in_review']);
    const before = await kinds(storage, job.id);

    release();
    const late = await first;
    expect([late.status, late.body.error.code]).toEqual([409, 'RUN_SUPERSEDED']);
    expect(late.body.error.message).toContain(`a newer run, started at ${second.body.runStartedAt}, replaced it`);
    expect(late.body.error.message).toMatch(/Nothing more from this run was stored\./);
    expect(late.body.jobState).toMatchObject({ status: 'in_review', runStartedAt: second.body.runStartedAt });

    expect(await kinds(storage, job.id)).toEqual(before);
    const state = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect(state.criteria.map((c: { claims: unknown[] }) => c.claims.length)).toEqual([1, 0]);
    expect([state.status, state.runStartedAt, state.runCompletedAt]).toEqual(['in_review', second.body.runStartedAt, second.body.runCompletedAt]);
  });

  it('shows no error from the last run while a new run is going', async () => {
    let fail = true;
    const gated = gatedRunner();
    const agentRunner: AgentRunner = {
      run: async (snapshot) => (fail ? err({ code: 'AGENT_RUN_ERROR', message: 'the runner broke' }) : gated.runner.run(snapshot)),
    };
    const { app } = await makeServer({ appDef: stubApp({ agentRunner }) });
    const job = await newJob(app);
    await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect((await call(app, 'GET', `/jobs/${job.id}`)).body.lastRunError).toContain('the runner broke');
    fail = false;
    const run = call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    await gated.started;
    const during = (await call(app, 'GET', `/jobs/${job.id}`)).body;
    expect([during.status, during.lastRunError]).toEqual(['running', null]);
    gated.release();
    await run;
  });
});

describe('createApp staleRunAfterMs', () => {
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('refuses %s as the limit', async (staleRunAfterMs) => {
    await expect(makeServer({ staleRunAfterMs })).rejects.toThrow(/staleRunAfterMs/);
  });
});
