import * as fc from 'fast-check';
import { describe, it, expect } from 'vitest';
import { validateAppDefinition, REQUIRED_LABEL_KEYS } from '../src/validate-app-def';
import { ok } from '../src/result';
import type { AppDefinition, Check } from '../src/types';

function check(name: string): Check {
  return { name, run: () => ({ checkName: name, passed: true, reason: null }) };
}

function makeAppDef(overrides?: Partial<AppDefinition>): AppDefinition {
  return {
    specShape: [{ name: 'title', type: 'string', required: true }],
    agentRunner: { run: async () => ok([]) },
    agentIdentity: 'agent@test',
    evidenceKinds: { 'test-evidence': [check('check-1'), check('check-2')] },
    gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: false },
    labels: Object.fromEntries(REQUIRED_LABEL_KEYS.map((key) => [key, `Label ${key}`])),
    seedDefinition: {
      jobs: [{ id: 'seed-1', spec: { title: 'Seed', fields: { title: 'Seed' } }, criteria: [{ id: 'c1', wording: 'C1' }] }],
    },
    ...overrides,
  };
}

function codeOf(appDef: AppDefinition): string | null {
  const result = validateAppDefinition(appDef);
  return result.ok ? null : result.error.code;
}

describe('validateAppDefinition', () => {
  it('accepts a complete definition', () => {
    expect(validateAppDefinition(makeAppDef())).toEqual(ok(undefined));
  });

  it('returns SPEC_SHAPE_INVALID for an empty spec shape', () => {
    expect(codeOf(makeAppDef({ specShape: [] }))).toBe('SPEC_SHAPE_INVALID');
  });

  it('returns APP_DEFINITION_INVALID, not LABEL_MISSING, for a missing agent runner', () => {
    const appDef = makeAppDef({ agentRunner: undefined as never });
    const result = validateAppDefinition(appDef);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('APP_DEFINITION_INVALID');
    expect(result.error.message).toContain('agentRunner');
  });

  it('returns APP_DEFINITION_INVALID, not ROLE_NOT_PERMITTED, for a gate policy with no allowed roles', () => {
    const appDef = makeAppDef({ gatePolicy: { allowedRoles: [], allowSelfReview: false } });
    expect(codeOf(appDef)).toBe('APP_DEFINITION_INVALID');
  });

  it('returns LABEL_MISSING for a missing required label, naming it', () => {
    const labels = makeAppDef().labels;
    delete labels['reviewQueueTitle'];
    const result = validateAppDefinition(makeAppDef({ labels }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('LABEL_MISSING');
    expect(result.error.message).toContain('reviewQueueTitle');
  });

  it('returns APP_DEFINITION_INVALID for no evidence kinds', () => {
    expect(codeOf(makeAppDef({ evidenceKinds: {} }))).toBe('APP_DEFINITION_INVALID');
  });

  it('returns APP_DEFINITION_INVALID for an evidence kind with no checks, naming it', () => {
    const result = validateAppDefinition(makeAppDef({ evidenceKinds: { 'quoted-passage': [] } }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('APP_DEFINITION_INVALID');
    expect(result.error.message).toBe("Evidence kind 'quoted-passage' has no checks");
  });

  it('returns APP_DEFINITION_INVALID for duplicate check names within an evidence kind', () => {
    const appDef = makeAppDef({ evidenceKinds: { 'test-evidence': [check('same'), check('same')] } });
    expect(codeOf(appDef)).toBe('APP_DEFINITION_INVALID');
  });

  it('accepts rule params declared for registered evidence kinds, and no declaration at all', () => {
    const ruleParams = {
      'test-evidence': [
        { name: 'section', type: 'string' as const, required: false },
        { name: 'minimum', type: 'number' as const, required: true },
      ],
    };
    expect(validateAppDefinition(makeAppDef({ ruleParams }))).toEqual(ok(undefined));
    expect(validateAppDefinition(makeAppDef({ ruleParams: { 'test-evidence': [] } }))).toEqual(ok(undefined));
    expect(validateAppDefinition(makeAppDef({ ruleParams: {} }))).toEqual(ok(undefined));
  });

  it('returns APP_DEFINITION_INVALID for rule params that do not describe a registered kind\'s params', () => {
    const bad: Array<[unknown, RegExp]> = [
      [{ 'no-such-kind': [] }, /no-such-kind/],
      [{ toString: [] }, /toString/],
      [{ 'test-evidence': 'section' }, /list of params/],
      [{ 'test-evidence': [{ name: '', type: 'string', required: true }] }, /name/],
      [{ 'test-evidence': [{ name: 'section', type: 'text', required: true }] }, /type/],
      [{ 'test-evidence': [{ name: 'section', type: 'string' }] }, /required/],
      [
        {
          'test-evidence': [
            { name: 'section', type: 'string', required: true },
            { name: 'section', type: 'number', required: false },
          ],
        },
        /twice/,
      ],
      [[], /object/],
    ];
    for (const [ruleParams, message] of bad) {
      const result = validateAppDefinition(makeAppDef({ ruleParams: ruleParams as NonNullable<AppDefinition['ruleParams']> }));
      expect(!result.ok && result.error.code, JSON.stringify(ruleParams)).toBe('APP_DEFINITION_INVALID');
      expect(!result.ok && result.error.message, JSON.stringify(ruleParams)).toMatch(message);
    }
  });

  it('returns SEED_INVALID for no seed jobs or more than 20', () => {
    const job = makeAppDef().seedDefinition.jobs[0]!;
    expect(codeOf(makeAppDef({ seedDefinition: { jobs: [] } }))).toBe('SEED_INVALID');
    const many = Array.from({ length: 21 }, (_, i) => ({ ...job, id: `seed-${i}` }));
    expect(codeOf(makeAppDef({ seedDefinition: { jobs: many } }))).toBe('SEED_INVALID');
  });
});

describe('Property — LABEL_MISSING means a label is missing', () => {
  it('with every label present, any mix of other definition problems is APP_DEFINITION_INVALID, never LABEL_MISSING', () => {
    fc.assert(
      fc.property(
        fc.record({
          noRunner: fc.boolean(),
          noRoles: fc.boolean(),
          noKinds: fc.boolean(),
          emptyKind: fc.boolean(),
          duplicateNames: fc.boolean(),
          missingLabel: fc.option(fc.constantFrom(...REQUIRED_LABEL_KEYS), { nil: null }),
        }),
        (defects) => {
          const evidenceKinds: AppDefinition['evidenceKinds'] = defects.noKinds
            ? {}
            : {
                good: [check('check-1')],
                ...(defects.emptyKind ? { empty: [] } : {}),
                ...(defects.duplicateNames ? { twice: [check('same'), check('same')] } : {}),
              };
          const labels = makeAppDef().labels;
          if (defects.missingLabel !== null) delete labels[defects.missingLabel];
          const appDef = makeAppDef({
            evidenceKinds,
            labels,
            ...(defects.noRunner ? { agentRunner: undefined as never } : {}),
            ...(defects.noRoles ? { gatePolicy: { allowedRoles: [], allowSelfReview: false } } : {}),
          });

          const otherDefect =
            defects.noRunner || defects.noRoles || defects.noKinds || defects.emptyKind || defects.duplicateNames;
          const code = codeOf(appDef);
          if (defects.missingLabel === null) {
            expect(code).toBe(otherDefect ? 'APP_DEFINITION_INVALID' : null);
          } else if (!otherDefect) {
            expect(code).toBe('LABEL_MISSING');
          } else {
            expect(['APP_DEFINITION_INVALID', 'LABEL_MISSING']).toContain(code);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});
