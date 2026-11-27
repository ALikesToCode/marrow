import { err, ok } from '@marrow/core';
import type { ClaimInput, CriterionInput, CriterionRule, FieldDescriptor, FieldType, JobSpec, Result } from '@marrow/core';

/**
 * Shape checks for request bodies and for app-supplied data (seed jobs, runner claims).
 * Each returns a plain-English message naming the field that failed and the expected format.
 */

export type Checked<T> = Result<T, string>;

const FORMAT: Record<FieldType, string> = {
  string: 'a non-empty string',
  number: 'a finite number',
  boolean: 'true or false',
  date: 'a date in the form YYYY-MM-DD, optionally followed by an ISO 8601 time',
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

const ISO_DATE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

export function isIsoDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    !Number.isNaN(Date.parse(value))
  );
}

function fitsType(value: unknown, type: FieldType): value is string | number | boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'date':
      return typeof value === 'string' && isIsoDate(value);
  }
}

/** Validates a task spec against the app's spec shape. `at` prefixes field names in messages. */
export function validateSpec(
  spec: unknown,
  specShape: readonly FieldDescriptor[],
  at = 'spec',
): Checked<JobSpec> {
  if (!isRecord(spec)) return err(`Field '${at}' is missing. Expected an object with a title and fields.`);
  if (!isNonBlankString(spec['title'])) {
    return err(`Field '${at}.title' is missing or blank. Expected ${FORMAT.string}.`);
  }
  const rawFields = spec['fields'] ?? {};
  if (!isRecord(rawFields)) {
    return err(`Field '${at}.fields' must be an object of field values.`);
  }

  const known = new Map(specShape.map((descriptor) => [descriptor.name, descriptor]));
  for (const name of Object.keys(rawFields)) {
    if (!known.has(name)) {
      const allowed = specShape.map((d) => d.name).join(', ');
      return err(`Field '${at}.fields.${name}' is not part of this app's spec. Expected only: ${allowed}.`);
    }
  }

  const fields: Record<string, string | number | boolean> = {};
  for (const descriptor of specShape) {
    const value = Object.hasOwn(rawFields, descriptor.name) ? rawFields[descriptor.name] : undefined;
    const where = `${at}.fields.${descriptor.name}`;
    if (value === undefined || value === null) {
      if (descriptor.required) {
        return err(`Field '${where}' is required. Expected ${FORMAT[descriptor.type]}.`);
      }
      continue;
    }
    if (!fitsType(value, descriptor.type)) {
      return err(`Field '${where}' has the wrong format. Expected ${FORMAT[descriptor.type]}.`);
    }
    if (descriptor.required && descriptor.type === 'string' && !isNonBlankString(value)) {
      return err(`Field '${where}' is required. Expected ${FORMAT.string}.`);
    }
    fields[descriptor.name] = value;
  }
  return ok({ title: spec['title'], fields });
}

/**
 * A job body: `{ spec, criteria }`, where each criterion is a wording, or
 * `{ wording, rule? }` with `rule` as `{ evidenceKind, params? }` (params default to none).
 * Whether the rule's kind is registered is left to core's createJob.
 */
export function parseCreateJobBody(
  body: unknown,
  specShape: readonly FieldDescriptor[],
): Checked<{ spec: JobSpec; criteria: CriterionInput[] }> {
  if (!isRecord(body)) return err('The request body must be a JSON object with spec and criteria.');
  const spec = validateSpec(body['spec'], specShape);
  if (!spec.ok) return spec;
  const criteria = body['criteria'];
  if (!Array.isArray(criteria) || criteria.length === 0) {
    return err(
      "Field 'criteria' must list at least one criterion. Expected an array of wordings, or of objects with a wording and an optional rule.",
    );
  }
  const parsed: CriterionInput[] = [];
  for (const [i, criterion] of criteria.entries()) {
    const one = parseCriterionInput(criterion, `criteria[${i}]`);
    if (!one.ok) return one;
    parsed.push(one.value);
  }
  return ok({ spec: spec.value, criteria: parsed });
}

const CRITERION_FIELDS = new Set(['wording', 'rule']);
const RULE_FIELDS = new Set(['evidenceKind', 'params']);

