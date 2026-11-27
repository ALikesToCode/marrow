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
  replaceRunHint:
    'If the agent seems stuck, you can run it again in its place. The server allows that only once the run has gone on longer than its time limit; until then it refuses and says what the limit is.',
  replaceRunButton: 'Run the agent again',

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
  'check.quote-in-deliverable': 'Quote is text in the deliverable, not a table row, within one section',
  'check.section-exists': 'The section the rule names exists',
  'check.figures-match-table': 'Figures are the column the rule names',
  'check.total-is-stated': 'Total is the one the deliverable states',
  'check.figures-add-up': "The deliverable's column adds up to its stated total",
  'check.date-matches-document': 'Date is the one written after the label the rule names',
  'check.on-or-before-due-date': "The deliverable's date is on or before the due date",
};
