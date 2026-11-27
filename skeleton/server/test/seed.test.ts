import { describe, expect, it } from 'vitest';
import { replayLog } from '@marrow/core';
import type { SeedDefinition } from '@marrow/core';
import { MemoryAdapter } from '../src/adapters/memory';
import { checkSeedShape, validateSeedAtStartup } from '../src/validate-seed';
import { appendSeedJobs, buildSeedJobs, loadSeed } from '../src/seed-loader';
import { AGENT_IDENTITY, SEED_JOB_ID, goodEvidence, stubApp, stubSeed } from './support/stub-app';

const NOW = '2026-11-01T09:00:00.000Z';

describe('validateSeedAtStartup', () => {
  it('accepts a seed with a claim that a check rejects, and returns the built jobs', async () => {
    const result = await validateSeedAtStartup(stubApp());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.map((job) => job.jobId)).toEqual([SEED_JOB_ID]);
      expect(result.value[0]?.failingCheckResults).toBe(1);
    }
  });

  it('refuses a seed in which no claim fails a check, and says what is missing', async () => {
    const seed = stubSeed();
    seed.jobs[0]!.claims![0]!.evidence = goodEvidence();
    const result = await validateSeedAtStartup(stubApp({ seedDefinition: seed }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('SEED_INVALID');
      expect(result.error.message).toMatch(/no claim that a check rejects/);
    }
  });

  it('lists every missing required field', async () => {
    const broken = {
      jobs: [
        { spec: { title: '' }, criteria: [{ id: 'c1' }], claims: [{ criterionId: 'c1', evidence: {} }] },
        { id: 'j2', spec: { title: 'Fine', fields: {} }, criteria: [] },
      ],
    } as unknown as SeedDefinition;
    const result = await validateSeedAtStartup(stubApp({ seedDefinition: broken }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('SEED_INVALID');
      for (const field of [
        'jobs[0].id',
        'jobs[0].spec.title',
        'jobs[0].spec.fields',
        'jobs[0].criteria[0].wording',
        'jobs[0].claims[0].criterionWording',
        'jobs[0].claims[0].submitterIdentity',
        'jobs[0].claims[0].evidence.evidenceKind',
        'jobs[0].claims[0].evidence.payload',
        'jobs[1].criteria (at least one)',
      ]) {
        expect(result.error.message).toContain(field);
      }
    }
  });

  it('refuses duplicate job ids and duplicate criterion ids', async () => {
    const twice = stubSeed();
    twice.jobs.push(structuredClone(twice.jobs[0]!));
    const jobs = await validateSeedAtStartup(stubApp({ seedDefinition: twice }));
    expect(!jobs.ok && jobs.error.message).toMatch(/share the id/);

    const sameCriterion = stubSeed();
    sameCriterion.jobs[0]!.criteria[1]!.id = 'seed-c1';
    const criteria = await validateSeedAtStartup(stubApp({ seedDefinition: sameCriterion }));
    expect(!criteria.ok && criteria.error.message).toMatch(/two criteria with the id/);
  });

  it('refuses a seed spec that does not fit the spec shape', async () => {
    const seed = stubSeed();
    seed.jobs[0]!.spec.fields = { pages: 'twelve' };
    const result = await validateSeedAtStartup(stubApp({ seedDefinition: seed }));
    expect(!result.ok && result.error.message).toMatch(/does not fit the spec shape.*programme/);
  });

  it('refuses a seed claim that core would refuse, naming the job and claim', async () => {
    const seed = stubSeed();
    seed.jobs[0]!.claims![0]!.criterionWording = 'Some older wording.';
    const result = await validateSeedAtStartup(stubApp({ seedDefinition: seed }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('SEED_INVALID');
      expect(result.error.message).toMatch(/seed job "seed-report-1", claim 1: criterion wording does not match/);
    }
  });

  it('refuses a seed job whose author is blank or is the agent identity', async () => {
    for (const createdBy of ['  ', ` ${AGENT_IDENTITY.toUpperCase()}`]) {
      const seed = stubSeed();
      seed.jobs[0]!.createdBy = createdBy;
      const result = await validateSeedAtStartup(stubApp({ seedDefinition: seed }));
      expect(!result.ok && result.error.code).toBe('SEED_INVALID');
      expect(!result.ok && result.error.message).toMatch(/jobs\[0\]\.createdBy/);
    }
  });

  it('refuses a seed criterion rule that is malformed, names an unregistered kind, or that a seed claim breaks', async () => {
    const malformed = stubSeed();
    malformed.jobs[0]!.criteria[0]!.rule = { evidenceKind: '', params: 'none' } as never;
    const shape = await validateSeedAtStartup(stubApp({ seedDefinition: malformed }));
    expect(!shape.ok && shape.error.message).toMatch(/jobs\[0\]\.criteria\[0\]\.rule\.evidenceKind, jobs\[0\]\.criteria\[0\]\.rule\.params/);

    const unknown = stubSeed();
    unknown.jobs[0]!.criteria[1]!.rule = { evidenceKind: 'screenshot', params: {} };
    const kind = await validateSeedAtStartup(stubApp({ seedDefinition: unknown }));
    expect(!kind.ok && kind.error.code).toBe('SEED_INVALID');
    expect(!kind.ok && kind.error.message).toMatch(/seed job "seed-report-1".*"screenshot"/);

    const broken = stubSeed();
    broken.jobs[0]!.criteria[0]!.rule = { evidenceKind: 'page-count', params: {} };
    const claim = await validateSeedAtStartup(
      stubApp({ seedDefinition: broken, evidenceKinds: { 'quoted-passage': stubApp().evidenceKinds['quoted-passage']!, 'page-count': [] } }),
    );
    expect(!claim.ok && claim.error.message).toMatch(/claim 1: criterion seed-c1 takes evidence of kind "page-count" only/);
  });

  it('checkSeedShape rejects a definition without a jobs array', () => {
    expect(checkSeedShape(undefined).ok).toBe(false);
    expect(checkSeedShape({ jobs: 'none' }).ok).toBe(false);
  });
});

describe('buildSeedJobs and loadSeed', () => {
  it('records the author a seed job names, or none', async () => {
    const seed = stubSeed();
    seed.jobs.push({ ...structuredClone(seed.jobs[0]!), id: 'seed-report-2', createdBy: 'officer-a', claims: [] });
    const built = await buildSeedJobs(stubApp({ seedDefinition: seed }), NOW);
    if (!built.ok) throw new Error(built.error.message);
    const [first, second] = built.value.map((job) => replayLog(job.events));
    expect(first?.ok && first.value.createdBy).toBeNull();
    expect(second?.ok && second.value.createdBy).toBe('officer-a');
  });

  it('runs seed claims through the real checks, so the check results come from the checks', async () => {
    const built = await buildSeedJobs(stubApp(), NOW);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const replayed = replayLog(built.value[0]!.events);
    expect(replayed.ok).toBe(true);
    if (!replayed.ok) return;
    const claim = replayed.value.criteria[0]!.claims[0]!;
    expect(claim.submitterIdentity).toBe(AGENT_IDENTITY);
    expect(claim.status).toBe('rejected_by_check');
    expect(claim.checkResults.map((r) => [r.checkName, r.passed])).toEqual([
      ['quote-present', true],
      ['quote-not-flagged', false],
    ]);
    expect(replayed.value.status).toBe('in_review');
  });

  it('stores each seed job once; a second load leaves existing jobs as they are', async () => {
    const storage = new MemoryAdapter();
    const first = await loadSeed(stubApp(), storage, NOW);
    expect(first).toEqual({ ok: true, value: { loaded: [SEED_JOB_ID], alreadyPresent: [] } });
    const second = await loadSeed(stubApp(), storage, '2026-11-02T09:00:00.000Z');
    expect(second).toEqual({ ok: true, value: { loaded: [], alreadyPresent: [SEED_JOB_ID] } });
    const events = await storage.readEvents(SEED_JOB_ID);
    expect(events.ok && events.value.every((event) => event.occurredAt === NOW)).toBe(true);
  });

  it('passes on storage failures other than CONFLICT', async () => {
    const built = await buildSeedJobs(stubApp(), NOW);
    if (!built.ok) throw new Error('seed did not build');
    const broken = new MemoryAdapter();
    broken.appendBatch = async () => ({ ok: false, error: { code: 'STORAGE_ERROR', message: 'disk full' } });
    expect(await appendSeedJobs(broken, built.value)).toEqual({
      ok: false,
      error: { code: 'STORAGE_ERROR', message: 'disk full' },
    });
  });
});
