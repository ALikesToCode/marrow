import { describe, it, expect } from 'vitest';
import {
  applyEvent,
  replayLog,
  deriveClaimStatus,
  EMPTY_STATE,
} from '../src/replay';
import type { JobState, Claim } from '../src/types';
import type {
  JobEvent,
  SpecCreatedEvent,
  CriterionChangedEvent,
  AgentRunStartedEvent,
  AgentRunCompletedEvent,
  ClaimSubmittedEvent,
  CheckResultRecordedEvent,
  VerdictRecordedEvent,
} from '../src/events';

// ── Helpers ───────────────────────────────────────────────────────────────

function makeSpecCreated(overrides?: Partial<SpecCreatedEvent>): SpecCreatedEvent {
  return {
    kind: 'spec-created',
    id: 'evt-1',
    occurredAt: '2024-01-01T00:00:00.000Z',
    jobId: 'job-1',
    spec: { title: 'Test Job', fields: { title: 'Test Job' } },
    criteria: [{ id: 'c1', wording: 'Criterion 1' }],
    ...overrides,
  };
}

function makeClaimSubmitted(overrides?: Partial<ClaimSubmittedEvent>): ClaimSubmittedEvent {
  return {
    kind: 'claim-submitted',
    id: 'evt-5',
    occurredAt: '2024-01-05T00:00:00.000Z',
    jobId: 'job-1',
    claimId: 'claim-1',
    criterionId: 'c1',
    criterionWording: 'Criterion 1',
    submitterIdentity: 'agent@test',
    evidence: { evidenceKind: 'test-evidence', payload: { data: 'proof' } },
    expectedChecks: ['check-1', 'check-2'],
    ...overrides,
  };
}

function makeCheckResult(
  checkName: string,
  passed: boolean,
  overrides?: Partial<CheckResultRecordedEvent>,
): CheckResultRecordedEvent {
  return {
    kind: 'check-result-recorded',
    id: `evt-cr-${checkName}`,
    occurredAt: '2024-01-06T00:00:00.000Z',
    jobId: 'job-1',
    claimId: 'claim-1',
    checkResult: { checkName, passed, reason: passed ? null : 'failed' },
    ...overrides,
  };
}

function makeVerdictRecorded(
  decision: 'accept' | 'return',
  overrides?: Partial<VerdictRecordedEvent>,
): VerdictRecordedEvent {
  return {
    kind: 'verdict-recorded',
    id: 'evt-v1',
    occurredAt: '2024-01-07T00:00:00.000Z',
    jobId: 'job-1',
    claimId: 'claim-1',
    verdict: {
      decision,
      reviewerIdentity: 'reviewer@test',
      reason: decision === 'return' ? 'Not sufficient' : null,
      selfReviewed: false,
      recordedAt: '2024-01-07T00:00:00.000Z',
    },
    ...overrides,
  };
}

// Build a state from a spec-created event
function stateWithSpec(): JobState {
  const result = applyEvent(EMPTY_STATE, makeSpecCreated());
  if (!result.ok) throw new Error('unexpected error: ' + result.error.message);
  return result.value;
}

// Build a state that has a claim submitted (with two expectedChecks)
function stateWithClaim(): JobState {
  const s1 = stateWithSpec();
  const result = applyEvent(s1, makeClaimSubmitted());
  if (!result.ok) throw new Error('unexpected error: ' + result.error.message);
  return result.value;
}

// Build a state with both checks passed (awaiting_review)
function stateAwaitingReview(): JobState {
  let state = stateWithClaim();
  for (const name of ['check-1', 'check-2']) {
    const r = applyEvent(state, makeCheckResult(name, true));
    if (!r.ok) throw new Error('unexpected error');
    state = r.value;
  }
  return state;
}

// ── Tests: applyEvent ─────────────────────────────────────────────────────

