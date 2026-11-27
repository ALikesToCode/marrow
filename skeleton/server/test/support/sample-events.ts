import type { JobEvent } from '@marrow/core';

/**
 * Invented events for adapter tests. Adapters store events as opaque records, so these only need
 * the right shape, not a meaningful history.
 */
export function sampleEvents(jobId: string, count: number, startAt = 0): JobEvent[] {
  const events: JobEvent[] = [];
  for (let i = startAt; i < startAt + count; i++) events.push(sampleEvent(jobId, i));
  return events;
}

export function sampleEvent(jobId: string, n: number): JobEvent {
  const occurredAt = new Date(Date.UTC(2026, 10, 1, 9, 0, n)).toISOString();
  const id = `${jobId}-event-${n}`;
  switch (n % 4) {
    case 0:
      return {
        kind: 'spec-created',
        id,
        occurredAt,
        jobId,
        spec: { title: `Sample job ${jobId} — résumé ✓`, fields: { pages: 12, urgent: false } },
        criteria: [{ id: 'c1', wording: 'The report has a summary section.' }],
      };
    case 1:
      return {
        kind: 'claim-submitted',
        id,
        occurredAt,
        jobId,
        claimId: `claim-${n}`,
        criterionId: 'c1',
        criterionWording: 'The report has a summary section.',
        submitterIdentity: 'sample-agent',
        evidence: { evidenceKind: 'quoted-passage', payload: { quote: 'Summary: "fine"\nline two', nested: [1, null, true] } },
        expectedChecks: ['quote-present'],
      };
    case 2:
      return {
        kind: 'check-result-recorded',
        id,
        occurredAt,
        jobId,
        claimId: `claim-${n - 1}`,
        checkResult: { checkName: 'quote-present', passed: false, reason: 'The quote is not in the document.' },
      };
    default:
      return { kind: 'agent-run-completed', id, occurredAt, jobId };
  }
}
