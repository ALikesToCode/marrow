import { createContext, type ReactNode } from 'react';

/**
 * Default wording for every string the shared screens show. Apps replace any
 * of them through `LabelsProvider`, usually by passing `AppDefinition.labels`.
 * The defaults use only skeleton words (job, criterion, claim, evidence,
 * check, verdict), never words from one app.
 *
 * Templates use `{name}` placeholders.
 */
export const DEFAULT_LABELS = {
  // Screen titles and messages. These keys are also required by core.
  jobListTitle: 'Jobs',
  jobDetailTitle: 'Job',
  reviewQueueTitle: 'Review queue',
  noPendingReviews: 'Nothing to review.',

  // Claim status. claimSubmittedLabel, claimAcceptedLabel and claimReturnedLabel are required by core.
  claimSubmittedLabel: 'Submitted',
  claimRejectedByCheckLabel: 'Rejected by a check',
  claimAwaitingReviewLabel: 'Awaiting review',
  claimAcceptedLabel: 'Accepted',
  claimReturnedLabel: 'Returned',
  claimRetiredLabel: 'Retired (criterion changed)',
  criterionNoClaimLabel: 'No claim yet',

  // Job status
  jobDraftLabel: 'Draft',
  jobRunningLabel: 'Agent running',
  jobInReviewLabel: 'In review',
  jobDoneLabel: 'Done',

  // Shared states
  loadingLabel: 'Loading…',
  tryAgainLabel: 'Try again',
  lastUpdatedLabel: 'Last updated:',

  // Job list
  noJobs: 'No jobs yet.',
  jobIdColumn: 'ID',
  jobTitleColumn: 'Title',
  jobStatusColumn: 'Status',
  jobUnreadable: 'This job could not be loaded: {message}',

  // Job detail
  jobIdLabel: 'Job ID',
  createdByLabel: 'Written by',
  authorNotRecorded: 'Not recorded',
  criterionChangedByLabel: 'Wording changed by',
  ruleEvidenceKindLabel: 'Evidence required',
  ruleAnyEvidenceKind: 'Any kind this app accepts',
  ruleParamsLabel: 'Rule parameters',
  statusLabel: 'Status',
  specHeading: 'Task spec',
  criteriaHeading: 'Criteria',
  noCriteria: 'This job has no criteria.',
  noClaimsForCriterion: 'No claim has been submitted for this criterion.',
  overviewHeading: 'Where each criterion stands',
  overviewFailedChecks: 'Failed:',
  runHeading: 'Agent run',
  runNotStarted: 'No agent run yet.',
  runStartedAtLabel: 'Started',
  runCompletedAtLabel: 'Finished',
  runInProgress: 'The agent is running. This page updates on its own.',
  lastRunErrorLabel: 'The last agent run failed:',
  startRunButton: 'Start agent run',
  startingRun: 'Starting the agent run…',
  replaceRunHint:
    'If the run seems stuck, you can start a new one in its place. The server allows that only once the run has gone on longer than its time limit; until then it refuses and says what the limit is.',
  replaceRunButton: 'Start a new run',

  // Claim row
  claimHeading: 'Claim {id}',
  submittedByLabel: 'Submitted by',
  submittedAtLabel: 'Submitted at',
  evidenceHeading: 'Evidence',
  evidenceKindLabel: 'Evidence kind',
  evidenceRendererFailed:
    'This evidence could not be shown in its usual form, so the raw data is shown instead.',
  noPayload: 'No evidence data.',
  checksHeading: 'Checks',
  checkPassed: 'Passed',
  checkFailed: 'Failed',
  checkNotRecorded: 'No result yet',
  noChecks: 'No checks recorded.',
  verdictHeading: 'Verdict',
  decisionLabel: 'Decision',
  verdictAccepted: 'Accepted',
  verdictReturned: 'Returned',
  reviewerLabel: 'Reviewer',
  recordedAtLabel: 'Recorded at',
  reasonLabel: 'Reason',
  noReasonGiven: 'No reason given.',
  selfReviewedLabel: 'Self-reviewed',
  selfReviewedNote: 'The reviewer is the same identity that submitted this evidence.',
  retiredNote:
    'This claim no longer counts, because the criterion was reworded after it was submitted. It was made against this wording:',

  // Verdict form
  verdictLegend: 'Your verdict',
  acceptButton: 'Accept',
  returnButton: 'Return',
  acceptReasonLabel: 'Reason for accepting (optional)',
  returnReasonLabel: 'Reason for returning (required)',
  returnReasonHint: 'Say what is wrong, so the work can be fixed and claimed again.',
  reasonCounter: '{count} of {max} characters',
  recordAcceptButton: 'Record accept',
  recordReturnButton: 'Record return',
  recordingVerdict: 'Recording the verdict…',
  verdictRecorded: 'Verdict recorded.',

  // Review queue
  awaitingCountOne: '{count} claim awaiting review',
  awaitingCountOther: '{count} claims awaiting review',
  openClaimLink: 'Open this claim on the job page',

  // Acting as
  actingAsLegend: 'Acting as',
  actingAsCurrent: 'Requests are sent as {identity}, role {role}.',
  actingAsNoIdentity: '(no identity)',
  identityFieldLabel: 'Identity',
  roleFieldLabel: 'Role',
  roleNotAllowed: '{role} (cannot record verdicts)',
} as const;

export type UiLabelKey = keyof typeof DEFAULT_LABELS;
export type UiLabels = { readonly [K in UiLabelKey]: string };

/** Labels an app supplies. Any key it leaves out falls back to DEFAULT_LABELS. */
export const LabelsContext = createContext<Readonly<Record<string, string>>>({});

export interface LabelsProviderProps {
  labels: Readonly<Record<string, string>>;
  children?: ReactNode;
}

export function LabelsProvider({ labels, children }: LabelsProviderProps) {
  return <LabelsContext.Provider value={labels}>{children}</LabelsContext.Provider>;
}
