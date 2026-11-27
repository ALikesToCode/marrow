import type { AppDefinition } from '@marrow/core';
import { dateMatchesDocument, onOrBeforeDueDate } from './checks/date-checks';
import { citesJobDeliverable, quoteInDeliverable } from './checks/deliverable-checks';
import { figuresAddUp, figuresMatchTable, sectionExists, totalIsStated } from './checks/figure-checks';
import { RULE_PARAMS, criterionHasRule } from './checks/rule';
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

  // Scripted demo agent: claims each criterion with the evidence kind its rule names and the
  // evidence in sample/agent-script.json.
  agentRunner: new ScriptedVettingAgent(AGENT_SCRIPT, SAMPLE_JOBS),
  agentIdentity: AGENT_IDENTITY,

  // The officer gives each criterion a rule: one of these kinds, and where the checks look.
  // Checks can only reject. A claim that passes them all waits for the officer.
  evidenceKinds: {
    'quoted-passage': [criterionHasRule, citesJobDeliverable, quoteInDeliverable],
    'figure-sum': [criterionHasRule, citesJobDeliverable, sectionExists, figuresMatchTable, totalIsStated, figuresAddUp],
    'date-not-after': [criterionHasRule, citesJobDeliverable, dateMatchesDocument, onOrBeforeDueDate],
  },

  // The params each kind's rule takes. A job whose rule gives another param, leaves out a required
  // one or gives one that is not text is refused when it is created.
  ruleParams: { ...RULE_PARAMS },

  // Only an officer decides, never on their own claim, and only an officer writes or rewords a
  // checklist or resets the demo. The skeleton refuses all of these to the agent's identity, whatever
  // role it names; src/identity.ts also gives that identity the role "agent".
  gatePolicy: { allowedRoles: [OFFICER_ROLE], allowSelfReview: false },

  labels: {
    jobListTitle: 'Deliverables to vet',
    jobDetailTitle: 'Deliverable',
    reviewQueueTitle: 'Claims waiting for the officer',
    claimSubmittedLabel: 'Checks running',
    claimAcceptedLabel: 'Accepted',
    claimReturnedLabel: 'Returned',
    noPendingReviews: 'No claims are waiting for a decision. Run the agent on a deliverable first.',
    ...OFFICER_WORDING,
  },

  seedDefinition: sampleSeed(AGENT_IDENTITY),
};
