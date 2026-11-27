import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { AppError, ErrorCode } from '@marrow/core';

/**
 * Codes the HTTP layer adds to core's catalogue: a body that is not the expected shape, a write
 * without the acting-identity header, a path with no route, and an unexpected failure inside the
 * server.
 */
export type ServerErrorCode =
  | ErrorCode
  | 'INVALID_REQUEST'
  | 'IDENTITY_HEADER_MISSING'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR';

export interface HttpError {
  code: ServerErrorCode;
  message: string;
}

/** Every error response has this body, plus any extra fields a route adds (such as jobState). */
export interface ErrorBody {
  error: HttpError;
}

export const HTTP_STATUS: Record<ServerErrorCode, ContentfulStatusCode> = {
  JOB_NOT_FOUND: 404,
  CRITERION_NOT_FOUND: 404,
  CLAIM_NOT_FOUND: 404,
  NOT_FOUND: 404,
  JOB_DONE: 409,
  RUN_IN_PROGRESS: 409,
  RUN_SUPERSEDED: 409,
  WORDING_MISMATCH: 409,
  CRITERION_RETIRED: 409,
  CHECK_NOT_EXPECTED: 409,
  CHECK_ALREADY_RECORDED: 409,
  CLAIM_NOT_AWAITING_REVIEW: 409,
  CLAIM_ALREADY_DECIDED: 409,
  CRITERION_SATISFIED: 409,
  CLAIM_PENDING: 409,
  CONFLICT: 409,
  SELF_REVIEW_FORBIDDEN: 403,
  ROLE_NOT_PERMITTED: 403,
  AGENT_IDENTITY_NOT_PERMITTED: 403,
  IDENTITY_MISSING: 400,
  VERDICT_REASON_INVALID: 400,
  SPEC_SHAPE_INVALID: 400,
  ZERO_CLAIMS: 400,
  UNKNOWN_EVIDENCE_KIND: 400,
  EVIDENCE_KIND_NOT_ALLOWED: 400,
  INVALID_REQUEST: 400,
  IDENTITY_HEADER_MISSING: 400,
  UNKNOWN_EVENT_KIND: 500,
  REPLAY_ERROR: 500,
  STORAGE_ERROR: 500,
  LABEL_MISSING: 500,
  APP_DEFINITION_INVALID: 500,
  SEED_INVALID: 500,
  AGENT_RUN_ERROR: 500,
  INTERNAL_ERROR: 500,
};

/**
 * What the caller should do next, appended to the message that says what happened. ZERO_CLAIMS is
 * left out: the run route words its next step to match why the agent returned no claims.
 */
const NEXT_STEP: Partial<Record<ServerErrorCode, string>> = {
  JOB_NOT_FOUND: 'Check the job id, or list the jobs to find it.',
  CRITERION_NOT_FOUND: "Check the criterion id against the job's current criteria.",
  CLAIM_NOT_FOUND: "Check the claim id against the job's current claims.",
  NOT_FOUND: 'Check the method and path.',
  JOB_DONE: 'A done job is closed. Create a new job for further work.',
  RUN_IN_PROGRESS: 'Wait for the current run to finish, then start a new one.',
  RUN_SUPERSEDED: 'Reload the job to see where it stands, and start a new run if it still needs one.',
  WORDING_MISMATCH: "Read the job again and submit the claim with the criterion's current wording.",
  CRITERION_RETIRED: "Submit a new claim against the criterion's current wording.",
  CLAIM_NOT_AWAITING_REVIEW:
    'Only a claim that passed all its checks and has no verdict can be reviewed. Review a claim that is awaiting review.',
  CLAIM_ALREADY_DECIDED: 'Submit a new claim if more work is needed.',
  CRITERION_SATISFIED: 'Claim a criterion that has no accepted claim yet.',
  CLAIM_PENDING: 'Wait for a person to accept or return that claim. If it is returned, claim the criterion again.',
  CONFLICT: 'Reload the job and try again.',
  SELF_REVIEW_FORBIDDEN: 'Ask a different reviewer to record the verdict.',
  ROLE_NOT_PERMITTED: 'Act as a role that may review, or ask someone who has one.',
  AGENT_IDENTITY_NOT_PERMITTED: 'A person must do this. Act as a person, not as the agent.',
  IDENTITY_MISSING: 'Act as a named identity of 1 to 256 characters, then try again.',
  VERDICT_REASON_INVALID: 'A return needs a reason of 1 to 1000 characters; an accept reason may be up to 1000.',
  SPEC_SHAPE_INVALID: 'Correct that field and send the job again.',
  UNKNOWN_EVIDENCE_KIND: 'Use one of the evidence kinds this app accepts.',
  EVIDENCE_KIND_NOT_ALLOWED: "Read the criterion's rule and submit evidence of the kind it names.",
  INVALID_REQUEST: 'Correct the request body and try again.',
  IDENTITY_HEADER_MISSING:
    'Send every write with an X-Acting-Identity header. A page on another site cannot add it, so the server refuses writes without it.',
  UNKNOWN_EVENT_KIND: "The job's stored record is damaged. Ask the operator to check storage.",
  REPLAY_ERROR: "The job's stored record is damaged. Ask the operator to check storage.",
  STORAGE_ERROR: 'Try again shortly. If it keeps failing, ask the operator to check storage.',
  AGENT_RUN_ERROR: 'The run is recorded as finished with this error. Fix the cause, then start a new run.',
  INTERNAL_ERROR: 'Try again. If it keeps failing, ask the operator to check the server log.',
};

/** Turns an error into the message a person reads: what happened, then what to do next. */
export function toHttpError(error: AppError | HttpError): HttpError {
  const happened = asSentence(error.message);
  const next = NEXT_STEP[error.code];
  return { code: error.code, message: next === undefined ? happened : `${happened} ${next}` };
}

export function errorResponse(
  c: Context,
  error: AppError | HttpError,
  extra: Record<string, unknown> = {},
): Response {
  const body: ErrorBody & Record<string, unknown> = { error: toHttpError(error), ...extra };
  return c.json(body, HTTP_STATUS[error.code]);
}

function asSentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed === '') return 'The request failed.';
  const capitalised = trimmed[0]!.toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capitalised) ? capitalised : `${capitalised}.`;
}
