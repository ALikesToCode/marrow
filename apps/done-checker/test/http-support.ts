import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import type { JobState } from '@marrow/core';
import { MemoryAdapter } from '@marrow/server';
import type { Hono } from 'hono';
import { createDoneCheckerApi } from '../src/api.ts';
import type { DoneCheckerApiOptions } from '../src/api.ts';
import { AGENT_IDENTITY, AGENT_ROLE, REVIEWER_ROLE } from '../src/evidence.ts';
import type { EvidenceKind } from '../src/evidence.ts';

/** A criterion as a developer writes it: its wording and the one evidence kind that proves it. */
export interface WrittenCriterion {
  wording: string;
  rule: { evidenceKind: EvidenceKind };
}

export function criterion(wording: string, evidenceKind: EvidenceKind): WrittenCriterion {
  return { wording, rule: { evidenceKind } };
}

export const TESTS_PASS = criterion('The tests pass.', 'tests-pass');
export const BUILD_PASSES = criterion('The build passes.', 'build-passes');
export const FILES_LISTED = criterion('The agent lists exactly the files it changed.', 'files-changed');

export const AS_DEVELOPER = { 'X-Acting-Identity': 'dev-reviewer', 'X-Acting-Role': REVIEWER_ROLE };
export const AS_AGENT = { 'X-Acting-Identity': AGENT_IDENTITY, 'X-Acting-Role': AGENT_ROLE };

/** The API with in-memory storage. */
export async function memoryApi(options: Omit<DoneCheckerApiOptions, 'storage'>): Promise<Hono> {
  return createDoneCheckerApi({ storage: new MemoryAdapter(), ...options });
}

export async function getJob(app: Hono, jobId: string): Promise<JobState> {
  const response = await app.request(`/api/jobs/${jobId}`);
  if (response.status !== 200) throw new Error(`GET job ${jobId} answered ${response.status}`);
  return (await response.json()) as JobState;
}

export async function post(app: Hono, path: string, body: unknown, headers: Record<string, string>): Promise<Response> {
  return app.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? null : JSON.stringify(body),
  });
}

/**
 * Returns, as the developer, the claim waiting for review on a criterion. The server takes one
 * claim at a time per criterion, so a test that claims a criterion the sample data already
 * claimed returns that claim first.
 */
export async function returnPendingClaim(app: Hono, jobId: string, criterionId: string): Promise<void> {
  const job = await getJob(app, jobId);
  const claims = job.criteria.find((c) => c.id === criterionId)?.claims ?? [];
  const pending = claims.filter((c) => c.status === 'awaiting_review').at(-1);
  if (pending === undefined) return;
  const response = await post(app, `/api/jobs/${jobId}/claims/${pending.id}/verdict`, { decision: 'return', reason: 'Claim it again.' }, AS_DEVELOPER);
  if (response.status !== 200) throw new Error(`returning claim ${pending.id} answered ${response.status}`);
}

/** Serves an app over real HTTP on 127.0.0.1 and a free port, for tests that spawn the bins. */
export async function listen(app: Hono): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }, (info: AddressInfo) => {
      resolve({
        url: `http://127.0.0.1:${info.port}/api`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}
