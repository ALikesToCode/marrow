import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../src/api-client';
import { JobList } from '../src/components/job-list';
import { LabelsProvider } from '../src/components/labels-context';
import type { JobState } from '../src/types';
import {
  doneJob,
  draftJob,
  errorResponse,
  jobRoutes,
  json,
  mockServer,
  reportJob,
} from './fixtures';

function clientFor(jobs: () => JobState[]) {
  const server = mockServer(jobRoutes(jobs));
  return { server, client: createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch }) };
}

function bodyRows() {
  const table = screen.getByRole('table', { name: 'Jobs' });
  const [, ...rows] = within(table).getAllByRole('row');
  return rows.map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));
}

describe('JobList', () => {
  it('shows a loading state first', () => {
    const client = createApiClient({ baseUrl: '/api', fetch: () => new Promise(() => {}) });
    render(<JobList client={client} />);
    expect(screen.getByRole('status', { name: 'Loading…' })).toBeDefined();
    expect(screen.getByRole('heading', { level: 2, name: 'Jobs' })).toBeDefined();
  });

  it('says when there are no jobs, with the update time', async () => {
    const { client } = clientFor(() => []);
    render(<JobList client={client} />);
    expect(await screen.findByText('No jobs yet.')).toBeDefined();
    expect(screen.getByText(/^Last updated:/).textContent).toMatch(
      /^Last updated: \d{2}:\d{2}:\d{2}$/,
    );
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows the error and recovers when Try again is pressed', async () => {
    const user = userEvent.setup();
    let failing = true;
    const server = mockServer({
      ...jobRoutes(() => [draftJob()]),
      'GET /jobs': () =>
        failing
          ? errorResponse(500, 'STORAGE_ERROR', 'The job store could not be read. Try again.')
          : json(200, { jobs: [{ id: 'job-draft', createdAt: draftJob().createdAt }] }),
    });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    render(<JobList client={client} />);

    expect((await screen.findByRole('alert')).textContent).toContain(
      'The job store could not be read. Try again.',
    );
    failing = false;
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('link', { name: 'Sample draft job' })).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a job that cannot be read as an error row, and the other jobs as usual', async () => {
    const server = mockServer({
      ...jobRoutes(() => [reportJob()]),
      'GET /jobs': () =>
        json(200, {
          jobs: [
            { id: 'job-broken', createdAt: '2026-11-20T08:00:00.000Z' },
            { id: 'job-report', createdAt: reportJob().createdAt },
          ],
        }),
      'GET /jobs/job-broken': () => errorResponse(500, 'REPLAY_ERROR', "The job's stored record is damaged."),
    });
    const client = createApiClient({ baseUrl: server.baseUrl, fetch: server.fetch });
    render(<JobList client={client} />);
    await screen.findByRole('table', { name: 'Jobs' });
    expect(bodyRows()).toEqual([
      ['job-broken', "This job could not be loaded: The job's stored record is damaged."],
      ['job-report', 'Sample monthly report', '◆In review'],
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows each job with its id, a link to it and its status as text', async () => {
    const { client } = clientFor(() => [reportJob(), doneJob(), draftJob()]);
    render(<JobList client={client} jobHref={(id) => `#/jobs/${id}`} />);
    await screen.findByRole('table', { name: 'Jobs' });

    expect(bodyRows()).toEqual([
      ['job-report', 'Sample monthly report', '◆In review'],
      ['job-module', 'Sample training module', '●Done'],
      ['job-draft', 'Sample draft job', '○Draft'],
    ]);
    expect(
      screen.getByRole('link', { name: 'Sample monthly report' }).getAttribute('href'),
    ).toBe('#/jobs/job-report');
    expect(screen.getByText(/^Last updated:/)).toBeDefined();
  });

  it('sorts by title and status from the keyboard', async () => {
    const user = userEvent.setup();
    const { client } = clientFor(() => [reportJob(), doneJob(), draftJob()]);
    render(<JobList client={client} />);
    await screen.findByRole('table');

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Title/ }));
    await user.keyboard('{Enter}');
    expect(screen.getByRole('columnheader', { name: /^Title/ }).getAttribute('aria-sort')).toBe(
      'ascending',
    );
    expect(bodyRows().map((row) => row[1])).toEqual([
      'Sample draft job',
      'Sample monthly report',
      'Sample training module',
    ]);

    await user.keyboard(' ');
    expect(screen.getByRole('columnheader', { name: /^Title/ }).getAttribute('aria-sort')).toBe(
      'descending',
    );

    await user.tab();
    await user.keyboard('{Enter}');
    expect(bodyRows().map((row) => row[2])).toEqual(['○Draft', '◆In review', '●Done']);
    expect(screen.getByRole('columnheader', { name: /^Title/ }).hasAttribute('aria-sort')).toBe(
      false,
    );
  });

  it('picks up a status change on its next poll', async () => {
    let current = reportJob();
    const { client } = clientFor(() => [current]);
    render(<JobList client={client} pollIntervalMs={20} />);
    await screen.findByText('In review');

    current = { ...current, status: 'done' };
    await waitFor(() => expect(screen.getByText('Done')).toBeDefined());
  });

  it("uses the app's wording", async () => {
    const { client } = clientFor(() => []);
    render(
      <LabelsProvider labels={{ jobListTitle: 'Deliverables', noJobs: 'No deliverables yet.' }}>
        <JobList client={client} />
      </LabelsProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Deliverables' })).toBeDefined();
    expect(await screen.findByText('No deliverables yet.')).toBeDefined();
  });
});
