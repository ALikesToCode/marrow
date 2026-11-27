import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ClaimRow } from '../src/components/claim-row';
import type { Claim } from '../src/types';
import { doneJob, reportJob } from './fixtures';

function claimById(id: string): Claim {
  const all = [...reportJob().criteria, ...doneJob().criteria].flatMap((c) => c.claims);
  const found = all.find((c) => c.id === id);
  if (!found) throw new Error(`no claim ${id}`);
  return found;
}

describe('ClaimRow', () => {
  it('shows the submitter, the time, the evidence and every check result', () => {
    const { container } = render(<ClaimRow claim={claimById('clm-summary')} />);
    const row = screen.getByRole('article', { name: 'Claim clm-summary' });
    expect(within(row).getByText('Awaiting review')).toBeDefined();
    expect(within(row).getByText('demo-agent')).toBeDefined();
    expect(container.querySelector('time')?.getAttribute('dateTime')).toBe(
      '2026-11-20T09:30:00.000Z',
    );
    expect(row.textContent).toContain('Summary: three sample sessions were held.');
    const checks = within(row).getAllByRole('listitem').map((li) => li.textContent);
    expect(checks).toEqual([
      '✓ quote-found: Passed',
      '✓ section-present: Passed. Found a section named Summary.',
    ]);
  });

  it('shows a failed check with its reason, as text', () => {
    render(<ClaimRow claim={claimById('clm-totals')} />);
    expect(screen.getByText('Rejected by a check')).toBeDefined();
    expect(screen.getByRole('listitem').textContent).toBe(
      '✗ totals-match: Failed. The rows add up to 355, not 365.',
    );
  });

  it('lists an expected check that has no result yet', () => {
    const claim: Claim = {
      ...claimById('clm-summary'),
      status: 'submitted',
      checkResults: [{ checkName: 'quote-found', passed: true, reason: null }],
    };
    render(<ClaimRow claim={claim} />);
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '✓ quote-found: Passed',
      '– section-present: No result yet',
    ]);
  });

  it("shows a returned claim's verdict with the reviewer's reason", () => {
    render(<ClaimRow claim={claimById('clm-dates')} />);
    const row = screen.getByRole('article');
    expect(within(row).getAllByText('Returned')).toHaveLength(2);
    expect(within(row).getByText('reviewer-a')).toBeDefined();
    expect(within(row).getByText('Item 4 has no due date in the quoted table.')).toBeDefined();
    expect(within(row).queryByText('Self-reviewed')).toBeNull();
  });

  it('labels a self-reviewed verdict', () => {
    render(<ClaimRow claim={claimById('clm-outline')} />);
    expect(screen.getByText('Self-reviewed')).toBeDefined();
    expect(
      screen.getByText('The reviewer is the same identity that submitted this evidence.'),
    ).toBeDefined();
    expect(screen.getByText('No reason given.')).toBeDefined();
  });

  it('keeps a retired claim visible with the wording it was made against', () => {
    render(<ClaimRow claim={claimById('clm-dates-old')} />);
    expect(screen.getByText('Retired (criterion changed)')).toBeDefined();
    expect(screen.getByText('Every action item is listed.').tagName).toBe('BLOCKQUOTE');
    expect(screen.getByText(/the criterion was reworded/)).toBeDefined();
  });

  it('shows the verdict form only for a claim awaiting review', async () => {
    const user = userEvent.setup();
    const onVerdict = vi.fn(async () => {});
    const { unmount } = render(<ClaimRow claim={claimById('clm-summary')} onVerdict={onVerdict} />);
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    await user.click(screen.getByRole('button', { name: 'Record accept' }));
    expect(onVerdict).toHaveBeenCalledWith('clm-summary', 'accept', null);
    unmount();

    for (const id of ['clm-totals', 'clm-dates', 'clm-dates-old', 'clm-outline']) {
      const { unmount: done } = render(<ClaimRow claim={claimById(id)} onVerdict={onVerdict} />);
      expect(screen.queryByRole('button', { name: 'Accept' })).toBeNull();
      done();
    }
  });

  it('takes focus when a verdict replaces the focused form', async () => {
    const user = userEvent.setup();
    const awaiting = claimById('clm-summary');
    const onVerdict = vi.fn(async () => {});
    const { rerender } = render(<ClaimRow claim={awaiting} onVerdict={onVerdict} />);
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(document.activeElement?.textContent).toBe('Accept');

    rerender(<ClaimRow claim={{ ...awaiting, status: 'accepted' }} onVerdict={onVerdict} />);
    expect(document.activeElement).toBe(screen.getByRole('article'));
  });

  it('carries the anchor id only when asked', () => {
    const { container, rerender } = render(<ClaimRow claim={claimById('clm-summary')} />);
    expect(container.querySelector('article')?.id).toBe('');
    rerender(<ClaimRow claim={claimById('clm-summary')} anchor />);
    expect(container.querySelector('article')?.id).toBe('marrow-claim-clm-summary');
  });
});
