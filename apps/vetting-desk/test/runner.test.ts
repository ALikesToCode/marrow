import { describe, expect, it } from 'vitest';
import type { ClaimStatus, Criterion } from '@marrow/core';
import { ScriptedVettingAgent, needsClaim } from '../src/runner';
import { AGENT_SCRIPT, SAMPLE_JOBS } from '../src/sample';
import { claimWith, sampleJob, snapshotFor } from './support/fixtures';

const agent = new ScriptedVettingAgent(AGENT_SCRIPT, SAMPLE_JOBS);

function criteriaOf(jobId: string, claims: Record<string, ClaimStatus[]> = {}): Criterion[] {
  return sampleJob(jobId).criteria.map(({ id, wording }) => {
    const statuses = claims[id] ?? [];
    return {
      id,
      wording,
      claims: statuses.map((status, i) => claimWith(status, wording, `${id}-${i}`)),
      satisfied: statuses.includes('accepted'),
      rule: null,
      changedBy: null,
    };
  });
}

describe('the scripted vetting agent', () => {
  it('claims every scripted criterion of a fresh job, citing the deliverable in the job spec', async () => {
    const result = await agent.run(snapshotFor('job-visit-summary', {}, criteriaOf('job-visit-summary')));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // vis-recs is scripted as "no-claim": a judgement no quote can prove.
    expect(result.value.map((claim) => claim.criterionId)).toEqual(['vis-count', 'vis-method']);
    expect(result.value[0]?.evidence).toEqual({
      evidenceKind: 'quoted-passage',
      payload: {
        deliverable: 'deliverables/school-visit-summary.md',
        quote: 'Field staff visited 12 schools in Corrowick between 12 and 23 October 2026.',
      },
    });
  });

  it('claims again only criteria whose latest claim was rejected, returned or retired', async () => {
    const criteria = criteriaOf('job-october-report', {
      'oct-ontime': ['accepted'],
      'oct-totals': ['rejected_by_check'],
      'oct-target': ['awaiting_review'],
      'oct-spend': ['returned', 'rejected_by_check'],
      'oct-risks': ['retired'],
    });
    const result = await agent.run(snapshotFor('job-october-report', {}, criteria));
    expect(result.ok && result.value.map((claim) => claim.criterionId)).toEqual(['oct-totals', 'oct-spend', 'oct-risks']);
  });

  it('never claims a criterion that is accepted, even when a later claim was turned away', () => {
    const [criterion] = criteriaOf('job-october-report', { 'oct-ontime': ['accepted', 'rejected_by_check'] });
    expect(needsClaim(criterion!)).toBe(false);
  });

  it('matches a criterion by its wording when the job was created by hand with new ids', async () => {
    const criteria = criteriaOf('job-october-report').map((criterion, i) => ({ ...criterion, id: `new-${i}` }));
    const result = await agent.run(snapshotFor('job-october-report', {}, criteria));
    expect(result.ok && result.value.map((claim) => claim.criterionId)).toEqual(['new-0', 'new-1', 'new-2', 'new-3', 'new-4']);
  });

  it('says plainly when there is nothing to claim', async () => {
    const waiting = criteriaOf('job-visit-summary', { 'vis-count': ['awaiting_review'], 'vis-method': ['accepted'] });
    const nothing = await agent.run(snapshotFor('job-visit-summary', {}, waiting));
    expect(nothing).toEqual({
      ok: false,
      error: {
        code: 'AGENT_RUN_ERROR',
        message: 'There was nothing for the agent to claim. Every criterion it can speak to is accepted or waiting for the officer.',
      },
    });

    const unknown: Criterion[] = [{ id: 'x', wording: 'The report is printed on blue paper.', rule: null, claims: [], satisfied: false, changedBy: null }];
    const unscripted = await agent.run(snapshotFor('job-visit-summary', {}, unknown));
    expect(!unscripted.ok && unscripted.error.message).toMatch(/only knows the sample checklists/);
  });
});
