import type {
  ActingIdentity,
  ClaimInput,
  ClaimStatus,
  CriterionInput,
  Decision,
  ErrorCode,
  JobSpec,
  JobState,
  JobStatus,
  ListEntry,
} from './types';

/** Header the server's demo identity provider reads the acting identity from. */
export const ACTING_IDENTITY_HEADER = 'X-Acting-Identity';
/** Header the server's demo identity provider reads the acting role from. */
export const ACTING_ROLE_HEADER = 'X-Acting-Role';

/** Error codes the client itself produces, in addition to the server's codes. */
export type ClientErrorCode =
  | 'NETWORK_ERROR'
  | 'HTTP_ERROR'
  | 'INVALID_RESPONSE'
  | 'IDENTITY_HEADER_INVALID';

export type ApiErrorCode = ErrorCode | ClientErrorCode | (string & {});

/** A failed request. `message` is written for the person using the screen. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly code: ApiErrorCode;
  /** HTTP status, or 0 when no response arrived. */
  readonly status: number;
  /** The parsed response body, when there was one. */
  readonly body: unknown;

  constructor(code: ApiErrorCode, status: number, message: string, body?: unknown) {
    super(message);
    this.code = code;
    this.status = status;
    this.body = body;
  }
}

export interface ApiClientConfig {
  /** Where the marrow server is mounted, for example `/api` or `https://example.org`. */
  baseUrl: string;
  /**
   * Returns who the person is acting as. It is read at the moment of each
   * request and sent in the X-Acting-Identity and X-Acting-Role headers.
   * Return null to send no identity, so the server uses its own default.
   * Every POST carries X-Acting-Identity all the same, empty when there is
   * no identity: the server refuses a write without it, which is what stops
   * a page on another site from making one.
   */
  getActingAs?: () => ActingIdentity | null | undefined;
  /** The fetch to use. Defaults to the global fetch. */
  fetch?: (input: string, init: RequestInit) => Promise<Response>;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

export interface CreateJobInput {
  spec: JobSpec;
  /** Each criterion is a wording, or a wording with the rule that says which evidence it takes. */
  criteria: Array<string | CriterionInput>;
}

export interface CreateJobResponse {
  jobId: string;
  status: JobStatus;
}

export interface SubmitClaimResponse {
  claimId: string;
  claimStatus: ClaimStatus;
}

export interface ChangeCriterionResponse {
  criterionId: string;
}

export interface VerdictInput {
  decision: Decision;
  /** Required (1 to 1000 characters) to return a claim; optional to accept one. */
  reason: string | null;
}

/** One function per server route. */
export interface ApiClient {
  /** GET /jobs */
  listJobs(options?: RequestOptions): Promise<ListEntry[]>;
  /** GET /jobs/:jobId */
  getJob(jobId: string, options?: RequestOptions): Promise<JobState>;
  /** POST /jobs */
  createJob(input: CreateJobInput, options?: RequestOptions): Promise<CreateJobResponse>;
  /** POST /jobs/:jobId/runs */
  startRun(jobId: string, options?: RequestOptions): Promise<JobState>;
  /** POST /jobs/:jobId/claims */
  submitClaim(
    jobId: string,
    input: ClaimInput,
    options?: RequestOptions,
  ): Promise<SubmitClaimResponse>;
  /** POST /jobs/:jobId/criteria/:criterionId */
  changeCriterion(
    jobId: string,
    criterionId: string,
    newWording: string,
    options?: RequestOptions,
  ): Promise<ChangeCriterionResponse>;
  /** POST /jobs/:jobId/claims/:claimId/verdict */
  recordVerdict(
    jobId: string,
    claimId: string,
    input: VerdictInput,
    options?: RequestOptions,
  ): Promise<JobState>;
  /** POST /reset (only present when the server runs in demo mode) */
  reset(options?: RequestOptions): Promise<{ ok: true }>;
}

const HEADER_SAFE = /^[\x20-\x7E]*$/;

/**
 * Creates the client the screens use. Create it once, outside render: the
 * screens start fetching again whenever they get a different client.
 */
export function createApiClient(config: ApiClientConfig): ApiClient {
  const base = config.baseUrl.replace(/\/+$/, '');
  const doFetch =
    config.fetch ?? ((input: string, init: RequestInit) => globalThis.fetch(input, init));

  async function request<T>(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    options: RequestOptions | undefined,
    parse: (value: unknown) => T | undefined,
  ): Promise<T> {
    const headers = new Headers({ Accept: 'application/json' });
    const acting = config.getActingAs?.();
    if (acting) {
      const identity = acting.identity.trim();
      const role = acting.role.trim();
      if (!HEADER_SAFE.test(identity) || !HEADER_SAFE.test(role)) {
        throw new ApiError(
          'IDENTITY_HEADER_INVALID',
          0,
          'The acting identity or role contains characters that cannot be sent to the server. Use plain letters, digits and punctuation.',
        );
      }
      headers.set(ACTING_IDENTITY_HEADER, identity);
      headers.set(ACTING_ROLE_HEADER, role);
    } else if (method === 'POST') {
      headers.set(ACTING_IDENTITY_HEADER, '');
    }
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers.set('Content-Type', 'application/json');
      init.body = JSON.stringify(body);
    }
    if (options?.signal) init.signal = options.signal;

    let response: Response;
    let text: string;
    try {
      response = await doFetch(base + path, init);
      text = await response.text();
    } catch (error) {
      if (isAbort(error, options?.signal)) throw error;
      throw new ApiError(
        'NETWORK_ERROR',
        0,
        'Could not reach the server. Check that it is running, then try again.',
      );
    }

    let parsed: unknown;
    let parseFailed = false;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parseFailed = true;
      }
    }

    if (!response.ok) {
      const envelope = readErrorEnvelope(parsed);
      if (envelope) {
        throw new ApiError(envelope.code, response.status, envelope.message, parsed);
      }
      throw new ApiError(
        'HTTP_ERROR',
        response.status,
        `The server answered with HTTP ${response.status}. Try again in a moment.`,
        parsed,
      );
    }

    const value = parseFailed ? undefined : parse(parsed);
    if (value === undefined) {
      throw new ApiError(
        'INVALID_RESPONSE',
        response.status,
        `The server sent a response the screen cannot read (${method} ${path}). Check that the server and the screens are the same version.`,
        parsed,
      );
    }
    return value;
  }

  const job = (id: string) => `/jobs/${encodeURIComponent(id)}`;

  return {
    listJobs: (options) =>
      request('GET', '/jobs', undefined, options, (body) =>
        isRecord(body) && Array.isArray(body.jobs) && body.jobs.every(isListEntry)
          ? (body.jobs as ListEntry[])
          : undefined,
      ),
    getJob: (jobId, options) =>
      request('GET', job(jobId), undefined, options, asJobState),
    createJob: (input, options) =>
      request('POST', '/jobs', input, options, (body) =>
        isRecord(body) && typeof body.jobId === 'string'
          ? (body as unknown as CreateJobResponse)
          : undefined,
      ),
    startRun: (jobId, options) =>
      request('POST', `${job(jobId)}/runs`, undefined, options, asJobState),
    submitClaim: (jobId, input, options) =>
      request('POST', `${job(jobId)}/claims`, input, options, (body) =>
        isRecord(body) && typeof body.claimId === 'string'
          ? (body as unknown as SubmitClaimResponse)
          : undefined,
      ),
    changeCriterion: (jobId, criterionId, newWording, options) =>
      request(
        'POST',
        `${job(jobId)}/criteria/${encodeURIComponent(criterionId)}`,
        { newWording },
        options,
        (body) =>
          isRecord(body) && typeof body.criterionId === 'string'
            ? (body as unknown as ChangeCriterionResponse)
            : undefined,
      ),
    recordVerdict: (jobId, claimId, input, options) =>
      request(
        'POST',
        `${job(jobId)}/claims/${encodeURIComponent(claimId)}/verdict`,
        { decision: input.decision, reason: input.reason },
        options,
        asJobState,
      ),
    reset: (options) =>
      request('POST', '/reset', undefined, options, (body) =>
        isRecord(body) && body.ok === true ? { ok: true as const } : undefined,
      ),
  };
}

/** True when the error is the abort of a request the caller cancelled. */
export function isAbort(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name: unknown }).name === 'AbortError'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isListEntry(value: unknown): boolean {
  return isRecord(value) && typeof value.id === 'string';
}

function asJobState(body: unknown): JobState | undefined {
  return isRecord(body) &&
    typeof body.id === 'string' &&
    typeof body.status === 'string' &&
    isRecord(body.spec) &&
    Array.isArray(body.criteria)
    ? (body as unknown as JobState)
    : undefined;
}

function readErrorEnvelope(body: unknown): { code: string; message: string } | undefined {
  if (!isRecord(body) || !isRecord(body.error)) return undefined;
  const { code, message } = body.error;
  return typeof code === 'string' && typeof message === 'string' ? { code, message } : undefined;
}
