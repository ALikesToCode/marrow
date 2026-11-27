import { describe, expect, it } from 'vitest';
import * as workerModule from '../src/worker.ts';
import type { Env } from '../src/worker.ts';

describe('the Workers entry', () => {
  it('exports only the default handler, since workerd treats every named export as an entrypoint', () => {
    expect(Object.keys(workerModule)).toEqual(['default']);
  });

  it('sends requests outside /api to the static assets without touching the database', async () => {
    const seen: string[] = [];
    const env = {
      DB: new Proxy({}, { get: () => { throw new Error('The database was used for a page request.'); } }),
      ASSETS: {
        fetch: async (request: Request) => {
          seen.push(new URL(request.url).pathname);
          return new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } });
        },
      },
    } as unknown as Env;
    for (const path of ['/', '/jobs/negative-prices', '/apix']) {
      const response = await workerModule.default.fetch(new Request(`https://demo.example${path}`), env);
      expect(response.status).toBe(200);
    }
    expect(seen).toEqual(['/', '/jobs/negative-prices', '/apix']);
  });
});