describe('applyEvent', () => {
  describe('spec-created', () => {
    it('creates the initial job state from an empty state', () => {
      const event = makeSpecCreated();
      const result = applyEvent(EMPTY_STATE, event);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.id).toBe('job-1');
      expect(result.value.spec.title).toBe('Test Job');
      expect(result.value.criteria).toHaveLength(1);
      expect(result.value.criteria[0]?.wording).toBe('Criterion 1');
      expect(result.value.status).toBe('draft');
      expect(result.value.createdAt).toBe('2024-01-01T00:00:00.000Z');
    });

    it('records the author named in the event, and none for a log written before authors were recorded', () => {
      const named = applyEvent(EMPTY_STATE, makeSpecCreated({ createdBy: 'writer@test' }));
      expect(named.ok && named.value.createdBy).toBe('writer@test');
      const legacy = applyEvent(EMPTY_STATE, makeSpecCreated());
      expect(legacy.ok && legacy.value.createdBy).toBeNull();
      expect(legacy.ok && legacy.value.criteria[0]?.changedBy).toBeNull();
    });

    it('records each criterion rule, and none for a criterion without one or a log written before rules', () => {
      const rule = { evidenceKind: 'test-evidence', params: { minimum: 2 } };
      const event = makeSpecCreated({
        criteria: [
          { id: 'c1', wording: 'Criterion 1', rule },
          { id: 'c2', wording: 'Criterion 2', rule: null },
          { id: 'c3', wording: 'Criterion 3' },
        ],
      });
      const result = applyEvent(EMPTY_STATE, event);
      if (!result.ok) throw new Error(result.error.message);
      expect(result.value.criteria.map((c) => c.rule)).toEqual([rule, null, null]);
      // The state holds its own copy, so changing the event later cannot change the state.
      rule.params.minimum = 5;
      expect(result.value.criteria[0]?.rule?.params).toEqual({ minimum: 2 });
    });

    it('returns CONFLICT when applied to an already-created job', () => {
      const existing = stateWithSpec();
      const result = applyEvent(existing, makeSpecCreated());
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('CONFLICT');
    });
  });

  describe('criterion-changed', () => {
    it('updates the criterion wording', () => {
      const state = stateWithSpec();
      const event: CriterionChangedEvent = {
        kind: 'criterion-changed',
        id: 'evt-2',
        occurredAt: '2024-01-02T00:00:00.000Z',
        jobId: 'job-1',
        criterionId: 'c1',
        previousWording: 'Criterion 1',
        newWording: 'Updated criterion',
      };
      const result = applyEvent(state, event);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.criteria[0]?.wording).toBe('Updated criterion');
      // A log written before authors were recorded has no changedBy.
      expect(result.value.criteria[0]?.changedBy).toBeNull();
    });

    it('records who changed the wording, and leaves it alone when the wording is the same', () => {
      const change = (newWording: string, changedBy: string): CriterionChangedEvent => ({
        kind: 'criterion-changed',
        id: `evt-${changedBy}`,
        occurredAt: '2024-01-02T00:00:00.000Z',
        jobId: 'job-1',
        criterionId: 'c1',
        previousWording: 'Criterion 1',
        newWording,
        changedBy,
      });
      const changed = applyEvent(stateWithSpec(), change('Updated criterion', 'writer-1'));
      if (!changed.ok) throw new Error(changed.error.message);
      expect(changed.value.criteria[0]?.changedBy).toBe('writer-1');
      const same = applyEvent(changed.value, change('Updated criterion', 'writer-2'));
      expect(same).toEqual({ ok: true, value: changed.value });
    });
  });

  describe('agent-run-started clears the last run error', () => {
    it('a new run shows no error from the run before it while it is running', () => {
      let state = stateWithSpec();
      const events: JobEvent[] = [
        { kind: 'agent-run-started', id: 'r1', occurredAt: '2024-01-02T00:00:00.000Z', jobId: 'job-1' },
        { kind: 'agent-run-completed', id: 'r2', occurredAt: '2024-01-02T00:01:00.000Z', jobId: 'job-1', error: 'runner broke' },
      ];
      for (const event of events) {
        const r = applyEvent(state, event);
        if (!r.ok) throw new Error(r.error.message);
        state = r.value;
      }
      expect(state.lastRunError).toBe('runner broke');
      const restarted = applyEvent(state, { kind: 'agent-run-started', id: 'r3', occurredAt: '2024-01-03T00:00:00.000Z', jobId: 'job-1' });
      expect(restarted.ok && [restarted.value.status, restarted.value.lastRunError]).toEqual(['running', null]);
    });
  });

  describe('agent-run-started', () => {
    it('transitions job to running status', () => {
      const state = stateWithSpec();
      const event: AgentRunStartedEvent = {
        kind: 'agent-run-started',
        id: 'evt-3',
        occurredAt: '2024-01-03T00:00:00.000Z',
        jobId: 'job-1',
      };
      const result = applyEvent(state, event);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.status).toBe('running');
      expect(result.value.runStartedAt).toBe('2024-01-03T00:00:00.000Z');
      expect(result.value.runCompletedAt).toBeNull();
    });
  });

  describe('agent-run-completed', () => {
    it('records run completion with no error', () => {
      const state = stateWithSpec();
      // first start
      const started = applyEvent(state, {
        kind: 'agent-run-started',
        id: 'evt-3',
        occurredAt: '2024-01-03T00:00:00.000Z',
        jobId: 'job-1',
      } as AgentRunStartedEvent);
      if (!started.ok) throw new Error();
      const event: AgentRunCompletedEvent = {
        kind: 'agent-run-completed',
        id: 'evt-4',
        occurredAt: '2024-01-04T00:00:00.000Z',
        jobId: 'job-1',
      };
      const result = applyEvent(started.value, event);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.runCompletedAt).toBe('2024-01-04T00:00:00.000Z');
      expect(result.value.lastRunError).toBeNull();
    });

    it('records run completion with an error', () => {
      const state = stateWithSpec();
      const started = applyEvent(state, {
        kind: 'agent-run-started',
        id: 'evt-3',
        occurredAt: '2024-01-03T00:00:00.000Z',
        jobId: 'job-1',
      } as AgentRunStartedEvent);
      if (!started.ok) throw new Error();
      const event: AgentRunCompletedEvent = {
        kind: 'agent-run-completed',
        id: 'evt-4',
        occurredAt: '2024-01-04T00:00:00.000Z',
        jobId: 'job-1',
        error: 'Build failed',
      };
      const result = applyEvent(started.value, event);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.lastRunError).toBe('Build failed');
    });
  });

  describe('claim-submitted', () => {
    it('adds a claim to the matching criterion', () => {
      const state = stateWithSpec();
      const result = applyEvent(state, makeClaimSubmitted());
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const criterion = result.value.criteria[0];
      expect(criterion?.claims).toHaveLength(1);
      expect(criterion?.claims[0]?.id).toBe('claim-1');
      expect(criterion?.claims[0]?.status).toBe('submitted');
    });

    it('returns CRITERION_NOT_FOUND for an unknown criterion', () => {
      const state = stateWithSpec();
      const result = applyEvent(
        state,
        makeClaimSubmitted({ criterionId: 'does-not-exist', criterionWording: 'x' }),
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('CRITERION_NOT_FOUND');
    });
  });

  describe('check-result-recorded', () => {
    it('appends a check result to the claim', () => {
      const state = stateWithClaim();
      const result = applyEvent(state, makeCheckResult('check-1', true));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const claim = result.value.criteria[0]?.claims[0];
      expect(claim?.checkResults).toHaveLength(1);
      expect(claim?.checkResults[0]?.passed).toBe(true);
    });
  });

  describe('verdict-recorded', () => {
    it('records an accept verdict on the claim', () => {
      const state = stateAwaitingReview();
      const result = applyEvent(state, makeVerdictRecorded('accept'));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const claim = result.value.criteria[0]?.claims[0];
      expect(claim?.verdict?.decision).toBe('accept');
      expect(claim?.status).toBe('accepted');
    });

    it('records a return verdict on the claim', () => {
      const state = stateAwaitingReview();
      const result = applyEvent(state, makeVerdictRecorded('return'));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const claim = result.value.criteria[0]?.claims[0];
      expect(claim?.verdict?.decision).toBe('return');
      expect(claim?.status).toBe('returned');
    });

    it('refuses a verdict on a claim that does not exist', () => {
      const result = applyEvent(stateAwaitingReview(), makeVerdictRecorded('accept', { claimId: 'no-such-claim' }));
      expect(!result.ok && result.error.code).toBe('CLAIM_NOT_FOUND');
    });

    it('refuses a verdict on a claim whose checks have not all passed', () => {
      expect(applyEvent(stateWithClaim(), makeVerdictRecorded('accept'))).toMatchObject({
        ok: false,
        error: { code: 'CLAIM_NOT_AWAITING_REVIEW' },
      });
      const rejected = applyEvent(stateWithClaim(), makeCheckResult('check-1', false));
      if (!rejected.ok) throw new Error(rejected.error.message);
      expect(applyEvent(rejected.value, makeVerdictRecorded('accept'))).toMatchObject({
        ok: false,
        error: { code: 'CLAIM_NOT_AWAITING_REVIEW' },
      });
    });

    it('refuses a second verdict on a decided claim', () => {
      const twoCriteria = makeSpecCreated({ criteria: [{ id: 'c1', wording: 'Criterion 1' }, { id: 'c2', wording: 'Criterion 2' }] });
      const decided = replayLog([
        twoCriteria,
        makeClaimSubmitted(),
        makeCheckResult('check-1', true),
        makeCheckResult('check-2', true),
        makeVerdictRecorded('return'),
      ]);
      if (!decided.ok) throw new Error(decided.error.message);
      const again = applyEvent(decided.value, makeVerdictRecorded('accept', { id: 'evt-v2' }));
      expect(!again.ok && again.error.code).toBe('CLAIM_ALREADY_DECIDED');
    });

    it('refuses a verdict on a retired claim', () => {
      const retired = applyEvent(stateAwaitingReview(), {
        kind: 'criterion-changed',
        id: 'evt-chg',
        occurredAt: '2024-01-10T00:00:00.000Z',
        jobId: 'job-1',
        criterionId: 'c1',
        previousWording: 'Criterion 1',
        newWording: 'Revised criterion',
      });
      if (!retired.ok) throw new Error(retired.error.message);
      const result = applyEvent(retired.value, makeVerdictRecorded('accept'));
      expect(!result.ok && result.error.code).toBe('CLAIM_NOT_AWAITING_REVIEW');
    });

    it('refuses a verdict on a done job', () => {
      const twoClaims = replayLog([
        makeSpecCreated(),
        makeClaimSubmitted(),
        makeCheckResult('check-1', true),
        makeCheckResult('check-2', true),
        makeClaimSubmitted({ id: 'evt-5b', claimId: 'claim-2' }),
        makeCheckResult('check-1', true, { id: 'evt-cr-1b', claimId: 'claim-2' }),
        makeCheckResult('check-2', true, { id: 'evt-cr-2b', claimId: 'claim-2' }),
        makeVerdictRecorded('accept'),
      ]);
      if (!twoClaims.ok) throw new Error(twoClaims.error.message);
      expect(twoClaims.value.status).toBe('done');
      const late = applyEvent(twoClaims.value, makeVerdictRecorded('return', { id: 'evt-v2', claimId: 'claim-2' }));
      expect(!late.ok && late.error.code).toBe('JOB_DONE');
    });

    it('refuses a verdict whose self-review flag does not match who reviewed', () => {
      const hidden = makeVerdictRecorded('accept');
      hidden.verdict = { ...hidden.verdict, reviewerIdentity: 'agent@test', selfReviewed: false };
      expect(applyEvent(stateAwaitingReview(), hidden)).toMatchObject({ ok: false, error: { code: 'SELF_REVIEW_FORBIDDEN' } });

      const claimed = makeVerdictRecorded('accept');
      claimed.verdict = { ...claimed.verdict, selfReviewed: true };
      expect(applyEvent(stateAwaitingReview(), claimed)).toMatchObject({ ok: false, error: { code: 'SELF_REVIEW_FORBIDDEN' } });

      const honest = makeVerdictRecorded('accept');
      honest.verdict = { ...honest.verdict, reviewerIdentity: 'agent@test', selfReviewed: true };
      expect(applyEvent(stateAwaitingReview(), honest).ok).toBe(true);
    });

    it('weighs the self-review flag with the same identity comparison as recordVerdict', () => {
      // The claim in stateAwaitingReview was submitted by agent@test.
      for (const reviewerIdentity of [' Agent@test', 'AGENT@TEST', '\u200bagent@test']) {
        const hidden = makeVerdictRecorded('accept');
        hidden.verdict = { ...hidden.verdict, reviewerIdentity, selfReviewed: false };
        expect(applyEvent(stateAwaitingReview(), hidden), reviewerIdentity).toMatchObject({ ok: false, error: { code: 'SELF_REVIEW_FORBIDDEN' } });
        const honest = makeVerdictRecorded('accept');
        honest.verdict = { ...honest.verdict, reviewerIdentity, selfReviewed: true };
        expect(applyEvent(stateAwaitingReview(), honest).ok, reviewerIdentity).toBe(true);
      }
    });

    it('refuses a verdict with no reviewer identity', () => {
      const anonymous = makeVerdictRecorded('accept');
      anonymous.verdict = { ...anonymous.verdict, reviewerIdentity: '  ' };
      expect(applyEvent(stateAwaitingReview(), anonymous)).toMatchObject({ ok: false, error: { code: 'IDENTITY_MISSING' } });
    });

    it('refuses a reviewer identity of format characters only, as recordVerdict does', () => {
      for (const reviewerIdentity of ['\u200b', ' \u2060\ufeff ', '\u200e']) {
        const invisible = makeVerdictRecorded('accept');
        invisible.verdict = { ...invisible.verdict, reviewerIdentity };
        expect(applyEvent(stateAwaitingReview(), invisible), JSON.stringify(reviewerIdentity)).toMatchObject({
          ok: false,
          error: { code: 'IDENTITY_MISSING' },
        });
      }
    });

    it('refuses a return whose reason is missing, blank or format characters only, as recordVerdict does', () => {
      for (const reason of [null, '', '   ', '\u200b', ' \u2060\ufeff ', '\u200e', 'x'.repeat(1001)]) {
        const returned = makeVerdictRecorded('return');
        returned.verdict = { ...returned.verdict, reason };
        expect(applyEvent(stateAwaitingReview(), returned), JSON.stringify(reason)).toMatchObject({
          ok: false,
          error: { code: 'VERDICT_REASON_INVALID' },
        });
      }
      expect(applyEvent(stateAwaitingReview(), makeVerdictRecorded('return')).ok).toBe(true);
      const longAccept = makeVerdictRecorded('accept');
      longAccept.verdict = { ...longAccept.verdict, reason: 'x'.repeat(1001) };
      expect(applyEvent(stateAwaitingReview(), longAccept)).toMatchObject({ ok: false, error: { code: 'VERDICT_REASON_INVALID' } });
    });
  });

  describe('unknown event kind', () => {
    it('returns UNKNOWN_EVENT_KIND for an unrecognised event', () => {
      const state = stateWithSpec();
      const badEvent = { kind: 'totally-unknown', id: 'e', occurredAt: 'now' } as unknown as JobEvent;
      const result = applyEvent(state, badEvent);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('UNKNOWN_EVENT_KIND');
    });
  });
});

