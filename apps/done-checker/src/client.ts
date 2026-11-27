// A small HTTP client for the done-checker API, used by the CLI and the MCP server. It acts as the
// coding agent: it can read tasks and submit claims, and has no way to record a verdict.
//
// It imports only types from the skeleton and `.ts` files with no runtime imports, so it runs under
// plain Node (22.18 or later strips the types) without a build step.

import type { Claim, Criterion, Evidence, JobState, ListEntry } from '@marrow/core';
import { AGENT_IDENTITY, AGENT_ROLE } from './evidence.ts';

export const DEFAULT_SERVER_URL = 'http://127.0.0.1:8787/api';

export interface ClientConfig {
  /** Where the API is mounted, such as http://127.0.0.1:8787/api. */
  baseUrl: string;
  identity: string;
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
}

/** Reads MARROW_DONE_URL and MARROW_DONE_IDENTITY, with the local server and the agent as defaults. */
export function configFromEnv(env: Readonly<Record<string, string | undefined>>): ClientConfig {
  return {
    baseUrl: env['MARROW_DONE_URL']?.trim() || DEFAULT_SERVER_URL,
    identity: env['MARROW_DONE_IDENTITY']?.trim() || AGENT_IDENTITY,
  };
}

/** The server could not be reached, or it refused the request. */
export class ServerError extends Error {
  override readonly name = 'ServerError';
  readonly code: string;
  /** HTTP status, or 0 when no answer came. */
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface SubmittedClaim {
  task: JobState;
  criterion: Criterion;
  claim: Claim;
}

export class DoneCheckerClient {
  readonly #base: string;
  readonly #identity: string;
  readonly #fetch: (input: string, init: RequestInit) => Promise<Response>;

  constructor(config: ClientConfig) {
    this.#base = config.baseUrl.replace(/\/+$/, '');
    this.#identity = config.identity;
    this.#fetch = config.fetch ?? ((input, init) => globalThis.fetch(input, init));
  }

  get baseUrl(): string {
    return this.#base;
  }

  /** Every task, oldest first. */
  async listTasks(): Promise<JobState[]> {
    const listed = await this.#request<{ jobs: ListEntry[] }>('GET', '/jobs');
    return Promise.all(listed.jobs.map((entry) => this.getTask(entry.id)));
  }

  async getTask(taskId: string): Promise<JobState> {
    return this.#request<JobState>('GET', `/jobs/${encodeURIComponent(taskId)}`);
  }

  /** A task and one of its criteria, named by its id or its number (1 for the first). */
  async getCriterion(taskId: string, criterionRef: string): Promise<{ task: JobState; criterion: Criterion }> {
    const task = await this.getTask(taskId);
    const criterion = findCriterion(task, criterionRef);
    if (criterion === undefined) {
      const known = task.criteria.map((c, i) => `${i + 1} (${c.id})`).join(', ');
      throw new ServerError('CRITERION_NOT_FOUND', 404, `Task ${taskId} has no criterion "${criterionRef}". Its criteria are: ${known}.`);
    }
    return { task, criterion };
  }

  /**
   * Submits a claim for one criterion, from getCriterion. The server refuses evidence of another
   * kind than the criterion's rule names (EVIDENCE_KIND_NOT_ALLOWED), and runs the checks before it
   * stores the claim; the stored claim, with its check results, is returned.
   */
  async submitClaim(taskId: string, criterion: Pick<Criterion, 'id' | 'wording'>, evidence: Evidence): Promise<SubmittedClaim> {
    const created = await this.#request<{ claimId: string }>('POST', `/jobs/${encodeURIComponent(taskId)}/claims`, {
      criterionId: criterion.id,
      criterionWording: criterion.wording,
      evidence,
    });
    const task = await this.getTask(taskId);
    const current = task.criteria.find((c) => c.id === criterion.id);
    const claim = current?.claims.find((c) => c.id === created.claimId);
    if (current === undefined || claim === undefined) {
      throw new ServerError('CLAIM_NOT_FOUND', 500, `The server stored claim ${created.claimId} but did not return it.`);
    }
    return { task, criterion: current, claim };
  }

  async #request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Acting-Identity': this.#identity,
      'X-Acting-Role': AGENT_ROLE,
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let response: Response;
    let text: string;
    try {
      response = await this.#fetch(`${this.#base}${path}`, init);
      text = await response.text();
    } catch {
      throw new ServerError(
        'NETWORK_ERROR',
        0,
        `Could not reach the done-checker at ${this.#base}. Start it with "pnpm --filter @marrow/done-checker dev", or set MARROW_DONE_URL.`,
      );
    }
    let parsed: unknown = undefined;
    try {
      parsed = text === '' ? undefined : JSON.parse(text);
    } catch {
      // Not JSON; handled below.
    }
    if (!response.ok) {
      const error = (parsed as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
      const code = typeof error?.code === 'string' ? error.code : 'HTTP_ERROR';
      const message = typeof error?.message === 'string' ? error.message : `The server answered with HTTP ${response.status}.`;
      throw new ServerError(code, response.status, message);
    }
    if (parsed === undefined) {
      throw new ServerError('INVALID_RESPONSE', response.status, `The server sent a response that is not JSON (${method} ${path}).`);
    }
    return parsed as T;
  }
}

/** A criterion by its id, or by its number in the task (1 for the first). */
export function findCriterion(task: JobState, ref: string): Criterion | undefined {
  const byId = task.criteria.find((criterion) => criterion.id === ref);
  if (byId !== undefined) return byId;
  if (/^[1-9]\d*$/.test(ref)) return task.criteria[Number(ref) - 1];
  return undefined;
}
