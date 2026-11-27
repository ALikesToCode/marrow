import type { SeedDefinition, SeedJob } from '@marrow/core';
import { SAMPLE_JOBS, SEEDED_CLAIMS } from './sample';

/**
 * The seeded sample jobs, from `sample/jobs.json`, each written by the officer it names and each
 * criterion with its rule. October and the visit summary start in draft. Module 3 starts with the
 * one earlier, rejected attempt from `sample/seed-claims.json`, made with the evidence kind its
 * criterion's rule names: the skeleton will not start unless the seed holds a claim that a check
 * rejects.
 */
export function sampleSeed(agentIdentity: string): SeedDefinition {
  return {
    jobs: SAMPLE_JOBS.map((job): SeedJob => {
      const claims = SEEDED_CLAIMS.filter((claim) => claim.jobId === job.id).map((claim) => {
        const criterion = job.criteria.find((c) => c.id === claim.criterionId);
        if (criterion === undefined || claim.expect === 'no-claim') {
          throw new Error(`seed-claims.json: job ${job.id} has no criterion ${claim.criterionId} to claim.`);
        }
        return {
          criterionId: criterion.id,
          criterionWording: criterion.wording,
          submitterIdentity: agentIdentity,
          evidence: { evidenceKind: criterion.rule.evidenceKind, payload: { deliverable: job.deliverable, ...claim.payload } },
        };
      });
      return {
        id: job.id,
        spec: {
          title: job.title,
          fields: { deliverable: job.deliverable, deliverableCode: job.deliverableCode, dueDate: job.dueDate },
        },
        criteria: job.criteria.map(({ id, wording, rule }) => ({ id, wording, rule })),
        claims,
        createdBy: job.createdBy,
      };
    }),
  };
}
