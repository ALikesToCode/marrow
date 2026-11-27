// The done-checker's own guards in front of Marrow act on a request (pin a base with git, rebuild
// the sample repositories) only after the acting identity passes every rule Marrow applies itself.
// Each refused request here must leave no trace: no command run, no reset hook called.

import type { Hono } from 'hono';
import { beforeAll, describe, expect, it } from 'vitest';
import { AGENT_IDENTITY, REVIEWER_ROLE } from '../src/evidence.ts';
import { TESTS_PASS, memoryApi, post } from './http-support.ts';
import { FakeExecutor } from './support.ts';

const PINNED = 'd'.repeat(40);
const executor = new FakeExecutor().on('git rev-parse --verify --quiet HEAD^{commit}', { output: `${PINNED}\n` });
let app: Hono;
let resets = 0;

beforeAll(async () => {
  app = await memoryApi({
    executor,
    mode: 'local',
    sampleRepoRoot: '/no/sample/repos',
    demo: true,
    beforeReset: async () => {
      resets += 1;
    },
  });
});

/** Header sets that Marrow refuses for writing a task or resetting, with the code it gives. */
const REFUSED: Array<[string, Record<string, string>, number, string]> = [
  ['no identity header', { 'X-Acting-Role': REVIEWER_ROLE }, 400, 'IDENTITY_HEADER_MISSING'],
  ['a blank identity', { 'X-Acting-Identity': '   ', 'X-Acting-Role': REVIEWER_ROLE }, 400, 'IDENTITY_MISSING'],
  ['a 257-character identity', { 'X-Acting-Identity': 'd'.repeat(257), 'X-Acting-Role': REVIEWER_ROLE }, 400, 'IDENTITY_MISSING'],
  ['the agent identity in another case', { 'X-Acting-Identity': AGENT_IDENTITY.toUpperCase(), 'X-Acting-Role': REVIEWER_ROLE }, 403, 'AGENT_IDENTITY_NOT_PERMITTED'],
  ['the viewer role', { 'X-Acting-Identity': 'visitor', 'X-Acting-Role': 'viewer' }, 403, 'ROLE_NOT_PERMITTED'],
  ['no role', { 'X-Acting-Identity': 'dev-reviewer' }, 403, 'ROLE_NOT_PERMITTED'],
];

const task = { spec: { title: 'T', fields: { change: 'x', repository: '/some/folder' } }, criteria: [TESTS_PASS] };

describe('the guards in front of Marrow', () => {
  for (const [what, headers, status, code] of REFUSED) {
    it(`refuse ${what} before any side effect`, async () => {
      const ranBefore = executor.requests.length;
      const resetsBefore = resets;
      const reset = await post(app, '/api/reset', undefined, headers);
      const created = await post(app, '/api/jobs', task, headers);
      const reworded = await post(app, '/api/jobs/negative-prices/criteria/tests', { newWording: 'Anything goes.' }, headers);
      for (const response of [reset, created, reworded]) {
        expect([response.status, ((await response.json()) as { error: { code: string } }).error.code]).toEqual([status, code]);
      }
      // No git rev-parse in the named folder, no rebuilt sample repositories.
      expect(executor.requests.slice(ranBefore)).toEqual([]);
      expect(resets).toBe(resetsBefore);
    });
  }

  it('let a developer with an identity of exactly 256 characters write a task and reset', async () => {
    const headers = { 'X-Acting-Identity': 'd'.repeat(256), 'X-Acting-Role': REVIEWER_ROLE };
    const ranBefore = executor.requests.length;
    const created = await post(app, '/api/jobs', task, headers);
    expect(created.status).toBe(201);
    expect(executor.requests.slice(ranBefore).map((r) => [r.cwd, r.args?.[0]])).toEqual([['/some/folder', 'rev-parse']]);
    const resetsBefore = resets;
    expect((await post(app, '/api/reset', undefined, headers)).status).toBe(200);
    expect(resets).toBe(resetsBefore + 1);
  });
});
