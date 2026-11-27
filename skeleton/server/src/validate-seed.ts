import { err, isAgentIdentity, ok } from '@marrow/core';
import type { AppDefinition, AppError, Result } from '@marrow/core';
import { nowIso } from './ids';
import { isRecord, validateSpec } from './request-validation';
import { buildSeedJobs } from './seed-loader';
import type { SeedJobEvents } from './seed-loader';

/**
 * Start-up checks on the app's seed data, run before the server accepts requests:
 * 1. every required field is present (all missing fields are listed);
 * 2. ids are unique, each seed spec fits the app's spec shape, and no seed job names the agent
 *    as its author;
 * 3. every seed claim is accepted by core and run through the app's checks;
 * 4. at least one seed claim has evidence that a check rejects, so the demo shows that path.
 * Returns the built seed jobs so start-up can store them without running the checks twice.
 */
export async function validateSeedAtStartup(
  appDef: AppDefinition,
): Promise<Result<SeedJobEvents[], AppError>> {
  const shape = checkSeedShape(appDef.seedDefinition);
  if (!shape.ok) return shape;

  const jobIds = new Set<string>();
  for (const [j, job] of appDef.seedDefinition.jobs.entries()) {
    if (jobIds.has(job.id)) return seedInvalid(`two seed jobs share the id "${job.id}". Give each seed job its own id.`);
    jobIds.add(job.id);
    const criterionIds = new Set<string>();
    for (const criterion of job.criteria) {
      if (criterionIds.has(criterion.id)) {
        return seedInvalid(`seed job "${job.id}" has two criteria with the id "${criterion.id}". Give each criterion its own id.`);
      }
      criterionIds.add(criterion.id);
    }
    if (job.createdBy !== undefined && isAgentIdentity(appDef.agentIdentity, job.createdBy)) {
      return seedInvalid(
        `seed job "${job.id}" names the agent identity in jobs[${j}].createdBy. ` +
          'A person writes the done contract; name a person, or leave createdBy out.',
      );
    }
    const spec = validateSpec(job.spec, appDef.specShape);
    if (!spec.ok) return seedInvalid(`seed job "${job.id}" does not fit the spec shape. ${spec.error}`);
  }

  const built = await buildSeedJobs(appDef, nowIso());
  if (!built.ok) return built;
  if (!built.value.some((job) => job.failingCheckResults > 0)) {
    return seedInvalid(
      'the seed data has no claim that a check rejects. Add a seed job with a claim whose evidence ' +
        'fails at least one registered check, so the demo shows a false claim being caught.',
    );
  }
  return ok(built.value);
}

/** Lists every missing or malformed required field in a seed definition. */
export function checkSeedShape(seed: unknown): Result<void, AppError> {
  const missing: string[] = [];
  const nonBlank = (value: unknown, path: string): void => {
    if (typeof value !== 'string' || value.trim() === '') missing.push(path);
  };
  const isString = (value: unknown, path: string): void => {
    if (typeof value !== 'string') missing.push(path);
  };

  if (!isRecord(seed) || !Array.isArray(seed['jobs'])) {
    return seedInvalid('the seed definition is missing required fields: jobs.');
  }
  for (const [j, job] of seed['jobs'].entries()) {
    const at = `jobs[${j}]`;
    if (!isRecord(job)) {
      missing.push(at);
      continue;
    }
    nonBlank(job['id'], `${at}.id`);
    if (job['createdBy'] !== undefined) nonBlank(job['createdBy'], `${at}.createdBy`);
    const spec = job['spec'];
    if (!isRecord(spec)) missing.push(`${at}.spec`);
    else {
      nonBlank(spec['title'], `${at}.spec.title`);
      if (!isRecord(spec['fields'])) missing.push(`${at}.spec.fields`);
    }
    const criteria = job['criteria'];
    if (!Array.isArray(criteria) || criteria.length === 0) missing.push(`${at}.criteria (at least one)`);
    else {
      for (const [c, criterion] of criteria.entries()) {
        if (!isRecord(criterion)) missing.push(`${at}.criteria[${c}]`);
        else {
          nonBlank(criterion['id'], `${at}.criteria[${c}].id`);
          nonBlank(criterion['wording'], `${at}.criteria[${c}].wording`);
          const rule = criterion['rule'];
          if (rule !== undefined && rule !== null) {
            const rat = `${at}.criteria[${c}].rule`;
            if (!isRecord(rule)) missing.push(rat);
            else {
              nonBlank(rule['evidenceKind'], `${rat}.evidenceKind`);
              if (!isRecord(rule['params'])) missing.push(`${rat}.params`);
            }
          }
        }
      }
    }
    const claims = job['claims'];
    if (claims === undefined) continue;
    if (!Array.isArray(claims)) {
      missing.push(`${at}.claims (an array)`);
      continue;
    }
    for (const [k, claim] of claims.entries()) {
      const cat = `${at}.claims[${k}]`;
      if (!isRecord(claim)) {
        missing.push(cat);
        continue;
      }
      nonBlank(claim['criterionId'], `${cat}.criterionId`);
      isString(claim['criterionWording'], `${cat}.criterionWording`);
      nonBlank(claim['submitterIdentity'], `${cat}.submitterIdentity`);
      const evidence = claim['evidence'];
      if (!isRecord(evidence)) missing.push(`${cat}.evidence`);
      else {
        nonBlank(evidence['evidenceKind'], `${cat}.evidence.evidenceKind`);
        if (!('payload' in evidence)) missing.push(`${cat}.evidence.payload`);
      }
    }
  }
  if (missing.length > 0) {
    return seedInvalid(`the seed definition is missing required fields: ${missing.join(', ')}.`);
  }
  return ok(undefined);
}

function seedInvalid(message: string): Result<never, AppError> {
  return err({ code: 'SEED_INVALID', message });
}
