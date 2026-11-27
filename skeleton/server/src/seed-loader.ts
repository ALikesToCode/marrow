import { EMPTY_STATE, applyEvent, createJob, err, ok } from '@marrow/core';
import type {
  AppDefinition,
  AppError,
  Id,
  IsoTimestamp,
  JobEvent,
  Result,
  StorageAdapter,
} from '@marrow/core';
import { buildClaimBatch } from './claim-batch';
import { newId } from './ids';

export interface SeedJobEvents {
  jobId: Id;
  /** spec-created, then each seed claim with its check results. */
  events: JobEvent[];
  /** How many check results on this job's seed claims failed. */
  failingCheckResults: number;
}

/**
 * Turns the app's `SeedDefinition` into event lists, one per seed job, using core's commands and
 * the app's real checks. Seed claims go through the same claim path as any other claim, so their
 * check results are produced by the checks, not written by hand. Nothing is stored here.
 */
export async function buildSeedJobs(
  appDef: AppDefinition,
  now: IsoTimestamp,
  makeId: () => Id = newId,
): Promise<Result<SeedJobEvents[], AppError>> {
  const built: SeedJobEvents[] = [];
  for (const job of appDef.seedDefinition.jobs) {
    const created = createJob(
      appDef,
      job.spec,
      job.criteria.map((criterion) => criterion.wording),
      { jobId: job.id, criterionIds: job.criteria.map((criterion) => criterion.id), eventId: makeId() },
      now,
    );
    if (!created.ok) return seedInvalid(`seed job "${job.id}": ${created.error.message}`);
    const [specEvent] = created.value;
    const initial = applyEvent(EMPTY_STATE, specEvent);
    if (!initial.ok) return seedInvalid(`seed job "${job.id}": ${initial.error.message}`);

    const events: JobEvent[] = [specEvent];
    let state = initial.value;
    let failingCheckResults = 0;
    for (const [i, claim] of (job.claims ?? []).entries()) {
      const batch = await buildClaimBatch(state, appDef, claim, claim.submitterIdentity, makeId, now);
      if (!batch.ok) {
        return seedInvalid(`seed job "${job.id}", claim ${i + 1}: ${batch.error.message}`);
      }
      events.push(...batch.value.events);
      state = batch.value.state;
      failingCheckResults += batch.value.events.filter(
        (event) => event.kind === 'check-result-recorded' && !event.checkResult.passed,
      ).length;
    }
    built.push({ jobId: job.id, events, failingCheckResults });
  }
  return ok(built);
}

/**
 * Appends each seed job as one atomic batch at sequence 0. A seed job that already exists (a
 * persistent database from an earlier start) returns CONFLICT and is left as it is.
 */
export async function appendSeedJobs(
  storage: StorageAdapter,
  seedJobs: readonly SeedJobEvents[],
): Promise<Result<{ loaded: Id[]; alreadyPresent: Id[] }, AppError>> {
  const loaded: Id[] = [];
  const alreadyPresent: Id[] = [];
  for (const job of seedJobs) {
    const appended = await storage.appendBatch(job.jobId, job.events, 0);
    if (appended.ok) loaded.push(job.jobId);
    else if (appended.error.code === 'CONFLICT') alreadyPresent.push(job.jobId);
    else return appended;
  }
  return ok({ loaded, alreadyPresent });
}

/** Builds the seed jobs and appends them. Used by start-up and by demo reset. */
export async function loadSeed(
  appDef: AppDefinition,
  storage: StorageAdapter,
  now: IsoTimestamp,
  makeId: () => Id = newId,
): Promise<Result<{ loaded: Id[]; alreadyPresent: Id[] }, AppError>> {
  const built = await buildSeedJobs(appDef, now, makeId);
  if (!built.ok) return built;
  return appendSeedJobs(storage, built.value);
}

function seedInvalid(message: string): Result<never, AppError> {
  return err({ code: 'SEED_INVALID', message });
}
