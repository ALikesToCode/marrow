import * as fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { ScriptedRunner } from '../src/scripted-runner';
import type { ScriptEntry } from '../src/scripted-runner';
import { ok, err } from '../src/result';
import type { Result } from '../src/result';
import type { AppDefinition, AppError, ClaimInput, Criterion, JobState, Evidence } from '../src/types';
import { applyEvent, EMPTY_STATE } from '../src/replay';
import type { JobEvent, SpecCreatedEvent } from '../src/events';
import { changeCriterion, recordCheckResult, recordVerdict, submitClaim } from '../src/commands';

/** A person the gate policy allows to write the done contract. */
const AUTHOR = { identity: 'writer@test', role: 'reviewer' };

const NOW = '2024-01-01T00:00:00.000Z';

function makeSpecCreated(): SpecCreatedEvent {
  return {
    kind: 'spec-created',
    id: 'evt-1',
    occurredAt: NOW,
    jobId: 'job-1',
    spec: { title: 'Test Job', fields: { title: 'Test Job' } },
    criteria: [
      { id: 'c1', wording: 'Criterion 1' },
      { id: 'c2', wording: 'Criterion 2' },
    ],
  };
}

function makeSnapshot(): JobState {
  const result = applyEvent(EMPTY_STATE, makeSpecCreated());
  if (!result.ok) throw new Error('unexpected: ' + result.error.message);
  return result.value;
}

function makeEmptySnapshot(): JobState {
  // A job state with no criteria. Build a spec-created event with no criteria.
  const event: SpecCreatedEvent = {
    ...makeSpecCreated(),
    criteria: [],
  };
  const result = applyEvent(EMPTY_STATE, event);
  if (!result.ok) throw new Error();
  return result.value;
}

const evidenceFor = (i: number): Evidence => ({
  evidenceKind: 'test-evidence',
  payload: { index: i },
});

describe('ScriptedRunner', () => {
  it('returns ok with all criteria mapped when every criterion ID is in the script', async () => {
    const runner = new ScriptedRunner({
      c1: evidenceFor(1),
      c2: evidenceFor(2),
    });
    const result = await runner.run(makeSnapshot());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(2);
    expect(result.value[0]).toEqual({
      criterionId: 'c1',
      criterionWording: 'Criterion 1',
      evidence: evidenceFor(1),
    });
    expect(result.value[1]).toEqual({
      criterionId: 'c2',
      criterionWording: 'Criterion 2',
      evidence: evidenceFor(2),
    });
  });

  it('returns err with CLAIM_NOT_FOUND when a criterion ID is missing from the script', async () => {
    const runner = new ScriptedRunner({
      c1: evidenceFor(1),
      // c2 is missing
    });
    const result = await runner.run(makeSnapshot());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_NOT_FOUND');
    expect(result.error.message).toContain('c2');
  });

  it('returns CLAIM_NOT_FOUND for a criterion whose id is an inherited name (toString)', async () => {
    const event: SpecCreatedEvent = {
      ...makeSpecCreated(),
      criteria: [{ id: 'toString', wording: 'Criterion T' }],
    };
    const snapshot = applyEvent(EMPTY_STATE, event);
    if (!snapshot.ok) throw new Error();
    const runner = new ScriptedRunner({ c1: evidenceFor(1) });
    const result = await runner.run(snapshot.value);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_NOT_FOUND');
    expect(result.error.message).toContain('toString');
  });

  it('returns ok([]) when the snapshot has no criteria', async () => {
    const runner = new ScriptedRunner({});
    const result = await runner.run(makeEmptySnapshot());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual([]);
  });
});

// ── Re-runs: which criteria the runner claims, and with which attempt ──────

const appDef: AppDefinition = {
  specShape: [{ name: 'title', type: 'string', required: true }],
  agentRunner: { run: async () => ok([]) },
  agentIdentity: 'agent@test',
  evidenceKinds: {
    'test-evidence': [{ name: 'check-1', run: () => ({ checkName: 'check-1', passed: true, reason: null }) }],
  },
  gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: false },
  labels: {},
  seedDefinition: { jobs: [] },
};

type Outcome = 'submitted' | 'awaiting_review' | 'rejected_by_check' | 'accepted' | 'returned';

