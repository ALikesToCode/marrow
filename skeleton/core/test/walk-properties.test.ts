/**
 * Property-based tests over random walks of commands.
 *
 * Each walk starts from a job with two criteria and applies a random sequence of commands: claims
 * with passing or failing checks, verdicts, rewordings and agent runs. A command that refuses is
 * skipped, as a caller would see it refused. Every event a command returns is applied with
 * applyEvent and appended to the log, so each walk is a log the server could have stored.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  EMPTY_STATE,
  applyEvent,
  changeCriterion,
  completeRun,
  createJob,
  recordCheckResult,
  recordVerdict,
  replayLog,
  sameIdentity,
  startRun,
  submitClaim,
} from '../src/index';
import { ok } from '../src/result';
import type { AppDefinition, JobEvent, JobState } from '../src/index';

const NOW = '2024-01-01T00:00:00.000Z';
const CHECKS = ['check-a', 'check-b'];
const KINDS = ['test-evidence', 'other-evidence'];
/** Criterion c0 takes only test evidence; c1 has no rule and takes either kind. */
const C0_RULE = { evidenceKind: 'test-evidence', params: { minimum: 1, strict: true } };
const WORDINGS = ['Wording A', 'Wording B', 'Wording C'];
const REVIEWERS = [
  { identity: 'reviewer-1', role: 'reviewer' },
  { identity: 'reviewer-2', role: 'reviewer' },
];
const AUTHOR = { identity: 'writer-1', role: 'reviewer' };
/** Who tries to reword a criterion: two people who may, then the agent and a viewer, who may not. */
const REWORDERS = [
  ...REVIEWERS,
  { identity: 'agent@test', role: 'reviewer' },
  { identity: ' Agent@Test', role: 'agent' },
  { identity: 'viewer-1', role: 'viewer' },
];

function makeAppDef(): AppDefinition {
  return {
    specShape: [{ name: 'title', type: 'string', required: true }],
    agentRunner: { run: async () => ok([]) },
    agentIdentity: 'agent@test',
    evidenceKinds: Object.fromEntries(
      KINDS.map((kind) => [kind, CHECKS.map((name) => ({ name, run: () => ({ checkName: name, passed: true, reason: null }) }))]),
    ),
    gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: false },
    labels: {},
    seedDefinition: { jobs: [] },
  };
}

export type Step =
  | { kind: 'claim'; criterion: number; evidence: number; pass: boolean[] }
  | { kind: 'verdict'; criterion: number; decision: 'accept' | 'return'; reviewer: number }
  | { kind: 'reword'; criterion: number; wording: number; actor: number }
  | { kind: 'start' }
  | { kind: 'complete' };

const arbStep: fc.Arbitrary<Step> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('claim' as const), criterion: fc.nat(1), evidence: fc.nat(KINDS.length - 1), pass: fc.array(fc.boolean(), { minLength: 2, maxLength: 2 }) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('verdict' as const), criterion: fc.nat(1), decision: fc.constantFrom('accept' as const, 'return' as const), reviewer: fc.nat(1) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('reword' as const), criterion: fc.nat(1), wording: fc.nat(WORDINGS.length - 1), actor: fc.nat(REWORDERS.length - 1) }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'start' as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: 'complete' as const }) },
);

export const arbWalk = fc.array(arbStep, { minLength: 1, maxLength: 25 });

/** What a walk observes each time an event is applied. */
export interface Applied {
  before: JobState;
  /** `before` as JSON, taken before the event was applied. */
  beforeJson: string;
  event: JobEvent;
  after: JobState;
}

