import { describe, expect, it } from 'vitest';
import { D1Adapter } from '../../src/adapters/d1';
import type { D1DatabaseLike } from '../../src/adapters/d1';
import { FakeD1Database } from '../support/fake-d1';
import { sampleEvent, sampleEvents } from '../support/sample-events';
import { storageContract } from './storage-contract';

// The D1 adapter cannot reach real D1 here. These tests run it against FakeD1Database, a
// D1-shaped fake on node:sqlite. Checking it against real D1 (wrangler dev or a deployed Worker)
// is still to do.

storageContract('D1Adapter (fake D1 on node:sqlite)', async () => new D1Adapter(new FakeD1Database()));

describe('D1Adapter', () => {
  it('creates the events and meta tables on first use', async () => {
    const db = new FakeD1Database();
    const adapter = new D1Adapter(db);
    expect(await adapter.listJobs()).toEqual({ ok: true, value: [] });
    const tables = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => row['name']);
    expect(tables).toEqual(['events', 'meta']);
  });

  it('writes a whole batch with one db.batch call', async () => {
    const db = new FakeD1Database();
    const adapter = new D1Adapter(db);
    await adapter.appendBatch('job-a', sampleEvents('job-a', 4), 0);
    expect(db.batchCalls).toBe(1);
    const rows = db.sqlite.prepare('SELECT job_id, seq, kind FROM events ORDER BY seq').all();
    expect(rows.map((row) => [row['job_id'], row['seq'], row['kind']])).toEqual(
      sampleEvents('job-a', 4).map((event, seq) => ['job-a', seq, event.kind]),
    );
  });

  it('rolls back the whole batch when a later row collides', async () => {
    const db = new FakeD1Database();
    const adapter = new D1Adapter(db);
    await adapter.appendBatch('job-a', sampleEvents('job-a', 2), 0);
    db.sqlite
      .prepare('INSERT INTO events (job_id, seq, kind, payload, occurred_at) VALUES (?, ?, ?, ?, ?)')
      .run('job-a', 3, 'agent-run-completed', JSON.stringify(sampleEvent('job-a', 3)), '2026-11-01T09:00:03.000Z');

    const result = await adapter.appendBatch('job-a', sampleEvents('job-a', 2, 10), 2);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('CONFLICT');
    const seqs = db.sqlite.prepare("SELECT seq FROM events WHERE job_id = 'job-a' ORDER BY seq").all();
    expect(seqs.map((row) => row['seq'])).toEqual([0, 1, 3]);
  });

  it('checks the log inside the batch, so a reset that lands just before the batch leaves no gap', async () => {
    const db = new FakeD1Database();
    const adapter = new D1Adapter(db);
    await adapter.appendBatch('job-a', sampleEvents('job-a', 2), 0);
    // A reset clears the table after the request read the log and before its batch runs.
    const batch = db.batch.bind(db);
    db.batch = async (statements) => {
      db.sqlite.exec('DELETE FROM events');
      return batch(statements);
    };
    const result = await adapter.appendBatch('job-a', sampleEvents('job-a', 2, 2), 2, 'job-a-event-1');
    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(db.sqlite.prepare('SELECT COUNT(*) AS n FROM events').get()?.['n']).toBe(0);
  });

  it('returns STORAGE_ERROR, not CONFLICT, for other database failures', async () => {
    const failing: D1DatabaseLike = {
      prepare: () => {
        throw new Error('D1_ERROR: network connection lost');
      },
      batch: async () => [],
    };
    const adapter = new D1Adapter(failing);
    for (const result of [
      await adapter.appendBatch('job-a', sampleEvents('job-a', 1), 0),
      await adapter.readEvents('job-a'),
      await adapter.listJobs(),
      await adapter.clear(),
      await adapter.setMeta('k', 'v'),
      await adapter.getMeta('k'),
    ]) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('STORAGE_ERROR');
        expect(result.error.message).toContain('network connection lost');
      }
    }
  });

  it('retries schema creation after a failed first attempt', async () => {
    const db = new FakeD1Database();
    let failNext = true;
    const flaky: D1DatabaseLike = {
      prepare: (query) => {
        if (failNext) {
          failNext = false;
          throw new Error('D1_ERROR: temporarily unavailable');
        }
        return db.prepare(query);
      },
      batch: (statements) => db.batch(statements),
    };
    const adapter = new D1Adapter(flaky);
    expect((await adapter.listJobs()).ok).toBe(false);
    expect(await adapter.listJobs()).toEqual({ ok: true, value: [] });
  });
});
