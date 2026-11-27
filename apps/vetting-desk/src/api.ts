import { Hono } from 'hono';
import type { StorageAdapter } from '@marrow/core';
import { createApp } from '@marrow/server';
import { vettingDesk } from './app';
import { vettingIdentityProvider } from './identity';

export interface VettingApiOptions {
  /** Turns on POST /api/reset, which restores the sample jobs. */
  demo: boolean;
}

/**
 * The whole HTTP side of the vetting desk: the Marrow API under /api, plus GET /api/info, which
 * tells the web app whether demo reset is on. The same app runs on Node and on Workers.
 * Start-up reads storage, so create it once per process or Workers isolate.
 */
export async function createVettingApi(storage: StorageAdapter, options: VettingApiOptions): Promise<Hono> {
  const marrow = await createApp(storage, vettingDesk, vettingIdentityProvider, { demo: options.demo });
  const app = new Hono();
  app.get('/api/info', (c) => c.json({ app: 'vetting-desk', demo: options.demo }));
  app.route('/api', marrow);
  app.notFound((c) =>
    c.json(
      {
        error: {
          code: 'NOT_FOUND',
          message: `There is no route for ${c.req.method} ${c.req.path}. Check the method and path.`,
        },
      },
      404,
    ),
  );
  return app;
}
