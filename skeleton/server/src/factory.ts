import { Hono } from 'hono';
import { isBlank, validateAppDefinition } from '@marrow/core';
import type { AppDefinition, AppError, ErrorCode, IdentityProvider, StorageAdapter } from '@marrow/core';
import { errorResponse } from './http-errors';
import { ACTING_IDENTITY_HEADER } from './identity';
import { newId, nowIso } from './ids';
import type { ServerDeps, ServerEnv } from './job-store';
import { hasMetaStore } from './meta-store';
import { describeThrown } from './plain-data';
import { registerClaimRoutes } from './routes/claims';
import { registerCriterionRoutes } from './routes/criteria';
import { registerJobRoutes } from './routes/jobs';
import { registerResetRoute } from './routes/reset';
import { registerRunRoutes } from './routes/runs';
import { registerVerdictRoutes } from './routes/verdicts';
import { appendSeedJobs } from './seed-loader';
import { validateSeedAtStartup } from './validate-seed';

export interface CreateAppOptions {
  /** Registers POST /reset. Without it, that path does not exist and returns 404. */
  demo?: boolean;
  /**
   * How long a run may stay running before a new run may replace it, in milliseconds. A run whose
   * process died, or whose completion could not be stored, would otherwise block the job for good.
   * Defaults to 10 minutes; set it above the longest run the app's agent takes.
   */
  staleRunAfterMs?: number;
}

export const DEFAULT_STALE_RUN_AFTER_MS = 10 * 60 * 1000;

/** Methods that change nothing, so they need no cross-site defence. */
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Thrown by `createApp` when the app definition, seed data or storage cannot be used. */
export class StartupError extends Error {
  readonly code: ErrorCode;

  constructor(error: AppError) {
    super(`Marrow could not start: ${error.message}`);
    this.name = 'StartupError';
    this.code = error.code;
  }
}

/**
 * Creates the Marrow HTTP API for one app.
 *
 * Start-up, before the app is returned: validate the app definition, validate the seed data and
 * run its claims through the checks, then store any seed job not already in storage. Any failure
 * rejects with a `StartupError` that says what is wrong.
 *
 * The returned Hono app uses only Web-standard APIs, so it runs on Node and on Cloudflare Workers.
 * A Worker should create it once per isolate and reuse it, since start-up reads storage.
 */
export async function createApp(
  storage: StorageAdapter,
  appDef: AppDefinition,
  identityProvider: IdentityProvider,
  opts: CreateAppOptions = {},
): Promise<Hono<ServerEnv>> {
  const valid = validateAppDefinition(appDef);
  if (!valid.ok) throw new StartupError(valid.error);
  if (typeof appDef.agentIdentity !== 'string' || isBlank(appDef.agentIdentity)) {
    throw new StartupError({ code: 'IDENTITY_MISSING', message: 'the app definition has no agentIdentity' });
  }

  const staleRunAfterMs = opts.staleRunAfterMs ?? DEFAULT_STALE_RUN_AFTER_MS;
  if (typeof staleRunAfterMs !== 'number' || !Number.isFinite(staleRunAfterMs) || staleRunAfterMs <= 0) {
    throw new StartupError({
      code: 'APP_DEFINITION_INVALID',
      message: `the staleRunAfterMs option must be a positive number of milliseconds, not ${String(staleRunAfterMs)}`,
    });
  }

  const seedJobs = await validateSeedAtStartup(appDef);
  if (!seedJobs.ok) throw new StartupError(seedJobs.error);

  if (opts.demo === true && !hasMetaStore(storage)) {
    throw new StartupError({
      code: 'STORAGE_ERROR',
      message: 'demo reset needs a storage adapter that can record the reset time (setMeta and getMeta)',
    });
  }

  const seeded = await appendSeedJobs(storage, seedJobs.value);
  if (!seeded.ok) throw new StartupError(seeded.error);

  const deps: ServerDeps = { storage, appDef, newId, now: nowIso, staleRunAfterMs };
  const app = new Hono<ServerEnv>();

  // Cross-site request defence. A page on another site can make a browser send a form or a simple
  // POST, but a request with a custom header only after a CORS preflight, and this server answers
  // none and sends no CORS headers. So every write must carry X-Acting-Identity, even under an
  // identity provider that does not read it; an empty value passes here and is refused later by
  // any route that needs an identity.
  app.use('*', async (c, next) => {
    if (!READ_METHODS.has(c.req.method) && c.req.header(ACTING_IDENTITY_HEADER) === undefined) {
      return errorResponse(c, {
        code: 'IDENTITY_HEADER_MISSING',
        message: `this ${c.req.method} request has no ${ACTING_IDENTITY_HEADER} header`,
      });
    }
    await next();
  });

  app.use('*', async (c, next) => {
    const acting = identityProvider({ header: (name) => c.req.header(name) });
    c.set('acting', {
      identity: typeof acting?.identity === 'string' ? acting.identity : '',
      role: typeof acting?.role === 'string' ? acting.role : '',
    });
    await next();
  });

  registerJobRoutes(app, deps);
  registerRunRoutes(app, deps);
  registerClaimRoutes(app, deps);
  registerVerdictRoutes(app, deps);
  registerCriterionRoutes(app, deps);
  if (opts.demo === true && hasMetaStore(storage)) {
    registerResetRoute(app, { ...deps, storage });
  }

  app.notFound((c) =>
    errorResponse(c, { code: 'NOT_FOUND', message: `there is no route for ${c.req.method} ${c.req.path}` }),
  );
  app.onError((thrown, c) =>
    errorResponse(c, { code: 'INTERNAL_ERROR', message: `the server failed unexpectedly: ${describeThrown(thrown)}` }),
  );

  return app;
}
