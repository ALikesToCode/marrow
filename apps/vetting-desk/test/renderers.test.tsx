import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Evidence } from '@marrow/core';
import { evidenceRenderers } from '../src/web/renderers';

const OCTOBER = 'deliverables/monthly-report-october.md';

function render(evidence: Evidence): string {
  const renderer = evidenceRenderers[evidence.evidenceKind];
  if (renderer === undefined) throw new Error(`no renderer for ${evidence.evidenceKind}`);
  return renderToStaticMarkup(<>{renderer(evidence)}</>);
}

describe('evidence renderers', () => {
  it('shows a quoted passage highlighted in its section of the deliverable', () => {
    const html = render({
      evidenceKind: 'quoted-passage',
      payload: { deliverable: OCTOBER, quote: 'They are rescheduled for 18 and 19 November.' },
    });
    expect(html).toContain('<mark class="vd-mark">They are rescheduled for 18 and 19 November.</mark>');
    expect(html).toContain('under &quot;Issues and risks&quot;');
  });

  it('keeps the line break of a quote that spans two lines', () => {
    const html = render({
      evidenceKind: 'quoted-passage',
      payload: {
        deliverable: 'deliverables/module-3-classroom-assessment.md',
        quote: 'complete for all five pupils and each pupil is placed in a group',
      },
    });
    expect(html).toContain('<mark class="vd-mark">complete for all five pupils\nand each pupil is placed in a group</mark>');
  });

  it('says plainly when the quoted passage is not in the deliverable', () => {
    const html = render({
      evidenceKind: 'quoted-passage',
      payload: { deliverable: OCTOBER, quote: 'Expenditure in October was 92 per cent of the approved monthly budget.' },
    });
    expect(html).toContain('<strong>Not found.</strong> This passage does not appear anywhere in &quot;Monthly Progress Report: October 2026&quot;.');
    expect(html).not.toContain('<mark');
  });

  it('shows the figures as a table with the computed and stated totals', () => {
    const html = render({
      evidenceKind: 'figure-sum',
      payload: {
        deliverable: OCTOBER,
        section: 'Training delivered',
        parts: [148, 86, 121],
        statedTotal: 365,
        quote: 'A total of 365 teachers were trained in October',
      },
    });
    expect(html).toContain('<th scope="row">Aldermere</th><td class="vd-num">148</td>');
    expect(html).toContain('<th scope="row">Computed total</th><td class="vd-num">355</td>');
    expect(html).toContain('<th scope="row">Stated total</th><td class="vd-num">365</td>');
    expect(html).toContain('The figures add up to 355, not the stated total of 365.');
  });

  it('notes when the cited deliverable is not on file', () => {
    const html = render({ evidenceKind: 'date-not-after', payload: { deliverable: 'deliverables/none.md', quote: 'x', date: '2026-11-04' } });
    expect(html).toContain('4 November 2026');
    expect(html).toContain('is not on file');
  });
});
