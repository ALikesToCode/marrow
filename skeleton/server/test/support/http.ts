import type { Hono } from 'hono';
import type { ActingIdentity, AppDefinition, JobState, StorageAdapter } from '@marrow/core';
import { MemoryAdapter } from '../../src/adapters/memory';
import { createApp } from '../../src/factory';
import { makeHeaderIdentityProvider } from '../../src/identity';
import type { ServerEnv } from '../../src/job-store';
import { REVIEWER, stubApp } from './stub-app';

export interface Reply {
  status: number;
  /** Read loosely; each test asserts the fields it relies on. */
  body: any;
}

export interface CallOptions {
  body?: unknown;
  rawBody?: string | undefined;
  as?: ActingIdentity | undefined;
}

export async function call(
  app: Hono<ServerEnv>,
  method: string,
  path: string,
  { body, rawBody, as }: CallOptions = {},
): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (as !== undefined) {
    headers['X-Acting-Identity'] = as.identity;
    headers['X-Acting-Role'] = as.role;
  }
  const init: RequestInit = { method, headers };
  if (rawBody !== undefined || body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = rawBody ?? JSON.stringify(body);
  }
  const response = await app.request(path, init);
  const text = await response.text();
  return { status: response.status, body: text === '' ? null : JSON.parse(text) };
}

export interface TestServer<S extends StorageAdapter> {
  app: Hono<ServerEnv>;
  storage: S;
}

export async function makeServer<S extends StorageAdapter = MemoryAdapter>(
  options: { appDef?: AppDefinition; storage?: S; demo?: boolean; staleRunAfterMs?: number } = {},
): Promise<TestServer<S>> {
  const storage = (options.storage ?? new MemoryAdapter()) as S;
  const app = await createApp(storage, options.appDef ?? stubApp(), makeHeaderIdentityProvider(), {
    demo: options.demo ?? false,
    ...(options.staleRunAfterMs !== undefined ? { staleRunAfterMs: options.staleRunAfterMs } : {}),
  });
  return { app, storage };
}

export const WORDING_1 = 'The report has a summary section.';
export const WORDING_2 = 'The report lists every session.';
export const WORDING_3 = 'The report names its author.';

/** Creates a job with two criteria, written by REVIEWER, and returns its state. */
export async function newJob(app: Hono<ServerEnv>, criteria: string[] = [WORDING_1, WORDING_2]): Promise<JobState> {
  const created = await call(app, 'POST', '/jobs', {
    as: REVIEWER,
    body: { spec: { title: 'Invented report', fields: { programme: 'Sample programme' } }, criteria },
  });
  if (created.status !== 201) throw new Error(`job not created: ${JSON.stringify(created.body)}`);
  const read = await call(app, 'GET', `/jobs/${created.body.jobId}`);
  return read.body as JobState;
}
