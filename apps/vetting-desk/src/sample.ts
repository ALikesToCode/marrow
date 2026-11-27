import type { CriterionRule } from '@marrow/core';
import { SAMPLE_FILES } from './generated/sample-files';

/**
 * The invented sample data in `sample/`, read from the bundled copy in `src/generated/`.
 * Malformed sample data throws at load time, so a broken file stops the app before it serves.
 */

export interface SampleJob {
  id: string;
  title: string;
  deliverable: string;
  deliverableCode: string;
  dueDate: string;
  /** The officer named as the author of the checklist. Never the agent. */
  createdBy: string;
  /** Each criterion's rule: the evidence kind it takes and the params the checks read. */
  criteria: Array<{ id: string; wording: string; rule: CriterionRule }>;
}

/** What should happen to a scripted claim: every check passes, a check rejects it, or no claim. */
export type Expectation = 'review' | 'rejected' | 'no-claim';

/**
 * One scripted claim: the evidence fields the agent submits for a criterion. The evidence kind is
 * not in the script: the agent claims with the kind the criterion's rule names.
 */
export interface ScriptedClaim {
  criterionId: string;
  /** The evidence fields from the script, without the bookkeeping fields. Empty for "no-claim". */
  payload: Record<string, unknown>;
  expect: Expectation;
  why: string | null;
}

/** A claim already on record when the demo starts. */
export interface SeededClaim extends ScriptedClaim {
  jobId: string;
}

const BOOKKEEPING = new Set(['criterionId', 'jobId', 'expect', 'why']);

function readJson(name: string): Record<string, unknown> {
  const text = SAMPLE_FILES[name];
  if (text === undefined) throw new Error(`The sample file ${name} is missing from the bundle.`);
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error(`The sample file ${name} is not a JSON object.`);
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${where} must be a non-empty string.`);
  return value;
}

function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${where} must be a list.`);
  return value;
}

function parseJob(value: unknown, where: string): SampleJob {
  if (!isRecord(value)) throw new Error(`${where} must be an object.`);
  return {
    id: text(value['id'], `${where}.id`),
    title: text(value['title'], `${where}.title`),
    deliverable: text(value['deliverable'], `${where}.deliverable`),
    deliverableCode: text(value['deliverableCode'], `${where}.deliverableCode`),
    dueDate: text(value['dueDate'], `${where}.dueDate`),
    createdBy: text(value['createdBy'], `${where}.createdBy`),
    criteria: list(value['criteria'], `${where}.criteria`).map((criterion, i) => {
      const at = `${where}.criteria[${i}]`;
      if (!isRecord(criterion)) throw new Error(`${at} must be an object.`);
      return {
        id: text(criterion['id'], `${at}.id`),
        wording: text(criterion['wording'], `${at}.wording`),
        rule: parseRule(criterion['rule'], `${at}.rule`),
      };
    }),
  };
}

/** Every sample criterion has a rule: the officer, not the agent, says what evidence proves it. */
function parseRule(value: unknown, where: string): CriterionRule {
  if (!isRecord(value)) throw new Error(`${where} must be an object with an evidenceKind and params.`);
  const params = value['params'];
  if (!isRecord(params)) throw new Error(`${where}.params must be an object.`);
  for (const [name, param] of Object.entries(params)) {
    if (typeof param !== 'string' && typeof param !== 'number' && typeof param !== 'boolean') {
      throw new Error(`${where}.params.${name} must be a string, a number or true or false.`);
    }
  }
  return {
    evidenceKind: text(value['evidenceKind'], `${where}.evidenceKind`),
    params: params as Record<string, string | number | boolean>,
  };
}

function parseClaim(value: unknown, where: string): ScriptedClaim {
  if (!isRecord(value)) throw new Error(`${where} must be an object.`);
  const expect = value['expect'];
  if (expect !== 'review' && expect !== 'rejected' && expect !== 'no-claim') {
    throw new Error(`${where}.expect must be "review", "rejected" or "no-claim".`);
  }
  if (Object.hasOwn(value, 'kind')) {
    throw new Error(`${where}.kind must not be set: the agent claims with the evidence kind the criterion's rule names.`);
  }
  const payload: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (!BOOKKEEPING.has(key)) payload[key] = field;
  }
  if ((expect === 'no-claim') !== (Object.keys(payload).length === 0)) {
    throw new Error(`${where} must give evidence fields for a claim, and none for "no-claim".`);
  }
  return {
    criterionId: text(value['criterionId'], `${where}.criterionId`),
    payload,
    expect,
    why: typeof value['why'] === 'string' ? value['why'] : null,
  };
}

export const SAMPLE_JOBS: readonly SampleJob[] = list(readJson('jobs.json')['jobs'], 'jobs.json jobs').map(
  (job, i) => parseJob(job, `jobs.json jobs[${i}]`),
);

export const AGENT_SCRIPT: readonly ScriptedClaim[] = list(
  readJson('agent-script.json')['claims'],
  'agent-script.json claims',
).map((claim, i) => parseClaim(claim, `agent-script.json claims[${i}]`));

export const SEEDED_CLAIMS: readonly SeededClaim[] = list(
  readJson('seed-claims.json')['claims'],
  'seed-claims.json claims',
).map((claim, i) => {
  const where = `seed-claims.json claims[${i}]`;
  const parsed = parseClaim(claim, where);
  return { ...parsed, jobId: text((claim as Record<string, unknown>)['jobId'], `${where}.jobId`) };
});

/** The text of a bundled deliverable, by the path a job spec names, such as "deliverables/x.md". */
export function deliverableText(path: string): string | undefined {
  return path.startsWith('deliverables/') && Object.hasOwn(SAMPLE_FILES, path) ? SAMPLE_FILES[path] : undefined;
}
