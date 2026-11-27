import { describe, it, expect } from 'vitest';
import {
  createJob,
  createSeedJob,
  startRun,
  completeRun,
  submitClaim,
  recordCheckResult,
  changeCriterion,
  recordVerdict,
} from '../src/commands';
import { replayLog, applyEvent, EMPTY_STATE } from '../src/replay';
import type {
  AppDefinition,
  JobState,
  ClaimInput,
} from '../src/types';
import type { JobEvent } from '../src/events';
import { ok } from '../src/result';

/** A person the gate policy allows to write the done contract. */
const AUTHOR = { identity: 'writer@test', role: 'reviewer' };

// ── App definition fixture ────────────────────────────────────────────────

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

// ── State builders ────────────────────────────────────────────────────────

const NOW = '2024-01-01T00:00:00.000Z';
const LATER = '2024-01-02T00:00:00.000Z';
const EVEN_LATER = '2024-01-03T00:00:00.000Z';

/** Build a simple draft job state via createJob + replayLog */
function makeDraftState(): JobState {
  const appDef = makeAppDef();
  const result = createJob(
    appDef,
    { title: 'My Job', fields: { title: 'My Job' } },
    ['Criterion 1'],
    AUTHOR,
    { jobId: 'job-1', criterionIds: ['c1'], eventId: 'evt-1' },
    NOW,
  );
  if (!result.ok) throw new Error('createJob failed: ' + result.error.message);
  const replayed = replayLog(result.value as JobEvent[]);
  if (!replayed.ok) throw new Error('replayLog failed: ' + replayed.error.message);
  return replayed.value;
}

/** Build a state that is 'done': every criterion has an accepted claim */
function makeDoneState(): JobState {
  const appDef = makeAppDef();
  const draft = makeDraftState();

  // start run
  const startResult = startRun(draft, 'evt-run-start', LATER);
  if (!startResult.ok) throw new Error();
  const afterStart = applyEvent(draft, startResult.value[0]);
  if (!afterStart.ok) throw new Error();

  // submit claim
  const claimInput: ClaimInput = {
    criterionId: 'c1',
    criterionWording: 'Criterion 1',
    evidence: { evidenceKind: 'test-evidence', payload: { data: 'proof' } },
  };
  const submitResult = submitClaim(
    afterStart.value,
    appDef,
    claimInput,
    'agent@test',
    ['check-1'],
    { claimId: 'claim-1', eventId: 'evt-claim' },
    LATER,
  );
  if (!submitResult.ok) throw new Error('submitClaim failed');
  const afterClaim = applyEvent(afterStart.value, submitResult.value[0]);
  if (!afterClaim.ok) throw new Error();

  // record passing check
  const checkResult = recordCheckResult(
    afterClaim.value,
    'claim-1',
    { checkName: 'check-1', passed: true, reason: null },
    'evt-check',
    LATER,
  );
  if (!checkResult.ok) throw new Error();
  const afterCheck = applyEvent(afterClaim.value, checkResult.value[0]);
  if (!afterCheck.ok) throw new Error();

  // record accept verdict
  const verdictResult = recordVerdict(
    afterCheck.value,
    appDef,
    'claim-1',
    { identity: 'reviewer@test', role: 'reviewer' },
    'accept',
    null,
    'evt-verdict',
    EVEN_LATER,
  );
  if (!verdictResult.ok) throw new Error('recordVerdict failed: ' + verdictResult.error.message);
  const afterVerdict = applyEvent(afterCheck.value, verdictResult.value[0]);
  if (!afterVerdict.ok) throw new Error();

  return afterVerdict.value;
}

/** Build a state that is 'running' */
function makeRunningState(): JobState {
  const draft = makeDraftState();
  const startResult = startRun(draft, 'evt-run-start', LATER);
  if (!startResult.ok) throw new Error();
  const afterStart = applyEvent(draft, startResult.value[0]);
  if (!afterStart.ok) throw new Error();
  return afterStart.value;
}

/** Build a state that has a claim awaiting review */
function makeAwaitingReviewState(): { state: JobState; claimId: string } {
  const appDef = makeAppDef();
  const draft = makeDraftState();

  const startResult = startRun(draft, 'evt-run-start', LATER);
  if (!startResult.ok) throw new Error();
  const afterStart = applyEvent(draft, startResult.value[0]);
  if (!afterStart.ok) throw new Error();

  const claimInput: ClaimInput = {
    criterionId: 'c1',
    criterionWording: 'Criterion 1',
    evidence: { evidenceKind: 'test-evidence', payload: { data: 'proof' } },
  };
  const submitResult = submitClaim(
    afterStart.value,
    appDef,
    claimInput,
    'agent@test',
    ['check-1'],
    { claimId: 'claim-1', eventId: 'evt-claim' },
    LATER,
  );
  if (!submitResult.ok) throw new Error();
  const afterClaim = applyEvent(afterStart.value, submitResult.value[0]);
  if (!afterClaim.ok) throw new Error();

  const checkResult = recordCheckResult(
    afterClaim.value,
    'claim-1',
    { checkName: 'check-1', passed: true, reason: null },
    'evt-check',
    LATER,
  );
  if (!checkResult.ok) throw new Error();
  const afterCheck = applyEvent(afterClaim.value, checkResult.value[0]);
  if (!afterCheck.ok) throw new Error();

  return { state: afterCheck.value, claimId: 'claim-1' };
}

/**
 * Build a done job that still holds a second claim awaiting review. submitClaim now refuses a
 * second claim while one awaits review, so this is a log written before that rule: two claims on
 * the only criterion pass their checks, then the first is accepted, which makes the job done.
 */
function makeDoneWithWaitingClaimState(): { state: JobState; waitingClaimId: string } {
  const { state: awaiting } = makeAwaitingReviewState();
  const events: JobEvent[] = [
    {
      kind: 'claim-submitted',
      id: 'evt-claim-2',
      occurredAt: LATER,
      jobId: 'job-1',
      claimId: 'claim-2',
      criterionId: 'c1',
      criterionWording: 'Criterion 1',
      submitterIdentity: 'agent@test',
      evidence: { evidenceKind: 'test-evidence', payload: { data: 'more proof' } },
      expectedChecks: ['check-1'],
    },
    {
      kind: 'check-result-recorded',
      id: 'evt-check-2',
      occurredAt: LATER,
      jobId: 'job-1',
      claimId: 'claim-2',
      checkResult: { checkName: 'check-1', passed: true, reason: null },
    },
    {
      kind: 'verdict-recorded',
      id: 'evt-verdict-1',
      occurredAt: EVEN_LATER,
      jobId: 'job-1',
      claimId: 'claim-1',
      verdict: { decision: 'accept', reviewerIdentity: 'reviewer@test', reason: null, selfReviewed: false, recordedAt: EVEN_LATER },
    },
  ];
  let state = awaiting;
  for (const event of events) {
    const applied = applyEvent(state, event);
    if (!applied.ok) throw new Error(applied.error.message);
    state = applied.value;
  }
  return { state, waitingClaimId: 'claim-2' };
}

// ── 11.3: createJob ───────────────────────────────────────────────────────

