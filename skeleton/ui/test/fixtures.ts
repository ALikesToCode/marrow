// Invented sample data and a mocked server for the UI tests. No real names,
// documents or personal data.
import { vi } from 'vitest';
import type { Claim, Criterion, JobState } from '../src/types';

export const AGENT = 'demo-agent';
export const REVIEWER = 'reviewer-a';

export function claim(overrides: Partial<Claim> & Pick<Claim, 'id' | 'criterionId'>): Claim {
  return {
    criterionWording: 'Sample wording.',
    submitterIdentity: AGENT,
    evidence: { evidenceKind: 'quoted-passage', payload: { quote: 'Sample quote.' } },
    expectedChecks: ['quote-found'],
    checkResults: [{ checkName: 'quote-found', passed: true, reason: null }],
    verdict: null,
    status: 'awaiting_review',
    submittedAt: '2026-11-20T09:30:00.000Z',
    ...overrides,
  };
}

export function criterion(
  overrides: Partial<Criterion> & Pick<Criterion, 'id' | 'wording'>,
): Criterion {
  return { rule: null, claims: [], satisfied: false, changedBy: null, ...overrides };
}

export function job(overrides: Partial<JobState> & Pick<JobState, 'id'>): JobState {
  return {
    spec: { title: 'Sample job', fields: {} },
    criteria: [],
    status: 'draft',
    createdAt: '2026-11-20T09:00:00.000Z',
    createdBy: null,
    runStartedAt: null,
    runCompletedAt: null,
    lastRunError: null,
    ...overrides,
  };
}

/** A job in review with one claim of each interesting kind. */
export function reportJob(): JobState {
  return job({
    id: 'job-report',
    status: 'in_review',
    spec: { title: 'Sample monthly report', fields: { period: 'October', pages: 12 } },
    runStartedAt: '2026-11-20T09:10:00.000Z',
    runCompletedAt: '2026-11-20T09:11:00.000Z',
    criteria: [
      criterion({
        id: 'crit-summary',
        wording: 'The report includes a summary section.',
        claims: [
          claim({
            id: 'clm-summary',
            criterionId: 'crit-summary',
            criterionWording: 'The report includes a summary section.',
            evidence: {
              evidenceKind: 'quoted-passage',
              payload: { quote: 'Summary: three sample sessions were held.' },
            },
            expectedChecks: ['quote-found', 'section-present'],
            checkResults: [
              { checkName: 'quote-found', passed: true, reason: null },
              { checkName: 'section-present', passed: true, reason: 'Found a section named Summary.' },
            ],
          }),
        ],
      }),
      criterion({
        id: 'crit-totals',
        wording: 'The session counts add up to the stated total.',
        claims: [
          claim({
            id: 'clm-totals',
            criterionId: 'crit-totals',
            criterionWording: 'The session counts add up to the stated total.',
            evidence: { evidenceKind: 'count-table', payload: { stated: 365, rows: [120, 135, 100] } },
            expectedChecks: ['totals-match'],
            checkResults: [
              { checkName: 'totals-match', passed: false, reason: 'The rows add up to 355, not 365.' },
            ],
            status: 'rejected_by_check',
          }),
        ],
      }),
      criterion({
        id: 'crit-dates',
        wording: 'Every action item has a due date.',
        claims: [
          claim({
            id: 'clm-dates-old',
            criterionId: 'crit-dates',
            criterionWording: 'Every action item is listed.',
            status: 'retired',
          }),
          claim({
            id: 'clm-dates',
            criterionId: 'crit-dates',
            criterionWording: 'Every action item has a due date.',
            submittedAt: '2026-11-20T10:00:00.000Z',
            status: 'returned',
            verdict: {
              decision: 'return',
              reviewerIdentity: REVIEWER,
              reason: 'Item 4 has no due date in the quoted table.',
              selfReviewed: false,
              recordedAt: '2026-11-20T11:00:00.000Z',
            },
          }),
        ],
      }),
    ],
  });
}

/** A finished job whose only verdict was self-reviewed. */
export function doneJob(): JobState {
  return job({
    id: 'job-module',
    status: 'done',
    spec: { title: 'Sample training module', fields: {} },
    criteria: [
      criterion({
        id: 'crit-outline',
        wording: 'The module has an outline.',
        satisfied: true,
        claims: [
          claim({
            id: 'clm-outline',
            criterionId: 'crit-outline',
            criterionWording: 'The module has an outline.',
            submitterIdentity: REVIEWER,
            status: 'accepted',
            verdict: {
              decision: 'accept',
              reviewerIdentity: REVIEWER,
              reason: null,
              selfReviewed: true,
              recordedAt: '2026-11-21T08:00:00.000Z',
            },
          }),
        ],
      }),
    ],
  });
}

export function draftJob(): JobState {
  return job({
    id: 'job-draft',
    spec: { title: 'Sample draft job', fields: {} },
    criteria: [criterion({ id: 'crit-draft', wording: 'The draft has a title page.' })],
  });
}

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function errorResponse(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } });
}

export interface RecordedCall {
  method: string;
  path: string;
  headers: Headers;
  body: unknown;
}

export type Handler = (call: RecordedCall) => Response | Promise<Response>;

/**
 * A fetch that answers from handlers keyed by "METHOD /path". Unknown routes
 * answer 404 in the server's error envelope.
 */
export function mockServer(handlers: Record<string, Handler>, baseUrl = 'http://test.local/api') {
  const calls: RecordedCall[] = [];
  const fetch = vi.fn(async (input: string, init: RequestInit): Promise<Response> => {
    const method = init.method ?? 'GET';
    const path = input.startsWith(baseUrl) ? input.slice(baseUrl.length) : input;
    const call: RecordedCall = {
      method,
      path,
      headers: new Headers(init.headers),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const handler = handlers[`${method} ${path}`];
    if (!handler) return errorResponse(404, 'NOT_MOCKED', `No mock for ${method} ${path}.`);
    return handler(call);
  });
  return { fetch, calls, baseUrl };
}

/** Handlers that serve the given jobs from GET /jobs and GET /jobs/:id. */
export function jobRoutes(getJobs: () => JobState[]): Record<string, Handler> {
  const routes: Record<string, Handler> = {
    'GET /jobs': () =>
      json(200, { jobs: getJobs().map((j) => ({ id: j.id, createdAt: j.createdAt })) }),
  };
  for (const j of getJobs()) {
    routes[`GET /jobs/${j.id}`] = () => {
      const current = getJobs().find((candidate) => candidate.id === j.id);
      return current
        ? json(200, current)
        : errorResponse(404, 'JOB_NOT_FOUND', `Job ${j.id} was not found.`);
    };
  }
  return routes;
}
