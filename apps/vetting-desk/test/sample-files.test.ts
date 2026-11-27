import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AGENT_IDENTITY, vettingDesk } from '../src/app';
import { SAMPLE_FILES } from '../src/generated/sample-files';
import { AGENT_SCRIPT, SAMPLE_JOBS, SEEDED_CLAIMS, deliverableText } from '../src/sample';

const sampleDir = fileURLToPath(new URL('../sample', import.meta.url));

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesIn(path);
    return /\.(json|md)$/.test(entry.name) && entry.name !== 'README.md' ? [relative(sampleDir, path).split(sep).join('/')] : [];
  });
}

describe('the bundled sample data', () => {
  it('matches sample/ exactly (run `pnpm --filter @marrow/vetting-desk sample` after editing it)', () => {
    const onDisk = Object.fromEntries(filesIn(sampleDir).map((name) => [name, readFileSync(join(sampleDir, name), 'utf8')]));
    expect(SAMPLE_FILES).toEqual(onDisk);
  });

  it('bundles every deliverable a sample job names', () => {
    for (const job of SAMPLE_JOBS) expect(deliverableText(job.deliverable), job.id).toBeTypeOf('string');
  });

  it('scripts every sample criterion exactly once, and nothing else', () => {
    const criteria = SAMPLE_JOBS.flatMap((job) => job.criteria.map((criterion) => criterion.id)).sort();
    expect(AGENT_SCRIPT.map((entry) => entry.criterionId).sort()).toEqual(criteria);
  });

  it('gives every sample criterion a rule with an evidence kind the app registers', () => {
    for (const job of SAMPLE_JOBS) {
      for (const criterion of job.criteria) {
        expect(Object.keys(vettingDesk.evidenceKinds), criterion.id).toContain(criterion.rule.evidenceKind);
      }
    }
  });

  it('names an officer, never the agent, as the author of each sample checklist', () => {
    for (const job of SAMPLE_JOBS) {
      expect(job.createdBy.trim().toLowerCase(), job.id).not.toBe(AGENT_IDENTITY);
      expect(job.createdBy, job.id).toMatch(/^officer-/);
    }
  });

  it('seeds only claims for criteria of the job they name', () => {
    for (const claim of SEEDED_CLAIMS) {
      const job = SAMPLE_JOBS.find((candidate) => candidate.id === claim.jobId);
      expect(job?.criteria.some((criterion) => criterion.id === claim.criterionId), claim.criterionId).toBe(true);
    }
  });

  it('never gives the agent the due date, the evidence kind or where to look', () => {
    for (const entry of [...AGENT_SCRIPT, ...SEEDED_CLAIMS]) {
      for (const key of ['limit', 'dueDate', 'kind', 'evidenceKind', 'section', 'column', 'totalRow', 'totalPhrase', 'label']) {
        expect(Object.keys(entry.payload), entry.criterionId).not.toContain(key);
      }
    }
  });
});
