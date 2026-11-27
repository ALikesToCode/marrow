/**
 * Property-based tests for @marrow/core.
 *
 * Uses fast-check to verify the eleven invariants (Rules of Proof) described
 * in product.md and the skeleton spec requirements.
 *
 * Run with:  pnpm --filter @marrow/core test
 */

import * as fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createJob,
  startRun,
  completeRun,
  submitClaim,
  recordCheckResult,
  changeCriterion,
  recordVerdict,
  replayLog,
  applyEvent,
  EMPTY_STATE,
  deriveClaimStatus,
} from '../src/index';
import { ok } from '../src/result';
import type { Result } from '../src/result';
import type {
  AppDefinition,
  AppError,
  JobState,
  JobEvent,
  SpecCreatedEvent,
  ClaimSubmittedEvent,
  CheckResultRecordedEvent,
  VerdictRecordedEvent,
} from '../src/index';

/** A person the gate policy allows to write the done contract. */
const AUTHOR = { identity: 'writer@test', role: 'reviewer' };

// ── Shared fixtures ───────────────────────────────────────────────────────

const NOW = '2024-01-01T00:00:00.000Z';
const LATER = '2024-01-02T00:00:00.000Z';

/** Minimal valid AppDefinition with one evidence kind and one check. */
function makeAppDef(overrides?: Partial<AppDefinition>): AppDefinition {
  return {
    specShape: [{ name: 'title', type: 'string', required: true }],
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
    labels: {
      jobListTitle: 'Jobs',
      jobDetailTitle: 'Job',
      reviewQueueTitle: 'Queue',
      claimSubmittedLabel: 'Submitted',
      claimAcceptedLabel: 'Accepted',
      claimReturnedLabel: 'Returned',
      noPendingReviews: 'None',
    },
    seedDefinition: {
      jobs: [
        {
          id: 'seed-1',
          spec: { title: 'Seed', fields: { title: 'Seed' } },
          criteria: [{ id: 'c1', wording: 'Criterion 1' }],
        },
      ],
    },
    ...overrides,
  };
}

/**
 * Build a minimal job event log with one criterion.
 * Returns the events array and the final state.
 */
function buildBaseEvents(
  criteriaWordings: string[] = ['Criterion A'],
): { events: JobEvent[]; state: JobState } {
  const appDef = makeAppDef();
  const criterionIds = criteriaWordings.map((_, i) => `c${i}`);
  const r = createJob(
    appDef,
    { title: 'Test Job', fields: { title: 'Test Job' } },
    criteriaWordings,
    AUTHOR,
    { jobId: 'job-1', criterionIds, eventId: 'evt-create' },
    NOW,
  );
  if (!r.ok) throw new Error('createJob: ' + r.error.message);
  const events: JobEvent[] = [...r.value];
  const replayed = replayLog(events);
  if (!replayed.ok) throw new Error('replayLog: ' + replayed.error.message);
  return { events, state: replayed.value };
}

/** Apply events one-by-one and return each intermediate state. */
function stepByStep(events: JobEvent[]): JobState[] {
  const states: JobState[] = [];
  let state: JobState = { ...EMPTY_STATE, spec: { title: '', fields: {} }, criteria: [] };
  for (const event of events) {
    const r = applyEvent(state, event);
    if (!r.ok) throw new Error('applyEvent: ' + r.error.message);
    state = r.value;
    states.push(state);
  }
  return states;
}

// ── Arbitraries ───────────────────────────────────────────────────────────

const arbIsoTimestamp = fc
  .integer({ min: 0, max: 1_000_000 })
  .map((n) => new Date(1_700_000_000_000 + n * 1000).toISOString());

/** Short non-empty string ids (keep things readable). */
const arbId = fc.stringMatching(/^[a-z][a-z0-9]{0,7}$/).filter((s) => s.length > 0);

/** Non-empty wording string */
const arbWording = fc.string({ minLength: 1, maxLength: 80 });

