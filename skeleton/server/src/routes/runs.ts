import type { Hono } from 'hono';
import { completeRun, criterionNeedsClaim, err, ok, startRun } from '@marrow/core';
import type { AppError, ClaimInput, Id, IsoTimestamp, JobState, Result } from '@marrow/core';
import { submitClaimWithChecks } from '../claim-intake';
import { errorResponse } from '../http-errors';
import { appendToJob, loadJob, withConflictRetry } from '../job-store';
import type { LoadedJob, ServerDeps, ServerEnv } from '../job-store';
import { describeThrown, readOnlyCopy } from '../plain-data';
import { parseClaimInput } from '../request-validation';

/**
 * POST /jobs/:jobId/runs — the built-in agent run.
 *
 * 1. Append agent-run-started (refused with 409 when the job is done or already running).
 * 2. Call the app's runner with a frozen snapshot.
 * 3. Submit each returned claim through the normal claim path, under `appDef.agentIdentity`.
 * 4. Append agent-run-completed, with the error text when the run failed.
 *
 * A runner that returns an error, throws, returns no claims, or returns a claim the server refuses
 * still ends with agent-run-completed. Storing the completion is retried; if it still cannot be
 * stored, or the process dies mid-run, a new run may replace this one once it has been running for
 * longer than `staleRunAfterMs`. Claims already stored stay stored: the record is append-only.
 *
 * Before each claim and before the completion, the run checks that it is still the job's current
 * run: that the job's latest agent-run-started event is the one it wrote, and that run is not
 * finished. A newer run that replaced it as stale, or a demo reset that replaced or removed the
 * job, fails that check; the run then stops, stores nothing more, and answers 409 RUN_SUPERSEDED.
 */
export function registerRunRoutes(app: Hono<ServerEnv>, deps: ServerDeps): void {
  app.post('/jobs/:jobId/runs', async (c) => {
    const outcome = await runAgent(deps, c.req.param('jobId'));
    if (outcome.kind === 'not-started') return errorResponse(c, outcome.error);
    if (outcome.kind === 'superseded') {
      return errorResponse(c, outcome.error, outcome.state === null ? {} : { jobState: outcome.state });
    }
    if (outcome.error === null) return c.json(outcome.state, 200);
    return errorResponse(c, outcome.error, { jobState: outcome.state });
  });
}

export type RunOutcome =
  | { kind: 'not-started'; error: AppError }
  | { kind: 'finished'; state: JobState; error: AppError | null }
  /** The run stopped because it is no longer the job's current run; `state` is null when the job is gone. */
  | { kind: 'superseded'; state: JobState | null; error: AppError };

/** What a run knows about itself: the start event it wrote, and the start time that event set. */
interface RunMark {
  startEventId: Id;
  startedAt: IsoTimestamp;
}

export async function runAgent(deps: ServerDeps, jobId: Id): Promise<RunOutcome> {
  const started = await withConflictRetry(async (): Promise<Result<{ state: JobState; run: RunMark }, AppError>> => {
    const loaded = await loadJob(deps.storage, jobId);
    if (!loaded.ok) return loaded;
    const command = startRun(loaded.value.state, deps.newId(), deps.now(), { staleRunAfterMs: deps.staleRunAfterMs });
    if (!command.ok) return command;
    const appended = await appendToJob(deps.storage, jobId, loaded.value, command.value);
    if (!appended.ok) return appended;
    const [event] = command.value;
    return ok({ state: appended.value, run: { startEventId: event.id, startedAt: event.occurredAt } });
  });
  if (!started.ok) return { kind: 'not-started', error: started.error };
  const run = started.value.run;
  const guard = (loaded: LoadedJob): AppError | null => notThisRun(loaded, run);

  let failure: AppError | null = null;
  let latest = started.value.state;
  const claims = await callRunner(deps, latest);
  if (!claims.ok) {
    failure = claims.error;
  } else {
    for (const [i, input] of claims.value.entries()) {
      const intake = await submitClaimWithChecks(deps, jobId, input, deps.appDef.agentIdentity, { guard });
      if (!intake.ok) {
        const stopped = supersededBy(intake.error);
        if (stopped !== null) return superseded(deps, jobId, stopped);
        failure = {
          code: 'AGENT_RUN_ERROR',
          message: `the agent's claim ${i + 1} of ${claims.value.length} (criterion "${input.criterionId}") was refused: ${intake.error.code}: ${intake.error.message}`,
        };
        break;
      }
      latest = intake.value.state;
    }
  }

  // A run left running blocks the job until it is stale, so a failed store of the completion is
  // tried again, as a conflict is.
  const completed = await withConflictRetry(async (): Promise<Result<JobState, AppError>> => {
    const loaded = await loadJob(deps.storage, jobId);
    if (!loaded.ok) return loaded;
    // A newer run or a reset replaced this one; its completion is not this run's to record.
    const refused = guard(loaded.value);
    if (refused !== null) return err(refused);
    // Done is terminal: if reviewers finished the job during the run, record nothing more.
    if (loaded.value.state.status === 'done') return ok(loaded.value.state);
    const command = completeRun(loaded.value.state, failure?.message ?? null, deps.newId(), deps.now());
    if (!command.ok) return command;
    return appendToJob(deps.storage, jobId, loaded.value, command.value);
  }, ['CONFLICT', 'STORAGE_ERROR']);
  if (!completed.ok) {
    const stopped = supersededBy(completed.error);
    if (stopped !== null) return superseded(deps, jobId, stopped);
    const message = `the run could not be recorded as finished: ${completed.error.message}`;
    return { kind: 'finished', state: latest, error: { code: completed.error.code, message } };
  }
  return { kind: 'finished', state: completed.value, error: failure };
}

