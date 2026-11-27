import type { Hono } from 'hono';
import { applyEvent, err, ok, recordVerdict } from '@marrow/core';
import type { AppError, JobState, Result } from '@marrow/core';
import { checkActingIdentity } from '../claim-intake';
import { findClaim } from '../claim-batch';
import { errorResponse } from '../http-errors';
import { loadJob, withConflictRetry } from '../job-store';
import type { ServerDeps, ServerEnv } from '../job-store';
import { parseVerdictBody } from '../request-validation';
import { readJsonBody } from './read-body';

/**
 * POST /jobs/:jobId/claims/:claimId/verdict
 *
 * The reviewer is whoever the identity provider says is acting. Core's recordVerdict enforces the
 * gate policy (allowed roles, no self-review unless the app allows it, reason rules) for every
 * identity alike, agent or person.
 */
export function registerVerdictRoutes(app: Hono<ServerEnv>, deps: ServerDeps): void {
  app.post('/jobs/:jobId/claims/:claimId/verdict', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return errorResponse(c, body.error);
    const parsed = parseVerdictBody(body.value);
    if (!parsed.ok) {
      const code = parsed.error.field === 'reason' ? 'VERDICT_REASON_INVALID' : 'INVALID_REQUEST';
      return errorResponse(c, { code, message: parsed.error.message });
    }
    const { decision, reason } = parsed.value;

    const acting = c.get('acting');
    const identityProblem = checkActingIdentity(acting);
    if (identityProblem !== null) return errorResponse(c, identityProblem);

    const jobId = c.req.param('jobId');
    const claimId = c.req.param('claimId');
    const recorded = await withConflictRetry(async (): Promise<Result<JobState, AppError>> => {
      const loaded = await loadJob(deps.storage, jobId);
      if (!loaded.ok) return loaded;
      const { state, seq } = loaded.value;
      // Done is terminal. Core's recordVerdict refuses it too; checking here gives a clearer message.
      if (state.status === 'done') {
        return err({ code: 'JOB_DONE', message: 'this job is already done, so no further verdicts can be recorded' });
      }
      const command = recordVerdict(state, deps.appDef, claimId, acting, decision, reason, deps.newId(), deps.now());
      if (!command.ok) return err(explain(command.error, state, claimId, acting.role, deps.appDef.gatePolicy.allowedRoles));
      const [event] = command.value;
      const appended = await deps.storage.appendBatch(jobId, command.value, seq);
      if (!appended.ok) return appended;
      const next = applyEvent(state, event);
      if (!next.ok) return next;
      return ok(next.value);
    });
    if (!recorded.ok) return errorResponse(c, recorded.error);
    return c.json(recorded.value, 200);
  });
}

/** Rewords the gate-policy refusals so the reviewer can see what was wrong. */
function explain(
  error: AppError,
  state: JobState,
  claimId: string,
  role: string,
  allowedRoles: readonly string[],
): AppError {
  switch (error.code) {
    case 'SELF_REVIEW_FORBIDDEN':
      return {
        code: error.code,
        message: 'self-review is not permitted: you submitted the evidence for this claim, so you may not review it',
      };
    case 'ROLE_NOT_PERMITTED':
      return {
        code: error.code,
        message: `the role "${role}" is not permitted to record verdicts; roles that may review: ${allowedRoles.join(', ')}`,
      };
    case 'CLAIM_NOT_AWAITING_REVIEW': {
      const status = findClaim(state, claimId)?.status ?? 'unknown';
      return { code: error.code, message: `this claim is ${status.replace(/_/g, ' ')}, not awaiting review` };
    }
    case 'CLAIM_ALREADY_DECIDED': {
      const status = findClaim(state, claimId)?.status ?? 'unknown';
      return { code: error.code, message: `this claim is ${status}, so it already has a verdict` };
    }
    default:
      return error;
  }
}
