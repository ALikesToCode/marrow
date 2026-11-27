import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { SqliteAdapter, assertSqliteSupported } from '../../src/adapters/sqlite';
import { sampleEvent, sampleEvents } from '../support/sample-events';
import { storageContract } from './storage-contract';

const directory = mkdtempSync(join(tmpdir(), 'marrow-sqlite-test-'));
const opened: SqliteAdapter[] = [];
let fileCount = 0;

function freshPath(): string {
  fileCount += 1;
  return join(directory, `events-${fileCount}.db`);
}

function open(path = freshPath()): SqliteAdapter {
  const adapter = new SqliteAdapter(path);
  opened.push(adapter);
  return adapter;
}

afterAll(() => {
  for (const adapter of opened) {
    try {
      adapter.close();
    } catch {
      // Already closed by the test.
    }
  }
  rmSync(directory, { recursive: true, force: true });
});

storageContract('SqliteAdapter (temporary file)', async () => open());

describe('SqliteAdapter', () => {
  it('keeps events in the database file across a reopen', async () => {
    const path = freshPath();
    const first = open(path);
    const events = sampleEvents('job-a', 3);
    await first.appendBatch('job-a', events, 0);
    await first.setMeta('last_reset_at', '2026-11-01T00:00:00.000Z');
    first.close();

    const second = open(path);
    expect(await second.readEvents('job-a')).toEqual({ ok: true, value: events });
    expect(await second.getMeta('last_reset_at')).toEqual({ ok: true, value: '2026-11-01T00:00:00.000Z' });
  });

  it('stores each event as a row with job id, sequence number, kind, JSON payload and timestamp', async () => {
    const path = freshPath();
    const adapter = open(path);
    const events = sampleEvents('job-a', 2);
    await adapter.appendBatch('job-a', events, 0);

    const raw = new DatabaseSync(path);
    const rows = raw.prepare('SELECT job_id, seq, kind, payload, occurred_at FROM events ORDER BY seq').all();
    raw.close();
    expect(rows.map((row) => ({ ...row }))).toEqual(
      events.map((event, seq) => ({
        job_id: 'job-a',
        seq,
        kind: event.kind,
        payload: JSON.stringify(event),
        occurred_at: event.occurredAt,
      })),
    );
  });

  it('reports a primary-key collision as CONFLICT', async () => {
    const adapter = open();
    await adapter.appendBatch('job-a', sampleEvents('job-a', 2), 0);
    const collision = await adapter.appendBatch('job-a', [sampleEvent('job-a', 7)], 0);
    expect(collision.ok).toBe(false);
    if (!collision.ok) expect(collision.error.code).toBe('CONFLICT');
  });

  it('rolls back the whole batch when a later row collides', async () => {
    const path = freshPath();
    const adapter = open(path);
    await adapter.appendBatch('job-a', sampleEvents('job-a', 2), 0);
    // Plant a row at seq 3 by hand, so a batch at seq 2 inserts one row and then collides.
    const raw = new DatabaseSync(path);
    raw
      .prepare('INSERT INTO events (job_id, seq, kind, payload, occurred_at) VALUES (?, ?, ?, ?, ?)')
      .run('job-a', 3, 'agent-run-completed', JSON.stringify(sampleEvent('job-a', 3)), '2026-11-01T09:00:03.000Z');

    const result = await adapter.appendBatch('job-a', sampleEvents('job-a', 2, 10), 2);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('CONFLICT');
    const seqs = raw.prepare("SELECT seq FROM events WHERE job_id = 'job-a' ORDER BY seq").all();
    raw.close();
    expect(seqs.map((row) => row['seq'])).toEqual([0, 1, 3]);
  });

  it('returns STORAGE_ERROR instead of throwing once the database is closed', async () => {
    const adapter = open();
    adapter.close();
    const results = [
      await adapter.appendBatch('job-a', sampleEvents('job-a', 1), 0),
      await adapter.readEvents('job-a'),
      await adapter.listJobs(),
      await adapter.clear(),
      await adapter.setMeta('k', 'v'),
      await adapter.getMeta('k'),
    ];
    for (const result of results) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('STORAGE_ERROR');
    }
  });

  it('works with an in-memory database', async () => {
    const adapter = open(':memory:');
    await adapter.appendBatch('job-a', sampleEvents('job-a', 1), 0);
    expect((await adapter.readEvents('job-a')).ok).toBe(true);
  });
});

describe('assertSqliteSupported', () => {
  it('refuses Node versions below 22.5 with a message that says what to do', () => {
    for (const version of ['22.4.1', '20.18.0', '18.0.0']) {
      expect(() => assertSqliteSupported(version)).toThrow(/needs Node 22\.5 or later.*Upgrade Node/);
    }
  });

  it('accepts Node 22.5 and later', () => {
    for (const version of ['22.5.0', '22.13.1', '24.0.0', '26.13.1']) {
      expect(() => assertSqliteSupported(version)).not.toThrow();
    }
  });
});
