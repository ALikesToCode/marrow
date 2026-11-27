import { EMPTY_STATE, applyEvent, err, ok, replayLog } from '@marrow/core';
import type {
  ActingIdentity,
  AppDefinition,
  AppError,
  Id,
  IsoTimestamp,
  JobEvent,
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
  /** How long a run may stay running before a new run may replace it. */
  staleRunAfterMs: number;
}

/** Hono environment: the identity middleware stores the acting identity on each request. */
export interface ServerEnv {
  Variables: { acting: ActingIdentity };
}

export interface LoadedJob {
  state: JobState;
  /** The number of events read; the expectedSeq for the next append. */
  seq: number;
  /** The id of the last event read, or null for a new job; the expectedLastEventId for the next append. */
  lastEventId: Id | null;
  /**
   * The id of the job's latest agent-run-started event, or null when no run has started. A run
   * compares it with the start event it wrote to tell whether it is still the job's current run.
   */
  runStartEventId: Id | null;
}

/** A job that does not exist yet, for the append that creates it. */
export const NEW_JOB: LoadedJob = { state: EMPTY_STATE, seq: 0, lastEventId: null, runStartEventId: null };

/** Reads a job's log and replays it. */
export async function loadJob(storage: StorageAdapter, jobId: Id): Promise<Result<LoadedJob, AppError>> {
  const events = await storage.readEvents(jobId);
  if (!events.ok) return events;
  const replayed = replayLog(events.value);
  if (!replayed.ok) return replayed;
  return {
    ok: true,
    value: {
      state: replayed.value,
      seq: events.value.length,
      lastEventId: events.value.at(-1)?.id ?? null,
      runStartEventId: events.value.findLast((event) => event.kind === 'agent-run-started')?.id ?? null,
    },
  };
}

/**
 * Appends events built from the job as `loaded` read it, and returns the state they lead to.
 *
 * First the events are applied to that state, one by one: a batch any of whose events does not
 * apply would leave the stored log unreadable, so it is refused with REPLAY_ERROR and nothing is
 * stored. Then the append names both the length and the last event read, so a log changed or
 * replaced since (a demo reset re-seeds a log of the same length with new ids) is a CONFLICT, and
 * `withConflictRetry` reads the job again.
 */
export async function appendToJob(
  storage: StorageAdapter,
  jobId: Id,
  loaded: LoadedJob,
  events: JobEvent[],
): Promise<Result<JobState, AppError>> {
  let state = loaded.state;
  for (const [i, event] of events.entries()) {
    const applied = applyEvent(state, event);
    if (!applied.ok) {
      return err({
        code: 'REPLAY_ERROR',
        message: `the change was not saved: event ${i + 1} of ${events.length} (${event.kind}) does not apply to the job as stored: ${applied.error.message}`,
      });
    }
    state = applied.value;
  }
  const appended = await storage.appendBatch(jobId, events, loaded.seq, loaded.lastEventId);
  if (!appended.ok) return appended;
  return ok(state);
}

/** One first try plus up to three retries. */
export const MAX_WRITE_ATTEMPTS = 4;

/**
 * Runs a whole read, derive, command and append cycle, and runs it again from the start when the
 * append reports CONFLICT (another request wrote to the job first), or another code in `retryOn`.
 * After the last attempt the error is returned to the caller.
 */
export async function withConflictRetry<T>(
  attempt: () => Promise<Result<T, AppError>>,
  retryOn: readonly AppError['code'][] = ['CONFLICT'],
): Promise<Result<T, AppError>> {
  let result = await attempt();
  for (let tries = 1; tries < MAX_WRITE_ATTEMPTS && !result.ok && retryOn.includes(result.error.code); tries++) {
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
