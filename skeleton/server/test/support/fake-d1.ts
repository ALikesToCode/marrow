import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import type { D1DatabaseLike, D1PreparedStatementLike } from '../../src/adapters/d1';

/**
 * A small stand-in for the Cloudflare D1 binding, built on node:sqlite, for tests only.
 *
 * It follows the documented D1 behaviour the adapter relies on:
 * - `prepare(sql).bind(...values)` returns a new bound statement; the prepared one can be reused.
 * - `first()` resolves to the first row or null; `all()` to `{ results, success, meta }`;
 *   `run()` to `{ results: [], success, meta: { changes, last_row_id } }`.
 * - `batch(statements)` runs every statement in one transaction. If one fails, the whole batch is
 *   rolled back and the call rejects with an Error whose message starts with "D1_ERROR: ".
 * - Binding `undefined` is a type error, as in D1.
 *
 * It does not reproduce D1's network behaviour, limits, replicas or exact metadata.
 */
export class FakeD1Database implements D1DatabaseLike {
  readonly sqlite: DatabaseSync;
  batchCalls = 0;

  constructor(path = ':memory:') {
    this.sqlite = new DatabaseSync(path);
  }

  prepare(query: string): FakeD1Statement {
    return new FakeD1Statement(this, query, []);
  }

  async batch(statements: D1PreparedStatementLike[]): Promise<unknown[]> {
    this.batchCalls += 1;
    this.sqlite.exec('BEGIN');
    try {
      const results = statements.map((statement) => {
        if (!(statement instanceof FakeD1Statement)) {
          throw new TypeError('D1_TYPE_ERROR: batch() takes statements from this database');
        }
        return statement.execute();
      });
      this.sqlite.exec('COMMIT');
      return results;
    } catch (thrown: unknown) {
      this.sqlite.exec('ROLLBACK');
      throw asD1Error(thrown);
    }
  }

  close(): void {
    this.sqlite.close();
  }
}

class FakeD1Statement implements D1PreparedStatementLike {
  readonly #db: FakeD1Database;
  readonly #query: string;
  readonly #values: SQLInputValue[];

  constructor(db: FakeD1Database, query: string, values: SQLInputValue[]) {
    this.#db = db;
    this.#query = query;
    this.#values = values;
  }

  bind(...values: unknown[]): FakeD1Statement {
    for (const value of values) {
      if (value === undefined) throw new TypeError("D1_TYPE_ERROR: Type 'undefined' not supported");
    }
    return new FakeD1Statement(this.#db, this.#query, values as SQLInputValue[]);
  }

  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const row = this.#attempt(() => this.#db.sqlite.prepare(this.#query).get(...this.#values));
    return row === undefined ? null : ({ ...row } as T);
  }

  async all<T = Record<string, unknown>>(): Promise<{ results: T[]; success: true; meta: object }> {
    const rows = this.#attempt(() => this.#db.sqlite.prepare(this.#query).all(...this.#values));
    return { results: rows.map((row) => ({ ...row }) as T), success: true, meta: {} };
  }

  async run(): Promise<unknown> {
    return this.#attempt(() => this.execute());
  }

  /** Runs the statement synchronously; used by `run()` and inside `batch()`. */
  execute(): { results: unknown[]; success: true; meta: { changes: number; last_row_id: number } } {
    const statement = this.#db.sqlite.prepare(this.#query);
    if (/^\s*select/i.test(this.#query)) {
      const rows = statement.all(...this.#values);
      return { results: rows.map((row) => ({ ...row })), success: true, meta: { changes: 0, last_row_id: 0 } };
    }
    const info = statement.run(...this.#values);
    return {
      results: [],
      success: true,
      meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) },
    };
  }

  #attempt<T>(work: () => T): T {
    try {
      return work();
    } catch (thrown: unknown) {
      throw asD1Error(thrown);
    }
  }
}

/** Wraps a SQLite error the way D1 reports it: "D1_ERROR: <sqlite message>: SQLITE_...". */
function asD1Error(thrown: unknown): Error {
  if (thrown instanceof Error && thrown.message.startsWith('D1_')) return thrown;
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  const suffix = message.includes('constraint failed') ? ': SQLITE_CONSTRAINT' : '';
  // No `cause`: real D1 errors carry only the message, so the adapter must work from that alone.
  return new Error(`D1_ERROR: ${message}${suffix}`);
}
