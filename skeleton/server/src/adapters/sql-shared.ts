import { err, ok } from '@marrow/core';
import type { AppError, JobEvent, Result } from '@marrow/core';

/**
 * Schema and SQL shared by the SQLite and D1 adapters. This module imports nothing from Node or
 * Cloudflare, so either adapter can use it.
 *
 * `PRIMARY KEY (job_id, seq)` is the conflict-detection key: two writers that read the same log
 * length try to insert the same `seq`, and the second insert fails.
 */
export const SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS events (
  job_id      TEXT    NOT NULL,
  seq         INTEGER NOT NULL,
  kind        TEXT    NOT NULL,
  payload     TEXT    NOT NULL,
  occurred_at TEXT    NOT NULL,
  PRIMARY KEY (job_id, seq)
)`,
  `CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`,
];

/** The whole schema as one script, for `exec`-style APIs and migration files. */
export const SCHEMA_SQL = SCHEMA_STATEMENTS.map((statement) => `${statement};`).join('\n');

export const SQL = {
  insertEvent:
    'INSERT INTO events (job_id, seq, kind, payload, occurred_at) VALUES (?, ?, ?, ?, ?)',
  /**
   * The first insert of a batch, guarded: its `seq` is NULL, which `NOT NULL` refuses, unless the
   * log holds exactly `expectedSeq` events and the last has the expected id (or none is given).
   * The guard runs inside the insert, so a batch checks the log in the same transaction that
   * writes it. Values: jobId, jobId, expectedSeq, lastEventId, jobId, expectedSeq - 1,
   * lastEventId, seq, kind, payload, occurredAt.
   */
  guardedInsertEvent: `INSERT INTO events (job_id, seq, kind, payload, occurred_at)
SELECT ?, CASE WHEN (SELECT COUNT(*) FROM events WHERE job_id = ?) = ?
  AND (? IS NULL OR (SELECT json_extract(payload, '$.id') FROM events WHERE job_id = ? AND seq = ?) = ?)
  THEN ? END, ?, ?, ?`,
  readEvents: 'SELECT payload FROM events WHERE job_id = ? ORDER BY seq ASC',
  listJobs:
    'SELECT job_id, occurred_at FROM events WHERE seq = 0 ORDER BY occurred_at ASC, job_id ASC',
  clearEvents: 'DELETE FROM events',
  setMeta: 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)',
  getMeta: 'SELECT value FROM meta WHERE key = ?',
} as const;

/** The values for `SQL.guardedInsertEvent`, from the first row of a batch. */
export function guardedRow(
  row: [string, number, string, string, string],
  expectedLastEventId: string | null,
): unknown[] {
  const [jobId, seq, kind, payload, occurredAt] = row;
  return [jobId, jobId, seq, expectedLastEventId, jobId, seq - 1, expectedLastEventId, seq, kind, payload, occurredAt];
}

/**
 * True when a thrown error is the guard of `SQL.guardedInsertEvent` refusing the batch: the log
 * changed since it was read. node:sqlite and D1 both report "NOT NULL constraint failed: events.seq".
 */
export function isSequenceGuardFailure(thrown: unknown): boolean {
  for (let current: unknown = thrown, depth = 0; current != null && depth < 4; depth++) {
    const message = typeof current === 'string' ? current : (current as { message?: unknown }).message;
    if (typeof message === 'string' && message.includes('NOT NULL constraint failed: events.seq')) return true;
    if (typeof current !== 'object') return false;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** The column values for one event row, in `SQL.insertEvent` order. */
export function eventRow(
  jobId: string,
  seq: number,
  event: JobEvent,
): [string, number, string, string, string] {
  return [jobId, seq, event.kind, JSON.stringify(event), event.occurredAt];
}

export function parsePayload(payload: unknown, jobId: string): Result<JobEvent, AppError> {
  if (typeof payload !== 'string') {
    return err({ code: 'STORAGE_ERROR', message: `an event row for job ${jobId} has no payload` });
  }
  try {
    return ok(JSON.parse(payload) as JobEvent);
  } catch {
    return err({
      code: 'STORAGE_ERROR',
      message: `an event row for job ${jobId} holds a payload that is not valid JSON`,
    });
  }
}

const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
const SQLITE_CONSTRAINT_UNIQUE = 2067;

/**
 * True when a thrown error is a uniqueness violation. `node:sqlite` sets `errcode` to the extended
 * SQLite result code. D1 throws an `Error` whose message reads
 * "D1_ERROR: UNIQUE constraint failed: ...", sometimes with the original error as `cause`.
 */
export function isUniqueViolation(thrown: unknown): boolean {
  for (let current: unknown = thrown, depth = 0; current != null && depth < 4; depth++) {
    if (typeof current !== 'object') {
      return typeof current === 'string' && current.includes('UNIQUE constraint failed');
    }
    const candidate = current as { errcode?: unknown; message?: unknown; cause?: unknown };
    if (
      candidate.errcode === SQLITE_CONSTRAINT_PRIMARYKEY ||
      candidate.errcode === SQLITE_CONSTRAINT_UNIQUE
    ) {
      return true;
    }
    if (typeof candidate.message === 'string' && candidate.message.includes('UNIQUE constraint failed')) {
      return true;
    }
    current = candidate.cause;
  }
  return false;
}