function parseCriterionInput(value: unknown, at: string): Checked<CriterionInput> {
  if (typeof value === 'string') {
    if (!isNonBlankString(value)) return err(`Field '${at}' is missing or blank. Expected a non-empty string.`);
    return ok({ wording: value, rule: null });
  }
  if (!isRecord(value)) {
    return err(`Field '${at}' must be a wording or an object with a wording and an optional rule.`);
  }
  for (const key of Object.keys(value)) {
    if (!CRITERION_FIELDS.has(key)) return err(`Field '${at}.${key}' is not a criterion field. Expected only: wording, rule.`);
  }
  if (!isNonBlankString(value['wording'])) {
    return err(`Field '${at}.wording' is missing or blank. Expected a non-empty string.`);
  }
  const rule = value['rule'];
  if (rule === undefined || rule === null) return ok({ wording: value['wording'], rule: null });
  const parsedRule = parseCriterionRule(rule, `${at}.rule`);
  if (!parsedRule.ok) return parsedRule;
  return ok({ wording: value['wording'], rule: parsedRule.value });
}

/** A criterion rule: `{ evidenceKind, params? }`, params being strings, finite numbers or booleans. */
export function parseCriterionRule(value: unknown, at: string): Checked<CriterionRule> {
  if (!isRecord(value)) return err(`Field '${at}' must be an object with an evidenceKind and optional params.`);
  for (const key of Object.keys(value)) {
    if (!RULE_FIELDS.has(key)) return err(`Field '${at}.${key}' is not a rule field. Expected only: evidenceKind, params.`);
  }
  if (!isNonBlankString(value['evidenceKind'])) {
    return err(`Field '${at}.evidenceKind' is missing or blank. Expected the name of an evidence kind this app accepts.`);
  }
  const params = value['params'] ?? {};
  if (!isRecord(params)) return err(`Field '${at}.params' must be an object of parameter values.`);
  const plain: Record<string, string | number | boolean> = {};
  for (const [name, param] of Object.entries(params)) {
    if (!isPlainParam(param)) {
      return err(`Field '${at}.params.${name}' has the wrong format. Expected a string, a finite number, or true or false.`);
    }
    plain[name] = param;
  }
  return ok({ evidenceKind: value['evidenceKind'], params: plain });
}

function isPlainParam(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

/** Validates a claim from a request body or from an agent runner. */
export function parseClaimInput(value: unknown, at = 'claim'): Checked<ClaimInput> {
  if (!isRecord(value)) {
    return err(`'${at}' must be an object with criterionId, criterionWording and evidence.`);
  }
  if (!isNonBlankString(value['criterionId'])) {
    return err(`Field '${at}.criterionId' is missing. Expected the id of one of the job's criteria.`);
  }
  if (typeof value['criterionWording'] !== 'string') {
    return err(`Field '${at}.criterionWording' is missing. Expected the criterion's current wording.`);
  }
  const evidence = value['evidence'];
  if (!isRecord(evidence) || !isNonBlankString(evidence['evidenceKind'])) {
    return err(`Field '${at}.evidence' must be an object with an evidenceKind and a payload.`);
  }
  return ok({
    criterionId: value['criterionId'],
    criterionWording: value['criterionWording'],
    evidence: { evidenceKind: evidence['evidenceKind'], payload: evidence['payload'] ?? null },
  });
}

export interface VerdictBody {
  decision: 'accept' | 'return';
  reason: string | null;
}

/** Shape of a verdict body. Reason length rules are left to core's recordVerdict. */
export function parseVerdictBody(
  body: unknown,
): Result<VerdictBody, { field: 'decision' | 'reason'; message: string }> {
  if (!isRecord(body) || (body['decision'] !== 'accept' && body['decision'] !== 'return')) {
    return err({
      field: 'decision',
      message: "Field 'decision' must be exactly \"accept\" or \"return\".",
    });
  }
  const reason = body['reason'];
  if (reason !== undefined && reason !== null && typeof reason !== 'string') {
    return err({ field: 'reason', message: "Field 'reason' must be a string." });
  }
  const decision = body['decision'];
  // An empty optional reason on an accept means no reason; a return still needs one.
  const normalised = reason === undefined || (decision === 'accept' && reason === '') ? null : reason;
  return ok({ decision, reason: normalised });
}

export function parseCriterionBody(body: unknown): Checked<{ newWording: string }> {
  if (!isRecord(body) || !isNonBlankString(body['newWording'])) {
    return err("Field 'newWording' is missing or blank. Expected the criterion's new wording.");
  }
  return ok({ newWording: body['newWording'] });
}