function snapshotWith(criterionIds: string[]): JobState {
  const event: SpecCreatedEvent = {
    ...makeSpecCreated(),
    criteria: criterionIds.map((id) => ({ id, wording: `Wording of ${id}` })),
  };
  const result = applyEvent(EMPTY_STATE, event);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

let counter = 0;

function applyOk(state: JobState, r: Result<[JobEvent], AppError>): JobState {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  const applied = applyEvent(state, r.value[0]);
  if (!applied.ok) throw new Error(applied.error.message);
  return applied.value;
}

/**
 * Submits a claim on the criterion and drives it to the given outcome through the commands.
 *
 * submitClaim refuses a claim on a satisfied criterion or one whose latest claim is still in
 * progress. Logs written before that rule can hold such claims, and the runner must handle them
 * too, so when the command refuses for that reason the claim event is written directly, as such a
 * log holds it. Checks and verdicts still go through the commands.
 */
function addClaim(state: JobState, criterionId: string, outcome: Outcome): JobState {
  const criterion = state.criteria.find((c) => c.id === criterionId)!;
  const claimId = `claim-${++counter}`;
  const input = { criterionId, criterionWording: criterion.wording, evidence: evidenceFor(counter) };
  const submitted = submitClaim(state, appDef, input, 'agent@test', ['check-1'], { claimId, eventId: `evt-${counter}-s` }, NOW);
  const legacy = !submitted.ok && (submitted.error.code === 'CRITERION_SATISFIED' || submitted.error.code === 'CLAIM_PENDING');
  let next = applyOk(
    state,
    legacy
      ? ok([
          {
            kind: 'claim-submitted',
            id: `evt-${counter}-s`,
            occurredAt: NOW,
            jobId: state.id,
            claimId,
            ...input,
            submitterIdentity: 'agent@test',
            expectedChecks: ['check-1'],
          },
        ])
      : submitted,
  );
  if (outcome === 'submitted') return next;
  const passed = outcome !== 'rejected_by_check';
  next = applyOk(
    next,
    recordCheckResult(next, claimId, { checkName: 'check-1', passed, reason: passed ? null : 'failed' }, `evt-${counter}-c`, NOW),
  );
  if (outcome === 'awaiting_review' || outcome === 'rejected_by_check') return next;
  const reviewer = { identity: 'reviewer@test', role: 'reviewer' };
  const decision = outcome === 'accepted' ? 'accept' : 'return';
  return applyOk(
    next,
    recordVerdict(next, appDef, claimId, reviewer, decision, decision === 'return' ? 'Not yet.' : null, `evt-${counter}-v`, NOW),
  );
}

function reword(state: JobState, criterionId: string): JobState {
  const criterion = state.criteria.find((c) => c.id === criterionId)!;
  return applyOk(state, changeCriterion(state, appDef, criterionId, `${criterion.wording} (reworded)`, AUTHOR, `evt-${++counter}-w`, NOW));
}

function claimedIds(claims: ClaimInput[]): string[] {
  return claims.map((c) => c.criterionId);
}

describe('ScriptedRunner on a re-run', () => {
  it('claims only criteria with no live claim, or whose latest live claim was returned or rejected', async () => {
    let state = snapshotWith(['none', 'returned', 'rejected', 'waiting', 'pending', 'accepted', 'retired', 'later-waiting', 'accepted-then-returned']);
    state = addClaim(state, 'returned', 'returned');
    state = addClaim(state, 'rejected', 'rejected_by_check');
    state = addClaim(state, 'waiting', 'awaiting_review');
    state = addClaim(state, 'pending', 'submitted');
    state = addClaim(state, 'accepted', 'accepted');
    state = reword(addClaim(state, 'retired', 'awaiting_review'), 'retired');
    state = addClaim(addClaim(state, 'later-waiting', 'returned'), 'later-waiting', 'awaiting_review');
    state = addClaim(addClaim(state, 'accepted-then-returned', 'accepted'), 'accepted-then-returned', 'returned');
    expect(state.status).not.toBe('done');

    const runner = new ScriptedRunner(Object.fromEntries(state.criteria.map((c, i) => [c.id, evidenceFor(i)])));
    const result = await runner.run(state);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(claimedIds(result.value)).toEqual(['none', 'returned', 'rejected', 'retired']);
    const retired = state.criteria.find((c) => c.id === 'retired')!;
    expect(result.value[3]!.criterionWording).toBe(retired.wording);
  });

  it('returns ok([]) when every criterion is accepted or has a claim waiting', async () => {
    let state = snapshotWith(['c1', 'c2', 'c3']);
    state = addClaim(state, 'c1', 'accepted');
    state = addClaim(state, 'c2', 'awaiting_review');
    state = addClaim(state, 'c3', 'submitted');
    const runner = new ScriptedRunner({ c1: evidenceFor(1), c2: evidenceFor(2), c3: evidenceFor(3) });
    expect(await runner.run(state)).toEqual(ok([]));
  });

  it('uses a list of attempts in order, indexed by earlier live claims and clamped to the last', async () => {
    const first = evidenceFor(100);
    const second = evidenceFor(200);
    const runner = new ScriptedRunner({ c1: [first, second] });
    const evidenceAt = async (state: JobState): Promise<Evidence | undefined> => {
      const result = await runner.run(state);
      if (!result.ok) throw new Error(result.error.message);
      return result.value[0]?.evidence;
    };

    let state = snapshotWith(['c1']);
    expect(await evidenceAt(state)).toEqual(first);
    state = addClaim(state, 'c1', 'returned');
    expect(await evidenceAt(state)).toEqual(second);
    state = addClaim(state, 'c1', 'rejected_by_check');
    expect(await evidenceAt(state)).toEqual(second);
    // Rewording retires every claim, so the next attempt starts again from the first.
    state = reword(state, 'c1');
    expect(await evidenceAt(state)).toEqual(first);
  });

  it('makes no claim for a criterion whose script entry is null', async () => {
    const runner = new ScriptedRunner({ c1: null, c2: evidenceFor(2) });
    const fresh = await runner.run(makeSnapshot());
    expect(fresh.ok && claimedIds(fresh.value)).toEqual(['c2']);

    const returned = addClaim(makeSnapshot(), 'c1', 'returned');
    const again = await new ScriptedRunner({ c1: null, c2: null }).run(returned);
    expect(again).toEqual(ok([]));
  });

  it('still returns CLAIM_NOT_FOUND for a criterion missing from the script, whatever its state', async () => {
    const state = addClaim(makeSnapshot(), 'c2', 'awaiting_review');
    const result = await new ScriptedRunner({ c1: evidenceFor(1) }).run(state);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_NOT_FOUND');
    expect(result.error.message).toContain('c2');
  });

  it('returns CLAIM_NOT_FOUND for an empty list of attempts', async () => {
    const result = await new ScriptedRunner({ c1: [], c2: evidenceFor(2) }).run(makeSnapshot());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_NOT_FOUND');
    expect(result.error.message).toContain('c1');
  });
});

// ── Property: the runner never claims a satisfied or pending criterion ──────

describe('Property — ScriptedRunner claims exactly the criteria that need a claim', () => {
  type Step = Outcome | 'reword';
  const arbStep = fc.constantFrom<Step>('submitted', 'awaiting_review', 'rejected_by_check', 'accepted', 'returned', 'reword');
  const arbEntry: fc.Arbitrary<ScriptEntry> = fc.oneof(
    fc.constant(null),
    fc.nat(99).map((n) => evidenceFor(n)),
    fc.array(fc.nat(99).map((n) => evidenceFor(n)), { minLength: 1, maxLength: 3 }),
  );

  /** The rule, written out independently of the runner. */
  function expectedEvidence(criterion: Criterion, entry: ScriptEntry): Evidence | null {
    if (entry === null) return null;
    if (criterion.claims.some((c) => c.status === 'accepted')) return null;
    const live = criterion.claims.filter((c) => c.status !== 'retired');
    const latest = live[live.length - 1];
    if (latest !== undefined && latest.status !== 'returned' && latest.status !== 'rejected_by_check') return null;
    if (!Array.isArray(entry)) return entry as Evidence;
    return entry[Math.min(live.length, entry.length - 1)]!;
  }

  it('never claims a satisfied or pending criterion, claims every other scripted one, with the right attempt', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.array(arbStep, { maxLength: 5 }), arbEntry), { minLength: 1, maxLength: 4 }),
        async (plan) => {
          const ids = plan.map((_, i) => `k${i}`);
          let state = snapshotWith(ids);
          for (const [i, [steps]] of plan.entries()) {
            for (const step of steps) {
              if (state.status === 'done') break;
              state = step === 'reword' ? reword(state, ids[i]!) : addClaim(state, ids[i]!, step);
            }
          }
          const script = Object.fromEntries(plan.map(([, entry], i) => [ids[i]!, entry]));
          const frozen = structuredClone(state);

          const result = await new ScriptedRunner(script).run(state);
          expect(result.ok).toBe(true);
          if (!result.ok) return;
          expect(state).toEqual(frozen);

          const expected: ClaimInput[] = [];
          for (const criterion of state.criteria) {
            const evidence = expectedEvidence(criterion, script[criterion.id]!);
            if (evidence !== null) {
              expected.push({ criterionId: criterion.id, criterionWording: criterion.wording, evidence });
            }
          }
          expect(result.value).toEqual(expected);

          for (const claim of result.value) {
            const criterion = state.criteria.find((c) => c.id === claim.criterionId)!;
            expect(criterion.satisfied).toBe(false);
            const live = criterion.claims.filter((c) => c.status !== 'retired');
            expect(['submitted', 'awaiting_review']).not.toContain(live[live.length - 1]?.status);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
