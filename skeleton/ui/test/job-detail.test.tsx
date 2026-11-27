import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api-client';
import { JobDetail, type JobDetailProps } from '../src/components/job-detail';
import { LabelsProvider } from '../src/components/labels-context';
import { createActingAsStore } from '../src/hooks/use-acting-as';
import type { JobState } from '../src/types';
import {
  AGENT,
  doneJob,
  draftJob,
  errorResponse,
  type Handler,
  jobRoutes,
  json,
  mockServer,
  REVIEWER,
  reportJob,
} from './fixtures';

function setup(
  jobs: () => JobState[],
  extra: Record<string, Handler> = {},
  props: Partial<JobDetailProps> = {},
) {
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
  const user = userEvent.setup();
  const view = render(
    <JobDetail
      client={client}
      jobId={jobs()[0]?.id ?? 'missing'}
      actingAsStore={store}
      allowedRoles={['reviewer', 'lead']}
      pollIntervalMs={60_000}
      {...props}
    />,
  );
  return { server, store, client, user, view };
}

function headerStatus() {
  return document.querySelector('.marrow-job-detail__header .marrow-job-detail__status')
    ?.textContent;
}

function criterionSection(wording: string) {
  return screen.getByRole('region', { name: wording });
}

describe('JobDetail', () => {
  it('shows a loading state first', () => {
    const store = createActingAsStore({
      defaultActingAs: { identity: REVIEWER, role: 'reviewer' },
      storage: null,
    });
    const client = createApiClient({ baseUrl: '/api', fetch: () => new Promise(() => {}) });
    render(
      <JobDetail client={client} jobId="job-report" actingAsStore={store} allowedRoles={[]} />,
    );
    expect(screen.getByRole('status', { name: 'Loading…' })).toBeDefined();
  });

  it("shows the server's error with a retry", async () => {
    const server = mockServer({
      'GET /jobs/job-gone': () =>
        errorResponse(404, 'JOB_NOT_FOUND', 'Job job-gone was not found. Check the link.'),
    });
    const store = createActingAsStore({
      defaultActingAs: { identity: REVIEWER, role: 'reviewer' },
      storage: null,
    });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    render(<JobDetail client={client} jobId="job-gone" actingAsStore={store} allowedRoles={[]} />);
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Job job-gone was not found. Check the link.',
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDefined();
  });

  it('shows the header: title, overall status, update time and acting-as bar', async () => {
    setup(() => [reportJob()]);
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' }),
    ).toBeDefined();
    expect(headerStatus()).toBe('Status: ◆In review');
    expect(screen.getByText(/^Last updated:/)).toBeDefined();
    expect(screen.getByRole('group', { name: 'Acting as' })).toBeDefined();
    expect(screen.getByText('job-report')).toBeDefined();
    expect(screen.getByText('period').nextSibling?.textContent).toBe('October');
  });

  it('shows who wrote the done contract, and who changed a criterion', async () => {
    const written = reportJob();
    written.createdBy = 'officer-writer';
    written.criteria[2]!.changedBy = 'officer-editor';
    setup(() => [written]);
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });
    expect(screen.getByText('Written by').nextSibling?.textContent).toBe('officer-writer');
    const dates = criterionSection('Every action item has a due date.');
    expect(within(dates).getByText('Wording changed by', { exact: false }).textContent).toBe(
      'Wording changed by officer-editor',
    );
    const summary = criterionSection('The report includes a summary section.');
    expect(within(summary).queryByText('Wording changed by', { exact: false })).toBeNull();
  });

  it('shows the evidence kind and params a criterion takes, with app labels', async () => {
    const ruled = reportJob();
    ruled.criteria[0]!.rule = { evidenceKind: 'quoted-passage', params: { section: 'Summary', minimumWords: 20, exact: false } };
    const server = mockServer(jobRoutes(() => [ruled]));
    const store = createActingAsStore({ defaultActingAs: { identity: REVIEWER, role: 'reviewer' }, storage: null });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch, getActingAs: store.get });
    render(
      <LabelsProvider labels={{ 'evidenceKind.quoted-passage': 'Quoted passage' }}>
        <JobDetail client={client} jobId="job-report" actingAsStore={store} allowedRoles={['reviewer']} pollIntervalMs={60_000} />
      </LabelsProvider>,
    );
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });
    const summary = criterionSection('The report includes a summary section.');
    expect(within(summary).getByText('Evidence required:', { exact: false }).textContent).toBe(
      'Evidence required: Quoted passage',
    );
    const params = within(summary).getByRole('list', { name: 'Rule parameters' });
    expect(within(params).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      'section: Summary',
      'minimumWords: 20',
      'exact: false',
    ]);
    const totals = criterionSection('The session counts add up to the stated total.');
    expect(within(totals).getByText('Evidence required:', { exact: false }).textContent).toBe(
      'Evidence required: Any kind this app accepts',
    );
  });

  it('says when no author was recorded', async () => {
    setup(() => [reportJob()]);
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });
    expect(screen.getByText('Written by').nextSibling?.textContent).toBe('Not recorded');
  });

  it('lists where each criterion stands first, with the checks that turned a claim away', async () => {
    setup(() => [reportJob()]);
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });
    const overview = screen.getByRole('region', { name: 'Where each criterion stands' });
    const items = within(overview).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual([
      'The report includes a summary section.?Awaiting review',
      'The session counts add up to the stated total.✗Rejected by a checkFailed: totals-match',
      'Every action item has a due date.↩Returned',
    ]);
    // Each criterion links to its own section further down.
    const link = within(overview).getByRole('link', {
      name: 'The session counts add up to the stated total.',
    });
    const target = document.getElementById(decodeURIComponent(link.getAttribute('href')?.slice(1) ?? ''));
    expect(target).toBe(criterionSection('The session counts add up to the stated total.'));
  });

  it('shows every criterion with the status of its latest claim that still counts', async () => {
    setup(() => [reportJob()]);
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });
    const status = (wording: string) =>
      within(criterionSection(wording)).getByText('Status:', { exact: false }).textContent;
    expect(status('The report includes a summary section.')).toBe('Status: ?Awaiting review');
    expect(status('The session counts add up to the stated total.')).toBe(
      'Status: ✗Rejected by a check',
    );
    expect(status('Every action item has a due date.')).toBe('Status: ↩Returned');
  });

  it('shows each claim with its evidence, checks and verdict, retired ones included', async () => {
    setup(() => [reportJob()], {}, {
      evidenceRenderers: {
        'quoted-passage': (e) => <blockquote>{(e.payload as { quote: string }).quote}</blockquote>,
      },
    });
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });

    // App renderer for one kind, JSON for a kind without a renderer.
    expect(screen.getByText('Summary: three sample sessions were held.').tagName).toBe(
      'BLOCKQUOTE',
    );
    expect(
      within(criterionSection('The session counts add up to the stated total.')).getByText(
        /"stated": 365/,
      ),
    ).toBeDefined();
    expect(screen.getByText(/The rows add up to 355, not 365\./)).toBeDefined();

    const dates = criterionSection('Every action item has a due date.');
    expect(within(dates).getAllByRole('article')).toHaveLength(2);
    expect(within(dates).getByText('Retired (criterion changed)')).toBeDefined();
    expect(within(dates).getByText('Every action item is listed.')).toBeDefined();
    expect(within(dates).getByText('Item 4 has no due date in the quoted table.')).toBeDefined();
    expect(within(dates).getAllByText(AGENT).length).toBeGreaterThan(0);
  });

  it('gives verdict controls only to the claim awaiting review', async () => {
    setup(() => [reportJob()]);
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });
    const [accept] = screen.getAllByRole('button', { name: 'Accept' });
    expect(screen.getAllByRole('button', { name: 'Accept' })).toHaveLength(1);
    expect(
      within(criterionSection('The report includes a summary section.')).getByRole('button', {
        name: 'Accept',
      }),
    ).toBe(accept);
  });

  it('records a verdict as the chosen identity, then refetches and shows it', async () => {
    let current = reportJob();
    const { server, user } = setup(() => [current], {
      'POST /jobs/job-report/claims/clm-summary/verdict': (call) => {
        const body = call.body as { decision: 'return'; reason: string };
        const [summary, ...rest] = current.criteria;
        if (!summary) throw new Error('missing criterion');
        current = {
          ...current,
          criteria: [
            {
              ...summary,
              claims: summary.claims.map((c) => ({
                ...c,
                status: 'returned' as const,
                verdict: {
                  decision: body.decision,
                  reviewerIdentity: call.headers.get('X-Acting-Identity') ?? '',
                  reason: body.reason,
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
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });

    const identity = screen.getByRole('textbox', { name: 'Identity' });
    await user.clear(identity);
    await user.type(identity, 'reviewer-b');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Role' }), 'lead');

    const summary = criterionSection('The report includes a summary section.');
    await user.click(within(summary).getByRole('button', { name: 'Return' }));
    await user.keyboard('The summary is on page 2, not page 1.');
    await user.click(within(summary).getByRole('button', { name: 'Record return' }));

    expect(
      await within(summary).findByText('The summary is on page 2, not page 1.'),
    ).toBeDefined();
    expect(within(summary).getByText('reviewer-b')).toBeDefined();
    expect(within(summary).queryByRole('button', { name: 'Return' })).toBeNull();

    const verdictCall = server.calls.find((c) => c.path.endsWith('/verdict'));
    expect(verdictCall?.body).toEqual({
      decision: 'return',
      reason: 'The summary is on page 2, not page 1.',
    });
    expect(verdictCall?.headers.get('X-Acting-Identity')).toBe('reviewer-b');
    expect(verdictCall?.headers.get('X-Acting-Role')).toBe('lead');
    // One initial fetch and one immediate refetch; the poll interval is a minute.
    expect(server.calls.filter((c) => c.path === '/jobs/job-report')).toHaveLength(2);
    expect(document.activeElement).toBe(
      document.getElementById('marrow-claim-clm-summary'),
    );
  });

  it("shows the server's refusal of a verdict", async () => {
    const { user } = setup(() => [reportJob()], {
      'POST /jobs/job-report/claims/clm-summary/verdict': () =>
        errorResponse(
          403,
          'SELF_REVIEW_FORBIDDEN',
          'You submitted this evidence, so you cannot review it. Ask another reviewer.',
        ),
    });
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await user.click(screen.getByRole('button', { name: 'Record accept' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'You submitted this evidence, so you cannot review it. Ask another reviewer.',
    );
  });

  it('labels a self-reviewed verdict and offers no run on a done job', async () => {
    setup(() => [doneJob()]);
    await screen.findByRole('heading', { level: 2, name: 'Sample training module' });
    expect(headerStatus()).toBe('Status: ●Done');
    expect(screen.getByText('Self-reviewed')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Start agent run' })).toBeNull();
  });

  it('starts an agent run and shows the result', async () => {
    let current = draftJob();
    const { server, user } = setup(() => [current], {
      'POST /jobs/job-draft/runs': () => {
        current = {
          ...current,
          status: 'in_review',
          runStartedAt: '2026-11-20T09:10:00.000Z',
          runCompletedAt: '2026-11-20T09:11:00.000Z',
        };
        return json(200, current);
      },
    });
    await screen.findByText('No agent run yet.');
    await user.click(screen.getByRole('button', { name: 'Start agent run' }));
    expect(await screen.findByText('Finished')).toBeDefined();
    expect(server.calls.some((c) => c.method === 'POST' && c.path === '/jobs/job-draft/runs')).toBe(
      true,
    );
  });

  it('shows a failed agent run from the job state', async () => {
    let current = draftJob();
    const { user } = setup(() => [current], {
      'POST /jobs/job-draft/runs': () => {
        current = {
          ...current,
          runStartedAt: '2026-11-20T09:10:00.000Z',
          runCompletedAt: '2026-11-20T09:10:05.000Z',
          lastRunError: 'No scripted evidence for criterion crit-draft.',
        };
        return json(500, {
          error: { code: 'AGENT_RUN_ERROR', message: 'The agent run failed.' },
          jobState: current,
        });
      },
    });
    await screen.findByText('No agent run yet.');
    await user.click(screen.getByRole('button', { name: 'Start agent run' }));
    expect(
      await screen.findByText('No scripted evidence for criterion crit-draft.'),
    ).toBeDefined();
    expect(screen.getByText('The last agent run failed:')).toBeDefined();
  });

  describe('a job left running', () => {
    const REFUSAL =
      'An agent run is already in progress, started at 2026-11-20T09:10:00.000Z; a new run can replace it once it has run for more than 10 minutes. Wait for the current run to finish, then start a new one.';
    function runningJob(): JobState {
      return { ...draftJob(), status: 'running', runStartedAt: '2026-11-20T09:10:00.000Z', runCompletedAt: null };
    }
    const runCalls = (calls: Array<{ method: string; path: string }>) =>
      calls.filter((c) => c.method === 'POST' && c.path === '/jobs/job-draft/runs');

    it('offers a new run, says the server allows one only after its time limit, and shows its refusal', async () => {
      const { server, user } = setup(() => [runningJob()], {
        'POST /jobs/job-draft/runs': () => errorResponse(409, 'RUN_IN_PROGRESS', REFUSAL),
      });
      await screen.findByText('The agent is running. This page updates on its own.');
      expect(screen.queryByRole('button', { name: 'Start agent run' })).toBeNull();
      expect(
        screen.getByText(
          'If the run seems stuck, you can start a new one in its place. The server allows that only once the run has gone on longer than its time limit; until then it refuses and says what the limit is.',
        ),
      ).toBeDefined();
      await user.click(screen.getByRole('button', { name: 'Start a new run' }));
      expect((await screen.findByRole('alert')).textContent).toBe(REFUSAL);
      expect(runCalls(server.calls)).toHaveLength(1);
    });

    it('replaces the run when the server allows it', async () => {
      let current = runningJob();
      const { user } = setup(() => [current], {
        'POST /jobs/job-draft/runs': () => {
          current = {
            ...current,
            status: 'in_review',
            runStartedAt: '2026-11-20T10:00:00.000Z',
            runCompletedAt: '2026-11-20T10:01:00.000Z',
          };
          return json(200, current);
        },
      });
      await screen.findByText('The agent is running. This page updates on its own.');
      await user.click(screen.getByRole('button', { name: 'Start a new run' }));
      expect(await screen.findByText('Finished')).toBeDefined();
      expect(screen.queryByRole('button', { name: 'Start a new run' })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('offers no new run while a run started from this screen is still going', async () => {
      let current = draftJob();
      let finish!: () => void;
      // Polled often, so the screen sees the job running while the request is still open.
      const { server, user } = setup(
        () => [current],
        {
          'POST /jobs/job-draft/runs': async () => {
            current = runningJob();
            await new Promise<void>((resolve) => (finish = resolve));
            current = { ...current, status: 'in_review', runCompletedAt: '2026-11-20T09:11:00.000Z' };
            return json(200, current);
          },
        },
        { pollIntervalMs: 20 },
      );
      await screen.findByText('No agent run yet.');
      await user.click(screen.getByRole('button', { name: 'Start agent run' }));
      expect(await screen.findByText('Starting the agent run…')).toBeDefined();
      expect(await screen.findByText('The agent is running. This page updates on its own.')).toBeDefined();
      expect(screen.queryByRole('button', { name: 'Start a new run' })).toBeNull();
      finish();
      expect(await screen.findByText('Finished')).toBeDefined();
      expect(runCalls(server.calls)).toHaveLength(1);
    });
  });

  it('focuses the claim a link points at', async () => {
    setup(() => [reportJob()], {}, { focusClaimId: 'clm-totals' });
    await screen.findByRole('heading', { level: 2, name: 'Sample monthly report' });
    expect(document.activeElement).toBe(document.getElementById('marrow-claim-clm-totals'));
  });

  it("uses the app's wording", async () => {
    const server = mockServer(jobRoutes(() => [reportJob()]));
    const store = createActingAsStore({
      defaultActingAs: { identity: REVIEWER, role: 'reviewer' },
      storage: null,
    });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    render(
      <LabelsProvider labels={{ criteriaHeading: 'Checklist', 'field.period': 'Reporting period' }}>
        <JobDetail client={client} jobId="job-report" actingAsStore={store} allowedRoles={[]} />
      </LabelsProvider>,
    );
    expect(await screen.findByRole('heading', { level: 3, name: 'Checklist' })).toBeDefined();
    expect(screen.getByText('Reporting period')).toBeDefined();
  });
});