// ── Tests: replayLog ──────────────────────────────────────────────────────

describe('replayLog', () => {
  it('returns the empty sentinel state for an empty log', () => {
    const result = replayLog([]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(EMPTY_STATE);
  });

  it('replays a valid sequence of events correctly', () => {
    const events: JobEvent[] = [
      makeSpecCreated(),
      makeClaimSubmitted(),
      makeCheckResult('check-1', true),
      makeCheckResult('check-2', true),
    ];
    const result = replayLog(events);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.id).toBe('job-1');
    expect(result.value.criteria[0]?.claims[0]?.status).toBe('awaiting_review');
  });

  it('returns REPLAY_ERROR with the failing index when an event fails at index N', () => {
    const events: JobEvent[] = [
      // spec-created is fine
      makeSpecCreated(),
      // second spec-created will fail (CONFLICT) at index 1
      makeSpecCreated({ id: 'evt-dup' }),
    ];
    const result = replayLog(events);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('REPLAY_ERROR');
    expect(result.error.message).toContain('1');
  });

  it('returns REPLAY_ERROR with the correct index when failure is at index 0', () => {
    // Applying a criterion-changed to an empty state will fail (CRITERION_NOT_FOUND)
    // but actually spec-created applied to an already-created job returns CONFLICT.
    // Let's use an unknown-event-kind error which always fires:
    const events: JobEvent[] = [
      { kind: 'criterion-changed', id: 'e1', occurredAt: 'now', jobId: 'j1', criterionId: 'c1', previousWording: 'old', newWording: 'new' } as CriterionChangedEvent,
    ];
    // criterion-changed on empty state → findCriterion fails → REPLAY_ERROR at index 0
    const result = replayLog(events);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('REPLAY_ERROR');
    expect(result.error.message).toContain('0');
  });
});

