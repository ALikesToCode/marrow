import type { Hono } from 'hono';
import { createJob } from '@marrow/core';
import { checkContractWriter } from '../claim-intake';
import { errorResponse } from '../http-errors';
import { NEW_JOB, appendToJob, loadJob, withConflictRetry } from '../job-store';
import type { ServerDeps, ServerEnv } from '../job-store';
import { parseCreateJobBody } from '../request-validation';
import { readJsonBody } from './read-body';

/** POST /jobs, GET /jobs, GET /jobs/:jobId */
export function registerJobRoutes(app: Hono<ServerEnv>, deps: ServerDeps): void {
  app.post('/jobs', async (c) => {
    const acting = c.get('acting');
    const refused = checkContractWriter(deps.appDef, acting);
    if (refused !== null) return errorResponse(c, refused);
    const body = await readJsonBody(c);
    if (!body.ok) return errorResponse(c, body.error);
    const parsed = parseCreateJobBody(body.value, deps.appDef.specShape);
    if (!parsed.ok) return errorResponse(c, { code: 'SPEC_SHAPE_INVALID', message: parsed.error });
    const { spec, criteria } = parsed.value;

    const created = await withConflictRetry(async () => {
      const jobId = deps.newId();
      const command = createJob(
        deps.appDef,
        spec,
        criteria,
        acting,
        { jobId, criterionIds: criteria.map(() => deps.newId()), eventId: deps.newId() },
        deps.now(),
      );
      if (!command.ok) return command;
      const appended = await appendToJob(deps.storage, jobId, NEW_JOB, command.value);
      if (!appended.ok) return appended;
      return { ok: true as const, value: jobId };
    });
    if (!created.ok) return errorResponse(c, created.error);
    return c.json({ jobId: created.value, status: 'draft' as const }, 201);
  });

  app.get('/jobs', async (c) => {
    const listed = await deps.storage.listJobs();
    if (!listed.ok) return errorResponse(c, listed.error);
    return c.json({ jobs: listed.value }, 200);
  });

  app.get('/jobs/:jobId', async (c) => {
    const loaded = await loadJob(deps.storage, c.req.param('jobId'));
    if (!loaded.ok) return errorResponse(c, loaded.error);
    return c.json(loaded.value.state, 200);
  });
}
