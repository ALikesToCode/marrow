import { replayLog } from '@marrow/core';
import type {
  ActingIdentity,
  AppDefinition,
  AppError,
  Id,
  IsoTimestamp,
  JobState,
  Result,
  StorageAdapter,
} from '@marrow/core';

/** What every route needs. Ids and the clock are injected so they stay out of core. */
export interface ServerDeps {
  storage: StorageAdapter;
  appDef: AppDefinition;
  newId: () => Id;
  now: () => IsoTimestamp;
}

/** Hono environment: the identity middleware stores the acting identity on each request. */
export interface ServerEnv {
  Variables: { acting: ActingIdentity };
}

export interface LoadedJob {
  state: JobState;
  /** The number of events read; the expectedSeq for the next append. */
  seq: number;
}

/** Reads a job's log and replays it. */
export async function loadJob(storage: StorageAdapter, jobId: Id): Promise<Result<LoadedJob, AppError>> {
  const events = await storage.readEvents(jobId);
  if (!events.ok) return events;
  const replayed = replayLog(events.value);
  if (!replayed.ok) return replayed;
  return { ok: true, value: { state: replayed.value, seq: events.value.length } };
}

/** One first try plus up to three retries. */
export const MAX_WRITE_ATTEMPTS = 4;

/**
 * Runs a whole read, derive, command and append cycle, and runs it again from the start when the
 * append reports CONFLICT (another request wrote to the job first). After the last attempt the
 * CONFLICT is returned to the caller.
 */
export async function withConflictRetry<T>(
  attempt: () => Promise<Result<T, AppError>>,
): Promise<Result<T, AppError>> {
  let result = await attempt();
  for (let tries = 1; tries < MAX_WRITE_ATTEMPTS && !result.ok && result.error.code === 'CONFLICT'; tries++) {
    result = await attempt();
  }
  if (!result.ok && result.error.code === 'CONFLICT') {
    return {
      ok: false,
      error: {
        code: 'CONFLICT',
        message: `other changes to this job kept being saved first; gave up after ${MAX_WRITE_ATTEMPTS} attempts`,
      },
    };
  }
  return result;
}
