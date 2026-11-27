import { ok } from '@marrow/core';
import type { AppError, Id, JobEvent, ListEntry, Result, StorageAdapter } from '@marrow/core';
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';
import type { MetaStore } from '../meta-store';
import { checkAppendArgs, conflict, jobNotFound, storageError } from './adapter-errors';
import {
  SCHEMA_SQL,
  SQL,
  eventRow,
  guardedRow,
  isSequenceGuardFailure,
  isUniqueViolation,
  parsePayload,
} from './sql-shared';

export { SCHEMA_SQL, SCHEMA_STATEMENTS } from './sql-shared';

const MINIMUM_NODE = { major: 22, minor: 5 } as const;

/**
 * Throws a clear start-up error when this Node version has no `node:sqlite` (added in 22.5).
 * Exported so the guard can be tested with any version string.
 */
export function assertSqliteSupported(nodeVersion: string = process.versions.node): void {
  const [major = 0, minor = 0] = nodeVersion.split('.').map((part) => Number.parseInt(part, 10));
  const supported =
    major > MINIMUM_NODE.major || (major === MINIMUM_NODE.major && minor >= MINIMUM_NODE.minor);
  if (!supported) {
    throw new Error(
      `The SQLite adapter needs Node ${MINIMUM_NODE.major}.${MINIMUM_NODE.minor} or later, ` +
        `because it uses the built-in node:sqlite module. This is Node ${nodeVersion}. ` +
        'Upgrade Node, or use the in-memory adapter.',
    );
  }
}

type SqliteModule = typeof import('node:sqlite');

/** Loads `node:sqlite` at run time, so the version guard runs before anything fails to load. */
function loadSqlite(): SqliteModule {
  assertSqliteSupported();
  const loaded = process.getBuiltinModule('node:sqlite') as SqliteModule | undefined;
  if (loaded === undefined) {
    throw new Error(
      'The SQLite adapter could not load node:sqlite. On Node 22.5 to 22.12, start Node with ' +
        '--experimental-sqlite, or upgrade to Node 22.13 or later.',
    );
  }
  return loaded;
}

/**
 * Local storage in a SQLite database file, through Node's built-in `node:sqlite`.
 * Each event is one row: job id, sequence number, event kind, JSON payload and timestamp.
 *
 * `appendBatch` runs inside one transaction, so a batch is written completely or not at all.
 * Its first insert carries the same sequence guard as the D1 adapter (`SQL.guardedInsertEvent`):
 * unless the log holds exactly `expectedSeq` events ending with `expectedLastEventId`, the batch
 * is rolled back and `CONFLICT` returned. So a log never has gaps, and a write read before a demo
 * reset is not appended to the log that replaced it.
 *
 * Methods never throw; failures come back as `STORAGE_ERROR`. The constructor throws when the
 * database cannot be opened, which stops start-up with the reason.
 */
export class SqliteAdapter implements StorageAdapter, MetaStore {
  readonly #db: DatabaseSync;
  readonly #insert: StatementSync;
  readonly #guardedInsert: StatementSync;
  readonly #read: StatementSync;
  readonly #list: StatementSync;
  readonly #clear: StatementSync;
  readonly #setMeta: StatementSync;
  readonly #getMeta: StatementSync;

  /** @param path a database file path, or ":memory:" for a throwaway database */
  constructor(path: string) {
    const sqlite = loadSqlite();
    this.#db = new sqlite.DatabaseSync(path);
    this.#db.exec(SCHEMA_SQL);
    this.#insert = this.#db.prepare(SQL.insertEvent);
    this.#guardedInsert = this.#db.prepare(SQL.guardedInsertEvent);
    this.#read = this.#db.prepare(SQL.readEvents);
    this.#list = this.#db.prepare(SQL.listJobs);
    this.#clear = this.#db.prepare(SQL.clearEvents);
    this.#setMeta = this.#db.prepare(SQL.setMeta);
    this.#getMeta = this.#db.prepare(SQL.getMeta);
  }

  async appendBatch(
    jobId: Id,
    events: JobEvent[],
    expectedSeq: number,
    expectedLastEventId?: Id | null,
  ): Promise<Result<void, AppError>> {
    const invalid = checkAppendArgs(events, expectedSeq);
    if (invalid !== null) return invalid;

    let rows: ReturnType<typeof eventRow>[];
    try {
      rows = events.map((event, i) => eventRow(jobId, expectedSeq + i, event));
    } catch (thrown: unknown) {
      return storageError(thrown);
    }

    try {
      this.#db.exec('BEGIN IMMEDIATE');
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
    try {
      for (const [i, row] of rows.entries()) {
        if (i === 0) this.#guardedInsert.run(...(guardedRow(row, expectedLastEventId ?? null) as SQLInputValue[]));
        else this.#insert.run(...row);
      }
      this.#db.exec('COMMIT');
      return ok(undefined);
    } catch (thrown: unknown) {
      this.#rollback();
      return isUniqueViolation(thrown) || isSequenceGuardFailure(thrown)
        ? conflict(jobId, expectedSeq)
        : storageError(thrown);
    }
  }

  async readEvents(jobId: Id): Promise<Result<JobEvent[], AppError>> {
    try {
      const rows = this.#read.all(jobId);
      if (rows.length === 0) return jobNotFound(jobId);
      const events: JobEvent[] = [];
      for (const row of rows) {
        const parsed = parsePayload(row['payload'], jobId);
        if (!parsed.ok) return parsed;
        events.push(parsed.value);
      }
      return ok(events);
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  async listJobs(): Promise<Result<ListEntry[], AppError>> {
    try {
      return ok(
        this.#list.all().map((row) => ({
          id: String(row['job_id']),
          createdAt: String(row['occurred_at']),
        })),
      );
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  async clear(): Promise<Result<void, AppError>> {
    try {
      this.#clear.run();
      return ok(undefined);
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  async setMeta(key: string, value: string): Promise<Result<void, AppError>> {
    try {
      this.#setMeta.run(key, value);
      return ok(undefined);
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  async getMeta(key: string): Promise<Result<string | null, AppError>> {
    try {
      const row = this.#getMeta.get(key);
      return ok(row === undefined ? null : String(row['value']));
    } catch (thrown: unknown) {
      return storageError(thrown);
    }
  }

  /** Closes the database. Later calls return `STORAGE_ERROR`. */
  close(): void {
    this.#db.close();
  }

  #rollback(): void {
    try {
      this.#db.exec('ROLLBACK');
    } catch {
      // No transaction is open any more; nothing to undo.
    }
  }
}
