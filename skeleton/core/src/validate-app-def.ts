import type { AppDefinition, AppError } from './types';
import { ok, err } from './result';
import type { Result } from './result';

/**
 * Required label keys that every AppDefinition.labels must include.
 * Apps may add more, but these must be present.
 */
export const REQUIRED_LABEL_KEYS: readonly string[] = [
  'jobListTitle',
  'jobDetailTitle',
  'reviewQueueTitle',
  'claimSubmittedLabel',
  'claimAcceptedLabel',
  'claimReturnedLabel',
  'noPendingReviews',
];

/**
 * Validates an AppDefinition before the app starts up.
 * Returns ok(undefined) if valid, or err(AppError) with the first problem found:
 * SPEC_SHAPE_INVALID for the spec shape, LABEL_MISSING for a required label, SEED_INVALID for the
 * seed jobs, and APP_DEFINITION_INVALID for any other part (runner, gate policy, evidence kinds).
 */
export function validateAppDefinition(appDef: AppDefinition): Result<void, AppError> {
  // 1. specShape must have at least one field
  if (appDef.specShape.length < 1) {
    return err<AppError>({
      code: 'SPEC_SHAPE_INVALID',
      message: 'specShape must have at least one field',
    });
  }

  // 2. agentRunner must be present
  if (appDef.agentRunner == null) {
    return err<AppError>({
      code: 'APP_DEFINITION_INVALID',
      message: 'agentRunner is required',
    });
  }

  // 3. gatePolicy.allowedRoles must have at least one entry
  if (appDef.gatePolicy.allowedRoles.length < 1) {
    return err<AppError>({
      code: 'APP_DEFINITION_INVALID',
      message: 'gatePolicy.allowedRoles must have at least one entry',
    });
  }

  // 4. All required label keys must be present
  for (const key of REQUIRED_LABEL_KEYS) {
    if (appDef.labels[key] === undefined) {
      return err<AppError>({
        code: 'LABEL_MISSING',
        message: `Required label key missing: ${key}`,
      });
    }
  }

  // 5. evidenceKinds must have at least one entry
  if (Object.keys(appDef.evidenceKinds).length < 1) {
    return err<AppError>({
      code: 'APP_DEFINITION_INVALID',
      message: 'evidenceKinds must have at least one entry',
    });
  }

  // 6 & 7. Each evidence kind must have ≥ 1 check with unique names
  for (const [kind, checks] of Object.entries(appDef.evidenceKinds)) {
    if (checks.length < 1) {
      return err<AppError>({
        code: 'APP_DEFINITION_INVALID',
        message: `Evidence kind '${kind}' has no checks`,
      });
    }

    const names = checks.map((c) => c.name);
    const uniqueNames = new Set(names);
    if (uniqueNames.size !== names.length) {
      return err<AppError>({
        code: 'APP_DEFINITION_INVALID',
        message: `Evidence kind '${kind}' has duplicate check names`,
      });
    }
  }

  // 8. seedDefinition must have 1–20 jobs
  if (appDef.seedDefinition.jobs.length < 1) {
    return err<AppError>({
      code: 'SEED_INVALID',
      message: 'seedDefinition must have at least one job',
    });
  }

  if (appDef.seedDefinition.jobs.length > 20) {
    return err<AppError>({
      code: 'SEED_INVALID',
      message: 'seedDefinition must have at most 20 jobs',
    });
  }

  return ok(undefined);
}
