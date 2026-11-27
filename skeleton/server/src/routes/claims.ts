import type { Hono } from 'hono';
import { checkActingIdentity, submitClaimWithChecks } from '../claim-intake';
import { errorResponse } from '../http-errors';
import type { ServerDeps, ServerEnv } from '../job-store';
import { parseClaimInput } from '../request-validation';
import { readJsonBody } from './read-body';

/**
 * POST /jobs/:jobId/claims
 *
 * The body carries the criterion and the evidence only. Check results are produced by the server's
 * own check run; any check results in the body are ignored, and no route accepts them.
 */
export function registerClaimRoutes(app: Hono<ServerEnv>, deps: ServerDeps): void {
  app.post('/jobs/:jobId/claims', async (c) => {
    const body = await readJsonBody(c);
    if (!body.ok) return errorResponse(c, body.error);
    const input = parseClaimInput(body.value, 'body');
    if (!input.ok) return errorResponse(c, { code: 'INVALID_REQUEST', message: input.error });

    const acting = c.get('acting');
    const identityProblem = checkActingIdentity(acting);
    if (identityProblem !== null) return errorResponse(c, identityProblem);

    const intake = await submitClaimWithChecks(deps, c.req.param('jobId'), input.value, acting.identity);
    if (!intake.ok) return errorResponse(c, intake.error);
    return c.json({ claimId: intake.value.claimId, claimStatus: intake.value.claimStatus }, 201);
  });
}