// ─────────────────────────────────────────────────────────────────────────
// Property 1 — Replay consistency (model-based)
// Validates: Requirements 1, 6, 10
// ─────────────────────────────────────────────────────────────────────────
describe('Property 1 — Replay consistency', () => {
  it('replayLog(allEvents) equals step-by-step and length never decreases', () => {
    const appDef = makeAppDef();

    // Build a fixed base sequence: create job, start run, complete run
    const { events: baseEvents, state: baseState } = buildBaseEvents(['Criterion A']);

    // Arbitrary: 0–5 additional commands drawn from a small set
    type Cmd =
      | { type: 'submitClaim'; wording: string }
      | { type: 'recordCheck'; passed: boolean }
      | { type: 'changeCriterion'; newWording: string }
      | { type: 'startRun' }
      | { type: 'noop' };

    const arbCmd: fc.Arbitrary<Cmd> = fc.oneof(
      fc.record({
        type: fc.constant<'submitClaim'>('submitClaim'),
        wording: fc.constant('Criterion A'),
      }),
      fc.record({
        type: fc.constant<'recordCheck'>('recordCheck'),
        passed: fc.boolean(),
      }),
      fc.record({
        type: fc.constant<'changeCriterion'>('changeCriterion'),
        newWording: arbWording,
      }),
      fc.constant({ type: 'startRun' as const }),
      fc.constant({ type: 'noop' as const }),
    );

    fc.assert(
      fc.property(fc.array(arbCmd, { minLength: 0, maxLength: 8 }), (cmds) => {
        let log: JobEvent[] = [...baseEvents];
        let state: JobState = baseState;
        let seq = 0;

        for (const cmd of cmds) {
          const prevLen = log.length;

          if (cmd.type === 'noop') continue;

          if (cmd.type === 'startRun') {
            const r = startRun(state, `run-start-${seq}`, LATER);
            if (!r.ok) continue;
            const applied = applyEvent(state, r.value[0]);
            if (!applied.ok) continue;
            log = [...log, r.value[0]];
            state = applied.value;
          } else if (cmd.type === 'submitClaim') {
            if (state.criteria.length === 0) continue;
            const criterion = state.criteria[0]!;
            if (criterion.wording !== cmd.wording) continue;
            const r = submitClaim(
              state,
              appDef,
              {
                criterionId: criterion.id,
                criterionWording: criterion.wording,
                evidence: { evidenceKind: 'test-evidence', payload: {} },
              },
              'agent@test',
              ['check-1'],
              { claimId: `claim-${seq}`, eventId: `evt-submit-${seq}` },
              LATER,
            );
            if (!r.ok) continue;
            const applied = applyEvent(state, r.value[0]);
            if (!applied.ok) continue;
            log = [...log, r.value[0]];
            state = applied.value;
          } else if (cmd.type === 'recordCheck') {
            // find first submitted claim
            let claimId: string | null = null;
            for (const cr of state.criteria) {
              const cl = cr.claims.find((c) => c.status === 'submitted');
              if (cl) { claimId = cl.id; break; }
            }
            if (!claimId) continue;
            const r = recordCheckResult(
              state,
              claimId,
              { checkName: 'check-1', passed: cmd.passed, reason: cmd.passed ? null : 'failed' },
              `evt-check-${seq}`,
              LATER,
            );
            if (!r.ok) continue;
            const applied = applyEvent(state, r.value[0]);
            if (!applied.ok) continue;
            log = [...log, r.value[0]];
            state = applied.value;
          } else if (cmd.type === 'changeCriterion') {
            if (state.criteria.length === 0) continue;
            const criterion = state.criteria[0]!;
            const r = changeCriterion(state, makeAppDef(), criterion.id, cmd.newWording, AUTHOR, `evt-change-${seq}`, LATER);
            if (!r.ok) continue;
            const applied = applyEvent(state, r.value[0]);
            if (!applied.ok) continue;
            log = [...log, r.value[0]];
            state = applied.value;
          }

          seq++;

          // Log must not shrink
          expect(log.length).toBeGreaterThanOrEqual(prevLen);
        }

        // replayLog over full log must equal final step-by-step state
        const replayed = replayLog(log);
        expect(replayed.ok).toBe(true);
        if (!replayed.ok) return;
        expect(replayed.value).toEqual(state);
      }),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 2 — Independent review (self-review forbidden)
// Validates: Requirements 2
// ─────────────────────────────────────────────────────────────────────────
describe('Property 2 — Independent review', () => {
  it('recordVerdict returns SELF_REVIEW_FORBIDDEN when reviewer = submitter and allowSelfReview: false', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 50 }).filter((s) => s.trim().length > 0),
        (identity) => {
          const appDef = makeAppDef({
            gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: false },
          });

          // Build state with one awaiting_review claim submitted by `identity`
          const { state: draft } = buildBaseEvents(['Criterion A']);

          // Start run
          const startR = startRun(draft, 'run-1', NOW);
          if (!startR.ok) return;
          const afterStart = applyEvent(draft, startR.value[0]);
          if (!afterStart.ok) return;

          // Submit claim as `identity`
          const submitR = submitClaim(
            afterStart.value,
            appDef,
            {
              criterionId: 'c0',
              criterionWording: 'Criterion A',
              evidence: { evidenceKind: 'test-evidence', payload: {} },
            },
            identity,
            ['check-1'],
            { claimId: 'claim-1', eventId: 'evt-s' },
            NOW,
          );
          if (!submitR.ok) return;
          const afterSubmit = applyEvent(afterStart.value, submitR.value[0]);
          if (!afterSubmit.ok) return;

          // Record passing check to reach awaiting_review
          const checkR = recordCheckResult(
            afterSubmit.value,
            'claim-1',
            { checkName: 'check-1', passed: true, reason: null },
            'evt-c',
            NOW,
          );
          if (!checkR.ok) return;
          const afterCheck = applyEvent(afterSubmit.value, checkR.value[0]);
          if (!afterCheck.ok) return;

          // Verify we are indeed awaiting_review
          const cl = afterCheck.value.criteria[0]?.claims[0];
          if (!cl || cl.status !== 'awaiting_review') return;

          // Attempt self-review
          const result = recordVerdict(
            afterCheck.value,
            appDef,
            'claim-1',
            { identity, role: 'reviewer' },
            'accept',
            null,
            'evt-v',
            NOW,
          );

          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe('SELF_REVIEW_FORBIDDEN');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 3 — Checks can only reject
// Validates: Requirements 3
// ─────────────────────────────────────────────────────────────────────────
describe('Property 3 — Checks can only reject', () => {
  it('a claim is accepted only via a verdict-recorded event; awaiting_review requires all checks passing', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 1, maxLength: 5 }),
        (checkPassedArr) => {
          const N = checkPassedArr.length;
          const checkNames = checkPassedArr.map((_, i) => `check-${i}`);
          const { state: draft } = buildBaseEvents(['Criterion A']);
          const appDef = makeAppDef();

          // Build state with claim and all checks applied
          let events: JobEvent[] = [];
          const startR = startRun(draft, 'run-1', NOW);
          if (!startR.ok) return;
          events.push(startR.value[0]);
          const afterStart = applyEvent(draft, startR.value[0]);
          if (!afterStart.ok) return;

          const submitR = submitClaim(
            afterStart.value,
            appDef,
            {
              criterionId: 'c0',
              criterionWording: 'Criterion A',
              evidence: { evidenceKind: 'test-evidence', payload: {} },
            },
            'agent@test',
            checkNames,
            { claimId: 'claim-1', eventId: 'evt-s' },
            NOW,
          );
          if (!submitR.ok) return;
          events.push(submitR.value[0]);

          let state = afterStart.value;
          const submitApplied = applyEvent(state, submitR.value[0]);
          if (!submitApplied.ok) return;
          state = submitApplied.value;

          for (let i = 0; i < N; i++) {
            const r = recordCheckResult(
              state,
              'claim-1',
              { checkName: checkNames[i]!, passed: checkPassedArr[i]!, reason: checkPassedArr[i] ? null : 'failed' },
              `evt-cr-${i}`,
              NOW,
            );
            if (!r.ok) return;
            events.push(r.value[0]);
            const applied = applyEvent(state, r.value[0]);
            if (!applied.ok) return;
            state = applied.value;
          }

          const claim = state.criteria[0]?.claims[0];
          expect(claim).toBeDefined();
          if (!claim) return;

          const allPassed = checkPassedArr.every((p) => p);

          // 3a: claim is 'accepted' only if a verdict-recorded(accept) event exists
          // — no such event was added, so accepted must be false
          expect(claim.status).not.toBe('accepted');

          // 3b: awaiting_review requires all N expected checks with passing results
          if (claim.status === 'awaiting_review') {
            expect(claim.checkResults.length).toBe(claim.expectedChecks.length);
            expect(claim.checkResults.every((r) => r.passed)).toBe(true);
          }

          // 3c: if all passed, we must be awaiting_review
          if (allPassed && N > 0) {
            expect(claim.status).toBe('awaiting_review');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 4 — All criteria required for done
// Validates: Requirements 4
// ─────────────────────────────────────────────────────────────────────────
describe('Property 4 — All criteria required for done', () => {
  it('status === done iff every criterion has an accepted claim', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.func(fc.boolean()),
        (N, shouldAcceptFn) => {
          // Build a job with N criteria
          const wordings = Array.from({ length: N }, (_, i) => `Criterion ${i}`);
          const { state: draft } = buildBaseEvents(wordings);
          const appDef = makeAppDef();

          let state = draft;
          let log: JobEvent[] = [];

          // Build the SpecCreatedEvent log
          const cr = createJob(
            appDef,
            { title: 'Multi', fields: { title: 'Multi' } },
            wordings,
            AUTHOR,
            {
              jobId: 'job-multi',
              criterionIds: wordings.map((_, i) => `c${i}`),
              eventId: 'evt-create-multi',
            },
            NOW,
          );
          if (!cr.ok) return;
          // Use the state from buildBaseEvents (which has the right criterion ids)
          // We need to use a fresh job, so rebuild properly
          const freshState = replayLog(cr.value);
          if (!freshState.ok) return;
          state = freshState.value;
          log = [...cr.value];

          // For each criterion, decide whether to accept it
          let claimSeq = 0;
          for (let i = 0; i < N; i++) {
            const shouldAccept = shouldAcceptFn(i);
            const criterion = state.criteria[i];
            if (!criterion) continue;

            // Submit claim
            const submitR = submitClaim(
              state,
              appDef,
              {
                criterionId: criterion.id,
                criterionWording: criterion.wording,
                evidence: { evidenceKind: 'test-evidence', payload: {} },
              },
              'agent@test',
              ['check-1'],
              { claimId: `claim-${claimSeq}`, eventId: `evt-s-${claimSeq}` },
              NOW,
            );
            if (!submitR.ok) continue;
            log.push(submitR.value[0]);
            const afterSubmit = applyEvent(state, submitR.value[0]);
            if (!afterSubmit.ok) continue;
            state = afterSubmit.value;

            // Record passing check
            const checkR = recordCheckResult(
              state,
              `claim-${claimSeq}`,
              { checkName: 'check-1', passed: true, reason: null },
              `evt-c-${claimSeq}`,
              NOW,
            );
            if (!checkR.ok) continue;
            log.push(checkR.value[0]);
            const afterCheck = applyEvent(state, checkR.value[0]);
            if (!afterCheck.ok) continue;
            state = afterCheck.value;

            if (shouldAccept) {
              // Record accept verdict from a different identity
              const verdictR = recordVerdict(
                state,
                appDef,
                `claim-${claimSeq}`,
                { identity: 'reviewer@test', role: 'reviewer' },
                'accept',
                null,
                `evt-v-${claimSeq}`,
                NOW,
              );
              if (!verdictR.ok) continue;
              log.push(verdictR.value[0]);
              const afterVerdict = applyEvent(state, verdictR.value[0]);
              if (!afterVerdict.ok) continue;
              state = afterVerdict.value;
            }

            claimSeq++;
          }

          // Recompute from full log
          const replayed = replayLog(log);
          if (!replayed.ok) return;
          const finalState = replayed.value;

          const allAccepted = finalState.criteria.every((c) =>
            c.claims.some((cl) => cl.status === 'accepted'),
          );
          const isDone = finalState.status === 'done';

          expect(isDone).toBe(allAccepted);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 5 — Criterion change retires evidence
// Validates: Requirements 5
// ─────────────────────────────────────────────────────────────────────────
describe('Property 5 — Criterion change retires evidence', () => {
  it('all prior claims for a criterion are retired after criterion-changed event', () => {
    fc.assert(
      fc.property(
        arbWording,
        fc.integer({ min: 0, max: 3 }),
        (newWording, numClaims) => {
          const appDef = makeAppDef();
          const { state: draft } = buildBaseEvents(['Criterion A']);

          let state = draft;
          const criterion = state.criteria[0];
          if (!criterion) return;

          const submittedClaimIds: string[] = [];

          // Submit numClaims claims (may have various statuses)
          for (let i = 0; i < numClaims; i++) {
            const submitR = submitClaim(
              state,
              appDef,
              {
                criterionId: criterion.id,
                criterionWording: criterion.wording,
                evidence: { evidenceKind: 'test-evidence', payload: {} },
              },
              'agent@test',
              ['check-1'],
              { claimId: `claim-${i}`, eventId: `evt-s-${i}` },
              NOW,
            );
            if (!submitR.ok) continue;
            const applied = applyEvent(state, submitR.value[0]);
            if (!applied.ok) continue;
            state = applied.value;
            submittedClaimIds.push(`claim-${i}`);
          }

          // Count claims before change
          const claimsBeforeChange = state.criteria[0]?.claims.length ?? 0;

          // Skip if newWording is the same (no-op)
          if (newWording === state.criteria[0]?.wording) return;

          // Apply criterion-changed event
          const changeR = changeCriterion(state, makeAppDef(), criterion.id, newWording, AUTHOR, 'evt-change', LATER);
          expect(changeR.ok).toBe(true);
          if (!changeR.ok) return;
          const afterChange = applyEvent(state, changeR.value[0]);
          expect(afterChange.ok).toBe(true);
          if (!afterChange.ok) return;
          state = afterChange.value;

          // All claims for this criterion must now be 'retired'
          const updatedCriterion = state.criteria.find((c) => c.id === criterion.id);
          expect(updatedCriterion).toBeDefined();
          if (!updatedCriterion) return;

          for (const claim of updatedCriterion.claims) {
            expect(claim.status).toBe('retired');
          }

          // The number of claims must remain unchanged (append-only)
          expect(updatedCriterion.claims.length).toBe(claimsBeforeChange);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 6 — Append-only log
// Validates: Requirements 6
// ─────────────────────────────────────────────────────────────────────────
describe('Property 6 — Append-only log', () => {
  it('prefix replays are consistent, full replay equals last step, no event is mutated', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5 }),
        fc.array(fc.boolean(), { minLength: 0, maxLength: 4 }),
        (numExtraClaims, checkPassArr) => {
          const appDef = makeAppDef();
          const { state: draft } = buildBaseEvents(['Criterion A']);

          let log: JobEvent[] = [];
          // Rebuild from spec-created so we have proper events
          const cr = createJob(
            appDef,
            { title: 'Append Test', fields: { title: 'Append Test' } },
            ['Criterion A'],
            AUTHOR,
            { jobId: 'job-append', criterionIds: ['ca0'], eventId: 'evt-create' },
            NOW,
          );
          if (!cr.ok) return;
          log = [...cr.value];

          let state: JobState;
          const baseReplay = replayLog(log);
          if (!baseReplay.ok) return;
          state = baseReplay.value;

          for (let i = 0; i < numExtraClaims; i++) {
            const submitR = submitClaim(
              state,
              appDef,
              {
                criterionId: 'ca0',
                criterionWording: 'Criterion A',
                evidence: { evidenceKind: 'test-evidence', payload: {} },
              },
              'agent@test',
              ['check-1'],
              { claimId: `claim-${i}`, eventId: `evt-s-${i}` },
              NOW,
            );
            if (!submitR.ok) break;
            log.push(submitR.value[0]);
            const applied = applyEvent(state, submitR.value[0]);
            if (!applied.ok) break;
            state = applied.value;
          }

          for (let i = 0; i < checkPassArr.length; i++) {
            // find first submitted claim
            let claimId: string | null = null;
            for (const c of state.criteria) {
              const cl = c.claims.find((cl) => cl.status === 'submitted');
              if (cl) { claimId = cl.id; break; }
            }
            if (!claimId) break;
            const r = recordCheckResult(
              state,
              claimId,
              { checkName: 'check-1', passed: checkPassArr[i]!, reason: null },
              `evt-cr-${i}`,
              NOW,
            );
            if (!r.ok) break;
            log.push(r.value[0]);
            const applied = applyEvent(state, r.value[0]);
            if (!applied.ok) break;
            state = applied.value;
          }

          // Take snapshots of all events before testing
          const eventSnapshots = log.map((e) => JSON.stringify(e));

          // Test all prefixes
          let prevState: JobState | null = null;
          for (let k = 0; k <= log.length; k++) {
            const prefix = log.slice(0, k);
            const r = replayLog(prefix);
            expect(r.ok).toBe(true);
            if (!r.ok) return;

            if (prevState !== null) {
              // Length only grows or stays same (criteria count is fixed, claims only added)
              // The event count at k >= k-1
              expect(prefix.length).toBeGreaterThanOrEqual(k - 1);
            }
            prevState = r.value;
          }

          // Full replay must equal step-by-step final state
          const fullReplay = replayLog(log);
          expect(fullReplay.ok).toBe(true);
          if (!fullReplay.ok) return;
          expect(fullReplay.value).toEqual(state);

          // No event object was mutated
          for (let i = 0; i < log.length; i++) {
            expect(JSON.stringify(log[i])).toBe(eventSnapshots[i]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 7 — Return requires reason; accept reason is optional
// Validates: Requirements 7
// ─────────────────────────────────────────────────────────────────────────
describe('Property 7 — Return requires reason; accept reason is optional', () => {
  /**
   * Build a state with a claim in awaiting_review status so we can test verdict logic.
   */
  function buildAwaitingReviewState(submitterIdentity: string): JobState | null {
    const appDef = makeAppDef();
    const cr = createJob(
      appDef,
      { title: 'Verdict Test', fields: { title: 'Verdict Test' } },
      ['Criterion A'],
      AUTHOR,
      { jobId: 'job-vt', criterionIds: ['vt0'], eventId: 'evt-create' },
      NOW,
    );
    if (!cr.ok) return null;
    const afterCreate = replayLog(cr.value);
    if (!afterCreate.ok) return null;
    let state = afterCreate.value;

    const submitR = submitClaim(
      state,
      appDef,
      {
        criterionId: 'vt0',
        criterionWording: 'Criterion A',
        evidence: { evidenceKind: 'test-evidence', payload: {} },
      },
      submitterIdentity,
      ['check-1'],
      { claimId: 'vt-claim-1', eventId: 'evt-s' },
      NOW,
    );
    if (!submitR.ok) return null;
    const afterSubmit = applyEvent(state, submitR.value[0]);
    if (!afterSubmit.ok) return null;
    state = afterSubmit.value;

    const checkR = recordCheckResult(
      state,
      'vt-claim-1',
      { checkName: 'check-1', passed: true, reason: null },
      'evt-c',
      NOW,
    );
    if (!checkR.ok) return null;
    const afterCheck = applyEvent(state, checkR.value[0]);
    if (!afterCheck.ok) return null;
    state = afterCheck.value;

    const claim = state.criteria[0]?.claims[0];
    if (claim?.status !== 'awaiting_review') return null;
    return state;
  }

  it('return with null/empty/overly-long reason → VERDICT_REASON_INVALID', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constant(null),
          fc.constant(''),
          fc.stringMatching(/^[ \t\n]{1,20}$/),
          fc.string({ minLength: 1001, maxLength: 1200 }).filter((r) => r.trim().length > 1000),
        ),
        (reason) => {
          const appDef = makeAppDef();
          const state = buildAwaitingReviewState('agent@test');
          if (!state) return;

          const result = recordVerdict(
            state,
            appDef,
            'vt-claim-1',
            { identity: 'reviewer@test', role: 'reviewer' },
            'return',
            reason,
            'evt-v',
            NOW,
          );

          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe('VERDICT_REASON_INVALID');
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it('return with a reason of 1–1000 characters once trimmed → ok (given valid state)', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 1000 }).filter((r) => r.trim().length > 0),
        (reason) => {
          const appDef = makeAppDef();
          const state = buildAwaitingReviewState('agent@test');
          if (!state) return;

          const result = recordVerdict(
            state,
            appDef,
            'vt-claim-1',
            { identity: 'reviewer@test', role: 'reviewer' },
            'return',
            reason,
            'evt-v',
            NOW,
          );

          expect(result.ok).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('accept with null or any reason ≤1000 chars → ok', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(null), fc.string({ minLength: 0, maxLength: 1000 })),
        (reason) => {
          const appDef = makeAppDef();
          const state = buildAwaitingReviewState('agent@test');
          if (!state) return;

          const result = recordVerdict(
            state,
            appDef,
            'vt-claim-1',
            { identity: 'reviewer@test', role: 'reviewer' },
            'accept',
            reason,
            'evt-v',
            NOW,
          );

          expect(result.ok).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });

  it('accept with reason >1000 chars once trimmed → VERDICT_REASON_INVALID', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1001, maxLength: 1200 }).filter((r) => r.trim().length > 1000),
        (reason) => {
          const appDef = makeAppDef();
          const state = buildAwaitingReviewState('agent@test');
          if (!state) return;

          const result = recordVerdict(
            state,
            appDef,
            'vt-claim-1',
            { identity: 'reviewer@test', role: 'reviewer' },
            'accept',
            reason,
            'evt-v',
            NOW,
          );

          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.error.code).toBe('VERDICT_REASON_INVALID');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 8 — Core imports only relative paths
// Validates: Requirements 18
// ─────────────────────────────────────────────────────────────────────────
describe('Property 8 — Core imports only relative paths', () => {
  it('every import in skeleton/core/src/*.ts starts with ./ or ../', () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const srcDir = path.resolve(__dirname, '../src');

    const tsFiles = fs.readdirSync(srcDir).filter((f) => f.endsWith('.ts'));
    expect(tsFiles.length).toBeGreaterThan(0);

    // Match: import ... from '...' or export ... from '...' or import('...')
    const importRe = /from\s+['"]([^'"]+)['"]/g;
    const dynamicImportRe = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

    for (const file of tsFiles) {
      const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
      const specifiers: string[] = [];

      for (const match of content.matchAll(importRe)) {
        const spec = match[1];
        if (spec) specifiers.push(spec);
      }
      for (const match of content.matchAll(dynamicImportRe)) {
        const spec = match[1];
        if (spec) specifiers.push(spec);
      }

      for (const spec of specifiers) {
        expect(
          spec.startsWith('./') || spec.startsWith('../'),
          `${file}: import "${spec}" is not a relative path`,
        ).toBe(true);
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 9 — Self-reviewed verdict carries flag
// Validates: Requirements 2, 14
// ─────────────────────────────────────────────────────────────────────────
describe('Property 9 — Self-reviewed verdict carries flag', () => {
  it('when allowSelfReview: true and identities match, verdict.selfReviewed === true', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 50 }).filter((s) => s.trim().length > 0),
        (identity) => {
          const appDef = makeAppDef({
            gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: true },
          });

          // Build state with one awaiting_review claim submitted by `identity`
          const cr = createJob(
            appDef,
            { title: 'Self Review Test', fields: { title: 'Self Review Test' } },
            ['Criterion A'],
            AUTHOR,
            { jobId: 'job-sr', criterionIds: ['sr0'], eventId: 'evt-create' },
            NOW,
          );
          if (!cr.ok) return;
          const afterCreate = replayLog(cr.value);
          if (!afterCreate.ok) return;
          let state = afterCreate.value;

          const submitR = submitClaim(
            state,
            appDef,
            {
              criterionId: 'sr0',
              criterionWording: 'Criterion A',
              evidence: { evidenceKind: 'test-evidence', payload: {} },
            },
            identity,
            ['check-1'],
            { claimId: 'sr-claim-1', eventId: 'evt-s' },
            NOW,
          );
          if (!submitR.ok) return;
          const afterSubmit = applyEvent(state, submitR.value[0]);
          if (!afterSubmit.ok) return;
          state = afterSubmit.value;

          const checkR = recordCheckResult(
            state,
            'sr-claim-1',
            { checkName: 'check-1', passed: true, reason: null },
            'evt-c',
            NOW,
          );
          if (!checkR.ok) return;
          const afterCheck = applyEvent(state, checkR.value[0]);
          if (!afterCheck.ok) return;
          state = afterCheck.value;

          // Verify awaiting_review
          const cl = state.criteria[0]?.claims[0];
          if (!cl || cl.status !== 'awaiting_review') return;

          // Self-review: same identity
          const verdictR = recordVerdict(
            state,
            appDef,
            'sr-claim-1',
            { identity, role: 'reviewer' },
            'accept',
            null,
            'evt-v',
            NOW,
          );

          expect(verdictR.ok).toBe(true);
          if (!verdictR.ok) return;

          // Event carries selfReviewed = true
          expect(verdictR.value[0].verdict.selfReviewed).toBe(true);

          // Replay preserves the flag
          const events: JobEvent[] = [
            ...cr.value,
            submitR.value[0],
            checkR.value[0],
            verdictR.value[0],
          ];
          const replayed = replayLog(events);
          expect(replayed.ok).toBe(true);
          if (!replayed.ok) return;

          const replayedClaim = replayed.value.criteria[0]?.claims[0];
          expect(replayedClaim?.verdict?.selfReviewed).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 10 — Zero criteria → never done
// Validates: Requirements 4
// ─────────────────────────────────────────────────────────────────────────
describe('Property 10 — Zero criteria → never done', () => {
  it('a job with zero criteria never reaches done status', () => {
    fc.assert(
      fc.property(
        fc.array(fc.boolean(), { minLength: 0, maxLength: 6 }),
        (runPattern) => {
          const appDef = makeAppDef();

          // Create a job with zero criteria
          const cr = createJob(
            appDef,
            { title: 'No Criteria', fields: { title: 'No Criteria' } },
            [],
            AUTHOR,
            { jobId: 'job-nc', criterionIds: [], eventId: 'evt-create' },
            NOW,
          );
          if (!cr.ok) return;
          const afterCreate = replayLog(cr.value);
          if (!afterCreate.ok) return;
          let state = afterCreate.value;
          let log: JobEvent[] = [...cr.value];

          // Apply some run start/complete events
          for (let i = 0; i < runPattern.length; i++) {
            if (runPattern[i]) {
              // Start a run
              const r = startRun(state, `run-${i}`, NOW);
              if (!r.ok) continue;
              log.push(r.value[0]);
              const applied = applyEvent(state, r.value[0]);
              if (!applied.ok) continue;
              state = applied.value;
            } else {
              // Complete run (only valid if running)
              if (state.status !== 'running') continue;
              const r = completeRun(state, null, `run-complete-${i}`, NOW);
              if (!r.ok) continue;
              log.push(r.value[0]);
              const applied = applyEvent(state, r.value[0]);
              if (!applied.ok) continue;
              state = applied.value;
            }

            // After each event, verify not done
            expect(state.status).not.toBe('done');
          }

          // Also verify full replay is never done
          const replayed = replayLog(log);
          if (!replayed.ok) return;
          expect(replayed.value.status).not.toBe('done');
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 11 — awaiting_review only after all expected checks recorded
// Validates: Requirements 3, 8
// ─────────────────────────────────────────────────────────────────────────
describe('Property 11 — awaiting_review only after all expected checks recorded', () => {
  it('claim stays submitted for incomplete prefix; awaiting_review exactly when all N checks pass', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 0, max: 4 }),
        (N, extraFailing) => {
          const appDef = makeAppDef();
          const checkNames = Array.from({ length: N }, (_, i) => `check-${i}`);

          const cr = createJob(
            appDef,
            { title: 'Check Test', fields: { title: 'Check Test' } },
            ['Criterion A'],
            AUTHOR,
            { jobId: 'job-ct', criterionIds: ['ct0'], eventId: 'evt-create' },
            NOW,
          );
          if (!cr.ok) return;
          const afterCreate = replayLog(cr.value);
          if (!afterCreate.ok) return;
          let state = afterCreate.value;

          const submitR = submitClaim(
            state,
            appDef,
            {
              criterionId: 'ct0',
              criterionWording: 'Criterion A',
              evidence: { evidenceKind: 'test-evidence', payload: {} },
            },
            'agent@test',
            checkNames,
            { claimId: 'ct-claim-1', eventId: 'evt-s' },
            NOW,
          );
          if (!submitR.ok) return;
          const afterSubmit = applyEvent(state, submitR.value[0]);
          if (!afterSubmit.ok) return;
          state = afterSubmit.value;

          // Claim starts as 'submitted'
          expect(state.criteria[0]?.claims[0]?.status).toBe('submitted');

          // Apply checks one by one — all passing
          for (let i = 0; i < N; i++) {
            const r = recordCheckResult(
              state,
              'ct-claim-1',
              { checkName: checkNames[i]!, passed: true, reason: null },
              `evt-cr-${i}`,
              NOW,
            );
            if (!r.ok) return;
            const applied = applyEvent(state, r.value[0]);
            if (!applied.ok) return;
            state = applied.value;

            const claim = state.criteria[0]?.claims[0];
            if (!claim) return;

            if (i < N - 1) {
              // Not all checks recorded yet
              expect(claim.status).toBe('submitted');
            } else {
              // All N checks recorded and all passing
              expect(claim.status).toBe('awaiting_review');
            }
          }

          // Now also verify: a mix with one failing check → rejected_by_check
          if (N >= 1) {
            const cr2 = createJob(
              appDef,
              { title: 'Fail Test', fields: { title: 'Fail Test' } },
              ['Criterion A'],
              AUTHOR,
              { jobId: 'job-ft', criterionIds: ['ft0'], eventId: 'evt-create-ft' },
              NOW,
            );
            if (!cr2.ok) return;
            const afterCreate2 = replayLog(cr2.value);
            if (!afterCreate2.ok) return;
            let state2 = afterCreate2.value;

            const submitR2 = submitClaim(
              state2,
              appDef,
              {
                criterionId: 'ft0',
                criterionWording: 'Criterion A',
                evidence: { evidenceKind: 'test-evidence', payload: {} },
              },
              'agent@test',
              checkNames,
              { claimId: 'ft-claim-1', eventId: 'evt-s2' },
              NOW,
            );
            if (!submitR2.ok) return;
            const afterSubmit2 = applyEvent(state2, submitR2.value[0]);
            if (!afterSubmit2.ok) return;
            state2 = afterSubmit2.value;

            // Record the first check as failing
            const failR = recordCheckResult(
              state2,
              'ft-claim-1',
              { checkName: checkNames[0]!, passed: false, reason: 'deliberate failure' },
              'evt-cr-fail',
              NOW,
            );
            if (!failR.ok) return;
            const afterFail = applyEvent(state2, failR.value[0]);
            if (!afterFail.ok) return;
            state2 = afterFail.value;

            const failedClaim = state2.criteria[0]?.claims[0];
            if (!failedClaim) return;
            // A failing check → rejected_by_check, never awaiting_review
            expect(failedClaim.status).toBe('rejected_by_check');
            expect(failedClaim.status).not.toBe('awaiting_review');
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 12 — awaiting_review requires passing result for every expected
//               name, matched by name (not by count)
// Validates: Bugfix: deriveClaimStatus name-based matching
// ─────────────────────────────────────────────────────────────────────────
describe('Property 12 — awaiting_review iff every expected name has a passing result (name-matched)', () => {
  it('for any mix of expected, duplicate, and unexpected check names, claim is awaiting_review iff every expected name has exactly one passing result and none failed', () => {
    fc.assert(
      fc.property(
        // 1-4 expected check names (from a small alphabet to force duplicates/collisions)
        fc.array(fc.constantFrom('alpha', 'beta', 'gamma'), { minLength: 1, maxLength: 4 })
          .map((arr) => [...new Set(arr)] as string[])
          .filter((arr) => arr.length >= 1),
        // A sequence of check name submissions, drawn from expected names, unexpected names,
        // and duplicates — to stress the guard.
        fc.array(
          fc.record({
            checkName: fc.oneof(
              fc.constantFrom('alpha', 'beta', 'gamma'),  // may be expected or not
              fc.constantFrom('delta', 'epsilon'),         // always unexpected
            ),
            passed: fc.boolean(),
          }),
          { minLength: 0, maxLength: 8 },
        ),
        (expectedChecks, submissions) => {
          const appDef = makeAppDef();

          // Build a fresh job and claim with the given expectedChecks.
          const cr = createJob(
            appDef,
            { title: 'P12', fields: { title: 'P12' } },
            ['Criterion A'],
            AUTHOR,
            { jobId: 'job-p12', criterionIds: ['p12-c0'], eventId: 'evt-create-p12' },
            NOW,
          );
          if (!cr.ok) return;
          let state = replayLog(cr.value);
          if (!state.ok) return;

          const submitR = submitClaim(
            state.value,
            appDef,
            {
              criterionId: 'p12-c0',
              criterionWording: 'Criterion A',
              evidence: { evidenceKind: 'test-evidence', payload: {} },
            },
            'agent@test',
            expectedChecks,
            { claimId: 'p12-claim-1', eventId: 'evt-s-p12' },
            NOW,
          );
          if (!submitR.ok) return;

          let currentState = applyEvent(state.value, submitR.value[0]);
          if (!currentState.ok) return;

          // Apply submissions; skip those that the command rejects.
          for (let i = 0; i < submissions.length; i++) {
            const sub = submissions[i]!;
            const r = recordCheckResult(
              currentState.value,
              'p12-claim-1',
              { checkName: sub.checkName, passed: sub.passed, reason: sub.passed ? null : 'failed' },
              `evt-cr-p12-${i}`,
              NOW,
            );
            if (!r.ok) {
              // Command correctly rejected unexpected / duplicate / post-verdict checks.
              // The state is unchanged; keep going with remaining submissions.
              continue;
            }
            const applied = applyEvent(currentState.value, r.value[0]);
            if (!applied.ok) continue;
            currentState = applied;
          }

          const claim = currentState.value.criteria[0]?.claims[0];
          if (!claim) return;

          // Determine what actually passed by name, using only expected names.
          const passedByName = new Set<string>();
          const anyFailed = { v: false };
          for (const result of claim.checkResults) {
            if (expectedChecks.includes(result.checkName)) {
              if (result.passed) passedByName.add(result.checkName);
              else anyFailed.v = true;
            }
          }
          const allExpectedPassed =
            !anyFailed.v &&
            expectedChecks.every((name) => passedByName.has(name));

          // The core invariant: awaiting_review iff every expected name has a
          // passing result (and no failure recorded).
          if (claim.status === 'awaiting_review') {
            expect(allExpectedPassed).toBe(true);
          }
          if (allExpectedPassed && claim.status !== 'retired' && claim.verdict === null) {
            expect(claim.status).toBe('awaiting_review');
          }
          // Regardless of status, the claim must never be 'accepted' without a verdict.
          expect(claim.status).not.toBe('accepted');
        },
      ),
      { numRuns: 200 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 13 — A done job accepts no more changes
// Validates: done is terminal for every command; command events always apply
// ─────────────────────────────────────────────────────────────────────────
describe('Property 13 — A done job accepts no more changes', () => {
  it('every command event applies, replay equals stepping, and once done every command returns JOB_DONE', () => {
    const appDef = makeAppDef();
    const reviewer = { identity: 'reviewer@test', role: 'reviewer' };
    const evidence = { evidenceKind: 'test-evidence', payload: {} };

    type Cmd =
      | { type: 'startRun' }
      | { type: 'completeRun'; failed: boolean }
      | { type: 'submitClaim'; criterion: number }
      | { type: 'recordCheck'; passed: boolean }
      | { type: 'verdict'; accept: boolean }
      | { type: 'changeCriterion'; criterion: number; newWording: string };

    const arbCmd: fc.Arbitrary<Cmd> = fc.oneof(
      fc.constant<Cmd>({ type: 'startRun' }),
      fc.record({ type: fc.constant<'completeRun'>('completeRun'), failed: fc.boolean() }),
      fc.record({ type: fc.constant<'submitClaim'>('submitClaim'), criterion: fc.nat(2) }),
      fc.record({ type: fc.constant<'recordCheck'>('recordCheck'), passed: fc.boolean() }),
      fc.record({ type: fc.constant<'verdict'>('verdict'), accept: fc.boolean() }),
      fc.record({
        type: fc.constant<'changeCriterion'>('changeCriterion'),
        criterion: fc.nat(2),
        newWording: arbWording,
      }),
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 3 }),
        fc.array(arbCmd, { minLength: 0, maxLength: 20 }),
        (criterionCount, cmds) => {
          const wordings = Array.from({ length: criterionCount }, (_, i) => `Criterion ${i}`);
          const base = buildBaseEvents(wordings);
          let log: JobEvent[] = [...base.events];
          let state: JobState = base.state;
          let seq = 0;

          /** Applies a command's event. Every event a command returns must apply. */
          const step = (r: Result<[JobEvent], AppError>): boolean => {
            if (!r.ok) return false;
            const applied = applyEvent(state, r.value[0]);
            expect(applied.ok).toBe(true);
            if (!applied.ok) return false;
            log = [...log, r.value[0]];
            state = applied.value;
            seq++;
            return true;
          };

          const findClaim = (status: string): string | null => {
            for (const criterion of state.criteria) {
              const claim = criterion.claims.find((c) => c.status === status);
              if (claim) return claim.id;
            }
            return null;
          };

          const submitOn = (index: number): Result<[JobEvent], AppError> => {
            const criterion = state.criteria[index % state.criteria.length]!;
            return submitClaim(
              state,
              appDef,
              { criterionId: criterion.id, criterionWording: criterion.wording, evidence },
              'agent@test',
              ['check-1'],
              { claimId: `p13-claim-${seq}`, eventId: `p13-evt-${seq}` },
              LATER,
            );
          };

          const runCmd = (cmd: Cmd): void => {
            const id = `p13-evt-${seq}`;
            switch (cmd.type) {
              case 'startRun':
                step(startRun(state, id, LATER));
                return;
              case 'completeRun':
                step(completeRun(state, cmd.failed ? 'runner failed' : null, id, LATER));
                return;
              case 'submitClaim':
                step(submitOn(cmd.criterion));
                return;
              case 'recordCheck': {
                const claimId = findClaim('submitted');
                if (claimId === null) return;
                step(
                  recordCheckResult(
                    state,
                    claimId,
                    { checkName: 'check-1', passed: cmd.passed, reason: cmd.passed ? null : 'failed' },
                    id,
                    LATER,
                  ),
                );
                return;
              }
              case 'verdict': {
                const claimId = findClaim('awaiting_review');
                if (claimId === null) return;
                step(
                  recordVerdict(
                    state,
                    appDef,
                    claimId,
                    reviewer,
                    cmd.accept ? 'accept' : 'return',
                    cmd.accept ? null : 'Needs more.',
                    id,
                    LATER,
                  ),
                );
                return;
              }
              case 'changeCriterion': {
                const criterion = state.criteria[cmd.criterion % state.criteria.length]!;
                step(changeCriterion(state, makeAppDef(), criterion.id, cmd.newWording, AUTHOR, id, LATER));
                return;
              }
            }
          };

          /** On a done job, every command that changes the job is refused with JOB_DONE. */
          const expectDoneRefusals = (): void => {
            const codes = new Set<string>();
            const refused = (r: Result<unknown, AppError>): void => {
              expect(r.ok).toBe(false);
              if (!r.ok) codes.add(r.error.code);
            };
            refused(startRun(state, 'p13-late', LATER));
            refused(completeRun(state, null, 'p13-late', LATER));
            refused(completeRun(state, 'runner failed', 'p13-late', LATER));
            for (const [i, criterion] of state.criteria.entries()) {
              refused(submitOn(i));
              refused(changeCriterion(state, makeAppDef(), criterion.id, 'Changed late.', AUTHOR, 'p13-late', LATER));
              for (const claim of criterion.claims) {
                refused(recordVerdict(state, appDef, claim.id, reviewer, 'accept', null, 'p13-late', LATER));
                refused(recordVerdict(state, appDef, claim.id, reviewer, 'return', 'Late.', 'p13-late', LATER));
              }
            }
            expect([...codes]).toEqual(['JOB_DONE']);
          };

          for (const cmd of cmds) {
            runCmd(cmd);
            if (state.status === 'done') expectDoneRefusals();
          }

          // Finish the job through the commands: accept a claim on every unsatisfied criterion.
          // A criterion takes one claim at a time, so a claim still in progress is finished
          // rather than followed by a new one.
          for (let i = 0; i < state.criteria.length; i++) {
            if (state.criteria[i]!.satisfied) continue;
            const live = state.criteria[i]!.claims.filter((c) => c.status !== 'retired');
            const latest = live[live.length - 1];
            const inProgress = latest?.status === 'submitted' || latest?.status === 'awaiting_review';
            const claimId = inProgress ? latest!.id : `p13-claim-${seq}`;
            if (!inProgress) expect(step(submitOn(i))).toBe(true);
            if (state.criteria[i]!.claims.find((c) => c.id === claimId)?.status === 'submitted') {
              expect(
                step(
                  recordCheckResult(
                    state,
                    claimId,
                    { checkName: 'check-1', passed: true, reason: null },
                    `p13-evt-${seq}`,
                    LATER,
                  ),
                ),
              ).toBe(true);
            }
            expect(
              step(recordVerdict(state, appDef, claimId, reviewer, 'accept', null, `p13-evt-${seq}`, LATER)),
            ).toBe(true);
          }
          expect(state.status).toBe('done');
          expectDoneRefusals();

          // The same commands again, after done, append nothing (check results aside: they are
          // only ever recorded with their claim, which a done job refuses).
          const doneLength = log.length;
          for (const cmd of cmds) {
            if (cmd.type !== 'recordCheck') runCmd(cmd);
          }
          expect(log.length).toBe(doneLength);

          const replayed = replayLog(log);
          expect(replayed.ok).toBe(true);
          if (!replayed.ok) return;
          expect(replayed.value).toEqual(state);
        },
      ),
      { numRuns: 200 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 14 — Only own keys count in caller-supplied records
// Validates: evidence kinds and required spec fields are looked up as own keys
// ─────────────────────────────────────────────────────────────────────────
describe('Property 14 — Inherited names are never registered keys', () => {
  const inheritedNames = Object.getOwnPropertyNames(Object.prototype);

  it('submitClaim refuses an inherited evidence kind, and accepts it once registered as an own key', () => {
    fc.assert(
      fc.property(fc.constantFrom(...inheritedNames), (name) => {
        const { state } = buildBaseEvents(['Criterion A']);
        const input = {
          criterionId: 'c0',
          criterionWording: 'Criterion A',
          evidence: { evidenceKind: name, payload: {} },
        };
        const ids = { claimId: 'p14-claim', eventId: 'p14-evt' };

        const refused = submitClaim(state, makeAppDef(), input, 'agent@test', ['check-1'], ids, NOW);
        expect(refused.ok).toBe(false);
        if (refused.ok) return;
        expect(refused.error.code).toBe('UNKNOWN_EVIDENCE_KIND');

        const evidenceKinds = Object.fromEntries([
          [name, [{ name: 'check-1', run: () => ({ checkName: 'check-1', passed: true, reason: null }) }]],
        ]);
        const accepted = submitClaim(state, makeAppDef({ evidenceKinds }), input, 'agent@test', ['check-1'], ids, NOW);
        expect(accepted.ok).toBe(true);
      }),
      { numRuns: 50 },
    );
  });

  it('createJob treats a required field with an inherited name as missing unless the spec has it', () => {
    fc.assert(
      fc.property(fc.constantFrom(...inheritedNames), (name) => {
        const appDef = makeAppDef({ specShape: [{ name, type: 'string', required: true }] });
        const ids = { jobId: 'p14-job', criterionIds: ['c0'], eventId: 'p14-evt' };

        const missing = createJob(appDef, { title: 'T', fields: {} }, ['Criterion A'], AUTHOR, ids, NOW);
        expect(missing.ok).toBe(false);
        if (missing.ok) return;
        expect(missing.error.code).toBe('SPEC_SHAPE_INVALID');

        const fields = Object.fromEntries([[name, 'given']]);
        const present = createJob(appDef, { title: 'T', fields }, ['Criterion A'], AUTHOR, ids, NOW);
        expect(present.ok).toBe(true);
      }),
      { numRuns: 50 },
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────
// Property 15 — A decided claim is never decided again
// Validates: recordVerdict tells a decided claim from one that is not ready for review
// ─────────────────────────────────────────────────────────────────────────
describe('Property 15 — recordVerdict refuses by claim status', () => {
  it('accepted or returned → CLAIM_ALREADY_DECIDED; submitted, rejected or retired → CLAIM_NOT_AWAITING_REVIEW; awaiting review → ok', () => {
    const appDef = makeAppDef();
    const reviewer = { identity: 'reviewer@test', role: 'reviewer' };

    fc.assert(
      fc.property(
        fc.constantFrom('submitted', 'awaiting_review', 'rejected_by_check', 'accepted', 'returned'),
        fc.boolean(),
        fc.boolean(),
        (outcome, retire, accept) => {
          // Two criteria; only the first gets a claim, so the job is never done.
          let { state } = buildBaseEvents(['Criterion A', 'Criterion B']);
          const step = (r: Result<[JobEvent], AppError>): void => {
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            const applied = applyEvent(state, r.value[0]);
            expect(applied.ok).toBe(true);
            if (applied.ok) state = applied.value;
          };
          step(
            submitClaim(
              state,
              appDef,
              { criterionId: 'c0', criterionWording: 'Criterion A', evidence: { evidenceKind: 'test-evidence', payload: {} } },
              'agent@test',
              ['check-1'],
              { claimId: 'p15-claim', eventId: 'p15-s' },
              NOW,
            ),
          );
          if (outcome !== 'submitted') {
            const passed = outcome !== 'rejected_by_check';
            step(
              recordCheckResult(state, 'p15-claim', { checkName: 'check-1', passed, reason: passed ? null : 'failed' }, 'p15-c', NOW),
            );
          }
          if (outcome === 'accepted' || outcome === 'returned') {
            const decision = outcome === 'accepted' ? 'accept' : 'return';
            step(recordVerdict(state, appDef, 'p15-claim', reviewer, decision, decision === 'return' ? 'No.' : null, 'p15-v', NOW));
          }
          if (retire) step(changeCriterion(state, makeAppDef(), 'c0', 'Criterion A, reworded', AUTHOR, 'p15-w', NOW));
          expect(state.status).not.toBe('done');

          const status = state.criteria[0]!.claims[0]!.status;
          const result = recordVerdict(
            state,
            appDef,
            'p15-claim',
            { identity: 'second-reviewer@test', role: 'reviewer' },
            accept ? 'accept' : 'return',
            accept ? null : 'Second look.',
            'p15-v2',
            LATER,
          );
          if (status === 'awaiting_review') {
            expect(result.ok).toBe(true);
            return;
          }
          expect(result.ok).toBe(false);
          if (result.ok) return;
          const decided = status === 'accepted' || status === 'returned';
          expect(result.error.code).toBe(decided ? 'CLAIM_ALREADY_DECIDED' : 'CLAIM_NOT_AWAITING_REVIEW');
        },
      ),
      { numRuns: 100 },
    );
  });
});
