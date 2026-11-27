import type { CheckResult, Evidence, JobState } from '@marrow/core';
import { deliverableText } from '../sample';

/**
 * What every check needs: the deliverable the job spec names, and the fields of the evidence.
 * The document, its code and the due date always come from the job spec the officer set, and
 * where to look in the document from the item's rule (rule.ts), never from what the agent supplies.
 */

export interface JobDeliverable {
  path: string;
  /** The deliverable code from the spec, such as "D-021", for messages. */
  code: string;
  text: string;
}

export type Lookup<T> = { ok: true; value: T } | { ok: false; reason: string };

export function specField(snapshot: Readonly<JobState>, name: string): string | null {
  const value = snapshot.spec.fields[name];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export function jobDeliverable(snapshot: Readonly<JobState>): Lookup<JobDeliverable> {
  const path = specField(snapshot, 'deliverable');
  if (path === null) {
    return { ok: false, reason: 'The job spec names no deliverable, so there is nothing to check the evidence against.' };
  }
  const text = deliverableText(path);
  if (text === undefined) {
    return {
      ok: false,
      reason: `The deliverable "${path}" named in the job spec is not on file, so the evidence cannot be checked against it.`,
    };
  }
  return { ok: true, value: { path, code: specField(snapshot, 'deliverableCode') ?? path, text } };
}

function payloadField(evidence: Evidence, name: string): unknown {
  const payload = evidence.payload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  return Object.hasOwn(payload, name) ? (payload as Record<string, unknown>)[name] : undefined;
}

export function textField(evidence: Evidence, name: string): string | null {
  const value = payloadField(evidence, name);
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export function numberField(evidence: Evidence, name: string): number | null {
  const value = payloadField(evidence, name);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function figuresField(evidence: Evidence, name: string): number[] | null {
  const value = payloadField(evidence, name);
  return Array.isArray(value) && value.every((item) => typeof item === 'number' && Number.isFinite(item))
    ? (value as number[])
    : null;
}

export function pass(checkName: string, reason: string | null = null): CheckResult {
  return { checkName, passed: true, reason };
}

export function fail(checkName: string, reason: string): CheckResult {
  return { checkName, passed: false, reason };
}
