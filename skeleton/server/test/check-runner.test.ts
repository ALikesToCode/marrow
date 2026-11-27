import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { EMPTY_STATE } from '@marrow/core';
import type { Check, Criterion, Evidence, JobState } from '@marrow/core';
import { runChecks } from '../src/check-runner';

const evidence: Evidence = { evidenceKind: 'quoted-passage', payload: { quote: 'An invented passage.' } };
const criterion: Criterion = {
  id: 'c1',
  wording: 'The report quotes its source.',
  rule: { evidenceKind: 'quoted-passage', params: { minimumWords: 3 } },
  claims: [],
  satisfied: false,
  changedBy: null,
};
const snapshot: JobState = { ...EMPTY_STATE, id: 'job-1', criteria: [criterion] };

function check(name: string, run: Check['run']): Check {
  return { name, run };
}

describe('runChecks', () => {
  it('records a synchronous pass', async () => {
    const results = await runChecks(
      [check('sync-pass', () => ({ checkName: 'sync-pass', passed: true, reason: null }))],
      evidence,
      snapshot,
      criterion,
    );
    expect(results).toEqual([{ checkName: 'sync-pass', passed: true, reason: null }]);
  });

  it('gives each check a read-only copy of the criterion the claim is on, rule params included', async () => {
    let seen: Readonly<Criterion> | undefined;
    const results = await runChecks(
      [
        check('reads-rule', (_evidence, _snapshot, given) => {
          seen = given;
          const minimum = Number(given.rule?.params['minimumWords'] ?? 0);
          return { checkName: 'reads-rule', passed: minimum === 3, reason: null };
        }),
        check('writes-rule', (_evidence, _snapshot, given) => {
          (given.rule!.params as Record<string, number>)['minimumWords'] = 0;
          return { checkName: 'writes-rule', passed: true, reason: null };
        }),
      ],
      evidence,
      snapshot,
      criterion,
    );
    expect(results[0]).toEqual({ checkName: 'reads-rule', passed: true, reason: null });
    expect(seen).toEqual(criterion);
    expect(seen).not.toBe(criterion);
    // The write threw inside the check, so it counts as a failure and the criterion is unchanged.
    expect(results[1]?.passed).toBe(false);
    expect(criterion.rule?.params['minimumWords']).toBe(3);
  });

  it('records a synchronous fail with its reason', async () => {
    const results = await runChecks(
      [check('sync-fail', () => ({ checkName: 'sync-fail', passed: false, reason: 'Quote not found.' }))],
      evidence,
      snapshot,
      criterion,
    );
    expect(results).toEqual([{ checkName: 'sync-fail', passed: false, reason: 'Quote not found.' }]);
  });

  it('records an asynchronous pass and an asynchronous fail', async () => {
    const results = await runChecks(
      [
        check('async-pass', async () => ({ checkName: 'async-pass', passed: true, reason: null })),
        check('async-fail', async () => ({ checkName: 'async-fail', passed: false, reason: 'Too short.' })),
      ],
      evidence,
      snapshot,
      criterion,
    );
    expect(results).toEqual([
      { checkName: 'async-pass', passed: true, reason: null },
      { checkName: 'async-fail', passed: false, reason: 'Too short.' },
    ]);
  });

  it('records a check that throws, or rejects, as a failure with the error text', async () => {
    const results = await runChecks(
      [
        check('throws', () => {
          throw new Error('document missing');
        }),
        check('rejects', async () => Promise.reject(new Error('timed out'))),
      ],
      evidence,
      snapshot,
      criterion,
    );
    expect(results.map((r) => [r.checkName, r.passed])).toEqual([
      ['throws', false],
      ['rejects', false],
    ]);
    expect(results[0]?.reason).toContain('document missing');
    expect(results[1]?.reason).toContain('timed out');
  });

  it('runs every check, in order, even after one fails', async () => {
    const calls: string[] = [];
    const make = (name: string, passed: boolean): Check =>
      check(name, () => {
        calls.push(name);
        return { checkName: name, passed, reason: passed ? null : 'no' };
      });
    const results = await runChecks([make('a', true), make('b', false), make('c', true)], evidence, snapshot, criterion);
    expect(calls).toEqual(['a', 'b', 'c']);
    expect(results.map((r) => r.checkName)).toEqual(['a', 'b', 'c']);
  });

  it('takes the recorded name from check.name, not from what the check returned', async () => {
    const results = await runChecks(
      [check('registered-name', () => ({ checkName: 'some-other-name', passed: true, reason: null }))],
      evidence,
      snapshot,
      criterion,
    );
    expect(results[0]?.checkName).toBe('registered-name');
  });

  it('counts a malformed result as a failure', async () => {
    const malformed: unknown[] = [undefined, null, 'yes', true, { passed: 'true' }, { passed: 1 }, {}];
    const results = await runChecks(
      malformed.map((value, i) => check(`m${i}`, () => value as never)),
      evidence,
      snapshot,
      criterion,
    );
    for (const result of results) {
      expect(result.passed).toBe(false);
      expect(result.reason).toMatch(/invalid result/);
    }
  });

  it('gives a failing result without a reason a default reason', async () => {
    const results = await runChecks(
      [check('silent', () => ({ checkName: 'silent', passed: false, reason: null }))],
      evidence,
      snapshot,
      criterion,
    );
    expect(results[0]).toEqual({
      checkName: 'silent',
      passed: false,
      reason: 'The check "silent" failed without giving a reason.',
    });
  });

  it('gives each check frozen copies, so a check cannot change the evidence or the state', async () => {
    const ownEvidence: Evidence = { evidenceKind: 'quoted-passage', payload: { quote: 'original' } };
    const ownSnapshot: JobState = { ...EMPTY_STATE, id: 'job-1', criteria: [] };
    const results = await runChecks(
      [
        check('mutates', (ev) => {
          (ev.payload as { quote: string }).quote = 'tampered';
          return { checkName: 'mutates', passed: true, reason: null };
        }),
        check('sees-original', (ev, snap) => ({
          checkName: 'sees-original',
          passed: (ev.payload as { quote: string }).quote === 'original' && Object.isFrozen(snap),
          reason: 'saw a changed value',
        })),
      ],
      ownEvidence,
      ownSnapshot,
      criterion,
    );
    expect(results[0]?.passed).toBe(false);
    expect(results[1]?.passed).toBe(true);
    expect(ownEvidence.payload).toEqual({ quote: 'original' });
  });

  it('passes a result only when the check returned passed: true (property)', async () => {
    const outcome = fc.oneof(
      fc.constant({ type: 'pass' as const }),
      fc.constant({ type: 'fail' as const }),
      fc.constant({ type: 'throw' as const }),
      fc.constant({ type: 'reject' as const }),
      fc.anything().map((value) => ({ type: 'raw' as const, value })),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(outcome, { minLength: 1, maxLength: 6 }), async (outcomes) => {
        const checks = outcomes.map((o, i) =>
          check(`check-${i}`, async () => {
            switch (o.type) {
              case 'pass':
                return { checkName: 'x', passed: true, reason: null };
              case 'fail':
                return { checkName: 'x', passed: false, reason: 'failed' };
              case 'throw':
                throw new Error('boom');
              case 'reject':
                return Promise.reject(new Error('boom'));
              case 'raw':
                return o.value as never;
            }
          }),
        );
        const results = await runChecks(checks, evidence, snapshot, criterion);
        expect(results.map((r) => r.checkName)).toEqual(checks.map((c) => c.name));
        results.forEach((result, i) => {
          const o = outcomes[i]!;
          const returnedPass =
            o.type === 'pass' ||
            (o.type === 'raw' &&
              o.value !== null &&
              typeof o.value === 'object' &&
              (o.value as { passed?: unknown }).passed === true);
          expect(result.passed).toBe(returnedPass);
          if (!result.passed) expect(typeof result.reason === 'string' && result.reason.length > 0).toBe(true);
        });
      }),
      { numRuns: 200 },
    );
  });
});
