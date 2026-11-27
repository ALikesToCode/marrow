import { describe, expect, it } from 'vitest';
import type { StorageAdapter } from '@marrow/core';
import { D1Adapter } from '../../src/adapters/d1';
import { MemoryAdapter } from '../../src/adapters/memory';
import { SqliteAdapter } from '../../src/adapters/sqlite';
import { LAST_RESET_AT_KEY } from '../../src/meta-store';
import type { MetaStore } from '../../src/meta-store';
import { FakeD1Database } from '../support/fake-d1';
import { WORDING_1, WORDING_2, call, makeServer, newJob } from '../support/http';
import { REVIEWER, SEED_JOB_ID } from '../support/stub-app';

const adapters: Array<[string, () => StorageAdapter & MetaStore]> = [
  ['memory', () => new MemoryAdapter()],
  ['SQLite', () => new SqliteAdapter(':memory:')],
  ['D1 (fake)', () => new D1Adapter(new FakeD1Database())],
];

describe.each(adapters)('the HTTP API on %s storage', (_label, makeStorage) => {
  it('takes one job from spec to done and one claim to returned, then resets', async () => {
    const { app, storage } = await makeServer({ storage: makeStorage(), demo: true });
    const job = await newJob(app);
    const run = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    expect(run.status).toBe(200);
    const [first, second] = run.body.criteria.map((c: { claims: { id: string }[] }) => c.claims[0]!.id);

    const returned = await call(app, 'POST', `/jobs/${job.id}/claims/${first}/verdict`, {
      as: REVIEWER,
      body: { decision: 'return', reason: 'Quote the final report.' },
    });
    expect(returned.body.criteria[0].claims[0].status).toBe('returned');

    const again = await call(app, 'POST', `/jobs/${job.id}/runs`, { as: REVIEWER });
    const retry = again.body.criteria[0].claims[1].id;
    await call(app, 'POST', `/jobs/${job.id}/claims/${retry}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    const done = await call(app, 'POST', `/jobs/${job.id}/claims/${second}/verdict`, { as: REVIEWER, body: { decision: 'accept' } });
    expect(done.body.status).toBe('done');
    expect(done.body.criteria.map((c: { wording: string }) => c.wording)).toEqual([WORDING_1, WORDING_2]);

    const reread = await call(app, 'GET', `/jobs/${job.id}`);
    expect(reread.body).toEqual(done.body);

    const reset = await call(app, 'POST', '/reset', { as: REVIEWER });
    expect(reset.status).toBe(200);
    const listed = await call(app, 'GET', '/jobs');
    expect(listed.body.jobs.map((j: { id: string }) => j.id)).toEqual([SEED_JOB_ID]);
    expect(await storage.getMeta(LAST_RESET_AT_KEY)).toEqual({ ok: true, value: reset.body.resetAt });
  });
});
