import type { Hono } from 'hono';
import { applyEvent, completeRun, criterionNeedsClaim, err, ok, startRun } from '@marrow/core';
import type { AppError, ClaimInput, Id, JobState, Result } from '@marrow/core';
import { submitClaimWithChecks } from '../claim-intake';
import { errorResponse } from '../http-errors';
import { loadJob, withConflictRetry } from '../job-store';
import type { ServerDeps, ServerEnv } from '../job-store';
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
 */
export function registerRunRoutes(app: Hono<ServerEnv>, deps: ServerDeps): void {
  app.post('/jobs/:jobId/runs', async (c) => {
    const outcome = await runAgent(deps, c.req.param('jobId'));
    if (outcome.kind === 'not-started') return errorResponse(c, outcome.error);
    if (outcome.error === null) return c.json(outcome.state, 200);
    return errorResponse(c, outcome.error, { jobState: outcome.state });
  });
}

export type RunOutcome =
  | { kind: 'not-started'; error: AppError }
  | { kind: 'finished'; state: JobState; error: AppError | null };

export async function runAgent(deps: ServerDeps, jobId: Id): Promise<RunOutcome> {
  const started = await withConflictRetry(async (): Promise<Result<JobState, AppError>> => {
    const loaded = await loadJob(deps.storage, jobId);
    if (!loaded.ok) return loaded;
    const command = startRun(loaded.value.state, deps.newId(), deps.now(), { staleRunAfterMs: deps.staleRunAfterMs });
    if (!command.ok) return command;
    const appended = await deps.storage.appendBatch(jobId, command.value, loaded.value.seq);
    if (!appended.ok) return appended;
    return applyEvent(loaded.value.state, command.value[0]);
  });
  if (!started.ok) return { kind: 'not-started', error: started.error };

  let failure: AppError | null = null;
  let latest = started.value;
  const claims = await callRunner(deps, started.value);
  if (!claims.ok) {
    failure = claims.error;
  } else {
    for (const [i, input] of claims.value.entries()) {
      const intake = await submitClaimWithChecks(deps, jobId, input, deps.appDef.agentIdentity);
      if (!intake.ok) {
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
    // Done is terminal: if reviewers finished the job during the run, record nothing more.
    if (loaded.value.state.status === 'done') return ok(loaded.value.state);
    // A newer run replaced this one as stale; its completion is not this run's to record.
    if (loaded.value.state.runStartedAt !== started.value.runStartedAt) return ok(loaded.value.state);
    const command = completeRun(loaded.value.state, failure?.message ?? null, deps.newId(), deps.now());
    if (!command.ok) return command;
    const appended = await deps.storage.appendBatch(jobId, command.value, loaded.value.seq);
    if (!appended.ok) return appended;
    return applyEvent(loaded.value.state, command.value[0]);
  }, ['CONFLICT', 'STORAGE_ERROR']);
  if (!completed.ok) {
    const message = `the run could not be recorded as finished: ${completed.error.message}`;
    return { kind: 'finished', state: latest, error: { code: completed.error.code, message } };
  }
  return { kind: 'finished', state: completed.value, error: failure };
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