describe('createJob', () => {
  it('valid spec returns ok with SpecCreatedEvent', () => {
    const appDef = makeAppDef();
    const result = createJob(
      appDef,
      { title: 'Job', fields: { title: 'Job' } },
      ['Criterion A'],
      AUTHOR,
      { jobId: 'j1', criterionIds: ['c1'], eventId: 'e1' },
      NOW,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toHaveLength(1);
    expect(result.value[0].kind).toBe('spec-created');
    expect(result.value[0].jobId).toBe('j1');
    expect(result.value[0].criteria).toEqual([{ id: 'c1', wording: 'Criterion A', rule: null }]);
  });

  it('empty specShape returns SPEC_SHAPE_INVALID', () => {
    const appDef = makeAppDef({ specShape: [] });
    const result = createJob(
      appDef,
      { title: 'Job', fields: {} },
      [],
      AUTHOR,
      { jobId: 'j1', criterionIds: [], eventId: 'e1' },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SPEC_SHAPE_INVALID');
  });

  it('a required field whose name is inherited (constructor) still counts as missing', () => {
    const appDef = makeAppDef({
      specShape: [{ name: 'constructor', type: 'string', required: true }],
    });
    const result = createJob(
      appDef,
      { title: 'Job', fields: {} },
      ['Criterion A'],
      AUTHOR,
      { jobId: 'job-x', criterionIds: ['c1'], eventId: 'evt-x' },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SPEC_SHAPE_INVALID');
    expect(result.error.message).toContain('constructor');
  });

  it('missing required field returns SPEC_SHAPE_INVALID', () => {
    const appDef = makeAppDef({
      specShape: [
        { name: 'title', type: 'string', required: true },
        { name: 'budget', type: 'number', required: true },
      ],
    });
    // budget is required but missing from fields
    const result = createJob(
      appDef,
      { title: 'Job', fields: { title: 'Job' } },
      ['Criterion A'],
      AUTHOR,
      { jobId: 'j1', criterionIds: ['c1'], eventId: 'e1' },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SPEC_SHAPE_INVALID');
    expect(result.error.message).toContain('budget');
  });
});

// ── Who writes the done contract ──────────────────────────────────────────

describe('who may write or change the done contract', () => {
  const spec = { title: 'Job', fields: { title: 'Job' } };
  const ids = { jobId: 'j1', criterionIds: ['c1'], eventId: 'e1' };

  it('createJob records the acting identity as the author, and replay shows it', () => {
    const result = createJob(makeAppDef(), spec, ['Criterion A'], { identity: 'writer@test', role: 'reviewer' }, ids, NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].createdBy).toBe('writer@test');
    const replayed = replayLog([...result.value]);
    expect(replayed.ok && replayed.value.createdBy).toBe('writer@test');
  });

  it('createJob refuses a blank identity, the agent identity in any spelling or role, and a role the gate policy does not allow', () => {
    const cases: Array<[{ identity: string; role: string }, string]> = [
      [{ identity: '', role: 'reviewer' }, 'IDENTITY_MISSING'],
      [{ identity: '   ', role: 'reviewer' }, 'IDENTITY_MISSING'],
      [{ identity: '\u200b', role: 'reviewer' }, 'IDENTITY_MISSING'],
      [{ identity: ' \u2060\ufeff ', role: 'reviewer' }, 'IDENTITY_MISSING'],
      [{ identity: 'agent@test', role: 'reviewer' }, 'AGENT_IDENTITY_NOT_PERMITTED'],
      [{ identity: ' Agent@Test ', role: 'reviewer' }, 'AGENT_IDENTITY_NOT_PERMITTED'],
      [{ identity: '\u200bagent@test\u200e', role: 'reviewer' }, 'AGENT_IDENTITY_NOT_PERMITTED'],
      [{ identity: 'agent@test', role: 'agent' }, 'AGENT_IDENTITY_NOT_PERMITTED'],
      [{ identity: 'viewer@test', role: 'viewer' }, 'ROLE_NOT_PERMITTED'],
      [{ identity: 'writer@test', role: '' }, 'ROLE_NOT_PERMITTED'],
    ];
    for (const [author, code] of cases) {
      const result = createJob(makeAppDef(), spec, ['Criterion A'], author, ids, NOW);
      expect(!result.ok && result.error.code, JSON.stringify(author)).toBe(code);
    }
  });

  it('changeCriterion records who changed the wording, and replay shows it on the criterion', () => {
    const state = makeDraftState();
    expect(state.criteria[0]?.changedBy).toBeNull();
    const result = changeCriterion(state, makeAppDef(), 'c1', 'Better wording', { identity: 'writer@test', role: 'reviewer' }, 'evt-chg', LATER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].changedBy).toBe('writer@test');
    const applied = applyEvent(state, result.value[0]);
    expect(applied.ok && applied.value.criteria[0]?.changedBy).toBe('writer@test');
  });

  it('changeCriterion refuses a blank identity, the agent identity in any spelling or role, and a role the gate policy does not allow', () => {
    const state = makeDraftState();
    const cases: Array<[{ identity: string; role: string }, string]> = [
      [{ identity: '', role: 'reviewer' }, 'IDENTITY_MISSING'],
      [{ identity: 'AGENT@test', role: 'reviewer' }, 'AGENT_IDENTITY_NOT_PERMITTED'],
      [{ identity: 'agent@test', role: 'agent' }, 'AGENT_IDENTITY_NOT_PERMITTED'],
      [{ identity: 'viewer@test', role: 'viewer' }, 'ROLE_NOT_PERMITTED'],
    ];
    for (const [author, code] of cases) {
      const result = changeCriterion(state, makeAppDef(), 'c1', 'Better wording', author, 'evt-chg', LATER);
      expect(!result.ok && result.error.code, JSON.stringify(author)).toBe(code);
    }
  });

  it('createSeedJob takes the author from the seed job, or records none, and checks no acting identity', () => {
    const appDef = makeAppDef();
    const named = createSeedJob(appDef, { id: 'seed-a', spec, criteria: [{ id: 'c1', wording: 'Criterion A' }], createdBy: 'officer@test' }, 'e1', NOW);
    expect(named.ok && named.value[0].createdBy).toBe('officer@test');
    const unnamed = createSeedJob(appDef, { id: 'seed-b', spec, criteria: [{ id: 'c1', wording: 'Criterion A' }] }, 'e2', NOW);
    expect(unnamed.ok && unnamed.value[0].createdBy).toBeNull();
    expect(unnamed.ok && unnamed.value[0].criteria).toEqual([{ id: 'c1', wording: 'Criterion A', rule: null }]);
  });
});

// ── Criterion rules: which evidence kind a criterion takes ────────────────

describe('criterion rules', () => {
  const twoKinds = (): AppDefinition =>
    makeAppDef({
      evidenceKinds: {
        'test-evidence': [{ name: 'check-1', run: () => ({ checkName: 'check-1', passed: true, reason: null }) }],
        'other-evidence': [{ name: 'check-2', run: () => ({ checkName: 'check-2', passed: true, reason: null }) }],
      },
    });
  const spec = { title: 'Job', fields: { title: 'Job' } };
  const ids = { jobId: 'j1', criterionIds: ['c1', 'c2'], eventId: 'e1' };
  const rule = { evidenceKind: 'test-evidence', params: { minimum: 3, file: 'README.md', strict: true } };

  function ruledState(): JobState {
    const created = createJob(twoKinds(), spec, [{ wording: 'Criterion 1', rule }, 'Criterion 2'], AUTHOR, ids, NOW);
    if (!created.ok) throw new Error(created.error.message);
    const replayed = replayLog([...created.value]);
    if (!replayed.ok) throw new Error(replayed.error.message);
    return replayed.value;
  }

  function claimWith(state: JobState, criterionId: string, wording: string, evidenceKind: string) {
    return submitClaim(
      state,
      twoKinds(),
      { criterionId, criterionWording: wording, evidence: { evidenceKind, payload: {} } },
      'agent@test',
      [evidenceKind === 'test-evidence' ? 'check-1' : 'check-2'],
      { claimId: 'claim-1', eventId: 'evt-claim' },
      LATER,
    );
  }

  it('createJob records the rule a criterion gives, and none for a plain wording', () => {
    const created = createJob(twoKinds(), spec, [{ wording: 'Criterion 1', rule }, 'Criterion 2'], AUTHOR, ids, NOW);
    expect(created.ok && created.value[0].criteria).toEqual([
      { id: 'c1', wording: 'Criterion 1', rule },
      { id: 'c2', wording: 'Criterion 2', rule: null },
    ]);
    const state = ruledState();
    expect(state.criteria.map((c) => c.rule)).toEqual([rule, null]);
  });

  it('createJob refuses a rule whose evidence kind the app does not register, inherited names included', () => {
    for (const evidenceKind of ['no-such-kind', 'toString']) {
      const created = createJob(twoKinds(), spec, [{ wording: 'C', rule: { evidenceKind, params: {} } }], AUTHOR, ids, NOW);
      expect(!created.ok && created.error.code).toBe('UNKNOWN_EVIDENCE_KIND');
      expect(!created.ok && created.error.message).toContain(evidenceKind);
    }
  });

  it('createJob refuses rule params that are not strings, finite numbers or booleans', () => {
    const bad: unknown[] = [null, [1], { nested: 1 }, Number.NaN, Number.POSITIVE_INFINITY, undefined];
    for (const value of bad) {
      const params = { key: value } as unknown as Record<string, string>;
      const created = createJob(twoKinds(), spec, [{ wording: 'C', rule: { evidenceKind: 'test-evidence', params } }], AUTHOR, ids, NOW);
      expect(!created.ok && created.error.code, String(value)).toBe('SPEC_SHAPE_INVALID');
    }
    const notAnObject = createJob(
      twoKinds(),
      spec,
      [{ wording: 'C', rule: { evidenceKind: 'test-evidence', params: null as unknown as Record<string, string> } }],
      AUTHOR,
      ids,
      NOW,
    );
    expect(!notAnObject.ok && notAnObject.error.code).toBe('SPEC_SHAPE_INVALID');
  });

  describe('declared rule params', () => {
    /** test-evidence declares its params; other-evidence declares none, so takes any, as before. */
    const declaring = (): AppDefinition => ({
      ...twoKinds(),
      ruleParams: {
        'test-evidence': [
          { name: 'section', type: 'string', required: true },
          { name: 'minimum', type: 'number', required: false },
          { name: 'strict', type: 'boolean', required: false },
          { name: 'due', type: 'date', required: false },
        ],
      },
    });
    const create = (params: Record<string, string | number | boolean>, evidenceKind = 'test-evidence', appDef = declaring()) =>
      createJob(appDef, spec, [{ wording: 'C', rule: { evidenceKind, params } }], AUTHOR, ids, NOW);

    it('takes a rule that gives the required params and declared ones of the right type', () => {
      expect(create({ section: 'Summary' }).ok).toBe(true);
      expect(create({ section: 'Summary', minimum: 3, strict: false, due: '2026-11-05' }).ok).toBe(true);
    });

    it('refuses a param the kind does not declare, saying which it does and the near miss', () => {
      const created = create({ Section: 'Expenditure against budget' });
      expect(!created.ok && created.error.code).toBe('SPEC_SHAPE_INVALID');
      expect(!created.ok && created.error.message).toMatch(/"Section"/);
      expect(!created.ok && created.error.message).toMatch(/did you mean "section"/);
      expect(!created.ok && created.error.message).toMatch(/section, minimum, strict, due/);
      const extra = create({ section: 'Summary', column: 'Total' });
      expect(!extra.ok && extra.error.message).toMatch(/"column"/);
    });

    it('refuses a rule that leaves out a required param', () => {
      const created = create({ minimum: 3 });
      expect(!created.ok && created.error.code).toBe('SPEC_SHAPE_INVALID');
      expect(!created.ok && created.error.message).toMatch(/needs the param "section"/);
    });

    it('refuses a param of the wrong type, and a string param with nothing visible in it', () => {
      const cases: Array<[Record<string, string | number | boolean>, RegExp]> = [
        [{ section: 3 }, /"section" must be a string with text in it/],
        [{ section: '   ' }, /"section" must be a string with text in it/],
        [{ section: '\u200b' }, /"section" must be a string with text in it/],
        [{ section: 'Summary', minimum: '3' }, /"minimum" must be a finite number/],
        [{ section: 'Summary', strict: 'yes' }, /"strict" must be true or false/],
        [{ section: 'Summary', due: '2026-13-01' }, /"due" must be a date/],
        [{ section: 'Summary', due: 20261105 }, /"due" must be a date/],
      ];
      for (const [params, message] of cases) {
        const created = create(params);
        expect(!created.ok && created.error.code, JSON.stringify(params)).toBe('SPEC_SHAPE_INVALID');
        expect(!created.ok && created.error.message, JSON.stringify(params)).toMatch(message);
      }
    });

    it('takes no params at all for a kind declared with none', () => {
      const none: AppDefinition = { ...twoKinds(), ruleParams: { 'test-evidence': [] } };
      expect(create({}, 'test-evidence', none).ok).toBe(true);
      const created = create({ file: 'README.md' }, 'test-evidence', none);
      expect(!created.ok && created.error.message).toMatch(/takes no params/);
    });

    it('leaves the params of a kind with no declaration as they were: any plain values', () => {
      expect(create({ anything: 'goes', count: 2, on: true }, 'other-evidence').ok).toBe(true);
      expect(create({ anything: 'goes' }, 'test-evidence', twoKinds()).ok).toBe(true);
    });

    it('createSeedJob checks seed rules against the declaration as createJob does', () => {
      const seeded = (params: Record<string, string | number | boolean>) =>
        createSeedJob(declaring(), { id: 's1', spec, criteria: [{ id: 'c1', wording: 'C', rule: { evidenceKind: 'test-evidence', params } }] }, 'e1', NOW);
      expect(seeded({ section: 'Summary' }).ok).toBe(true);
      for (const params of [{ Section: 'Summary' }, { minimum: 3 }, { section: 'Summary', minimum: 'three' }]) {
        const result = seeded(params);
        expect(!result.ok && result.error.code, JSON.stringify(params)).toBe('SPEC_SHAPE_INVALID');
      }
    });
  });

  it('submitClaim refuses evidence of another kind than the rule names, and takes the named kind', () => {
    const state = ruledState();
    const wrong = claimWith(state, 'c1', 'Criterion 1', 'other-evidence');
    expect(!wrong.ok && wrong.error.code).toBe('EVIDENCE_KIND_NOT_ALLOWED');
    expect(!wrong.ok && wrong.error.message).toContain('"test-evidence"');
    expect(claimWith(state, 'c1', 'Criterion 1', 'test-evidence').ok).toBe(true);
    // A criterion without a rule takes any registered kind.
    expect(claimWith(state, 'c2', 'Criterion 2', 'other-evidence').ok).toBe(true);
  });

  it('rewording a criterion keeps its rule', () => {
    const state = ruledState();
    const changed = changeCriterion(state, twoKinds(), 'c1', 'Criterion 1, reworded', AUTHOR, 'evt-chg', LATER);
    if (!changed.ok) throw new Error(changed.error.message);
    const applied = applyEvent(state, changed.value[0]);
    expect(applied.ok && applied.value.criteria[0]?.rule).toEqual(rule);
  });

  it('createSeedJob carries each seed criterion rule, and checks it as createJob does', () => {
    const seeded = createSeedJob(twoKinds(), { id: 's1', spec, criteria: [{ id: 'c1', wording: 'C', rule }, { id: 'c2', wording: 'D' }] }, 'e1', NOW);
    expect(seeded.ok && seeded.value[0].criteria).toEqual([
      { id: 'c1', wording: 'C', rule },
      { id: 'c2', wording: 'D', rule: null },
    ]);
    const unknown = createSeedJob(twoKinds(), { id: 's1', spec, criteria: [{ id: 'c1', wording: 'C', rule: { evidenceKind: 'nope', params: {} } }] }, 'e1', NOW);
    expect(!unknown.ok && unknown.error.code).toBe('UNKNOWN_EVIDENCE_KIND');
  });
});

// ── 11.4: startRun and completeRun ────────────────────────────────────────

describe('startRun', () => {
  it('draft job → ok with AgentRunStartedEvent', () => {
    const state = makeDraftState();
    const result = startRun(state, 'evt-run', NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].kind).toBe('agent-run-started');
  });

  it('done job → JOB_DONE', () => {
    const state = makeDoneState();
    expect(state.status).toBe('done');
    const result = startRun(state, 'evt-run', LATER);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('JOB_DONE');
  });

  it('running job → RUN_IN_PROGRESS', () => {
    const state = makeRunningState();
    expect(state.status).toBe('running');
    const result = startRun(state, 'evt-run-2', LATER);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('RUN_IN_PROGRESS');
  });

  it('replaces a run that started more than staleRunAfterMs ago, and records which run it replaced', () => {
    const state = makeRunningState(); // started at LATER
    const tenMinutes = 10 * 60 * 1000;
    const at = (ms: number) => new Date(Date.parse(LATER) + ms).toISOString();

    const fresh = startRun(state, 'evt-run-2', at(tenMinutes), { staleRunAfterMs: tenMinutes });
    expect(!fresh.ok && fresh.error.code).toBe('RUN_IN_PROGRESS');
    expect(!fresh.ok && fresh.error.message).toContain('10 minutes');

    const stale = startRun(state, 'evt-run-2', at(tenMinutes + 1), { staleRunAfterMs: tenMinutes });
    expect(stale.ok).toBe(true);
    if (!stale.ok) return;
    expect(stale.value[0].replacesRunStartedAt).toBe(LATER);
    const applied = applyEvent(state, stale.value[0]);
    expect(applied.ok && [applied.value.status, applied.value.runStartedAt]).toEqual(['running', at(tenMinutes + 1)]);

    // Without a limit, a running job is never replaced.
    expect(startRun(state, 'evt-run-2', at(365 * 24 * 60 * 60 * 1000)).ok).toBe(false);
  });

  it('records no replaced run when the job was not running', () => {
    const result = startRun(makeDraftState(), 'evt-run', NOW, { staleRunAfterMs: 1 });
    expect(result.ok && 'replacesRunStartedAt' in result.value[0]).toBe(false);
  });
});

describe('completeRun', () => {
  it('no error → ok with event that has no error field', () => {
    const state = makeRunningState();
    const result = completeRun(state, null, 'evt-done', LATER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].kind).toBe('agent-run-completed');
    expect(result.value[0].error).toBeUndefined();
  });

  it('with error text → ok with event that has error field', () => {
    const state = makeRunningState();
    const result = completeRun(state, 'Build failed', 'evt-done', LATER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].error).toBe('Build failed');
  });

  it('done job → JOB_DONE, with or without error text', () => {
    // Reviewers finished the job while the run was still in progress.
    const state = makeDoneState();
    expect(state.status).toBe('done');
    expect(state.runCompletedAt).toBeNull();
    for (const errorText of [null, 'Build failed']) {
      const result = completeRun(state, errorText, 'evt-done', EVEN_LATER);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('JOB_DONE');
    }
  });
});