/** Runs a walk. `observe` sees every application; the log and final state are returned. */
export function walk(steps: readonly Step[], observe: (applied: Applied) => void = () => {}): { log: JobEvent[]; state: JobState } {
  const appDef = makeAppDef();
  let n = 0;
  const nextId = (prefix: string) => `${prefix}-${++n}`;
  const log: JobEvent[] = [];
  let state: JobState = EMPTY_STATE;

  const apply = (events: readonly JobEvent[]): void => {
    for (const event of events) {
      const before = state;
      const beforeJson = JSON.stringify(before);
      const applied = applyEvent(before, event);
      if (!applied.ok) throw new Error(`a command's event did not apply: ${applied.error.code}: ${applied.error.message}`);
      log.push(event);
      state = applied.value;
      observe({ before, beforeJson, event, after: state });
    }
  };

  const created = createJob(
    appDef,
    { title: 'Walk', fields: { title: 'Walk' } },
    [{ wording: WORDINGS[0]!, rule: C0_RULE }, WORDINGS[0]!],
    AUTHOR,
    { jobId: 'job-walk', criterionIds: ['c0', 'c1'], eventId: nextId('evt') },
    NOW,
  );
  if (!created.ok) throw new Error(created.error.message);
  apply(created.value);

  for (const step of steps) {
    if (step.kind === 'start') {
      const r = startRun(state, nextId('evt'), NOW);
      if (r.ok) apply(r.value);
    } else if (step.kind === 'complete') {
      if (state.status !== 'running') continue;
      const r = completeRun(state, null, nextId('evt'), NOW);
      if (r.ok) apply(r.value);
    } else if (step.kind === 'reword') {
      const criterion = state.criteria[step.criterion]!;
      const r = changeCriterion(state, appDef, criterion.id, WORDINGS[step.wording]!, REWORDERS[step.actor]!, nextId('evt'), NOW);
      if (r.ok) apply(r.value);
    } else if (step.kind === 'claim') {
      const criterion = state.criteria[step.criterion]!;
      const claimId = nextId('claim');
      const r = submitClaim(
        state,
        appDef,
        { criterionId: criterion.id, criterionWording: criterion.wording, evidence: { evidenceKind: KINDS[step.evidence]!, payload: { n } } },
        'agent@test',
        CHECKS,
        { claimId, eventId: nextId('evt') },
        NOW,
      );
      if (!r.ok) continue;
      apply(r.value);
      for (const [i, name] of CHECKS.entries()) {
        const passed = step.pass[i] ?? true;
        const c = recordCheckResult(state, claimId, { checkName: name, passed, reason: passed ? null : 'failed' }, nextId('evt'), NOW);
        if (c.ok) apply(c.value);
      }
    } else {
      const criterion = state.criteria[step.criterion]!;
      const latest = criterion.claims[criterion.claims.length - 1];
      if (latest === undefined) continue;
      const r = recordVerdict(
        state,
        appDef,
        latest.id,
        REVIEWERS[step.reviewer]!,
        step.decision,
        step.decision === 'return' ? 'Needs more.' : null,
        nextId('evt'),
        NOW,
      );
      if (r.ok) apply(r.value);
    }
  }
  return { log, state };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

describe('Property 16 — applyEvent never changes the state it is given', () => {
  it('a frozen input state applies without error and is left exactly as it was', () => {
    fc.assert(
      fc.property(arbWalk, (steps) => {
        let applications = 0;
        const { log, state } = walk(steps, ({ before, beforeJson, event }) => {
          applications += 1;
          expect(JSON.stringify(before)).toBe(beforeJson);
          deepFreeze(before);
          const again = applyEvent(before, event);
          expect(again.ok).toBe(true);
          expect(JSON.stringify(before)).toBe(beforeJson);
        });
        expect(applications).toBeGreaterThan(0);
        // The log replays to the state the walk reached.
        expect(replayLog(log)).toEqual({ ok: true, value: state });
      }),
      { numRuns: 300 },
    );
  });
});

describe('Property 17 — a criterion change retires its claims for good', () => {
  it('after any change of wording, no claim made before it is ever live again', () => {
    fc.assert(
      fc.property(arbWalk, (steps) => {
        const retired = new Set<string>();
        walk(steps, ({ before, event, after }) => {
          if (event.kind === 'criterion-changed') {
            const criterion = before.criteria.find((c) => c.id === event.criterionId)!;
            if (criterion.wording !== event.newWording) {
              for (const claim of criterion.claims) retired.add(claim.id);
            }
          }
          for (const criterion of after.criteria) {
            for (const claim of criterion.claims) {
              if (retired.has(claim.id)) expect(claim.status).toBe('retired');
            }
            const counted = criterion.claims.filter((claim) => !retired.has(claim.id));
            expect(criterion.satisfied).toBe(counted.some((claim) => claim.status === 'accepted'));
          }
        });
      }),
      { numRuns: 400 },
    );
  });
});

describe('Property 18 — replay takes only the verdicts recordVerdict could have recorded', () => {
  it('a verdict event applies exactly when the command would allow it and its self-review flag is true', () => {
    // The gate policy and the agent identity are app settings, not part of the log, so the
    // command is run under settings that let any named reviewer through.
    const permissive: AppDefinition = {
      ...makeAppDef(),
      agentIdentity: 'an-agent-not-in-this-walk',
      gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: true },
    };
    fc.assert(
      fc.property(arbWalk, (steps) => {
        walk(steps, ({ after }) => {
          for (const claim of after.criteria.flatMap((criterion) => criterion.claims)) {
            // The submitter, the submitter written another way, and someone else.
            for (const identity of [claim.submitterIdentity, ` ${claim.submitterIdentity.toUpperCase()}`, 'reviewer-1']) {
              for (const selfReviewed of [true, false]) {
                const command = recordVerdict(after, permissive, claim.id, { identity, role: 'reviewer' }, 'accept', null, 'evt-forged', NOW);
                const event: JobEvent = {
                  kind: 'verdict-recorded',
                  id: 'evt-forged',
                  occurredAt: NOW,
                  jobId: after.id,
                  claimId: claim.id,
                  verdict: { decision: 'accept', reviewerIdentity: identity, reason: null, selfReviewed, recordedAt: NOW },
                };
                const honest = selfReviewed === sameIdentity(identity, claim.submitterIdentity);
                expect(applyEvent(after, event).ok).toBe(command.ok && honest);
              }
            }
          }
        });
      }),
      { numRuns: 200 },
    );
  });
});

