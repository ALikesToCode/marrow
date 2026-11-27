import { describe, it, expect } from 'vitest';
import { ScriptedRunner } from '../src/scripted-runner';
import { ok, err } from '../src/result';
import type { JobState, Evidence } from '../src/types';
import { applyEvent, EMPTY_STATE } from '../src/replay';
import type { JobEvent, SpecCreatedEvent } from '../src/events';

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
