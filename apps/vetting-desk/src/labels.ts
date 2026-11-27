/**
 * Officer wording for the shared screens, beyond the screen titles in app.ts. Names for spec
 * fields, checks and evidence kinds use the `field.`, `check.` and `evidenceKind.` keys.
 */
export const OFFICER_WORDING: Readonly<Record<string, string>> = {
  claimRejectedByCheckLabel: 'Turned away by a check',
  claimAwaitingReviewLabel: 'Waiting for the officer',
  claimRetiredLabel: 'Retired (the criterion was reworded)',
  criterionNoClaimLabel: 'No claim yet',
  noClaimsForCriterion: 'The agent has made no claim for this criterion.',

  jobDraftLabel: 'Not vetted yet',
  jobRunningLabel: 'Agent reading',
  jobInReviewLabel: 'In review',
  jobDoneLabel: 'Signed off',

  specHeading: 'What is being vetted',
  criteriaHeading: 'Checklist',
  runHeading: 'Agent run',
  runNotStarted: 'The agent has not read this deliverable yet.',
  runInProgress: 'The agent is reading the deliverable. This page updates on its own.',
  lastRunErrorLabel: 'The last agent run stopped:',
  startRunButton: 'Run the agent',
  startingRun: 'The agent is reading the deliverable…',

  returnReasonHint: 'Say what is missing or wrong, so the claim can be fixed and made again.',
  verdictLegend: 'Your decision',
  openClaimLink: 'Open this claim with the rest of the checklist',

  'field.deliverable': 'Deliverable file',
  'field.deliverableCode': 'Deliverable code',
  'field.dueDate': 'Due date',

  ruleAnyEvidenceKind: 'None, so every claim on this item is turned away',

  'evidenceKind.quoted-passage': 'Quoted passage',
  'evidenceKind.figure-sum': 'Figures and their total',
  'evidenceKind.date-not-after': 'Date against the due date',

  'check.criterion-has-rule': 'The item has a rule for this evidence',
  'check.cites-job-deliverable': 'Cites the deliverable in the job spec',
  'check.quote-in-deliverable': 'Quote is in the deliverable',
  'check.section-exists': 'Section exists',
  'check.figures-match-table': 'Figures match the table',
  'check.total-is-quoted': 'Total is the one quoted',
  'check.figures-add-up': 'Figures add up to the total',
  'check.date-matches-quote': 'Date is the one quoted',
  'check.on-or-before-due-date': 'Date is on or before the due date',
};