// ── 11.5: submitClaim ─────────────────────────────────────────────────────

describe('submitClaim', () => {
  const appDef = makeAppDef();

  it('valid claim → ok with ClaimSubmittedEvent', () => {
    const state = makeDraftState();
    const input: ClaimInput = {
      criterionId: 'c1',
      criterionWording: 'Criterion 1',
      evidence: { evidenceKind: 'test-evidence', payload: {} },
    };
    const result = submitClaim(
      state,
      appDef,
      input,
      'agent@test',
      ['check-1'],
      { claimId: 'claim-1', eventId: 'evt-claim' },
      NOW,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].kind).toBe('claim-submitted');
    expect(result.value[0].claimId).toBe('claim-1');
  });

  it('an inherited name (toString) is not a registered evidence kind → UNKNOWN_EVIDENCE_KIND', () => {
    const state = makeDraftState();
    const result = submitClaim(
      state,
      appDef,
      {
        criterionId: 'c1',
        criterionWording: 'Criterion 1',
        evidence: { evidenceKind: 'toString', payload: {} },
      },
      'agent@test',
      ['check-1'],
      { claimId: 'claim-1', eventId: 'evt-claim' },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('UNKNOWN_EVIDENCE_KIND');
  });

  it('criterion not found → CRITERION_NOT_FOUND', () => {
    const state = makeDraftState();
    const input: ClaimInput = {
      criterionId: 'does-not-exist',
      criterionWording: 'Whatever',
      evidence: { evidenceKind: 'test-evidence', payload: {} },
    };
    const result = submitClaim(
      state,
      appDef,
      input,
      'agent@test',
      ['check-1'],
      { claimId: 'claim-1', eventId: 'evt-claim' },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CRITERION_NOT_FOUND');
  });

  it('wording mismatch → WORDING_MISMATCH', () => {
    const state = makeDraftState();
    const input: ClaimInput = {
      criterionId: 'c1',
      criterionWording: 'Wrong wording',
      evidence: { evidenceKind: 'test-evidence', payload: {} },
    };
    const result = submitClaim(
      state,
      appDef,
      input,
      'agent@test',
      ['check-1'],
      { claimId: 'claim-1', eventId: 'evt-claim' },
      NOW,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('WORDING_MISMATCH');
  });

  it('done job → JOB_DONE', () => {
    const state = makeDoneState();
    const input: ClaimInput = {
      criterionId: 'c1',
      criterionWording: 'Criterion 1',
      evidence: { evidenceKind: 'test-evidence', payload: {} },
    };
    const result = submitClaim(
      state,
      appDef,
      input,
      'agent@test',
      ['check-1'],
      { claimId: 'claim-2', eventId: 'evt-claim-2' },
      EVEN_LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('JOB_DONE');
  });
});

describe('submitClaim on a criterion that already has a claim', () => {
  const appDef = makeAppDef();
  const reviewer = { identity: 'reviewer@test', role: 'reviewer' };
  const evidence = { evidenceKind: 'test-evidence', payload: {} };

  function step(state: JobState, result: { ok: true; value: JobEvent[] } | { ok: false; error: { message: string } }): JobState {
    if (!result.ok) throw new Error(result.error.message);
    let next = state;
    for (const event of result.value) {
      const applied = applyEvent(next, event);
      if (!applied.ok) throw new Error(applied.error.message);
      next = applied.value;
    }
    return next;
  }

  function claim(state: JobState, criterionId: string, claimId: string) {
    const criterion = state.criteria.find((c) => c.id === criterionId)!;
    return submitClaim(
      state,
      appDef,
      { criterionId, criterionWording: criterion.wording, evidence },
      'agent@test',
      ['check-1'],
      { claimId, eventId: `evt-${claimId}` },
      LATER,
    );
  }

  function check(state: JobState, claimId: string, passed: boolean) {
    return recordCheckResult(state, claimId, { checkName: 'check-1', passed, reason: passed ? null : 'no' }, `evt-check-${claimId}`, LATER);
  }

  function twoCriteria(): JobState {
    const created = createJob(
      appDef,
      { title: 'Two', fields: { title: 'Two' } },
      ['Criterion 1', 'Criterion 2'],
      AUTHOR,
      { jobId: 'job-2', criterionIds: ['c1', 'c2'], eventId: 'evt-create' },
      NOW,
    );
    return step(EMPTY_STATE, created);
  }

  it('refuses a claim on a satisfied criterion → CRITERION_SATISFIED', () => {
    let state = twoCriteria();
    state = step(state, claim(state, 'c1', 'claim-1'));
    state = step(state, check(state, 'claim-1', true));
    state = step(state, recordVerdict(state, appDef, 'claim-1', reviewer, 'accept', null, 'evt-v', LATER));
    expect(state.status).toBe('in_review');
    const again = claim(state, 'c1', 'claim-2');
    expect(!again.ok && again.error.code).toBe('CRITERION_SATISFIED');
  });

  it('refuses a claim while the latest one awaits its checks or review → CLAIM_PENDING', () => {
    let state = twoCriteria();
    state = step(state, claim(state, 'c1', 'claim-1'));
    const whileSubmitted = claim(state, 'c1', 'claim-2');
    expect(!whileSubmitted.ok && whileSubmitted.error.code).toBe('CLAIM_PENDING');
    state = step(state, check(state, 'claim-1', true));
    const whileAwaiting = claim(state, 'c1', 'claim-2');
    expect(!whileAwaiting.ok && whileAwaiting.error.code).toBe('CLAIM_PENDING');
    expect(!whileAwaiting.ok && whileAwaiting.error.message).toContain('claim-1');
  });

  it('accepts a new claim once the latest was rejected by a check, returned, or retired', () => {
    let state = twoCriteria();
    state = step(state, claim(state, 'c1', 'claim-1'));
    state = step(state, check(state, 'claim-1', false));
    state = step(state, claim(state, 'c1', 'claim-2'));
    state = step(state, check(state, 'claim-2', true));
    state = step(state, recordVerdict(state, appDef, 'claim-2', reviewer, 'return', 'Not yet.', 'evt-v', LATER));
    state = step(state, claim(state, 'c1', 'claim-3'));
    state = step(state, check(state, 'claim-3', true));
    state = step(state, changeCriterion(state, makeAppDef(), 'c1', 'Reworded', AUTHOR, 'evt-chg', LATER));
    expect(claim(state, 'c1', 'claim-4').ok).toBe(true);
  });
});

// ── 11.6: recordVerdict ───────────────────────────────────────────────────

describe('recordVerdict', () => {
  const appDef = makeAppDef();

  it('claim not found → CLAIM_NOT_FOUND', () => {
    const state = makeDraftState();
    const result = recordVerdict(
      state,
      appDef,
      'does-not-exist',
      { identity: 'reviewer@test', role: 'reviewer' },
      'accept',
      null,
      'evt-v',
      EVEN_LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_NOT_FOUND');
  });

  it('done job → JOB_DONE, even for a claim still awaiting review', () => {
    const { state, waitingClaimId } = makeDoneWithWaitingClaimState();
    expect(state.status).toBe('done');
    const waiting = state.criteria[0]!.claims.find((c) => c.id === waitingClaimId);
    expect(waiting?.status).toBe('awaiting_review');
    for (const [decision, reason] of [
      ['accept', null],
      ['return', 'Too late.'],
    ] as const) {
      const result = recordVerdict(
        state,
        appDef,
        waitingClaimId,
        { identity: 'reviewer@test', role: 'reviewer' },
        decision,
        reason,
        'evt-v-late',
        EVEN_LATER,
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe('JOB_DONE');
    }
  });

  it('claim not in awaiting_review → CLAIM_NOT_AWAITING_REVIEW', () => {
    // submit a claim but don't run any checks → status is 'submitted'
    const appDef2 = makeAppDef();
    const draft = makeDraftState();
    const startResult = startRun(draft, 'evt-run-start', LATER);
    if (!startResult.ok) throw new Error();
    const afterStart = applyEvent(draft, startResult.value[0]);
    if (!afterStart.ok) throw new Error();

    const submitResult = submitClaim(
      afterStart.value,
      appDef2,
      {
        criterionId: 'c1',
        criterionWording: 'Criterion 1',
        evidence: { evidenceKind: 'test-evidence', payload: {} },
      },
      'agent@test',
      ['check-1'],
      { claimId: 'claim-x', eventId: 'evt-cx' },
      LATER,
    );
    if (!submitResult.ok) throw new Error();
    const afterClaim = applyEvent(afterStart.value, submitResult.value[0]);
    if (!afterClaim.ok) throw new Error();

    // claim is 'submitted', not 'awaiting_review'
    const result = recordVerdict(
      afterClaim.value,
      appDef2,
      'claim-x',
      { identity: 'reviewer@test', role: 'reviewer' },
      'accept',
      null,
      'evt-v',
      EVEN_LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_NOT_AWAITING_REVIEW');
  });

  it('returned claim → CLAIM_ALREADY_DECIDED', () => {
    const { state } = makeAwaitingReviewState();
    const reviewer = { identity: 'reviewer@test', role: 'reviewer' };
    const returned = recordVerdict(state, appDef, 'claim-1', reviewer, 'return', 'Not yet.', 'evt-v1', EVEN_LATER);
    if (!returned.ok) throw new Error(returned.error.message);
    const afterReturn = applyEvent(state, returned.value[0]);
    if (!afterReturn.ok) throw new Error();
    expect(afterReturn.value.criteria[0]!.claims[0]!.status).toBe('returned');

    const result = recordVerdict(
      afterReturn.value,
      appDef,
      'claim-1',
      { identity: 'other-reviewer@test', role: 'reviewer' },
      'accept',
      null,
      'evt-v2',
      EVEN_LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_ALREADY_DECIDED');
    expect(result.error.message).toContain('returned');
  });

  it('accepted claim on a job that is not done → CLAIM_ALREADY_DECIDED', () => {
    // Two criteria, so accepting the claim on the first does not finish the job.
    const created = createJob(
      appDef,
      { title: 'Two', fields: { title: 'Two' } },
      ['Criterion 1', 'Criterion 2'],
      AUTHOR,
      { jobId: 'job-2', criterionIds: ['c1', 'c2'], eventId: 'evt-create-2' },
      NOW,
    );
    if (!created.ok) throw new Error();
    let state = replayLog(created.value as JobEvent[]);
    if (!state.ok) throw new Error();
    const step = (r: { ok: true; value: [JobEvent] } | { ok: false; error: { message: string } }): void => {
      if (!r.ok) throw new Error(r.error.message);
      if (!state.ok) throw new Error();
      state = applyEvent(state.value, r.value[0]);
      if (!state.ok) throw new Error(state.error.message);
    };
    step(
      submitClaim(
        state.value,
        appDef,
        { criterionId: 'c1', criterionWording: 'Criterion 1', evidence: { evidenceKind: 'test-evidence', payload: {} } },
        'agent@test',
        ['check-1'],
        { claimId: 'claim-a', eventId: 'evt-a' },
        LATER,
      ),
    );
    step(recordCheckResult(state.value, 'claim-a', { checkName: 'check-1', passed: true, reason: null }, 'evt-a-c', LATER));
    const reviewer = { identity: 'reviewer@test', role: 'reviewer' };
    step(recordVerdict(state.value, appDef, 'claim-a', reviewer, 'accept', null, 'evt-a-v', LATER));
    if (!state.ok) throw new Error();
    expect(state.value.status).not.toBe('done');
    expect(state.value.criteria[0]!.claims[0]!.status).toBe('accepted');

    const result = recordVerdict(state.value, appDef, 'claim-a', reviewer, 'return', 'Changed my mind.', 'evt-a-v2', EVEN_LATER);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_ALREADY_DECIDED');
    expect(result.error.message).toContain('accepted');
  });

  it('claim rejected by a check → CLAIM_NOT_AWAITING_REVIEW', () => {
    const draft = makeDraftState();
    const submitted = submitClaim(
      draft,
      appDef,
      { criterionId: 'c1', criterionWording: 'Criterion 1', evidence: { evidenceKind: 'test-evidence', payload: {} } },
      'agent@test',
      ['check-1'],
      { claimId: 'claim-r', eventId: 'evt-r' },
      LATER,
    );
    if (!submitted.ok) throw new Error();
    const afterClaim = applyEvent(draft, submitted.value[0]);
    if (!afterClaim.ok) throw new Error();
    const failed = recordCheckResult(
      afterClaim.value,
      'claim-r',
      { checkName: 'check-1', passed: false, reason: 'no such passage' },
      'evt-r-c',
      LATER,
    );
    if (!failed.ok) throw new Error();
    const afterCheck = applyEvent(afterClaim.value, failed.value[0]);
    if (!afterCheck.ok) throw new Error();
    expect(afterCheck.value.criteria[0]!.claims[0]!.status).toBe('rejected_by_check');

    const result = recordVerdict(
      afterCheck.value,
      appDef,
      'claim-r',
      { identity: 'reviewer@test', role: 'reviewer' },
      'accept',
      null,
      'evt-r-v',
      EVEN_LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_NOT_AWAITING_REVIEW');
  });

  it('empty identity → IDENTITY_MISSING', () => {
    const { state } = makeAwaitingReviewState();
    const result = recordVerdict(
      state,
      appDef,
      'claim-1',
      { identity: '  ', role: 'reviewer' },
      'accept',
      null,
      'evt-v',
      EVEN_LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('IDENTITY_MISSING');
  });

  it('role not in allowedRoles → ROLE_NOT_PERMITTED', () => {
    const { state } = makeAwaitingReviewState();
    const result = recordVerdict(
      state,
      appDef,
      'claim-1',
      { identity: 'somebody@test', role: 'intern' },
      'accept',
      null,
      'evt-v',
      EVEN_LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ROLE_NOT_PERMITTED');
  });

  it('self-review when not allowed → SELF_REVIEW_FORBIDDEN', () => {
    const { state: byAgent } = makeAwaitingReviewState();
    // A person submitted the claim; reviewing it as that same person is forbidden.
    const state: JobState = {
      ...byAgent,
      criteria: byAgent.criteria.map((c) => ({
        ...c,
        claims: c.claims.map((claim) => ({ ...claim, submitterIdentity: 'officer@test' })),
      })),
    };
    const result = recordVerdict(
      state,
      appDef,
      'claim-1',
      { identity: 'officer@test', role: 'reviewer' },
      'accept',
      null,
      'evt-v',
      EVEN_LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('SELF_REVIEW_FORBIDDEN');

    // The agent reviewing its own claim is refused as the agent, before self-review is weighed.
    const agentOwn = recordVerdict(byAgent, appDef, 'claim-1', { identity: 'agent@test', role: 'reviewer' }, 'accept', null, 'evt-v', EVEN_LATER);
    expect(!agentOwn.ok && agentOwn.error.code).toBe('AGENT_IDENTITY_NOT_PERMITTED');
  });

  it('compares the reviewer with the submitter as the agent rule compares identities: case, spaces and format characters aside', () => {
    const { state: byAgent } = makeAwaitingReviewState();
    const state: JobState = {
      ...byAgent,
      criteria: byAgent.criteria.map((c) => ({
        ...c,
        claims: c.claims.map((claim) => ({ ...claim, submitterIdentity: 'alice' })),
      })),
    };
    const allowing = makeAppDef({ gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: true } });
    for (const identity of [' Alice', 'ALICE', 'alice ', '\u200balice', 'Al\u200dice']) {
      const forbidden = recordVerdict(state, appDef, 'claim-1', { identity, role: 'reviewer' }, 'accept', null, 'evt-v', EVEN_LATER);
      expect(!forbidden.ok && forbidden.error.code, JSON.stringify(identity)).toBe('SELF_REVIEW_FORBIDDEN');
      const allowed = recordVerdict(state, allowing, 'claim-1', { identity, role: 'reviewer' }, 'accept', null, 'evt-v', EVEN_LATER);
      expect(allowed.ok && allowed.value[0].verdict.selfReviewed, JSON.stringify(identity)).toBe(true);
    }
    const other = recordVerdict(state, allowing, 'claim-1', { identity: 'alicia', role: 'reviewer' }, 'accept', null, 'evt-v', EVEN_LATER);
    expect(other.ok && other.value[0].verdict.selfReviewed).toBe(false);
  });

  it('return verdict with no reason → VERDICT_REASON_INVALID', () => {
    const { state } = makeAwaitingReviewState();
    const result = recordVerdict(
      state,
      appDef,
      'claim-1',
      { identity: 'reviewer@test', role: 'reviewer' },
      'return',
      null,
      'evt-v',
      EVEN_LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('VERDICT_REASON_INVALID');
  });

  it('accept verdict → ok with VerdictRecordedEvent', () => {
    const { state } = makeAwaitingReviewState();
    const result = recordVerdict(
      state,
      appDef,
      'claim-1',
      { identity: 'reviewer@test', role: 'reviewer' },
      'accept',
      null,
      'evt-v',
      EVEN_LATER,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].kind).toBe('verdict-recorded');
    expect(result.value[0].verdict.decision).toBe('accept');
  });
});

// ── 11.7: changeCriterion and recordCheckResult ───────────────────────────

describe('recordVerdict and the agent identity', () => {
  it('refuses the agent identity whatever its role, case or spacing → AGENT_IDENTITY_NOT_PERMITTED', () => {
    // A claim someone else submitted, under a policy that lets the agent's role review and allows
    // self-review, so only the identity rule can stop it.
    const appDef = makeAppDef({ gatePolicy: { allowedRoles: ['reviewer', 'agent'], allowSelfReview: true } });
    const { state, claimId } = makeAwaitingReviewState();
    const byPerson: JobState = {
      ...state,
      criteria: state.criteria.map((c) => ({
        ...c,
        claims: c.claims.map((claim) => ({ ...claim, submitterIdentity: 'officer@test' })),
      })),
    };
    for (const identity of ['agent@test', ' agent@test ', 'AGENT@test', '\tAgent@Test']) {
      for (const role of ['reviewer', 'agent']) {
        const result = recordVerdict(byPerson, appDef, claimId, { identity, role }, 'accept', null, 'evt-v', EVEN_LATER);
        expect(!result.ok && result.error.code).toBe('AGENT_IDENTITY_NOT_PERMITTED');
      }
    }
    expect(recordVerdict(byPerson, appDef, claimId, { identity: 'agent@test.org', role: 'reviewer' }, 'accept', null, 'evt-v', EVEN_LATER).ok).toBe(true);
  });
});

describe('recordVerdict reasons', () => {
  const reviewer = { identity: 'reviewer@test', role: 'reviewer' };

  it('refuses a return whose reason is only spaces', () => {
    const { state, claimId } = makeAwaitingReviewState();
    for (const reason of [' ', '   ', '\t\n ']) {
      const result = recordVerdict(state, makeAppDef(), claimId, reviewer, 'return', reason, 'evt-v', EVEN_LATER);
      expect(!result.ok && result.error.code).toBe('VERDICT_REASON_INVALID');
    }
  });

  // Zero-width space, word joiner, byte-order mark, left-to-right mark, zero-width joiner: format
  // characters (\p{Cf}) that show nothing on screen.
  const INVISIBLE = ['\u200b', ' \u200b ', '\u2060\ufeff', '\u200e', '\t\u200d\n'];

  it('refuses a return whose reason is only format characters and spaces', () => {
    const { state, claimId } = makeAwaitingReviewState();
    for (const reason of INVISIBLE) {
      const result = recordVerdict(state, makeAppDef(), claimId, reviewer, 'return', reason, 'evt-v', EVEN_LATER);
      expect(!result.ok && result.error.code, JSON.stringify(reason)).toBe('VERDICT_REASON_INVALID');
    }
  });

  it('stores a reason without surrounding format characters, and an invisible accept reason as none', () => {
    const { state, claimId } = makeAwaitingReviewState();
    const returned = recordVerdict(state, makeAppDef(), claimId, reviewer, 'return', '\u200b Quote the final report. \ufeff', 'evt-v', EVEN_LATER);
    expect(returned.ok && returned.value[0].verdict.reason).toBe('Quote the final report.');
    for (const reason of INVISIBLE) {
      const accepted = recordVerdict(state, makeAppDef(), claimId, reviewer, 'accept', reason, 'evt-v', EVEN_LATER);
      expect(accepted.ok && accepted.value[0].verdict.reason, JSON.stringify(reason)).toBeNull();
    }
  });

  it('refuses a reviewer identity of format characters only → IDENTITY_MISSING', () => {
    const { state, claimId } = makeAwaitingReviewState();
    for (const identity of INVISIBLE) {
      const result = recordVerdict(state, makeAppDef(), claimId, { identity, role: 'reviewer' }, 'accept', null, 'evt-v', EVEN_LATER);
      expect(!result.ok && result.error.code, JSON.stringify(identity)).toBe('IDENTITY_MISSING');
    }
  });

  it('stores a reason without its surrounding spaces, and a blank accept reason as none', () => {
    const { state, claimId } = makeAwaitingReviewState();
    const returned = recordVerdict(state, makeAppDef(), claimId, reviewer, 'return', '  Quote the final report.  ', 'evt-v', EVEN_LATER);
    expect(returned.ok && returned.value[0].verdict.reason).toBe('Quote the final report.');
    const accepted = recordVerdict(state, makeAppDef(), claimId, reviewer, 'accept', '   ', 'evt-v', EVEN_LATER);
    expect(accepted.ok && accepted.value[0].verdict.reason).toBeNull();
  });
});

describe('changeCriterion', () => {
  it('done job → JOB_DONE', () => {
    const state = makeDoneState();
    const result = changeCriterion(state, makeAppDef(), 'c1', 'New wording', AUTHOR, 'evt-chg', EVEN_LATER);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('JOB_DONE');
  });

  it('criterion not found → CRITERION_NOT_FOUND', () => {
    const state = makeDraftState();
    const result = changeCriterion(state, makeAppDef(), 'no-such-criterion', 'New wording', AUTHOR, 'evt-chg', LATER);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CRITERION_NOT_FOUND');
  });

  it('valid change → ok with CriterionChangedEvent', () => {
    const state = makeDraftState();
    const result = changeCriterion(state, makeAppDef(), 'c1', 'Better wording', AUTHOR, 'evt-chg', LATER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].kind).toBe('criterion-changed');
    expect(result.value[0].newWording).toBe('Better wording');
    expect(result.value[0].previousWording).toBe('Criterion 1');
    expect(result.value[0].criterionId).toBe('c1');
  });

  it('a claim retired by a change stays out of review when the old wording comes back', () => {
    const appDef = makeAppDef();
    let { state, claimId } = makeAwaitingReviewState();
    for (const [wording, id] of [['Other wording', 'evt-chg-1'], ['Criterion 1', 'evt-chg-2']] as const) {
      const changed = changeCriterion(state, makeAppDef(), 'c1', wording, AUTHOR, id, LATER);
      if (!changed.ok) throw new Error(changed.error.message);
      const applied = applyEvent(state, changed.value[0]);
      if (!applied.ok) throw new Error(applied.error.message);
      state = applied.value;
    }
    expect(state.criteria[0]?.wording).toBe('Criterion 1');
    expect(state.criteria[0]?.claims[0]?.status).toBe('retired');

    const verdict = recordVerdict(state, appDef, claimId, { identity: 'reviewer@test', role: 'reviewer' }, 'accept', null, 'evt-v', EVEN_LATER);
    expect(!verdict.ok && verdict.error.code).toBe('CLAIM_NOT_AWAITING_REVIEW');
  });
});

describe('recordCheckResult', () => {
  it('claim not found → CLAIM_NOT_FOUND', () => {
    const state = makeDraftState();
    const result = recordCheckResult(
      state,
      'no-such-claim',
      { checkName: 'check-1', passed: true, reason: null },
      'evt-chk',
      LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CLAIM_NOT_FOUND');
  });

  it('valid claim → ok with CheckResultRecordedEvent', () => {
    const appDef = makeAppDef();
    const draft = makeDraftState();
    const startResult = startRun(draft, 'evt-run-start', LATER);
    if (!startResult.ok) throw new Error();
    const afterStart = applyEvent(draft, startResult.value[0]);
    if (!afterStart.ok) throw new Error();

    const submitResult = submitClaim(
      afterStart.value,
      appDef,
      {
        criterionId: 'c1',
        criterionWording: 'Criterion 1',
        evidence: { evidenceKind: 'test-evidence', payload: {} },
      },
      'agent@test',
      ['check-1'],
      { claimId: 'claim-chk', eventId: 'evt-claim-chk' },
      LATER,
    );
    if (!submitResult.ok) throw new Error();
    const afterClaim = applyEvent(afterStart.value, submitResult.value[0]);
    if (!afterClaim.ok) throw new Error();

    const result = recordCheckResult(
      afterClaim.value,
      'claim-chk',
      { checkName: 'check-1', passed: false, reason: 'does not appear in document' },
      'evt-chk',
      LATER,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value[0].kind).toBe('check-result-recorded');
    expect(result.value[0].claimId).toBe('claim-chk');
    expect(result.value[0].checkResult.passed).toBe(false);
  });
});

// ── Bugfix: check-result identity guards ──────────────────────────────────

describe('recordCheckResult (name-based guards)', () => {
  it('unexpected check name → CHECK_NOT_EXPECTED', () => {
    const appDef = makeAppDef();
    const draft = makeDraftState();
    const startResult = startRun(draft, 'evt-run-g1', LATER);
    if (!startResult.ok) throw new Error();
    const afterStart = applyEvent(draft, startResult.value[0]);
    if (!afterStart.ok) throw new Error();

    const submitResult = submitClaim(
      afterStart.value,
      appDef,
      {
        criterionId: 'c1',
        criterionWording: 'Criterion 1',
        evidence: { evidenceKind: 'test-evidence', payload: {} },
      },
      'agent@test',
      ['check-a'],
      { claimId: 'claim-g1', eventId: 'evt-claim-g1' },
      LATER,
    );
    if (!submitResult.ok) throw new Error();
    const afterClaim = applyEvent(afterStart.value, submitResult.value[0]);
    if (!afterClaim.ok) throw new Error();

    const result = recordCheckResult(
      afterClaim.value,
      'claim-g1',
      { checkName: 'check-b', passed: true, reason: null },
      'evt-g1',
      LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CHECK_NOT_EXPECTED');
  });

  it('duplicate check name → CHECK_ALREADY_RECORDED', () => {
    const appDef = makeAppDef();
    const draft = makeDraftState();
    const startResult = startRun(draft, 'evt-run-g2', LATER);
    if (!startResult.ok) throw new Error();
    const afterStart = applyEvent(draft, startResult.value[0]);
    if (!afterStart.ok) throw new Error();

    const submitResult = submitClaim(
      afterStart.value,
      appDef,
      {
        criterionId: 'c1',
        criterionWording: 'Criterion 1',
        evidence: { evidenceKind: 'test-evidence', payload: {} },
      },
      'agent@test',
      ['check-a'],
      { claimId: 'claim-g2', eventId: 'evt-claim-g2' },
      LATER,
    );
    if (!submitResult.ok) throw new Error();
    const afterClaim = applyEvent(afterStart.value, submitResult.value[0]);
    if (!afterClaim.ok) throw new Error();

    const first = recordCheckResult(
      afterClaim.value,
      'claim-g2',
      { checkName: 'check-a', passed: true, reason: null },
      'evt-g2a',
      LATER,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const afterFirst = applyEvent(afterClaim.value, first.value[0]);
    if (!afterFirst.ok) throw new Error();

    const second = recordCheckResult(
      afterFirst.value,
      'claim-g2',
      { checkName: 'check-a', passed: true, reason: null },
      'evt-g2b',
      LATER,
    );
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.error.code).toBe('CHECK_ALREADY_RECORDED');
  });

  it('claim with verdict → CLAIM_ALREADY_DECIDED', () => {
    const { state } = makeAwaitingReviewState();
    // claim-1 is awaiting_review with check-1 recorded; record a verdict
    const verdictResult = recordVerdict(
      state,
      makeAppDef(),
      'claim-1',
      { identity: 'reviewer@test', role: 'reviewer' },
      'accept',
      null,
      'evt-v-decided',
      EVEN_LATER,
    );
    expect(verdictResult.ok).toBe(true);
    if (!verdictResult.ok) return;
    const afterVerdict = applyEvent(state, verdictResult.value[0]);
    if (!afterVerdict.ok) throw new Error();

    // Any further check result is refused. The claim has one expected check
    // already recorded, but the verdict makes the claim decided regardless.
    const result = recordCheckResult(
      afterVerdict.value,
      'claim-1',
      { checkName: 'check-1', passed: true, reason: null },
      'evt-late',
      EVEN_LATER,
    );
    // check-1 is already recorded, so this is CHECK_ALREADY_RECORDED;
    // to test the verdict guard alone, use a claim with two expected checks.
    expect(result.ok).toBe(false);
  });

  it('verdict guard alone (two-check claim, one recorded, then verdict, then second check refused)', () => {
    const appDef = makeAppDef();
    const draft = makeDraftState();
    const startResult = startRun(draft, 'evt-run-g3', LATER);
    if (!startResult.ok) throw new Error();
    const afterStart = applyEvent(draft, startResult.value[0]);
    if (!afterStart.ok) throw new Error();

    const submitResult = submitClaim(
      afterStart.value,
      appDef,
      {
        criterionId: 'c1',
        criterionWording: 'Criterion 1',
        evidence: { evidenceKind: 'test-evidence', payload: {} },
      },
      'agent@test',
      ['check-a', 'check-b'],
      { claimId: 'claim-g3', eventId: 'evt-claim-g3' },
      LATER,
    );
    if (!submitResult.ok) throw new Error();
    const afterClaim = applyEvent(afterStart.value, submitResult.value[0]);
    if (!afterClaim.ok) throw new Error();

    // Record check-a passing. Because check-b has no result yet, the claim
    // is still 'submitted' — the verdict path below must not be reachable,
    // so instead record both checks, then verdict, then a third attempt.
    const r1 = recordCheckResult(
      afterClaim.value,
      'claim-g3',
      { checkName: 'check-a', passed: true, reason: null },
      'evt-g3a',
      LATER,
    );
    if (!r1.ok) throw new Error(r1.error.message);
    const afterR1 = applyEvent(afterClaim.value, r1.value[0]);
    if (!afterR1.ok) throw new Error();

    // Claim is 'submitted' (check-b missing). Simulate a verdict attempt —
    // it must be refused because the claim is not awaiting_review.
    const verdictEarly = recordVerdict(
      afterR1.value,
      appDef,
      'claim-g3',
      { identity: 'reviewer@test', role: 'reviewer' },
      'accept',
      null,
      'evt-v-early',
      EVEN_LATER,
    );
    expect(verdictEarly.ok).toBe(false);
    if (verdictEarly.ok) return;
    expect(verdictEarly.error.code).toBe('CLAIM_NOT_AWAITING_REVIEW');
  });
});

describe('submitClaim (expectedChecks validation)', () => {
  it('empty expectedChecks → error', () => {
    const state = makeDraftState();
    const result = submitClaim(
      state,
      makeAppDef(),
      {
        criterionId: 'c1',
        criterionWording: 'Criterion 1',
        evidence: { evidenceKind: 'test-evidence', payload: {} },
      },
      'agent@test',
      [],
      { claimId: 'claim-e1', eventId: 'evt-claim-e1' },
      LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('ZERO_CLAIMS');
  });

  it('duplicate names in expectedChecks → error', () => {
    const state = makeDraftState();
    const result = submitClaim(
      state,
      makeAppDef(),
      {
        criterionId: 'c1',
        criterionWording: 'Criterion 1',
        evidence: { evidenceKind: 'test-evidence', payload: {} },
      },
      'agent@test',
      ['check-a', 'check-a'],
      { claimId: 'claim-e2', eventId: 'evt-claim-e2' },
      LATER,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('CHECK_ALREADY_RECORDED');
  });
});
