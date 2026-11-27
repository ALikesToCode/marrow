import { err } from '@marrow/core';
import type { AppError, Id, JobEvent, Result } from '@marrow/core';
import { describeThrown } from '../plain-data';

/** Shared error results and argument checks for the storage adapters. */

export function conflict(jobId: Id, expectedSeq: number): Result<never, AppError> {
  return err({
    code: 'CONFLICT',
    message: `another change to job ${jobId} was saved first; the log no longer has ${expectedSeq} events`,
  });
}

export function jobNotFound(jobId: Id): Result<never, AppError> {
  return err({ code: 'JOB_NOT_FOUND', message: `no job has the id "${jobId}"` });
}

export function storageError(cause: unknown): Result<never, AppError> {
  return err({ code: 'STORAGE_ERROR', message: `storage failed: ${describeThrown(cause)}` });
}

/** Returns an error result when the append arguments are unusable, otherwise null. */
export function checkAppendArgs(
  events: readonly JobEvent[],
  expectedSeq: number,
): Result<never, AppError> | null {
  if (events.length === 0) {
    return err({ code: 'STORAGE_ERROR', message: 'a batch must contain at least one event' });
  }
  if (!Number.isSafeInteger(expectedSeq) || expectedSeq < 0) {
    return err({
      code: 'STORAGE_ERROR',
      message: `expectedSeq must be a whole number of zero or more, got ${String(expectedSeq)}`,
    });
  }
  return null;
}
