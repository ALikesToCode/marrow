import { ok } from '@marrow/core';
import type { AppError, Id, JobEvent, ListEntry, Result, StorageAdapter } from '@marrow/core';
import type { MetaStore } from '../meta-store';
import { jsonClone } from '../plain-data';
import { checkAppendArgs, conflict, jobNotFound, storageError } from './adapter-errors';

/**
 * In-memory storage for tests and quick demos. Everything lives in this process; nothing is
 * written to disk or sent anywhere.
 *
 * Events are copied through JSON on the way in and on the way out, so the adapter behaves like the
 * SQL adapters: a caller cannot change a stored event by keeping a reference to it.
 *
 * A batch is checked and appended within one synchronous step, so concurrent requests in the
 * same process cannot interleave inside it. A stale `expectedSeq`, or a last event other than
 * `expectedLastEventId`, returns `CONFLICT`.
 */
export class MemoryAdapter implements StorageAdapter, MetaStore {
  #logs = new Map<Id, JobEvent[]>();
  #meta = new Map<string, string>();

  async appendBatch(
    jobId: Id,
    events: JobEvent[],
    expectedSeq: number,
    expectedLastEventId?: Id | null,
  ): Promise<Result<void, AppError>> {
    const invalid = checkAppendArgs(events, expectedSeq);
    if (invalid !== null) return invalid;

    const log = this.#logs.get(jobId) ?? [];
    if (log.length !== expectedSeq) return conflict(jobId, expectedSeq);
    if (expectedLastEventId != null && log[expectedSeq - 1]?.id !== expectedLastEventId) {
      return conflict(jobId, expectedSeq);
    }

    let copies: JobEvent[];
    try {
      copies = events.map((event) => jsonClone(event));
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
    this.#logs.set(jobId, [...log, ...copies]);
    return ok(undefined);
  }

  async readEvents(jobId: Id): Promise<Result<JobEvent[], AppError>> {
    const log = this.#logs.get(jobId);
    if (log === undefined) return jobNotFound(jobId);
    return ok(log.map((event) => jsonClone(event)));
  }

  async listJobs(): Promise<Result<ListEntry[], AppError>> {
    const entries: ListEntry[] = [];
    for (const [id, log] of this.#logs) {
      const first = log[0];
      if (first !== undefined) entries.push({ id, createdAt: first.occurredAt });
    }
    entries.sort(compareListEntries);
    return ok(entries);
  }

  async clear(): Promise<Result<void, AppError>> {
    this.#logs.clear();
    return ok(undefined);
  }

  async setMeta(key: string, value: string): Promise<Result<void, AppError>> {
    this.#meta.set(key, value);
    return ok(undefined);
  }

  async getMeta(key: string): Promise<Result<string | null, AppError>> {
    return ok(this.#meta.get(key) ?? null);
  }
}

/** Oldest job first; ties broken by id. The SQL adapters use the same order. */
export function compareListEntries(a: ListEntry, b: ListEntry): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}
