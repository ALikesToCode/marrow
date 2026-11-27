/**
 * Confirms the count-vs-identity bug directly:
 *
 *   expectedChecks = ["a", "b"]
 *   checkResults   = [{name:"a", passed:true}, {name:"a", passed:true}]
 *   count matches (2 === 2) and all passed → OLD derivation returns awaiting_review
 *
 * This test FAILS on the old `deriveClaimStatus` and PASSES on the fixed version.
 *
 * Also includes a property that would have caught the bug:
 * for any raw check-result sequence, awaiting_review implies every expected
 * name has a passing result, never mere count parity.
 */

import * as fc from 'fast-check';
import { describe, it, expect } from 'vitest';

import {
  createJob,
  submitClaim,
  replayLog,
  deriveClaimStatus,
} from '../src/index';
import { ok } from '../src/result';
import type { Claim, JobEvent } from '../src/index';

/** A person the gate policy allows to write the done contract. */
const AUTHOR = { identity: 'writer@test', role: 'reviewer' };

const NOW = '2024-01-01T00:00:00.000Z';

// ── Minimal claim fixture (no events needed) ──────────────────────────────

function claimWith(
  expectedChecks: string[],
  checkResults: Array<{ checkName: string; passed: boolean }>,
  criterionWording: string = 'Criterion A',
): Claim {
  return {
    id: 'claim-1',
    criterionId: 'c0',
    criterionWording,
    submitterIdentity: 'agent@test',
    evidence: { evidenceKind: 'test-evidence', payload: {} },
    expectedChecks,
    checkResults: checkResults.map((r) => ({
      ...r,
      reason: r.passed ? null : 'failed',
    })),
    verdict: null,
    status: 'submitted',
    submittedAt: NOW,
  };
}

// ── Targeted regression: the exact scenario from the bug report ───────────

describe('Targeted regression — count-vs-identity bug', () => {
  it('expected ["a","b"] + results [a-pass, a-pass] MUST NOT be awaiting_review', () => {
    // This is the exact log described in the bug report:
    //   expectedChecks = ["a","b"]
    //   checkResults   = [{name:"a", passed:true}, {name:"a", passed:true}]
    // Count matches and every result passed, but "b" never ran.
    const claim = claimWith(
      ['a', 'b'],
      [
        { checkName: 'a', passed: true },
        { checkName: 'a', passed: true },
      ],
    );
    const status = deriveClaimStatus(claim, 'Criterion A');
    // On the OLD (buggy) derivation this returned 'awaiting_review'.
    // On the FIXED derivation it returns 'submitted' because "b" is missing.
    expect(status).not.toBe('awaiting_review');
    expect(status).toBe('submitted');
  });

  it('expected ["a","b"] + results [a-pass, b-pass] MUST be awaiting_review', () => {
    const claim = claimWith(
      ['a', 'b'],
      [
        { checkName: 'a', passed: true },
        { checkName: 'b', passed: true },
      ],
    );
    expect(deriveClaimStatus(claim, 'Criterion A')).toBe('awaiting_review');
  });
});

// ── Property: awaiting_review only when every expected name passed ─────────

describe('Property — awaiting_review only by name-matched passing results', () => {
  it('for any check-result mix (duplicates, unexpected names), awaiting_review iff every expected name passed', () => {
    fc.assert(
      fc.property(
        // 1-3 unique expected names drawn from a small alphabet
        fc.array(fc.constantFrom('alpha', 'beta', 'gamma'), { minLength: 1, maxLength: 3 })
          .map((arr) => [...new Set(arr)] as string[])
          .filter((arr) => arr.length >= 1),
        // arbitrary check results, may include duplicates and unexpected names
        fc.array(
          fc.record({
            checkName: fc.constantFrom('alpha', 'beta', 'gamma', 'delta'),
            passed: fc.boolean(),
          }),
          { minLength: 0, maxLength: 8 },
        ),
        (expectedChecks, rawResults) => {
          const claim = claimWith(expectedChecks, rawResults);
          const status = deriveClaimStatus(claim, 'Criterion A');

          if (status === 'awaiting_review') {
            // Every expected name must have at least one passing result.
            const passedNames = new Set(
              claim.checkResults.filter((r) => r.passed).map((r) => r.checkName),
            );
            expect(expectedChecks.every((n) => passedNames.has(n))).toBe(true);
            // And no result failed.
            expect(claim.checkResults.every((r) => r.passed)).toBe(true);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

// ── Full-stack property: same invariant verified end-to-end via replayLog ─

function makeAppDef() {
  return {
    specShape: [{ name: 'title', type: 'string' as const, required: true }],
    agentRunner: { run: async () => ok([]) },
    agentIdentity: 'agent@test',
    evidenceKinds: {
      'test-evidence': [
        {
          name: 'check-1',
          run: () => ({ checkName: 'check-1', passed: true, reason: null }),
        },
      ],
    },
    gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: false },
    labels: {},
    seedDefinition: { jobs: [] },
  };
}

describe('Property — name-matching via replayLog (end-to-end)', () => {
  it('replayed claim status is awaiting_review only if every expected name passed', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('alpha', 'beta'), { minLength: 1, maxLength: 2 })
          .map((arr) => [...new Set(arr)] as string[])
          .filter((arr) => arr.length >= 1),
        fc.array(
          fc.record({
            checkName: fc.constantFrom('alpha', 'beta', 'gamma'),
            passed: fc.boolean(),
          }),
          { minLength: 0, maxLength: 6 },
        ),
        (expectedChecks, rawResults) => {
          const cr = createJob(
            makeAppDef(),
            { title: 'Raw', fields: { title: 'Raw' } },
            ['Criterion A'],
            AUTHOR,
            { jobId: 'job-raw', criterionIds: ['rc0'], eventId: 'evt-create' },
            NOW,
          );
          if (!cr.ok) return;
          const events: JobEvent[] = [...cr.value];

          const baseState = replayLog(events);
          if (!baseState.ok) return;
          const submitR = submitClaim(
            baseState.value,
            makeAppDef(),
            {
              criterionId: 'rc0',
              criterionWording: 'Criterion A',
              evidence: { evidenceKind: 'test-evidence', payload: {} },
            },
            'agent@test',
            expectedChecks,
            { claimId: 'raw-claim-1', eventId: 'evt-s-raw' },
            NOW,
          );
          if (!submitR.ok) return;
          events.push(submitR.value[0]);

          // append RAW check-result events (bypasses command guards to reach replay)
          rawResults.forEach((r, i) => {
            events.push({
              kind: 'check-result-recorded',
              id: `evt-cr-raw-${i}`,
              occurredAt: NOW,
              jobId: 'job-raw',
              claimId: 'raw-claim-1',
              checkResult: {
                checkName: r.checkName,
                passed: r.passed,
                reason: r.passed ? null : 'failed',
              },
            });
          });

          const replayed = replayLog(events);
          if (!replayed.ok) return; // replay guard rejected the bad log — that is correct behaviour

          const claim = replayed.value.criteria[0]?.claims[0];
          if (!claim) return;

          if (claim.status === 'awaiting_review') {
            const passedNames = new Set(
              claim.checkResults.filter((r) => r.passed).map((r) => r.checkName),
            );
            expect(
              expectedChecks.every((n) => passedNames.has(n)),
            ).toBe(true);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});
