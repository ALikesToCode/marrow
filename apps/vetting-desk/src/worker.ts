import type { Hono } from 'hono';
import { D1Adapter } from '@marrow/server/d1';
import type { D1DatabaseLike } from '@marrow/server/d1';
import { createVettingApi } from './api';

/** The bindings from wrangler.jsonc. */
export interface Env {
  DB: D1DatabaseLike;
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** "true" turns on POST /api/reset. */
  DEMO_MODE?: string;
}

let api: Promise<Hono> | null = null;

/** Creates the API once per isolate. A failed start is not cached, so the next request tries again. */
function apiFor(env: Env): Promise<Hono> {
  if (api === null) {
    const starting = createVettingApi(new D1Adapter(env.DB), { demo: env.DEMO_MODE === 'true' });
    api = starting;
    starting.catch(() => {
      if (api === starting) api = null;
    });
  }
  return api;
}

async function fetchHandler(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname !== '/api' && !pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
  try {
    return await (await apiFor(env)).fetch(request, env);
  } catch (thrown: unknown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    return Response.json({ error: { code: 'INTERNAL_ERROR', message: `The vetting desk could not start. ${message}` } }, { status: 500 });
  }
}

// Workers needs the module's default export to be the handler; the one default export in the app.
export default { fetch: fetchHandler };
