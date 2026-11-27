import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { EMPTY_STATE, applyEvent, createJob, replayLog } from '@marrow/core';
import type { AppDefinition, Check, JobState } from '@marrow/core';
import { buildClaimBatch, findClaim } from '../src/claim-batch';
import { AGENT_IDENTITY, REVIEWER, falseEvidence, goodEvidence, stubApp } from './support/stub-app';

const NOW = '2026-11-01T09:00:00.000Z';

function counterIds(): () => string {
  let n = 0;
  return () => `id-${++n}`;
}

function draftJob(appDef: AppDefinition): JobState {
  const created = createJob(
    appDef,
    { title: 'Invented job', fields: { programme: 'Sample' } },
    ['The report has a summary section.'],
    REVIEWER,
    { jobId: 'job-1', criterionIds: ['c1'], eventId: 'e0' },
    NOW,
  );
  if (!created.ok) throw new Error(created.error.message);
  const applied = applyEvent(EMPTY_STATE, created.value[0]);
  if (!applied.ok) throw new Error(applied.error.message);
  return applied.value;
}

const claimFor = (evidence = goodEvidence()) => ({
  criterionId: 'c1',
  criterionWording: 'The report has a summary section.',
  evidence,
});

describe('buildClaimBatch', () => {
  it('builds the claim event followed by one result event per registered check', async () => {
    const appDef = stubApp();
    const batch = await buildClaimBatch(draftJob(appDef), appDef, claimFor(), AGENT_IDENTITY, counterIds(), NOW);
    expect(batch.ok).toBe(true);
    if (!batch.ok) return;
    expect(batch.value.events.map((e) => e.kind)).toEqual([
      'claim-submitted',
      'check-result-recorded',
      'check-result-recorded',
    ]);
    expect(findClaim(batch.value.state, batch.value.claimId)?.status).toBe('awaiting_review');
  });

  it('builds a batch that replays to the same state', async () => {
    const appDef = stubApp();
    const state = draftJob(appDef);
    const created = createJob(
      appDef,
      { title: 'Invented job', fields: { programme: 'Sample' } },
      ['The report has a summary section.'],
      REVIEWER,
      { jobId: 'job-1', criterionIds: ['c1'], eventId: 'e0' },
      NOW,
    );
    if (!created.ok) throw new Error('create failed');
    const batch = await buildClaimBatch(state, appDef, claimFor(falseEvidence()), AGENT_IDENTITY, counterIds(), NOW);
    if (!batch.ok) throw new Error(batch.error.message);
    expect(replayLog([...created.value, ...batch.value.events])).toEqual({ ok: true, value: batch.value.state });
    expect(findClaim(batch.value.state, batch.value.claimId)?.status).toBe('rejected_by_check');
  });

  it('treats only own keys of evidenceKinds as registered kinds', async () => {
    const appDef = stubApp();
    for (const kind of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      const batch = await buildClaimBatch(
        draftJob(appDef),
        appDef,
        claimFor({ evidenceKind: kind, payload: {} }),
        AGENT_IDENTITY,
        counterIds(),
        NOW,
      );
      expect(batch.ok).toBe(false);
      if (!batch.ok) expect(batch.error.code).toBe('UNKNOWN_EVIDENCE_KIND');
    }
  });

  it('refuses evidence that cannot be stored as JSON', async () => {
    const appDef = stubApp();
    const batch = await buildClaimBatch(
      draftJob(appDef),
      appDef,
      claimFor({ evidenceKind: 'quoted-passage', payload: { size: 10n } }),
      AGENT_IDENTITY,
      counterIds(),
      NOW,
    );
    expect(!batch.ok && batch.error.code).toBe('STORAGE_ERROR');
  });

  it('puts a claim in review only when every check returned a pass, and never accepts it (property)', async () => {
    const outcomeArb = fc.constantFrom('pass', 'fail', 'throw', 'garbage');
    await fc.assert(
      fc.asyncProperty(fc.array(outcomeArb, { minLength: 1, maxLength: 5 }), async (outcomes) => {
        const checks: Check[] = outcomes.map((outcome, i) => ({
          name: `check-${i}`,
          run: () => {
            if (outcome === 'throw') throw new Error('crashed');
            if (outcome === 'garbage') return { passed: 'yes' } as never;
            return { checkName: `check-${i}`, passed: outcome === 'pass', reason: outcome === 'pass' ? null : 'no' };
          },
        }));
        const appDef = stubApp({ evidenceKinds: { 'quoted-passage': checks } });
        const batch = await buildClaimBatch(draftJob(appDef), appDef, claimFor(), AGENT_IDENTITY, counterIds(), NOW);
        if (!batch.ok) throw new Error(batch.error.message);
        const claim = findClaim(batch.value.state, batch.value.claimId)!;
        const allPassed = outcomes.every((o) => o === 'pass');
        expect(claim.status).toBe(allPassed ? 'awaiting_review' : 'rejected_by_check');
        expect(claim.verdict).toBeNull();
        expect(batch.value.state.status).not.toBe('done');
      }),
      { numRuns: 150 },
    );
  });
});