describe('Property 19 — a criterion has at most one claim in progress, and a done job none', () => {
  it('no state holds two claims in progress on one criterion, or a claim in progress on a done job', () => {
    const inProgress = (status: string) => status === 'submitted' || status === 'awaiting_review';
    fc.assert(
      fc.property(arbWalk, (steps) => {
        walk(steps, ({ after }) => {
          for (const criterion of after.criteria) {
            const pending = criterion.claims.filter((claim) => inProgress(claim.status));
            expect(pending.length).toBeLessThanOrEqual(1);
            if (criterion.satisfied) expect(pending).toEqual([]);
          }
          if (after.status === 'done') {
            expect(after.criteria.flatMap((c) => c.claims).filter((claim) => inProgress(claim.status))).toEqual([]);
          }
        });
      }),
      { numRuns: 400 },
    );
  });
});

describe('Property 20 — the agent identity never records a verdict', () => {
  it('recordVerdict refuses any spelling of the agent identity, in any role, under any gate policy', () => {
    const arbSpelling = fc
      .tuple(fc.constantFrom('', ' ', '\t', '  '), fc.array(fc.boolean(), { minLength: 'agent@test'.length, maxLength: 'agent@test'.length }), fc.constantFrom('', ' ', '\n'))
      .map(([before, upper, after]) => before + [...'agent@test'].map((ch, i) => (upper[i] ? ch.toUpperCase() : ch)).join('') + after);
    fc.assert(
      fc.property(arbWalk, arbSpelling, fc.constantFrom('reviewer', 'agent', 'viewer'), fc.boolean(), (steps, identity, role, allowSelfReview) => {
        const appDef: AppDefinition = { ...makeAppDef(), gatePolicy: { allowedRoles: ['reviewer', 'agent', 'viewer'], allowSelfReview } };
        const { state } = walk(steps);
        for (const claim of state.criteria.flatMap((criterion) => criterion.claims)) {
          if (claim.status !== 'awaiting_review' || state.status === 'done') continue;
          const result = recordVerdict(state, appDef, claim.id, { identity, role }, 'accept', null, 'evt-v', NOW);
          expect(!result.ok && result.error.code).toBe('AGENT_IDENTITY_NOT_PERMITTED');
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe('Property 21 — only a person the gate policy allows writes or changes the done contract', () => {
  it('every author recorded on the job and its criteria is a permitted person, never the agent or a viewer', () => {
    const permitted = new Set([AUTHOR.identity, ...REVIEWERS.map((reviewer) => reviewer.identity)]);
    fc.assert(
      fc.property(arbWalk, (steps) => {
        let changes = 0;
        const { state } = walk(steps, ({ event }) => {
          if (event.kind === 'spec-created') expect(event.createdBy).toBe(AUTHOR.identity);
          if (event.kind === 'criterion-changed') {
            changes += 1;
            expect(permitted.has(event.changedBy ?? '')).toBe(true);
          }
        });
        expect(state.createdBy).toBe(AUTHOR.identity);
        for (const criterion of state.criteria) {
          if (criterion.changedBy !== null) expect(REVIEWERS.map((r) => r.identity)).toContain(criterion.changedBy);
        }
        // A reword by the agent or a viewer is refused, so it never reaches the log.
        const allowedRewords = steps.filter((step) => step.kind === 'reword' && step.actor < REVIEWERS.length);
        expect(changes).toBeLessThanOrEqual(allowedRewords.length);
      }),
      { numRuns: 300 },
    );
  });
});

describe('Property 22 — a criterion takes only the evidence kind its rule names', () => {
  it('no claim of another kind is stored on a ruled criterion, any such claim is refused, and rewording keeps the rule', () => {
    fc.assert(
      fc.property(arbWalk, (steps) => {
        const { state } = walk(steps, ({ after }) => {
          if (after.status === 'done') return;
          const c0 = after.criteria[0]!;
          const refused = submitClaim(
            after,
            makeAppDef(),
            { criterionId: c0.id, criterionWording: c0.wording, evidence: { evidenceKind: 'other-evidence', payload: {} } },
            'agent@test',
            CHECKS,
            { claimId: 'claim-forged', eventId: 'evt-forged' },
            NOW,
          );
          expect(!refused.ok && refused.error.code).toBe('EVIDENCE_KIND_NOT_ALLOWED');
        });
        const [c0, c1] = state.criteria;
        expect(c0!.rule).toEqual(C0_RULE);
        expect(c1!.rule).toBeNull();
        expect(c0!.claims.every((claim) => claim.evidence.evidenceKind === C0_RULE.evidenceKind)).toBe(true);
      }),
      { numRuns: 300 },
    );
  });
});

describe('Property 23 — a running job takes a new run only once the current one is stale', () => {
  it('startRun on a running job succeeds exactly when the run started more than staleRunAfterMs ago', () => {
    fc.assert(
      fc.property(arbWalk, fc.integer({ min: 1, max: 3_600_000 }), fc.integer({ min: 0, max: 7_200_000 }), (steps, staleRunAfterMs, elapsed) => {
        const { state } = walk([...steps, { kind: 'start' }]);
        if (state.status !== 'running') return;
        const now = new Date(Date.parse(state.runStartedAt!) + elapsed).toISOString();
        const result = startRun(state, 'evt-restart', now, { staleRunAfterMs });
        expect(result.ok).toBe(elapsed > staleRunAfterMs);
        if (!result.ok) expect(result.error.code).toBe('RUN_IN_PROGRESS');
      }),
      { numRuns: 300 },
    );
  });
});
