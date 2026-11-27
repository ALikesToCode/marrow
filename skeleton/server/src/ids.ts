import type { Id, IsoTimestamp } from '@marrow/core';

/**
 * Ids and timestamps for the server. Core never reads the environment for these;
 * the server produces them and passes them in.
 * `crypto.randomUUID` is a global in Node 22 and in Cloudflare Workers.
 */
export function newId(): Id {
  return crypto.randomUUID();
}

export function nowIso(): IsoTimestamp {
  return new Date().toISOString();
}
