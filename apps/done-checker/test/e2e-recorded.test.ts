// The hosted demo's setup (recorded executor and the committed recordings) through the real server:
// the same outcomes as a live run, and every result says it was replayed.

import type { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import recordings from '../sample/recorded-results.json' with { type: 'json' };
import { SAMPLE_TASKS } from '../src/app.ts';
import { RecordedExecutor } from '../src/recorded-executor.ts';
import type { RecordingFile } from '../src/recorded-executor.ts';
import { AS_AGENT, AS_DEVELOPER, getJob, memoryApi, post } from './http-support.ts';

const ROOT = 'recorded-sample';
let app: Hono;

beforeAll(async () => {
  app = await memoryApi({
    executor: new RecordedExecutor(recordings as RecordingFile, ROOT),
    mode: 'recorded',
    sampleRepoRoot: ROOT,
    demo: true,
  });
});

describe('the hosted demo', () => {
  it('reaches the outcome each sample claim expects, from the recordings alone', async () => {
    for (const task of SAMPLE_TASKS) {
      const job = await getJob(app, task.id);
      for (const claim of task.claims) {
        const latest = job.criteria.find((c) => c.id === claim.criterionId)?.claims.at(-1);
        expect([task.id, claim.criterionId, latest?.status]).toEqual([
          task.id,
          claim.criterionId,
          claim.expect === 'review' ? 'awaiting_review' : 'rejected_by_check',
        ]);
      }
    }
  });

  it('says every check result was replayed from a recording', async () => {
    for (const task of SAMPLE_TASKS) {
      const job = await getJob(app, task.id);
      for (const criterion of job.criteria) {
        for (const claim of criterion.claims) {
          for (const result of claim.checkResults) {
            expect(result.reason).toMatch(/Replayed (a recorded run|git results recorded)/);
            expect(result.reason).not.toMatch(/^Ran |Read the change with git/);
          }
        }
      }
    }
  });

  it('says it cannot run commands', async () => {
    const about = (await (await app.request('/api/about')).json()) as { mode: string; modeNote: string };
    expect(about.mode).toBe('recorded');
    expect(about.modeNote).toMatch(/cannot run commands/);
  });

  it('rejects a claim on a task it has no recordings for, and says why', async () => {
    const created = await post(
      app,
      '/api/jobs',
      { spec: { title: 'New task', fields: { change: 'x', repository: '/home/me/project', testCommand: 'npm test' } }, criteria: ['The tests pass.'] },
      AS_DEVELOPER,
    );
    const { jobId } = (await created.json()) as { jobId: string };
    const criterion = (await getJob(app, jobId)).criteria[0]!;
    const response = await post(
      app,
      `/api/jobs/${jobId}/claims`,
      { criterionId: criterion.id, criterionWording: criterion.wording, evidence: { evidenceKind: 'tests-pass', payload: {} } },
      AS_AGENT,
    );
    expect(((await response.json()) as { claimStatus: string }).claimStatus).toBe('rejected_by_check');
    const reason = (await getJob(app, jobId)).criteria[0]?.claims[0]?.checkResults[0]?.reason;
    expect(reason).toMatch(/hosted demo has no recorded result for `npm test`/);
  });

  it('stays in demo mode, and lets only a developer reset', async () => {
    expect(((await (await app.request('/api/about')).json()) as { demo: boolean }).demo).toBe(true);
    for (const headers of [AS_AGENT, { ...AS_AGENT, 'X-Acting-Role': 'developer' }, { 'X-Acting-Identity': 'visitor', 'X-Acting-Role': 'viewer' }]) {
      expect((await post(app, '/api/reset', undefined, headers)).status).toBe(403);
    }
    expect((await post(app, '/api/reset', undefined, AS_DEVELOPER)).status).toBe(200);
  });

  it('keeps machine paths out of the recordings', () => {
    const text = JSON.stringify(recordings);
    expect(text).not.toMatch(/\/tmp\/|\/home\/|\/Users\//);
  });
});
