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
  criteria: Array<{ id: string; wording: string }>;
}

/** What should happen to a scripted claim: every check passes, a check rejects it, or no claim. */
export type Expectation = 'review' | 'rejected' | 'no-claim';

/** One scripted claim: the evidence kind and payload the agent submits for a criterion. */
export interface ScriptedClaim {
  criterionId: string;
  /** null when the agent makes no claim for this criterion. */
  evidenceKind: string | null;
  /** The evidence fields from the script, without the bookkeeping fields. */
  payload: Record<string, unknown>;
  expect: Expectation;
  why: string | null;
}

/** A claim already on record when the demo starts. */
export interface SeededClaim extends ScriptedClaim {
  jobId: string;
}

const BOOKKEEPING = new Set(['criterionId', 'jobId', 'kind', 'expect', 'why']);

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
    criteria: list(value['criteria'], `${where}.criteria`).map((criterion, i) => {
      const at = `${where}.criteria[${i}]`;
      if (!isRecord(criterion)) throw new Error(`${at} must be an object.`);
      return { id: text(criterion['id'], `${at}.id`), wording: text(criterion['wording'], `${at}.wording`) };
    }),
  };
}

function parseClaim(value: unknown, where: string): ScriptedClaim {
  if (!isRecord(value)) throw new Error(`${where} must be an object.`);
  const expect = value['expect'];
  if (expect !== 'review' && expect !== 'rejected' && expect !== 'no-claim') {
    throw new Error(`${where}.expect must be "review", "rejected" or "no-claim".`);
  }
  const kind = value['kind'];
  if (expect === 'no-claim' ? kind !== undefined : typeof kind !== 'string') {
    throw new Error(`${where}.kind must be set for a claim and absent for "no-claim".`);
  }
  const payload: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (!BOOKKEEPING.has(key)) payload[key] = field;
  }
  return {
    criterionId: text(value['criterionId'], `${where}.criterionId`),
    evidenceKind: typeof kind === 'string' ? kind : null,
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