// ── Tests: deriveClaimStatus (11.2) ───────────────────────────────────────

describe('deriveClaimStatus', () => {
  function baseClaim(overrides?: Partial<Claim>): Claim {
    return {
      id: 'claim-1',
      criterionId: 'c1',
      criterionWording: 'Criterion 1',
      submitterIdentity: 'agent@test',
      evidence: { evidenceKind: 'test-evidence', payload: {} },
      expectedChecks: ['check-1', 'check-2'],
      checkResults: [],
      verdict: null,
      status: 'submitted',
      submittedAt: '2024-01-05T00:00:00.000Z',
      ...overrides,
    };
  }

  it('is submitted when no checks have been recorded', () => {
    const claim = baseClaim({ checkResults: [] });
    expect(deriveClaimStatus(claim, 'Criterion 1')).toBe('submitted');
  });

  it('is still submitted when only some checks have passed', () => {
    const claim = baseClaim({
      checkResults: [{ checkName: 'check-1', passed: true, reason: null }],
    });
    expect(deriveClaimStatus(claim, 'Criterion 1')).toBe('submitted');
  });

  it('is awaiting_review when all expectedChecks have passed', () => {
    const claim = baseClaim({
      checkResults: [
        { checkName: 'check-1', passed: true, reason: null },
        { checkName: 'check-2', passed: true, reason: null },
      ],
    });
    expect(deriveClaimStatus(claim, 'Criterion 1')).toBe('awaiting_review');
  });

  it('is rejected_by_check when any check has failed', () => {
    const claim = baseClaim({
      checkResults: [
        { checkName: 'check-1', passed: true, reason: null },
        { checkName: 'check-2', passed: false, reason: 'does not appear in document' },
      ],
    });
    expect(deriveClaimStatus(claim, 'Criterion 1')).toBe('rejected_by_check');
  });

  it('is accepted when verdict decision is accept', () => {
    const claim = baseClaim({
      checkResults: [
        { checkName: 'check-1', passed: true, reason: null },
        { checkName: 'check-2', passed: true, reason: null },
      ],
      verdict: {
        decision: 'accept',
        reviewerIdentity: 'reviewer@test',
        reason: null,
        selfReviewed: false,
        recordedAt: '2024-01-07T00:00:00.000Z',
      },
    });
    expect(deriveClaimStatus(claim, 'Criterion 1')).toBe('accepted');
  });

  it('is returned when verdict decision is return', () => {
    const claim = baseClaim({
      checkResults: [
        { checkName: 'check-1', passed: true, reason: null },
        { checkName: 'check-2', passed: true, reason: null },
      ],
      verdict: {
        decision: 'return',
        reviewerIdentity: 'reviewer@test',
        reason: 'Missing detail',
        selfReviewed: false,
        recordedAt: '2024-01-07T00:00:00.000Z',
      },
    });
    expect(deriveClaimStatus(claim, 'Criterion 1')).toBe('returned');
  });

  it('is retired when criterion wording has changed', () => {
    const claim = baseClaim({ criterionWording: 'Old wording' });
    expect(deriveClaimStatus(claim, 'New wording')).toBe('retired');
  });

  // Integration: wording change retires prior claim via applyEvent
  it('retires a prior claim when criterion-changed is applied via applyEvent', () => {
    // Build a state: spec-created, claim-submitted
    let state = stateWithSpec();
    const submitResult = applyEvent(state, makeClaimSubmitted());
    if (!submitResult.ok) throw new Error();
    state = submitResult.value;

    expect(state.criteria[0]?.claims[0]?.status).toBe('submitted');

    // Now change the criterion wording
    const changedResult = applyEvent(state, {
      kind: 'criterion-changed',
      id: 'evt-chg',
      occurredAt: '2024-01-10T00:00:00.000Z',
      jobId: 'job-1',
      criterionId: 'c1',
      previousWording: 'Criterion 1',
      newWording: 'Revised criterion',
    } as CriterionChangedEvent);

    expect(changedResult.ok).toBe(true);
    if (!changedResult.ok) return;
    expect(changedResult.value.criteria[0]?.claims[0]?.status).toBe('retired');
  });
});

