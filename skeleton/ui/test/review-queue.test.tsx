import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api-client';
import { LabelsProvider } from '../src/components/labels-context';
import { ReviewQueue } from '../src/components/review-queue';
import { createActingAsStore } from '../src/hooks/use-acting-as';
import type { JobState } from '../src/types';
import {
  claim,
  doneJob,
  draftJob,
  errorResponse,
  jobRoutes,
  json,
  mockServer,
  REVIEWER,
  reportJob,
} from './fixtures';

function setup(jobs: () => JobState[], extra = {}) {
  const server = mockServer({ ...jobRoutes(jobs), ...extra });
  const store = createActingAsStore({
    defaultActingAs: { identity: REVIEWER, role: 'reviewer' },
    storage: null,
  });
  const client = createApiClient({
    baseUrl: server.baseUrl,
    fetch: server.fetch,
    getActingAs: store.get,
  });
  return { server, store, client };
}

describe('ReviewQueue', () => {
  it('shows a loading state first', () => {
    const store = createActingAsStore({
      defaultActingAs: { identity: REVIEWER, role: 'reviewer' },
      storage: null,
    });
    const client = createApiClient({ baseUrl: '/api', fetch: () => new Promise(() => {}) });
    render(<ReviewQueue client={client} actingAsStore={store} allowedRoles={['reviewer']} />);
    expect(screen.getByRole('status', { name: 'Loading…' })).toBeDefined();
  });

  it('says when nothing awaits review', async () => {
    const { client, store } = setup(() => [doneJob(), draftJob()]);
    render(<ReviewQueue client={client} actingAsStore={store} allowedRoles={['reviewer']} />);
    expect(await screen.findByText('Nothing to review.')).toBeDefined();
    expect(screen.getByText(/^Last updated:/)).toBeDefined();
  });

  it("uses the app's empty-queue wording", async () => {
    const { client, store } = setup(() => []);
    render(
      <LabelsProvider labels={{ noPendingReviews: 'No deliverables wait for you.' }}>
        <ReviewQueue client={client} actingAsStore={store} allowedRoles={['reviewer']} />
      </LabelsProvider>,
    );
    expect(await screen.findByText('No deliverables wait for you.')).toBeDefined();
  });

  it('shows the error with a retry', async () => {
    const { client, store } = setup(() => [], {
      'GET /jobs': () => errorResponse(500, 'STORAGE_ERROR', 'The job store could not be read.'),
    });
    render(<ReviewQueue client={client} actingAsStore={store} allowedRoles={['reviewer']} />);
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The job store could not be read.',
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('lists only jobs with claims awaiting review, with what the reviewer needs', async () => {
    const { client, store } = setup(() => [reportJob(), doneJob(), draftJob()]);
    render(<ReviewQueue client={client} actingAsStore={store} allowedRoles={['reviewer']} />);

    const job = await screen.findByRole('region', { name: 'Sample monthly report' });
    expect(screen.queryByText('Sample training module')).toBeNull();
    expect(screen.queryByText('Sample draft job')).toBeNull();
    expect(within(job).getByText('job-report')).toBeDefined();
    expect(within(job).getByText('1 claim awaiting review')).toBeDefined();
    expect(
      within(job).getByRole('heading', { level: 4, name: 'The report includes a summary section.' }),
    ).toBeDefined();
    // The claim's evidence and checks are shown, not only a link.
    expect(job.textContent).toContain('Summary: three sample sessions were held.');
    expect(job.textContent).toContain('section-present: Passed');
    // Claims that are not awaiting review are left out.
    expect(within(job).queryByText(/355, not 365/)).toBeNull();
    expect(
      within(job).getByRole('link', { name: 'Open this claim on the job page' }).getAttribute('href'),
    ).toBe('/jobs/job-report#marrow-claim-clm-summary');
    expect(screen.getByRole('group', { name: 'Acting as' })).toBeDefined();
  });

  it('leaves out a done job, even one whose log still holds a claim awaiting review', async () => {
    // Logs stored before the server took one claim at a time per criterion can hold such a claim.
    const base = doneJob();
    const [outline] = base.criteria;
    if (!outline) throw new Error('missing criterion');
    const leftover: JobState = {
      ...base,
      criteria: [
        {
          ...outline,
          claims: [
            ...outline.claims,
            claim({ id: 'clm-outline-2', criterionId: outline.id, criterionWording: outline.wording }),
          ],
        },
      ],
    };
    const { client, store } = setup(() => [leftover, draftJob()]);
    render(<ReviewQueue client={client} actingAsStore={store} allowedRoles={['reviewer']} />);
    expect(await screen.findByText('Nothing to review.')).toBeDefined();
    expect(screen.queryByText('Sample training module')).toBeNull();
  });

  it('counts several awaiting claims on one job', async () => {
    const base = reportJob();
    const [first] = base.criteria;
    if (!first) throw new Error('missing criterion');
    const two: JobState = {
      ...base,
      criteria: [
        {
          ...first,
          claims: [
            ...first.claims,
            claim({ id: 'clm-summary-2', criterionId: first.id, criterionWording: first.wording }),
          ],
        },
      ],
    };
    const { client, store } = setup(() => [two]);
    render(<ReviewQueue client={client} actingAsStore={store} allowedRoles={['reviewer']} />);
    expect(await screen.findByText('2 claims awaiting review')).toBeDefined();
  });

  it('records a verdict, refetches at once and drops the job', async () => {
    const user = userEvent.setup();
    let current = reportJob();
    const { client, store, server } = setup(() => [current], {
      'POST /jobs/job-report/claims/clm-summary/verdict': () => {
        const [summary, ...rest] = current.criteria;
        if (!summary) throw new Error('missing criterion');
        current = {
          ...current,
          criteria: [
            {
              ...summary,
              satisfied: true,
              claims: summary.claims.map((c) => ({
                ...c,
                status: 'accepted' as const,
                verdict: {
                  decision: 'accept' as const,
                  reviewerIdentity: REVIEWER,
                  reason: null,
                  selfReviewed: false,
                  recordedAt: '2026-11-20T12:00:00.000Z',
                },
              })),
            },
            ...rest,
          ],
        };
        return json(200, current);
      },
    });
    // A long poll interval, so only the refetch can explain the update.
    render(
      <ReviewQueue
        client={client}
        actingAsStore={store}
        allowedRoles={['reviewer']}
        pollIntervalMs={60_000}
      />,
    );
    await screen.findByRole('region', { name: 'Sample monthly report' });

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await user.click(screen.getByRole('button', { name: 'Record accept' }));

    expect(await screen.findByText('Nothing to review.')).toBeDefined();
    const verdictCall = server.calls.find((c) => c.path.endsWith('/verdict'));
    expect(verdictCall?.body).toEqual({ decision: 'accept', reason: null });
    expect(verdictCall?.headers.get('X-Acting-Identity')).toBe(REVIEWER);
    expect(server.calls.filter((c) => c.path === '/jobs')).toHaveLength(2);
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Review queue' }));
  });
});
