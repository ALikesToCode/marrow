import { describe, expect, it } from 'vitest';
import {
  datesIn,
  documentTitle,
  findQuote,
  findSection,
  longDate,
  matchingColumn,
  mentionsFigure,
  numericColumns,
  sectionAt,
  sectionTitles,
} from '../src/document';
import { deliverableText } from '../src/sample';

const report = deliverableText('deliverables/monthly-report-october.md') ?? '';
const moduleText = deliverableText('deliverables/module-3-classroom-assessment.md') ?? '';

describe('findQuote', () => {
  it('finds a quote that spans a line break and returns the span in the original text', () => {
    const span = findQuote(moduleText, 'complete for all five pupils and each pupil is placed in a group');
    expect(span).not.toBeNull();
    expect(moduleText.slice(span!.start, span!.end)).toBe('complete for all five pupils\nand each pupil is placed in a group');
  });

  it('ignores extra spaces in the quote but not changes of wording or case', () => {
    expect(findQuote(report, '  They are   rescheduled for 18 and 19 November. ')).not.toBeNull();
    expect(findQuote(report, 'they are rescheduled for 18 and 19 November.')).toBeNull();
    expect(findQuote(report, 'They are rescheduled for 18 and 20 November.')).toBeNull();
  });

  it('finds nothing for a blank quote', () => {
    expect(findQuote(report, ' \n ')).toBeNull();
  });
});

describe('sections', () => {
  it('reads the title and the section headings', () => {
    expect(documentTitle(report)).toBe('Monthly Progress Report: October 2026');
    expect(sectionTitles(report)).toEqual([
      'Summary',
      'Training delivered',
      'Assessment results',
      'Issues and risks',
      'Plan for November',
    ]);
  });

  it('finds a section by name, ignoring case, and the section around an offset', () => {
    const section = findSection(report, 'training DELIVERED');
    expect(section?.title).toBe('Training delivered');
    const quote = findQuote(report, 'Printed trackers reached Corrowick four days late.');
    expect(sectionAt(report, quote!.start)?.title).toBe('Issues and risks');
    expect(findSection(report, 'Expenditure against budget')).toBeUndefined();
  });
});

describe('tables', () => {
  it('reads the numeric columns of a table, leaving out the total row', () => {
    const columns = numericColumns(report, findSection(report, 'Training delivered')!);
    expect(columns).toEqual([
      { name: 'Sessions held', labelHeading: 'District', rowLabels: ['Aldermere', 'Brackenholt', 'Corrowick'], values: [6, 4, 5] },
      { name: 'Teachers trained', labelHeading: 'District', rowLabels: ['Aldermere', 'Brackenholt', 'Corrowick'], values: [148, 86, 121] },
    ]);
  });

  it('matches figures only to a whole column, in order', () => {
    const section = findSection(moduleText, 'Session plan')!;
    expect(matchingColumn(moduleText, section, [30, 45, 40, 45, 20])?.name).toBe('Minutes');
    expect(matchingColumn(moduleText, section, [30, 45, 40, 45])).toBeUndefined();
    expect(matchingColumn(moduleText, section, [45, 30, 40, 45, 20])).toBeUndefined();
  });
});

describe('figures and dates in a passage', () => {
  it('finds a whole figure, not one inside another number', () => {
    expect(mentionsFigure('A total of 365 teachers', 365)).toBe(true);
    expect(mentionsFigure('A total of 1,250 teachers.', 1250)).toBe(true);
    expect(mentionsFigure('A total of 3650 teachers', 365)).toBe(false);
  });

  it('reads written and ISO dates, and rejects impossible ones', () => {
    expect(datesIn('Submitted 4 November 2026 and revised 2026-11-09')).toEqual(['2026-11-04', '2026-11-09']);
    expect(datesIn('Submitted 31 November 2026')).toEqual([]);
    expect(longDate('2026-11-05')).toBe('5 November 2026');
  });
});
