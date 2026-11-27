import type { ReactNode } from 'react';
import type { Evidence, EvidenceRenderers } from '@marrow/ui';
import {
  describeRegion,
  documentTitle,
  findColumnWithFigures,
  findQuote,
  findQuotes,
  hasTableMarkup,
  longDate,
  regionOf,
} from '../document';
import { deliverableText } from '../sample';

/**
 * How each evidence kind is shown to the officer. The deliverable comes from the evidence's
 * citation, which the cites-job-deliverable check holds to the job spec. A renderer sees only the
 * evidence, not the item's rule, so it shows what the agent gives; the check results say what the
 * deliverable gives. A quote is shown at the first place it sits within one section (findQuotes
 * and regionOf). When the rule names a section and the passage also appears earlier in another
 * one, the quote check uses the place in the rule's section, and its result names that section.
 */
export const evidenceRenderers: EvidenceRenderers = {
  'quoted-passage': (evidence) => <QuotedPassage evidence={evidence} />,
  'figure-sum': (evidence) => <FigureSum evidence={evidence} />,
  'date-not-after': (evidence) => <DatedPassage evidence={evidence} />,
};

function field(evidence: Evidence, name: string): unknown {
  const payload = evidence.payload;
  return payload !== null && typeof payload === 'object' && Object.hasOwn(payload, name)
    ? (payload as Record<string, unknown>)[name]
    : undefined;
}

