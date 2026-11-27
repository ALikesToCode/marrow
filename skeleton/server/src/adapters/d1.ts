import { ok } from '@marrow/core';
import type { AppError, Id, JobEvent, ListEntry, Result, StorageAdapter } from '@marrow/core';
import type { MetaStore } from '../meta-store';
import { checkAppendArgs, conflict, jobNotFound, storageError } from './adapter-errors';
import {
  SCHEMA_STATEMENTS,
  SQL,
  eventRow,
  guardedRow,
  isSequenceGuardFailure,
  isUniqueViolation,
  parsePayload,
} from './sql-shared';

export { SCHEMA_SQL, SCHEMA_STATEMENTS } from './sql-shared';

/**
 * The part of the Cloudflare D1 binding this adapter uses. A Worker's `env.DB` (`D1Database`)
 * satisfies it, and so does the test fake. Declaring it here keeps `@cloudflare/workers-types`
 * out of the server's dependencies.
 */
export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch(statements: D1PreparedStatementLike[]): Promise<unknown[]>;
}

/**
 * Hosted storage in Cloudflare D1, with the same tables and rows as the SQLite adapter.
 *
 * `appendBatch` sends all inserts in one `db.batch([...])` call. D1 runs a batch as one SQL
 * transaction, so a batch is written completely or not at all. The first insert carries the
 * sequence guard (`SQL.guardedInsertEvent`): unless the log holds exactly `expectedSeq` events
 * ending with `expectedLastEventId`, it fails and the batch rolls back, returned as `CONFLICT`.
 * The check is part of the batch, so nothing can land between the check and the write, and a
 * demo reset that races a request can neither leave a gap nor take a stale write.
 *
 * The tables are created on first use with `CREATE TABLE IF NOT EXISTS`. Methods never throw;
 * failures come back as `STORAGE_ERROR`.
 */
export class D1Adapter implements StorageAdapter, MetaStore {
  readonly #db: D1DatabaseLike;
  #schemaReady: Promise<Result<void, AppError>> | null = null;

  constructor(db: D1DatabaseLike) {
    this.#db = db;
  }

  async appendBatch(
    jobId: Id,
    events: JobEvent[],
    expectedSeq: number,
    expectedLastEventId?: Id | null,
  ): Promise<Result<void, AppError>> {
    const invalid = checkAppendArgs(events, expectedSeq);
    if (invalid !== null) return invalid;
    const ready = await this.#ensureSchema();
    if (!ready.ok) return ready;

    try {
      const rows = events.map((event, i) => eventRow(jobId, expectedSeq + i, event));
      const guarded = this.#db.prepare(SQL.guardedInsertEvent);
      const insert = this.#db.prepare(SQL.insertEvent);
      await this.#db.batch(
        rows.map((row, i) =>
          i === 0 ? guarded.bind(...guardedRow(row, expectedLastEventId ?? null)) : insert.bind(...row),
        ),
      );
      return ok(undefined);
    } catch (thrown: unknown) {
      return isUniqueViolation(thrown) || isSequenceGuardFailure(thrown)
        ? conflict(jobId, expectedSeq)
        : storageError(thrown);
    }
  }

  async readEvents(jobId: Id): Promise<Result<JobEvent[], AppError>> {
    const ready = await this.#ensureSchema();
    if (!ready.ok) return ready;
    try {
      const { results } = await this.#db
        .prepare(SQL.readEvents)
        .bind(jobId)
        .all<{ payload: unknown }>();
      if (results.length === 0) return jobNotFound(jobId);
      const events: JobEvent[] = [];
      for (const row of results) {
        const parsed = parsePayload(row.payload, jobId);
        if (!parsed.ok) return parsed;
        events.push(parsed.value);
      }
      return ok(events);
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  async listJobs(): Promise<Result<ListEntry[], AppError>> {
    const ready = await this.#ensureSchema();
    if (!ready.ok) return ready;
    try {
      const { results } = await this.#db
        .prepare(SQL.listJobs)
        .all<{ job_id: unknown; occurred_at: unknown }>();
      return ok(
        results.map((row) => ({ id: String(row.job_id), createdAt: String(row.occurred_at) })),
      );
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  async clear(): Promise<Result<void, AppError>> {
    const ready = await this.#ensureSchema();
    if (!ready.ok) return ready;
    try {
      await this.#db.prepare(SQL.clearEvents).run();
      return ok(undefined);
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  async setMeta(key: string, value: string): Promise<Result<void, AppError>> {
    const ready = await this.#ensureSchema();
    if (!ready.ok) return ready;
    try {
      await this.#db.prepare(SQL.setMeta).bind(key, value).run();
      return ok(undefined);
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  async getMeta(key: string): Promise<Result<string | null, AppError>> {
    const ready = await this.#ensureSchema();
    if (!ready.ok) return ready;
    try {
      const row = await this.#db.prepare(SQL.getMeta).bind(key).first<{ value: unknown }>();
      return ok(row === null ? null : String(row.value));
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  /** Creates the tables once per adapter. A failed attempt is retried on the next call. */
  #ensureSchema(): Promise<Result<void, AppError>> {
    if (this.#schemaReady === null) {
      const attempt = this.#createSchema();
      this.#schemaReady = attempt;
      void attempt.then((result) => {
        if (!result.ok && this.#schemaReady === attempt) this.#schemaReady = null;
      });
    }
    return this.#schemaReady;
  }

  async #createSchema(): Promise<Result<void, AppError>> {
    try {
      for (const statement of SCHEMA_STATEMENTS) {
        await this.#db.prepare(statement).run();
      }
      return ok(undefined);
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }
}
