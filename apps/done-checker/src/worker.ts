// The hosted demo on Cloudflare Workers: D1 storage and the recorded executor, in demo mode.
//
// Workers cannot start processes, so this version never runs a command. Its checks replay results
// recorded by running the local done-checker on the sample (sample/recorded-results.json), and every
// check result says it was replayed. The built web app is served as static assets; requests under
// /api reach this Worker first (see wrangler.jsonc).

import type { Hono } from 'hono';
import { D1Adapter } from '@marrow/server/d1';
import type { D1DatabaseLike } from '@marrow/server/d1';
import recordings from '../sample/recorded-results.json' with { type: 'json' };
import { createDoneCheckerApi } from './api.ts';
import { RecordedExecutor } from './recorded-executor.ts';
import type { RecordingFile } from './recorded-executor.ts';

// Export only types and the default handler from this module: the Workers runtime treats every
// other named export as an entrypoint and refuses to start when one is not a handler.

/** The folder name the sample tasks' repositories appear under in the hosted demo. */
const RECORDED_REPO_ROOT = 'recorded-sample';

export interface Env {
  DB: D1DatabaseLike;
  ASSETS: { fetch(request: Request): Promise<Response> };
}

let api: Promise<Hono> | undefined;

/** Creates the API once per isolate, since start-up reads storage and stores the sample tasks. */
function apiFor(env: Env): Promise<Hono> {
  api ??= createDoneCheckerApi({
    storage: new D1Adapter(env.DB),
    executor: new RecordedExecutor(recordings as RecordingFile, RECORDED_REPO_ROOT),
    mode: 'recorded',
    sampleRepoRoot: RECORDED_REPO_ROOT,
    demo: true,
  }).catch((thrown: unknown) => {
    api = undefined;
    throw thrown;
  });
  return api;
}

// Workers need a default export for the fetch handler; this is the one exception to the
// no-default-exports rule.
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname !== '/api' && !pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    return (await apiFor(env)).fetch(request);
  },
};
