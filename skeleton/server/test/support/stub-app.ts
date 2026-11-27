import { REQUIRED_LABEL_KEYS, ScriptedRunner } from '@marrow/core';
import type { AgentRunner, AppDefinition, Check, Evidence, SeedDefinition } from '@marrow/core';

/**
 * A small invented app for server tests: one evidence kind with two checks.
 * - "quote-present": the payload has a non-empty `quote` string (synchronous).
 * - "quote-not-flagged": the quote does not contain the word FALSE (asynchronous).
 * Evidence with a quote such as "FALSE: ..." therefore fails one check and passes the other.
 */

export const AGENT_IDENTITY = 'scripted-agent';
export const REVIEWER = { identity: 'officer-a', role: 'reviewer' } as const;
export const OTHER_REVIEWER = { identity: 'officer-b', role: 'reviewer' } as const;
export const VIEWER = { identity: 'clerk-c', role: 'viewer' } as const;

export const quotePresent: Check = {
  name: 'quote-present',
  run: (evidence) => {
    const quote = (evidence.payload as { quote?: unknown } | null)?.quote;
    return typeof quote === 'string' && quote.trim() !== ''
      ? { checkName: 'quote-present', passed: true, reason: null }
      : { checkName: 'quote-present', passed: false, reason: 'The evidence has no quote.' };
  },
};

export const quoteNotFlagged: Check = {
  name: 'quote-not-flagged',
  run: async (evidence) => {
    await Promise.resolve();
    const quote = String((evidence.payload as { quote?: unknown } | null)?.quote ?? '');
    return quote.includes('FALSE')
      ? { checkName: 'quote-not-flagged', passed: false, reason: 'The quote is not in the document.' }
      : { checkName: 'quote-not-flagged', passed: true, reason: null };
  },
};

export function goodEvidence(quote = 'Section 2 lists twelve invented sessions.'): Evidence {
  return { evidenceKind: 'quoted-passage', payload: { quote } };
}

export function falseEvidence(): Evidence {
  return { evidenceKind: 'quoted-passage', payload: { quote: 'FALSE: a passage the report does not contain.' } };
}

export const SEED_JOB_ID = 'seed-report-1';

export function stubSeed(): SeedDefinition {
  return {
    jobs: [
      {
        id: SEED_JOB_ID,
        spec: { title: 'Invented monthly report', fields: { programme: 'Sample programme' } },
        criteria: [
          { id: 'seed-c1', wording: 'The report has a summary section.' },
          { id: 'seed-c2', wording: 'The report lists every session.' },
        ],
        claims: [
          {
            criterionId: 'seed-c1',
            criterionWording: 'The report has a summary section.',
            submitterIdentity: AGENT_IDENTITY,
            evidence: falseEvidence(),
          },
        ],
      },
    ],
  };
}

export function labels(): Record<string, string> {
  return Object.fromEntries(REQUIRED_LABEL_KEYS.map((key) => [key, `Label for ${key}`]));
}

/** A scripted runner that returns good evidence for every criterion. */
export function goodRunner(): AgentRunner {
  return {
    run: async (snapshot) =>
      new ScriptedRunner(
        Object.fromEntries(snapshot.criteria.map((criterion) => [criterion.id, goodEvidence()])),
      ).run(snapshot),
  };
}

export function stubApp(overrides: Partial<AppDefinition> = {}): AppDefinition {
  return {
    specShape: [
      { name: 'programme', type: 'string', required: true },
      { name: 'pages', type: 'number', required: false },
      { name: 'dueDate', type: 'date', required: false },
      { name: 'urgent', type: 'boolean', required: false },
    ],
    agentRunner: goodRunner(),
    agentIdentity: AGENT_IDENTITY,
    evidenceKinds: { 'quoted-passage': [quotePresent, quoteNotFlagged] },
    gatePolicy: { allowedRoles: ['reviewer'], allowSelfReview: false },
    labels: labels(),
    seedDefinition: stubSeed(),
    ...overrides,
  };
}
