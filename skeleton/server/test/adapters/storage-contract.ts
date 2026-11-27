import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { JobEvent, StorageAdapter } from '@marrow/core';
import type { MetaStore } from '../../src/meta-store';
import { sampleEvent, sampleEvents } from '../support/sample-events';

export type ContractAdapter = StorageAdapter & MetaStore;

/**
 * The behaviour every storage adapter must share. Each adapter test file runs this suite against
 * its own adapter, so the memory, SQLite and D1 adapters are held to the same contract.
 */
export function storageContract(label: string, makeAdapter: () => Promise<ContractAdapter>): void {
  describe(`${label}: storage contract`, () => {
    it('returns JOB_NOT_FOUND for a job with no events', async () => {
      const storage = await makeAdapter();
      const read = await storage.readEvents('no-such-job');
      expect(read.ok).toBe(false);
      if (!read.ok) expect(read.error.code).toBe('JOB_NOT_FOUND');
    });

    it('appends a batch of one and reads it back unchanged', async () => {
      const storage = await makeAdapter();
      const [event] = sampleEvents('job-a', 1);
      expect(await storage.appendBatch('job-a', [event!], 0)).toEqual({ ok: true, value: undefined });
      expect(await storage.readEvents('job-a')).toEqual({ ok: true, value: [event] });
    });

    it('appends batches of N in order, each at the next sequence number', async () => {
      const storage = await makeAdapter();
      const first = sampleEvents('job-a', 3, 0);
      const second = sampleEvents('job-a', 4, 3);
      expect((await storage.appendBatch('job-a', first, 0)).ok).toBe(true);
      expect((await storage.appendBatch('job-a', second, 3)).ok).toBe(true);
      expect(await storage.readEvents('job-a')).toEqual({ ok: true, value: [...first, ...second] });
    });

    it('keeps each job in its own sequence', async () => {
      const storage = await makeAdapter();
      expect((await storage.appendBatch('job-a', sampleEvents('job-a', 2), 0)).ok).toBe(true);
      expect((await storage.appendBatch('job-b', sampleEvents('job-b', 1), 0)).ok).toBe(true);
      expect((await storage.appendBatch('job-a', sampleEvents('job-a', 1, 2), 2)).ok).toBe(true);
      const a = await storage.readEvents('job-a');
      const b = await storage.readEvents('job-b');
      expect(a.ok && a.value.length).toBe(3);
      expect(b.ok && b.value.length).toBe(1);
    });

    it('returns CONFLICT for a stale expectedSeq with a batch of 1 and leaves the log unchanged', async () => {
      const storage = await makeAdapter();
      const original = sampleEvents('job-a', 2);
      await storage.appendBatch('job-a', original, 0);
      const stale = await storage.appendBatch('job-a', [sampleEvent('job-a', 9)], 1);
      expect(stale.ok).toBe(false);
      if (!stale.ok) expect(stale.error.code).toBe('CONFLICT');
      expect(await storage.readEvents('job-a')).toEqual({ ok: true, value: original });
    });

    it('returns CONFLICT for a stale expectedSeq with a batch of N and writes none of it', async () => {
      const storage = await makeAdapter();
      const original = sampleEvents('job-a', 2);
      await storage.appendBatch('job-a', original, 0);
      const stale = await storage.appendBatch('job-a', sampleEvents('job-a', 5, 10), 0);
      expect(stale.ok).toBe(false);
      if (!stale.ok) expect(stale.error.code).toBe('CONFLICT');
      expect(await storage.readEvents('job-a')).toEqual({ ok: true, value: original });
    });

    it('lets exactly one of two writers with the same expectedSeq succeed', async () => {
      const storage = await makeAdapter();
      await storage.appendBatch('job-a', sampleEvents('job-a', 1), 0);
      const [left, right] = await Promise.all([
        storage.appendBatch('job-a', [sampleEvent('job-a', 21)], 1),
        storage.appendBatch('job-a', [sampleEvent('job-a', 22)], 1),
      ]);
      expect([left.ok, right.ok].filter(Boolean)).toHaveLength(1);
      const loser = left.ok ? right : left;
      if (!loser.ok) expect(loser.error.code).toBe('CONFLICT');
      const read = await storage.readEvents('job-a');
      expect(read.ok && read.value.length).toBe(2);
    });

    it('returns CONFLICT for an expectedSeq beyond the end of the log, so a log never has gaps', async () => {
      const storage = await makeAdapter();
      await storage.appendBatch('job-a', sampleEvents('job-a', 1), 0);
      const ahead = await storage.appendBatch('job-a', sampleEvents('job-a', 1, 5), 3);
      expect(ahead.ok).toBe(false);
      if (!ahead.ok) expect(ahead.error.code).toBe('CONFLICT');
      const fresh = await storage.appendBatch('job-new', sampleEvents('job-new', 1), 1);
      expect(fresh.ok).toBe(false);
      expect((await storage.readEvents('job-new')).ok).toBe(false);
    });

    it('returns CONFLICT when the event before expectedSeq is not the one named, so a log replaced since it was read is not appended to', async () => {
      const storage = await makeAdapter();
      const original = sampleEvents('job-a', 2);
      await storage.appendBatch('job-a', original, 0);
      // A demo reset replaces the log with one of the same length but new event ids.
      await storage.clear();
      const replaced = sampleEvents('job-a', 2).map((event) => ({ ...event, id: `${event.id}-after-reset` }));
      await storage.appendBatch('job-a', replaced, 0, null);
      const stale = await storage.appendBatch('job-a', [sampleEvent('job-a', 2)], 2, original[1]!.id);
      expect(!stale.ok && stale.error.code).toBe('CONFLICT');
      expect(await storage.readEvents('job-a')).toEqual({ ok: true, value: replaced });
      const fresh = await storage.appendBatch('job-a', [sampleEvent('job-a', 2)], 2, replaced[1]!.id);
      expect(fresh.ok).toBe(true);
    });

    it('refuses an empty batch and a negative or fractional expectedSeq without throwing', async () => {
      const storage = await makeAdapter();
      for (const [events, seq] of [
        [[], 0],
        [sampleEvents('job-a', 1), -1],
        [sampleEvents('job-a', 1), 0.5],
      ] as const) {
        const result = await storage.appendBatch('job-a', [...events], seq);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error.code).toBe('STORAGE_ERROR');
      }
    });

    it('does not let a caller change a stored event through a kept reference', async () => {
      const storage = await makeAdapter();
      const event = sampleEvent('job-a', 0);
      const before = structuredClone(event);
      await storage.appendBatch('job-a', [event], 0);
      (event as { occurredAt: string }).occurredAt = 'changed';
      const read = await storage.readEvents('job-a');
      if (read.ok) (read.value[0] as { id: string }).id = 'changed too';
      expect(await storage.readEvents('job-a')).toEqual({ ok: true, value: [before] });
    });

    it('lists every job with the timestamp of its first event, oldest first', async () => {
      const storage = await makeAdapter();
      expect(await storage.listJobs()).toEqual({ ok: true, value: [] });
      const later: JobEvent = { ...sampleEvent('job-late', 0), occurredAt: '2026-11-03T00:00:00.000Z' };
      const earlier: JobEvent = { ...sampleEvent('job-early', 0), occurredAt: '2026-11-02T00:00:00.000Z' };
      await storage.appendBatch('job-late', [later, sampleEvent('job-late', 1)], 0);
      await storage.appendBatch('job-early', [earlier], 0);
      expect(await storage.listJobs()).toEqual({
        ok: true,
        value: [
          { id: 'job-early', createdAt: '2026-11-02T00:00:00.000Z' },
          { id: 'job-late', createdAt: '2026-11-03T00:00:00.000Z' },
        ],
      });
    });

    it('clear removes every job, keeps meta records, and lets a job start again at 0', async () => {
      const storage = await makeAdapter();
      await storage.appendBatch('job-a', sampleEvents('job-a', 2), 0);
      await storage.appendBatch('job-b', sampleEvents('job-b', 1), 0);
      await storage.setMeta('last_reset_at', '2026-11-01T00:00:00.000Z');
      expect(await storage.clear()).toEqual({ ok: true, value: undefined });
      expect(await storage.listJobs()).toEqual({ ok: true, value: [] });
      expect((await storage.readEvents('job-a')).ok).toBe(false);
      expect(await storage.getMeta('last_reset_at')).toEqual({
        ok: true,
        value: '2026-11-01T00:00:00.000Z',
      });
      expect((await storage.appendBatch('job-a', sampleEvents('job-a', 1), 0)).ok).toBe(true);
    });

    it('stores, replaces and reads meta records, and returns null for a missing key', async () => {
      const storage = await makeAdapter();
      expect(await storage.getMeta('last_reset_at')).toEqual({ ok: true, value: null });
      await storage.setMeta('last_reset_at', 'first');
      await storage.setMeta('last_reset_at', 'second');
      expect(await storage.getMeta('last_reset_at')).toEqual({ ok: true, value: 'second' });
    });

    it('matches a simple model for any sequence of appends, fresh or stale (property)', async () => {
      const storage = await makeAdapter();
      let run = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.record({ size: fc.integer({ min: 1, max: 4 }), skew: fc.integer({ min: -2, max: 1 }) }), {
            minLength: 1,
            maxLength: 8,
          }),
          async (steps) => {
            const jobId = `prop-${run++}`;
            const model: JobEvent[] = [];
            for (const { size, skew } of steps) {
              const expectedSeq = Math.max(0, model.length + skew);
              const batch = sampleEvents(jobId, size, 100 + model.length * 10 + size);
              const result = await storage.appendBatch(jobId, batch, expectedSeq);
              if (expectedSeq === model.length) {
                expect(result.ok).toBe(true);
                model.push(...batch);
              } else {
                expect(result.ok).toBe(false);
                if (!result.ok) expect(result.error.code).toBe('CONFLICT');
              }
            }
            const read = await storage.readEvents(jobId);
            if (model.length === 0) expect(read.ok).toBe(false);
            else expect(read).toEqual({ ok: true, value: model });
          },
        ),
        { numRuns: 40 },
      );
    });
  });
}
