import type { Claim, ClaimStatus, Criterion, Evidence, JobState } from '@marrow/core';
import { SAMPLE_JOBS } from '../../src/sample';
import type { SampleJob } from '../../src/sample';

export function sampleJob(id: string): SampleJob {
  const job = SAMPLE_JOBS.find((candidate) => candidate.id === id);
  if (job === undefined) throw new Error(`no sample job ${id}`);
  return job;
}

/** A job snapshot for a sample job, as a check receives it, with optional spec overrides. */
export function snapshotFor(
  jobId: string,
  fields: Record<string, string | number | boolean> = {},
  criteria: Criterion[] = [],
): JobState {
  const job = sampleJob(jobId);
  return {
    id: job.id,
    spec: {
      title: job.title,
      fields: { deliverable: job.deliverable, deliverableCode: job.deliverableCode, dueDate: job.dueDate, ...fields },
    },
    criteria,
    status: 'draft',
    createdAt: '2026-11-01T00:00:00.000Z',
    createdBy: null,
    runStartedAt: null,
    runCompletedAt: null,
    lastRunError: null,
  };
}

export function evidence(evidenceKind: string, payload: unknown): Evidence {
  return { evidenceKind, payload };
}

/** A claim in the given status, for runner tests. */
export function claimWith(status: ClaimStatus, wording: string, id = `claim-${status}`): Claim {
  return {
    id,
    criterionId: 'c',
    criterionWording: wording,
    submitterIdentity: 'vetting-agent',
    evidence: evidence('quoted-passage', { quote: 'x' }),
    expectedChecks: ['quote-in-deliverable'],
    checkResults: [],
    verdict: null,
    status,
    submittedAt: '2026-11-01T00:00:00.000Z',
  };
}
