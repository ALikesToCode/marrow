import type { Id, IsoTimestamp, Evidence, CheckResult, CriterionRule, Verdict } from './types';

interface BaseEvent {
  id: Id;
  occurredAt: IsoTimestamp;
}

export interface SpecCreatedEvent extends BaseEvent {
  kind: 'spec-created';
  jobId: Id;
  spec: { title: string; fields: Record<string, string | number | boolean> };
  /** `rule` is null for a criterion without one, and absent in a log written before rules. */
  criteria: Array<{ id: Id; wording: string; rule?: CriterionRule | null }>;
  /**
   * The person who wrote the done contract. Null for the app's seed data when it names no author;
   * absent in a log written before authors were recorded.
   */
  createdBy?: string | null;
}

export interface CriterionChangedEvent extends BaseEvent {
  kind: 'criterion-changed';
  jobId: Id;
  criterionId: Id;
  previousWording: string;
  newWording: string;
  /** The person who changed the wording. Absent in a log written before authors were recorded. */
  changedBy?: string;
}

export interface AgentRunStartedEvent extends BaseEvent {
  kind: 'agent-run-started';
  jobId: Id;
  /** Present when this run replaced one still marked running: that run's start time. */
  replacesRunStartedAt?: IsoTimestamp;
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