function textField(evidence: Evidence, name: string): string | null {
  const value = field(evidence, name);
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function QuotedPassage({ evidence }: { evidence: Evidence }) {
  const quote = textField(evidence, 'quote');
  const deliverable = textField(evidence, 'deliverable');
  return (
    <div className="vd-evidence">
      <Quote quote={quote} />
      {quote !== null && hasTableMarkup(quote) ? (
        <TableRowNotice deliverable={deliverable} />
      ) : (
        <InDeliverable deliverable={deliverable} quote={quote} />
      )}
    </div>
  );
}

/** A quote with table markup is turned away by the quote check, so it is not shown as found. */
function TableRowNotice({ deliverable }: { deliverable: string | null }) {
  const text = deliverable === null ? undefined : deliverableText(deliverable);
  return (
    <>
      <p className="vd-notice vd-notice--missing">
        <strong>A table row, not text.</strong> This quote has table markup ("|") in it, so the quote check turns
        it away. Figures in a table are claimed with figures and their total, which the checks add up.
      </p>
      {text !== undefined && <WholeDeliverable title={documentTitle(text) ?? deliverable ?? 'the deliverable'} text={text} />}
    </>
  );
}

/**
 * The figures and total the agent gives. The renderer sees only the evidence, not the item's rule,
 * so it shows the agent's reading; the check results say what the deliverable itself gives.
 */
function FigureSum({ evidence }: { evidence: Evidence }) {
  const rawParts = field(evidence, 'parts');
  const parts = Array.isArray(rawParts) && rawParts.every((p) => typeof p === 'number') ? (rawParts as number[]) : [];
  const rawTotal = field(evidence, 'statedTotal');
  const stated = typeof rawTotal === 'number' ? rawTotal : null;
  const deliverable = textField(evidence, 'deliverable');
  const text = deliverable === null ? undefined : deliverableText(deliverable);
  const found = text !== undefined && parts.length > 0 ? findColumnWithFigures(text, parts) : undefined;
  const column = found?.column;
  const computed = parts.reduce((sum, part) => sum + part, 0);
  const adds = stated !== null && Math.abs(computed - stated) < 1e-9;

  return (
    <div className="vd-evidence">
      <table className="vd-figures">
        <caption>
          Figures the agent read
          {found ? `: the "${found.column.name}" column under "${found.section.title}"` : ''}
        </caption>
        <thead>
          <tr>
            <th scope="col">{column?.labelHeading || 'Figure'}</th>
            <th scope="col" className="vd-num">
              {column?.name ?? 'Value'}
            </th>
          </tr>
        </thead>
        <tbody>
          {parts.map((part, i) => (
            <tr key={i}>
              <th scope="row">{column?.rowLabels[i] ?? `Figure ${i + 1}`}</th>
              <td className="vd-num">{part}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Computed total</th>
            <td className="vd-num">{computed}</td>
          </tr>
          <tr>
            <th scope="row">Stated total the agent read</th>
            <td className="vd-num">{stated ?? 'not given'}</td>
          </tr>
        </tfoot>
      </table>
      <p className={`vd-verdict-line ${adds ? 'vd-verdict-line--ok' : 'vd-verdict-line--bad'}`}>
        <span aria-hidden="true">{adds ? '✓ ' : '✗ '}</span>
        {adds
          ? `These figures add up to the stated total of ${stated}.`
          : `These figures add up to ${computed}, not the stated total of ${stated ?? '(none given)'}.`}
      </p>
      <p className="vd-hint">
        The checks do not take these figures on trust. They read the column and the stated total that this
        item's rule names from the deliverable itself, and add up the deliverable's own column.
      </p>
      {text === undefined ? (
        <p className="vd-notice">The deliverable this evidence cites is not on file, so it cannot be shown here.</p>
      ) : (
        <WholeDeliverable title={documentTitle(text) ?? deliverable ?? 'the deliverable'} text={text} />
      )}
    </div>
  );
}

/** The date the agent gives, and where the deliverable writes that date, if it does. */
function DatedPassage({ evidence }: { evidence: Evidence }) {
  const date = textField(evidence, 'date');
  const deliverable = textField(evidence, 'deliverable');
  const text = deliverable === null ? undefined : deliverableText(deliverable);
  const written = date === null || text === undefined ? null : [longDate(date), date].find((form) => findQuote(text, form) !== null);
  return (
    <div className="vd-evidence">
      <dl className="vd-pairs">
        <div>
          <dt>Date the agent gives</dt>
          <dd>{date === null ? 'none' : longDate(date)}</dd>
        </div>
      </dl>
      <p className="vd-hint">
        The checks do not take this date on trust. They read the date written after the label this item's rule
        names, such as "Submitted", from the deliverable itself, and compare that date with the due date in the
        job spec.
      </p>
      <InDeliverable deliverable={deliverable} quote={written ?? (date === null ? null : longDate(date))} what="date" />
    </div>
  );
}

function Quote({ quote, lead = 'The agent quotes:' }: { quote: string | null; lead?: string }) {
  return (
    <>
      <p className="vd-evidence__lead">{lead}</p>
      <blockquote className="vd-quote">{quote ?? '(no quote given)'}</blockquote>
    </>
  );
}

/** The deliverable's text around the quote, with the quote highlighted, or a plain notice. */
function InDeliverable(props: { deliverable: string | null; quote: string | null; what?: 'passage' | 'date' }) {
  const { deliverable, quote, what = 'passage' } = props;
  const text = deliverable === null ? undefined : deliverableText(deliverable);
  if (text === undefined) {
    return <p className="vd-notice">The deliverable this evidence cites is not on file, so it cannot be shown here.</p>;
  }
  const title = documentTitle(text) ?? deliverable ?? 'the deliverable';
  const matches = quote === null ? [] : findQuotes(text, quote);
  // The first place the passage sits within one section, as the quote check finds it when the
  // rule names no section.
  const placed = matches.flatMap((span) => {
    const region = regionOf(text, span);
    return region === null ? [] : [{ span, region }];
  })[0];
  if (placed === undefined) {
    return (
      <>
        <p className="vd-notice vd-notice--missing">
          {matches.length === 0 ? (
            <>
              <strong>Not found.</strong> This {what} does not appear anywhere in "{title}".
            </>
          ) : (
            <>
              <strong>Not from one section.</strong> This {what} runs across a heading in "{title}".
            </>
          )}
        </p>
        <WholeDeliverable title={title} text={text} />
      </>
    );
  }
  const { span, region } = placed;
  return (
    <figure className="vd-excerpt">
      <figcaption>
        <strong>Found</strong> in "{title}", {describeRegion(region)}.{' '}
        {what === 'date' ? 'The date is highlighted.' : 'The quoted passage is highlighted.'}
      </figcaption>
      <Highlighted
        label={`Excerpt from "${title}"`}
        text={text}
        from={region.section?.start ?? 0}
        to={region.end}
        start={span.start}
        end={span.end}
      />
      <WholeDeliverable title={title} text={text} mark={span} />
    </figure>
  );
}

function WholeDeliverable(props: { title: string; text: string; mark?: { start: number; end: number } }) {
  const { title, text, mark } = props;
  const label = `Whole text of "${title}"`;
  return (
    <details className="vd-whole">
      <summary>Show the whole deliverable</summary>
      {mark ? (
        <Highlighted label={label} text={text} from={0} to={text.length} start={mark.start} end={mark.end} />
      ) : (
        <ScrollingText label={label}>{text}</ScrollingText>
      )}
    </details>
  );
}

function Highlighted(props: { label: string; text: string; from: number; to: number; start: number; end: number }): ReactNode {
  const { label, text, from, to, start, end } = props;
  return (
    <ScrollingText label={label}>
      {text.slice(from, start)}
      <mark className="vd-mark">{text.slice(start, end)}</mark>
      {text.slice(end, to)}
    </ScrollingText>
  );
}

/** Deliverable text in a panel that scrolls. Focusable and named, so it can be scrolled from the keyboard. */
function ScrollingText({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="vd-doc" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  );
}
