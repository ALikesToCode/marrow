import type { AppDefinition } from '@marrow/core';
import { dateMatchesQuote, onOrBeforeDueDate } from './checks/date-checks';
import { citesJobDeliverable, quoteInDeliverable } from './checks/deliverable-checks';
import { figuresAddUp, figuresMatchTable, sectionExists, totalIsQuoted } from './checks/figure-checks';
import { OFFICER_WORDING } from './labels';
import { ScriptedVettingAgent } from './runner';
import { AGENT_SCRIPT, SAMPLE_JOBS } from './sample';
import { sampleSeed } from './seed';

/** The vetting desk: a programme officer vets deliverables that an agent has read against a checklist. */

export const AGENT_IDENTITY = 'vetting-agent';
export const OFFICER_ROLE = 'officer';

export const vettingDesk: AppDefinition = {
  // The officer names the deliverable and its due date. Checks read both from here.
  specShape: [
    { name: 'deliverable', type: 'string', required: true },
    { name: 'deliverableCode', type: 'string', required: true },
    { name: 'dueDate', type: 'date', required: true },
  ],

  // Scripted demo agent: claims each criterion with quotes from sample/agent-script.json.
  agentRunner: new ScriptedVettingAgent(AGENT_SCRIPT, SAMPLE_JOBS),
  agentIdentity: AGENT_IDENTITY,

  // Checks can only reject. A claim that passes them all waits for the officer.
  evidenceKinds: {
    'quoted-passage': [citesJobDeliverable, quoteInDeliverable],
    'figure-sum': [citesJobDeliverable, sectionExists, figuresMatchTable, quoteInDeliverable, totalIsQuoted, figuresAddUp],
    'date-not-after': [citesJobDeliverable, quoteInDeliverable, dateMatchesQuote, onOrBeforeDueDate],
  },

  // Only an officer decides, never on their own claim. The agent's identity always acts with the
  // role "agent" (src/identity.ts), so it can never decide a claim.
  gatePolicy: { allowedRoles: [OFFICER_ROLE], allowSelfReview: false },

  labels: {
    jobListTitle: 'Deliverables to vet',
    jobDetailTitle: 'Deliverable',
    reviewQueueTitle: 'Claims waiting for your decision',
    claimSubmittedLabel: 'Checks running',
    claimAcceptedLabel: 'Accepted',
    claimReturnedLabel: 'Returned',
    noPendingReviews: 'No claims are waiting for a decision. Run the agent on a deliverable first.',
    ...OFFICER_WORDING,
  },

  seedDefinition: sampleSeed(AGENT_IDENTITY),
};
