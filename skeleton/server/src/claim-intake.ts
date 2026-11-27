import { checkContractAuthor, err, isBlank, ok } from '@marrow/core';
import type { ActingIdentity, AppDefinition, AppError, ClaimInput, ClaimStatus, Id, JobState, Result } from '@marrow/core';
import { buildClaimBatch, findClaim } from './claim-batch';
import { appendToJob, loadJob, withConflictRetry } from './job-store';
import type { LoadedJob, ServerDeps } from './job-store';

export const MAX_IDENTITY_LENGTH = 256;

/**
 * The acting identity recorded on claims and verdicts must be 1 to 256 characters, and show
 * something: spaces and format characters such as the zero-width space are no identity.
 */
export function checkActingIdentity(acting: ActingIdentity): AppError | null {
  if (isBlank(acting.identity)) {
    return { code: 'IDENTITY_MISSING', message: 'no acting identity was given' };
  }
  if (acting.identity.length > MAX_IDENTITY_LENGTH) {
    return {
      code: 'IDENTITY_MISSING',
      message: `the acting identity is ${acting.identity.length} characters long; the limit is ${MAX_IDENTITY_LENGTH}`,
    };
  }
  return null;
}

/**
 * Who may write or change the done contract, or reset the demo: a named identity of 1 to 256
 * characters, not the agent, in a role the gate policy lets review. Checked before the body is
 * read, so a refused caller learns nothing about the request.
 */
export function checkContractWriter(appDef: AppDefinition, acting: ActingIdentity): AppError | null {
  return checkActingIdentity(acting) ?? checkContractAuthor(appDef, acting);
}

export interface ClaimIntake {
  claimId: Id;
  claimStatus: ClaimStatus;
  state: JobState;
}

export interface ClaimIntakeOptions {
  /**
   * Run on the job as each attempt reads it, before the checks: a refusal stops the intake with
   * that error and stores nothing. The append names the length and last event read, so a job
   * changed after the guard passed is a CONFLICT, and the next attempt runs the guard again.
   */
  guard?: (loaded: LoadedJob) => AppError | null;
}

/**
 * The claim-submission flow used by POST /jobs/:jobId/claims and by the built-in agent run:
 * read and replay the job, run the checks, then append the claim and its check results as one
 * atomic batch at the sequence number that was read. On CONFLICT the whole cycle runs again,
 * checks included, against the newer state.
 */
export async function submitClaimWithChecks(
  deps: ServerDeps,
  jobId: Id,
  input: ClaimInput,
  submitterIdentity: string,
  options: ClaimIntakeOptions = {},
): Promise<Result<ClaimIntake, AppError>> {
  return withConflictRetry(async () => {
    const loaded = await loadJob(deps.storage, jobId);
    if (!loaded.ok) return loaded;
    const refused = options.guard?.(loaded.value) ?? null;
    if (refused !== null) return err(refused);
    const batch = await buildClaimBatch(
      loaded.value.state,
      deps.appDef,
      input,
      submitterIdentity,
      deps.newId,
      deps.now(),
    );
    if (!batch.ok) return batch;
    const appended = await appendToJob(deps.storage, jobId, loaded.value, batch.value.events);
    if (!appended.ok) return appended;
    const claim = findClaim(appended.value, batch.value.claimId);
    if (claim === undefined) {
      return err({ code: 'CLAIM_NOT_FOUND', message: `claim ${batch.value.claimId} is missing after it was saved` });
    }
    return ok({ claimId: claim.id, claimStatus: claim.status, state: appended.value });
  });
}
