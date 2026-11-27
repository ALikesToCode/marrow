import type { Hono } from 'hono';
import { changeCriterion, ok } from '@marrow/core';
import { checkContractWriter } from '../claim-intake';
import { errorResponse } from '../http-errors';
import { appendToJob, loadJob, withConflictRetry } from '../job-store';
import type { ServerDeps, ServerEnv } from '../job-store';
import { parseCriterionBody } from '../request-validation';
import { readJsonBody } from './read-body';

/**
 * POST /jobs/:jobId/criteria/:criterionId
 *
 * Changing a criterion's wording retires every claim made on it so far. Only a person who may
 * review changes the done contract; the event records who did.
 */
export function registerCriterionRoutes(app: Hono<ServerEnv>, deps: ServerDeps): void {
  app.post('/jobs/:jobId/criteria/:criterionId', async (c) => {
    const acting = c.get('acting');
    const refused = checkContractWriter(deps.appDef, acting);
    if (refused !== null) return errorResponse(c, refused);
    const body = await readJsonBody(c);
    if (!body.ok) return errorResponse(c, body.error);
    const parsed = parseCriterionBody(body.value);
    if (!parsed.ok) return errorResponse(c, { code: 'INVALID_REQUEST', message: parsed.error });

    const jobId = c.req.param('jobId');
    const criterionId = c.req.param('criterionId');
    const changed = await withConflictRetry(async () => {
      const loaded = await loadJob(deps.storage, jobId);
      if (!loaded.ok) return loaded;
      const command = changeCriterion(
        loaded.value.state,
        deps.appDef,
        criterionId,
        parsed.value.newWording,
        acting,
        deps.newId(),
        deps.now(),
      );
      if (!command.ok) return command;
      const appended = await appendToJob(deps.storage, jobId, loaded.value, command.value);
      if (!appended.ok) return appended;
      return ok(criterionId);
    });
    if (!changed.ok) return errorResponse(c, changed.error);
    return c.json({ criterionId: changed.value }, 200);
  });
}
