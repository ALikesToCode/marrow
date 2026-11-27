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

  it('says when the passage runs across a heading, as the quote check does', () => {
    const html = render({
      evidenceKind: 'quoted-passage',
      payload: { deliverable: OCTOBER, quote: '241 passed. ## Issues and risks - Road closures in Brackenholt' },
    });
    expect(html).toContain('<strong>Not from one section.</strong> This passage runs across a heading');
    expect(html).not.toContain('<mark');
  });

  it('says a quote with table markup is a table row, as the quote check does, and highlights nothing', () => {
    const html = render({
      evidenceKind: 'quoted-passage',
      payload: { deliverable: OCTOBER, quote: '| District | Sessions held | Teachers trained |' },
    });
    expect(html).toContain(
      '<strong>A table row, not text.</strong> This quote has table markup (&quot;|&quot;) in it, so the quote check turns it away. ' +
        'Figures in a table are claimed with figures and their total, which the checks add up.',
    );
    expect(html).not.toContain('<mark');
  });

  it('says plainly when the quoted passage is not in the deliverable', () => {
    const html = render({
      evidenceKind: 'quoted-passage',
      payload: { deliverable: OCTOBER, quote: 'Expenditure in October was 92 per cent of the approved monthly budget.' },
    });
    expect(html).toContain('<strong>Not found.</strong> This passage does not appear anywhere in &quot;Monthly Progress Report: October 2026&quot;.');
    expect(html).not.toContain('<mark');
  });

  it("shows the agent's figures as a table with the computed and stated totals", () => {
    const html = render({ evidenceKind: 'figure-sum', payload: { deliverable: OCTOBER, parts: [148, 86, 121], statedTotal: 365 } });
    expect(html).toContain('Figures the agent read: the &quot;Teachers trained&quot; column under &quot;Training delivered&quot;');
    expect(html).toContain('<th scope="row">Aldermere</th><td class="vd-num">148</td>');
    expect(html).toContain('<th scope="row">Computed total</th><td class="vd-num">355</td>');
    expect(html).toContain('<th scope="row">Stated total the agent read</th><td class="vd-num">365</td>');
    expect(html).toContain('These figures add up to 355, not the stated total of 365.');
    expect(html).toContain('The checks do not take these figures on trust.');
  });

  it('names the column the figures come from, even when it is not the one the rule names', () => {
    const html = render({ evidenceKind: 'figure-sum', payload: { deliverable: OCTOBER, parts: [6, 4, 5], statedTotal: 15 } });
    expect(html).toContain('Figures the agent read: the &quot;Sessions held&quot; column under &quot;Training delivered&quot;');
  });

  it("highlights where the deliverable writes the agent's date, and says the checks read their own", () => {
    const html = render({ evidenceKind: 'date-not-after', payload: { deliverable: OCTOBER, date: '2026-11-04' } });
    expect(html).toContain('<dd>4 November 2026</dd>');
    expect(html).toContain('<mark class="vd-mark">4 November 2026</mark>');
    expect(html).toContain('The date is highlighted.');
    expect(html).toContain('The checks do not take this date on trust.');
  });

  it('notes when the cited deliverable is not on file', () => {
    const html = render({ evidenceKind: 'date-not-after', payload: { deliverable: 'deliverables/none.md', quote: 'x', date: '2026-11-04' } });
    expect(html).toContain('4 November 2026');
    expect(html).toContain('is not on file');
  });
});
