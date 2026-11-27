import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ErrorBanner } from '../src/components/error-banner';
import { EvidenceSlot } from '../src/components/evidence-slot';
import { LabelsProvider } from '../src/components/labels-context';
import { LastUpdated } from '../src/components/last-updated';
import { LoadingSpinner } from '../src/components/loading-spinner';
import { StatusBadge, type BadgeStatus } from '../src/components/status-badge';

describe('StatusBadge', () => {
  it('always shows the status as text', () => {
    const statuses: Array<[BadgeStatus, string]> = [
      ['draft', 'Draft'],
      ['running', 'Agent running'],
      ['in_review', 'In review'],
      ['done', 'Done'],
      ['submitted', 'Submitted'],
      ['rejected_by_check', 'Rejected by a check'],
      ['awaiting_review', 'Awaiting review'],
      ['accepted', 'Accepted'],
      ['returned', 'Returned'],
      ['retired', 'Retired (criterion changed)'],
      ['no_claim', 'No claim yet'],
    ];
    for (const [status, text] of statuses) {
      const { container, unmount } = render(<StatusBadge status={status} />);
      expect(container.textContent).toContain(text);
      unmount();
    }
  });

  it('uses the app label when there is one', () => {
    render(
      <LabelsProvider labels={{ claimReturnedLabel: 'Sent back' }}>
        <StatusBadge status="returned" />
      </LabelsProvider>,
    );
    expect(screen.getByText('Sent back')).toBeDefined();
  });
});

describe('EvidenceSlot', () => {
  const evidence = { evidenceKind: 'quoted-passage', payload: { quote: 'Sample quote.' } };

  it('falls back to formatted JSON when no renderer is registered', () => {
    const { container } = render(<EvidenceSlot evidence={evidence} />);
    expect(screen.getByText('Evidence kind: quoted-passage')).toBeDefined();
    expect(container.querySelector('pre code')?.textContent).toBe(
      JSON.stringify(evidence.payload, null, 2),
    );
  });

  it("uses the app's renderer for the evidence kind", () => {
    render(
      <EvidenceSlot
        evidence={evidence}
        renderers={{
          'quoted-passage': (e) => <blockquote>{(e.payload as { quote: string }).quote}</blockquote>,
        }}
      />,
    );
    expect(screen.getByText('Sample quote.').tagName).toBe('BLOCKQUOTE');
  });

  it('shows the raw data when a renderer throws', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = render(
      <EvidenceSlot
        evidence={evidence}
        renderers={{
          'quoted-passage': () => {
            throw new Error('renderer bug');
          },
        }}
      />,
    );
    spy.mockRestore();
    expect(screen.getByText(/could not be shown in its usual form/)).toBeDefined();
    expect(container.querySelector('pre code')?.textContent).toContain('Sample quote.');
  });

  it('says so when there is no payload', () => {
    render(<EvidenceSlot evidence={{ evidenceKind: 'empty', payload: undefined }} />);
    expect(screen.getByText('No evidence data.')).toBeDefined();
  });
});

describe('LoadingSpinner, ErrorBanner and LastUpdated', () => {
  it('announces loading', () => {
    render(<LoadingSpinner />);
    expect(screen.getByRole('status', { name: 'Loading…' }).textContent).toContain('Loading…');
  });

  it('shows the message and calls retry from the keyboard', async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(<ErrorBanner message="The job store could not be read." retry={retry} />);
    expect(screen.getByRole('alert').textContent).toContain('The job store could not be read.');
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Try again' }));
    await user.keyboard('{Enter}');
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('shows the update time as HH:MM:SS', () => {
    const at = new Date(2026, 10, 27, 14, 3, 9);
    const { container } = render(<LastUpdated at={at} />);
    expect(container.textContent).toMatch(/^Last updated: 14:03:09$/);
    expect(container.querySelector('time')?.getAttribute('dateTime')).toBe(at.toISOString());
  });
});