// ── Retirement is permanent ───────────────────────────────────────────────

describe('criterion-changed retires claims for good', () => {
  function reword(newWording: string, id: string): CriterionChangedEvent {
    return {
      kind: 'criterion-changed',
      id,
      occurredAt: '2024-01-10T00:00:00.000Z',
      jobId: 'job-1',
      criterionId: 'c1',
      previousWording: 'unused',
      newWording,
    };
  }

  const twoCriteria = makeSpecCreated({
    criteria: [
      { id: 'c1', wording: 'Criterion 1' },
      { id: 'c2', wording: 'Criterion 2' },
    ],
  });

  it('keeps an accepted claim retired when the wording is changed and then changed back', () => {
    const result = replayLog([
      twoCriteria,
      makeClaimSubmitted(),
      makeCheckResult('check-1', true),
      makeCheckResult('check-2', true),
      makeVerdictRecorded('accept'),
      reword('Revised criterion', 'evt-chg-1'),
      reword('Criterion 1', 'evt-chg-2'),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const c1 = result.value.criteria[0]!;
    expect(c1.wording).toBe('Criterion 1');
    expect(c1.claims[0]?.status).toBe('retired');
    expect(c1.satisfied).toBe(false);
  });

  it('keeps a claim awaiting review retired after A, B, then A again', () => {
    const result = replayLog([
      makeSpecCreated(),
      makeClaimSubmitted(),
      makeCheckResult('check-1', true),
      makeCheckResult('check-2', true),
      reword('Revised criterion', 'evt-chg-1'),
      reword('Criterion 1', 'evt-chg-2'),
    ]);
    expect(result.ok && result.value.criteria[0]?.claims[0]?.status).toBe('retired');
  });

  it('treats a change to the same wording as no change at all', () => {
    const before = stateAwaitingReview();
    const after = applyEvent(before, reword('Criterion 1', 'evt-same'));
    expect(after).toEqual({ ok: true, value: before });
  });

  it('refuses a check result for a claim retired by an earlier change, even after the wording returns', () => {
    const result = replayLog([
      makeSpecCreated(),
      makeClaimSubmitted(),
      makeCheckResult('check-1', true),
      reword('Revised criterion', 'evt-chg-1'),
      reword('Criterion 1', 'evt-chg-2'),
      makeCheckResult('check-2', true),
    ]);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/retired/);
  });
});

// ── applyEvent leaves its input alone ─────────────────────────────────────

describe('applyEvent purity', () => {
  it('records a check result without writing it into the state it was given', () => {
    const spec = applyEvent(EMPTY_STATE, makeSpecCreated());
    if (!spec.ok) throw new Error(spec.error.message);
    const claimed = applyEvent(spec.value, makeClaimSubmitted());
    if (!claimed.ok) throw new Error(claimed.error.message);
    const before = claimed.value;
    const snapshot = structuredClone(before);

    const after = applyEvent(before, makeCheckResult('check-1', true));
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(after.value.criteria[0]?.claims[0]?.checkResults).toHaveLength(1);
    expect(before).toEqual(snapshot);
    expect(before.criteria[0]?.claims[0]?.checkResults).toEqual([]);
  });
});

// ── Bugfix regression: check "a" twice, "b" never must NOT reach awaiting_review ──

describe('applyCheckResult – name-based identity guards (bugfix)', () => {
  /** Build a spec-created → claim-submitted state with expectedChecks ['a','b']. */
  function baseState(): JobState {
    const spec = applyEvent(EMPTY_STATE, makeSpecCreated());
    if (!spec.ok) throw new Error(spec.error.message);
    const claim = applyEvent(
      spec.value,
      makeClaimSubmitted({ expectedChecks: ['a', 'b'] }),
    );
    if (!claim.ok) throw new Error(claim.error.message);
    return claim.value;
  }

  it('bug scenario: check "a" recorded twice, "b" never → replayLog returns REPLAY_ERROR, not awaiting_review', () => {
    const events: JobEvent[] = [
      makeSpecCreated(),
      makeClaimSubmitted({ expectedChecks: ['a', 'b'] }),
      // "a" once — legitimate first record
      makeCheckResult('a', true, { id: 'cr-a1' }),
      // "a" a second time — should be rejected by replay
      makeCheckResult('a', true, { id: 'cr-a2' }),
    ];

    const result = replayLog(events);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('REPLAY_ERROR');
    // The wrapped inner error references the duplicate check name
    expect(result.error.message).toContain('"a"');
    expect(result.error.message.toLowerCase()).toContain('already');
  });

  it('unexpected check name → applyEvent returns CHECK_NOT_EXPECTED; replayLog rejects log', () => {
    const state = baseState();
    const event = makeCheckResult('unexpected-check', true, { id: 'cr-unexpected' });
    const r = applyEvent(state, event);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('CHECK_NOT_EXPECTED');

    // Via replayLog
    const replay = replayLog([
      makeSpecCreated(),
      makeClaimSubmitted({ expectedChecks: ['a', 'b'] }),
      makeCheckResult('unexpected-check', true, { id: 'cr-u' }),
    ]);
    expect(replay.ok).toBe(false);
    if (replay.ok) return;
    expect(replay.error.code).toBe('REPLAY_ERROR');
  });

  it('after verdict, additional check result → CLAIM_ALREADY_DECIDED', () => {
    const events: JobEvent[] = [
      makeSpecCreated(),
      makeClaimSubmitted({ expectedChecks: ['check-1'] }),
      makeCheckResult('check-1', true, { id: 'cr-1' }),
      makeVerdictRecorded('accept'),
    ];
    const withVerdict = replayLog(events);
    expect(withVerdict.ok).toBe(true);
    if (!withVerdict.ok) return;

    const extra = applyEvent(
      withVerdict.value,
      makeCheckResult('check-1', true, { id: 'cr-after-verdict' }),
    );
    expect(extra.ok).toBe(false);
    if (extra.ok) return;
    expect(extra.error.code).toBe('CLAIM_ALREADY_DECIDED');
  });

  it('correct log: check "a" and "b" both passing → awaiting_review', () => {
    const events: JobEvent[] = [
      makeSpecCreated(),
      makeClaimSubmitted({ expectedChecks: ['a', 'b'] }),
      makeCheckResult('a', true, { id: 'cr-a' }),
      makeCheckResult('b', true, { id: 'cr-b' }),
    ];
    const result = replayLog(events);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.criteria[0]?.claims[0]?.status).toBe('awaiting_review');
  });

  it('check "a" passing, check "b" failing → rejected_by_check, not awaiting_review', () => {
    const events: JobEvent[] = [
      makeSpecCreated(),
      makeClaimSubmitted({ expectedChecks: ['a', 'b'] }),
      makeCheckResult('a', true, { id: 'cr-a' }),
      makeCheckResult('b', false, { id: 'cr-b' }),
    ];
    const result = replayLog(events);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.criteria[0]?.claims[0]?.status).toBe('rejected_by_check');
  });
});
