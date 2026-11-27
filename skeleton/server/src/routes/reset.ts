import type { Hono } from 'hono';
import type { StorageAdapter } from '@marrow/core';
import { checkContractWriter } from '../claim-intake';
import { errorResponse } from '../http-errors';
import type { ServerDeps, ServerEnv } from '../job-store';
import { LAST_RESET_AT_KEY } from '../meta-store';
import type { MetaStore } from '../meta-store';
import { loadSeed } from '../seed-loader';

/**
 * POST /reset — demo only. `createApp` registers it only when created with `{ demo: true }`.
 *
 * Clears every job's events, stores the seed jobs again, then records the reset time in the meta
 * table, apart from the event log. Clearing is the one exception to the append-only record and
 * exists only so a demo can start over. Only a person who may write the done contract may reset,
 * since a reset replaces every contract with the seed's.
 */
export function registerResetRoute(
  app: Hono<ServerEnv>,
  deps: ServerDeps & { storage: StorageAdapter & MetaStore },
): void {
  app.post('/reset', async (c) => {
    const refused = checkContractWriter(deps.appDef, c.get('acting'));
    if (refused !== null) return errorResponse(c, refused);
    const cleared = await deps.storage.clear();
    if (!cleared.ok) {
      return errorResponse(c, { code: cleared.error.code, message: `reset failed while clearing the jobs: ${cleared.error.message}` });
    }
    const resetAt = deps.now();
    const seeded = await loadSeed(deps.appDef, deps.storage, resetAt, deps.newId);
    if (!seeded.ok) {
      return errorResponse(c, { code: seeded.error.code, message: `reset failed while restoring the sample jobs: ${seeded.error.message}` });
    }
    const recorded = await deps.storage.setMeta(LAST_RESET_AT_KEY, resetAt);
    if (!recorded.ok) {
      return errorResponse(c, { code: recorded.error.code, message: `the sample jobs were restored, but the reset time could not be recorded: ${recorded.error.message}` });
    }
    return c.json({ ok: true as const, resetAt, jobs: seeded.value.loaded }, 200);
  });
}
