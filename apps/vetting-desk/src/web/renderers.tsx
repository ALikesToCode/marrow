import type { ReactNode } from 'react';
import type { Evidence, EvidenceRenderers } from '@marrow/ui';
import {
  documentTitle,
  findQuote,
  findSection,
  longDate,
  matchingColumn,
  sectionAt,
  sectionsOf,
} from '../document';
import { deliverableText } from '../sample';

/**
 * How each evidence kind is shown to the officer. The deliverable comes from the evidence's
 * citation, which the cites-job-deliverable check holds to the job spec, and the quote is
 * located with the same findQuote the checks use.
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
  return (
    <div className="vd-evidence">
      <Quote quote={quote} />
      <InDeliverable deliverable={textField(evidence, 'deliverable')} quote={quote} />
    </div>
  );
}

function FigureSum({ evidence }: { evidence: Evidence }) {
  const rawParts = field(evidence, 'parts');
  const parts = Array.isArray(rawParts) && rawParts.every((p) => typeof p === 'number') ? (rawParts as number[]) : [];
  const rawTotal = field(evidence, 'statedTotal');
  const stated = typeof rawTotal === 'number' ? rawTotal : null;
  const sectionName = textField(evidence, 'section');
  const deliverable = textField(evidence, 'deliverable');
  const text = deliverable === null ? undefined : deliverableText(deliverable);
  const section = text !== undefined && sectionName !== null ? findSection(text, sectionName) : undefined;
  const column = text !== undefined && section !== undefined ? matchingColumn(text, section, parts) : undefined;
  const computed = parts.reduce((sum, part) => sum + part, 0);
  const adds = stated !== null && Math.abs(computed - stated) < 1e-9;
  const quote = textField(evidence, 'quote');

  return (
    <div className="vd-evidence">
      <table className="vd-figures">
        <caption>
          Figures the agent read from {sectionName === null ? 'the deliverable' : `“${sectionName}”`}
          {column ? `, ${column.name} column` : ''}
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
            <th scope="row">Stated total</th>
            <td className="vd-num">{stated ?? 'not given'}</td>
          </tr>
        </tfoot>
      </table>
      <p className={`vd-verdict-line ${adds ? 'vd-verdict-line--ok' : 'vd-verdict-line--bad'}`}>
        <span aria-hidden="true">{adds ? '✓ ' : '✗ '}</span>
        {adds
          ? `The figures add up to the stated total of ${stated}.`
          : `The figures add up to ${computed}, not the stated total of ${stated ?? '(none given)'}.`}
      </p>
      <Quote quote={quote} lead="The total is stated in:" />
      <InDeliverable deliverable={deliverable} quote={quote} />
    </div>
  );
}

function DatedPassage({ evidence }: { evidence: Evidence }) {
  const date = textField(evidence, 'date');
  const quote = textField(evidence, 'quote');
  return (
    <div className="vd-evidence">
      <dl className="vd-pairs">
        <div>
          <dt>Date the agent gives</dt>
          <dd>{date === null ? 'none' : longDate(date)}</dd>
        </div>
      </dl>
      <p className="vd-hint">The checks compare it with the due date in the job spec, not with any date the agent supplies.</p>
      <Quote quote={quote} />
      <InDeliverable deliverable={textField(evidence, 'deliverable')} quote={quote} />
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
function InDeliverable({ deliverable, quote }: { deliverable: string | null; quote: string | null }) {
  const text = deliverable === null ? undefined : deliverableText(deliverable);
  if (text === undefined) {
    return <p className="vd-notice">The deliverable this evidence cites is not on file, so it cannot be shown here.</p>;
  }
  const title = documentTitle(text) ?? deliverable ?? 'the deliverable';
  const span = quote === null ? null : findQuote(text, quote);
  if (span === null) {
    return (
      <>
        <p className="vd-notice vd-notice--missing">
          <strong>Not found.</strong> This passage does not appear anywhere in “{title}”.
        </p>
        <WholeDeliverable title={title} text={text} />
      </>
    );
  }
  const section = sectionAt(text, span.start);
  const from = section?.start ?? 0;
  const to = section?.end ?? firstSectionStart(text);
  return (
    <figure className="vd-excerpt">
      <figcaption>
        <strong>Found</strong> in “{title}”{section ? `, under “${section.title}”` : ''}. The quoted passage is
        highlighted.
      </figcaption>
      <Highlighted
        label={`Excerpt from “${title}”`}
        text={text}
        from={from}
        to={to}
        start={span.start}
        end={span.end}
      />
      <WholeDeliverable title={title} text={text} mark={span} />
    </figure>
  );
}

function WholeDeliverable(props: { title: string; text: string; mark?: { start: number; end: number } }) {
  const { title, text, mark } = props;
  const label = `Whole text of “${title}”`;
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

/** Where the first section below the title starts: the end of the document's opening lines. */
function firstSectionStart(text: string): number {
  return sectionsOf(text).find((section) => section.level > 1)?.start ?? text.length;
}