const NOTHING_MORE = 'Nothing more from this run was stored';

/**
 * Null while `run` is still the job's current run: the job's latest agent-run-started event is the
 * one the run wrote, at the time it wrote, and no completion has been recorded for it. Otherwise
 * the RUN_SUPERSEDED error that says what took its place.
 */
function notThisRun(loaded: LoadedJob, run: RunMark): AppError | null {
  const { state } = loaded;
  if (loaded.runStartEventId === run.startEventId && state.runStartedAt === run.startedAt && state.runCompletedAt === null) {
    return null;
  }
  let why: string;
  if (loaded.runStartEventId === null || state.runStartedAt === null) {
    why = 'the job was replaced since this run started (a demo reset puts the sample jobs back), so it no longer holds this run';
  } else if (loaded.runStartEventId !== run.startEventId) {
    why = `a newer run, started at ${state.runStartedAt}, replaced it`;
  } else {
    why = 'it is already recorded as finished';
  }
  return { code: 'RUN_SUPERSEDED', message: `the agent run stopped: ${why}. ${NOTHING_MORE}` };
}

/**
 * The RUN_SUPERSEDED error for a write the run could not make because it is no longer the job's
 * current run, or null for any other error. A job that is gone was removed by a demo reset, since
 * nothing else deletes a job.
 */
function supersededBy(error: AppError): AppError | null {
  if (error.code === 'RUN_SUPERSEDED') return error;
  if (error.code === 'JOB_NOT_FOUND') {
    return {
      code: 'RUN_SUPERSEDED',
      message: `the agent run stopped: the job was removed since this run started (a demo reset removes every job, then puts the sample jobs back). ${NOTHING_MORE}`,
    };
  }
  return null;
}

/** The outcome for a run that stopped, with the job as it is now, when it still exists. */
async function superseded(deps: ServerDeps, jobId: Id, error: AppError): Promise<RunOutcome> {
  const loaded = await loadJob(deps.storage, jobId);
  return { kind: 'superseded', state: loaded.ok ? loaded.value.state : null, error };
}

/** Calls the runner and checks what it returned. Never throws. */
async function callRunner(deps: ServerDeps, state: JobState): Promise<Result<ClaimInput[], AppError>> {
  let returned: unknown;
  try {
    returned = await deps.appDef.agentRunner.run(readOnlyCopy(state));
  } catch (thrown: unknown) {
    return agentRunError(`the agent runner stopped with an error: ${describeThrown(thrown)}`);
  }
  if (returned === null || typeof returned !== 'object' || !('ok' in returned)) {
    return agentRunError('the agent runner returned something other than a result');
  }
  const result = returned as Result<unknown, Partial<AppError>>;
  if (!result.ok) {
    const code = typeof result.error?.code === 'string' ? `${result.error.code}: ` : '';
    return agentRunError(`the agent runner reported an error: ${code}${String(result.error?.message ?? 'no message')}`);
  }
  if (!Array.isArray(result.value)) {
    return agentRunError('the agent runner returned something other than a list of claims');
  }
  if (result.value.length === 0) {
    return err({ code: 'ZERO_CLAIMS', message: zeroClaimsMessage(state) });
  }
  const claims: ClaimInput[] = [];
  for (const [i, value] of result.value.entries()) {
    const parsed = parseClaimInput(value, `claims[${i}]`);
    if (!parsed.ok) return agentRunError(`the agent returned a malformed claim. ${parsed.error}`);
    claims.push(parsed.value);
  }
  return ok(claims);
}

/**
 * An empty list is fine for the runner when nothing is left to claim, so say so. Otherwise a
 * criterion still needs a claim and the runner gave none, either by its script's choice or because
 * it is broken; the server cannot tell which, so the message names both. Each message carries its
 * own next step.
 */
function zeroClaimsMessage(state: JobState): string {
  if (!state.criteria.some(criterionNeedsClaim)) {
    return 'the agent returned no claims because nothing is left to claim: every criterion is accepted or has a claim waiting for review. Review the waiting claims, and start a new run if one is returned';
  }
  return 'the agent returned no claims; at least one claim is required. A criterion still needs a claim: it has none, or its latest claim was returned or rejected by a check. If the agent should claim it, check the agent runner or its script, then start a new run';
}

function agentRunError(message: string): Result<never, AppError> {
  return err({ code: 'AGENT_RUN_ERROR', message });
}
