import type { ReactNode } from 'react';
import type { Claim, Criterion, Evidence, JobState } from '@marrow/core';

// The UI shares core's types instead of copying them. These are type-only
// imports, so no core code ends up in the browser bundle.
export type {
  ActingIdentity,
  AppError,
  CheckResult,
  Claim,
  ClaimInput,
  ClaimStatus,
  Criterion,
  CriterionInput,
  CriterionRule,
  ErrorCode,
  Evidence,
  GatePolicy,
  Id,
  IsoTimestamp,
  JobSpec,
  JobState,
  JobStatus,
  ListEntry,
  Verdict,
} from '@marrow/core';

/** A verdict decision a reviewer can record. */
export type Decision = 'accept' | 'return';

/**
 * The state of data a screen shows. `previous` on the error variant holds the
 * last good data, so a failed poll does not wipe the screen or a reason the
 * reviewer is typing.
 */
export type FetchState<T> =
  | { status: 'loading' }
  | { status: 'ok'; data: T; lastUpdatedAt: Date }
  | { status: 'empty'; lastUpdatedAt: Date }
  | {
      status: 'error';
      message: string;
      retry: () => void;
      previous?: { data: T; lastUpdatedAt: Date };
    };

/** What a data hook returns: the fetch state plus a way to fetch again now. */
export type FetchResult<T> = FetchState<T> & {
  /** Fetch immediately. Resolves when the new state is set. */
  refetch: () => Promise<void>;
};

/** One claim in the review queue, with the criterion it is for. */
export interface QueuedClaim {
  criterion: Criterion;
  claim: Claim;
}

/** One job in the review queue: the job and its claims awaiting review. */
/**
 * One row of the job list: a job read in full, or one whose state could not be read, with the
 * server's message. One unreadable job does not hide the others.
 */
export type JobRow =
  | { kind: 'job'; id: string; job: JobState }
  | { kind: 'unreadable'; id: string; createdAt: string; message: string };

export interface ReviewQueueEntry {
  job: JobState;
  awaiting: QueuedClaim[];
}

/** Renders one evidence kind. Apps register these per evidence kind. */
export type EvidenceRenderer = (evidence: Evidence) => ReactNode;

/** Evidence renderers keyed by evidence kind. */
export type EvidenceRenderers = Readonly<Record<string, EvidenceRenderer>>;
