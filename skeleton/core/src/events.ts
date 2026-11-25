import type { Id, IsoTimestamp, Evidence, CheckResult, Verdict } from './types';

interface BaseEvent {
  id: Id;
  occurredAt: IsoTimestamp;
}

export interface SpecCreatedEvent extends BaseEvent {
  kind: 'spec-created';
  jobId: Id;
  spec: { title: string; fields: Record<string, string | number | boolean> };
  criteria: Array<{ id: Id; wording: string }>;
}

export interface CriterionChangedEvent extends BaseEvent {
  kind: 'criterion-changed';
  jobId: Id;
  criterionId: Id;
  previousWording: string;
  newWording: string;
}

export interface AgentRunStartedEvent extends BaseEvent {
  kind: 'agent-run-started';
  jobId: Id;
}

export interface AgentRunCompletedEvent extends BaseEvent {
  kind: 'agent-run-completed';
  jobId: Id;
  error?: string;
}

export interface ClaimSubmittedEvent extends BaseEvent {
  kind: 'claim-submitted';
  jobId: Id;
  claimId: Id;
  criterionId: Id;
  criterionWording: string;
  submitterIdentity: string;
  evidence: Evidence;
  expectedChecks: string[];
}

export interface CheckResultRecordedEvent extends BaseEvent {
  kind: 'check-result-recorded';
  jobId: Id;
  claimId: Id;
  checkResult: CheckResult;
}

export interface VerdictRecordedEvent extends BaseEvent {
  kind: 'verdict-recorded';
  jobId: Id;
  claimId: Id;
  verdict: Verdict;
}

export type JobEvent =
  | SpecCreatedEvent
  | CriterionChangedEvent
  | AgentRunStartedEvent
  | AgentRunCompletedEvent
  | ClaimSubmittedEvent
  | CheckResultRecordedEvent
  | VerdictRecordedEvent;

export type EventKind = JobEvent['kind'];
