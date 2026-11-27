import { describe, expect, it } from 'vitest';
import {
  documentTitle,
  figureAfter,
  findColumnWithFigures,
  findQuote,
  findQuotes,
  findSection,
  labelledDates,
  longDate,
  matchingColumn,
  numericColumns,
  regionOf,
  sectionTitles,
  tablesIn,
  wordsIn,
} from '../src/document';
import { deliverableText } from '../src/sample';

const report = deliverableText('deliverables/monthly-report-october.md') ?? '';
const moduleText = deliverableText('deliverables/module-3-classroom-assessment.md') ?? '';

describe('wordsIn', () => {
  it('counts runs of letters, not markup, figures or dots', () => {
    expect(wordsIn('| --- | --- |')).toEqual([]);
    expect(wordsIn('| Total | 15 | 365 |')).toEqual(['Total']);
    expect(wordsIn("A five-minute check, don't skip it.")).toEqual(['A', 'five', 'minute', 'check', "don't", 'skip', 'it']);
    expect(wordsIn('Lehrkräfte geschult')).toEqual(['Lehrkräfte', 'geschult']);
  });
});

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
    expect(findQuotes(report, ' \n ')).toEqual([]);
  });

  it('finds every place a quote appears, in order', () => {
    const spans = findQuotes(report, 'Brackenholt');
    expect(spans.map((span) => report.slice(span.start, span.end))).toEqual(['Brackenholt', 'Brackenholt', 'Brackenholt', 'Brackenholt']);
    expect(spans.map((span) => span.start)).toEqual([...spans.map((span) => span.start)].sort((a, b) => a - b));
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

  it('finds a section by name, ignoring case', () => {
    const section = findSection(report, 'training DELIVERED');
    expect(section?.title).toBe('Training delivered');
    expect(findSection(report, 'Expenditure against budget')).toBeUndefined();
  });

  it('places a span between two headings, or nowhere when it touches a heading line', () => {
    const late = regionOf(report, findQuote(report, 'Printed trackers reached Corrowick four days late.')!);
    expect(late?.section?.title).toBe('Issues and risks');
    expect(report.slice(late!.start, late!.end).trim().startsWith('- Road closures')).toBe(true);
    expect(regionOf(report, findQuote(report, 'Submitted 4 November 2026')!)?.section).toBeNull();
    expect(regionOf(report, findQuote(report, '241 passed. ## Issues and risks')!)).toBeNull();
    expect(regionOf(report, findQuote(report, '## Summary Training continued')!)).toBeNull();
    expect(regionOf(report, findQuote(report, '# Monthly Progress Report')!)).toBeNull();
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

  it('reads each table with its heading cells and body rows, total row included', () => {
    const [table] = tablesIn(report, findSection(report, 'Training delivered')!);
    expect(table?.header).toEqual(['District', 'Sessions held', 'Teachers trained']);
    expect(table?.rows.at(-1)).toEqual(['Total', '15', '365']);
  });

  it('finds the section and column that hold exactly the given figures', () => {
    const found = findColumnWithFigures(report, [6, 4, 5]);
    expect([found?.section.title, found?.column.name]).toEqual(['Training delivered', 'Sessions held']);
    expect(findColumnWithFigures(report, [6, 4])).toBeUndefined();
  });

  it('matches figures only to a whole column, in order', () => {
    const section = findSection(moduleText, 'Session plan')!;
    expect(matchingColumn(moduleText, section, [30, 45, 40, 45, 20])?.name).toBe('Minutes');
    expect(matchingColumn(moduleText, section, [30, 45, 40, 45])).toBeUndefined();
    expect(matchingColumn(moduleText, section, [45, 30, 40, 45, 20])).toBeUndefined();
  });
});

describe('figures and dates in a passage', () => {
  it('reads the first figure after a span, in the same sentence only', () => {
    const after = (text: string, phrase: string) => figureAfter(text, findQuote(text, phrase)!);
    expect(after(report, 'A total of')).toBe(365);
    expect(after(report, 'against a target of')).toBe(400);
    expect(after('A total of 1,250 teachers.', 'A total of')).toBe(1250);
    expect(after('Version 1.2 of the guide.', 'Version')).toBe(1.2);
    expect(after('The total is given below. It is 40.', 'The total is')).toBeNull();
    expect(after('The total is\n\n40 teachers.', 'The total is')).toBeNull();
  });

  it('reads the dates written straight after a label, in words or ISO form, ignoring case', () => {
    const dates = (text: string, label: string) => labelledDates(text, label).map((found) => found.date);
    expect(dates(report, 'Submitted')).toEqual(['2026-11-04']);
    expect(dates(moduleText, 'submitted')).toEqual(['2026-10-12']);
    expect(dates('Submitted: 2026-11-09. Revised on 10 November 2026.', 'Submitted')).toEqual(['2026-11-09']);
    expect(dates('Date of  submission\non 3 November 2026', 'date of submission')).toEqual(['2026-11-03']);
    expect(dates('Submitted 4 November 2026; resubmitted 9 November 2026', 'Submitted')).toEqual(['2026-11-04']);
    expect(dates('Submitted 4 November 2026, Submitted 9 November 2026', 'Submitted')).toEqual(['2026-11-04', '2026-11-09']);
  });

  it('does not count a label with no date after it, or an impossible date', () => {
    expect(labelledDates(report, 'Submitted by')).toEqual([]);
    expect(labelledDates('Submitted 31 November 2026', 'Submitted')).toEqual([]);
    expect(labelledDates('Submitted 4 Novembre 2026', 'Submitted')).toEqual([]);
    expect(labelledDates('Submitted 4 November 2026', ' ')).toEqual([]);
    const [found] = labelledDates(report, 'Submitted');
    expect(report.slice(found!.span.start, found!.span.end)).toBe('Submitted 4 November 2026');
    expect(longDate('2026-11-05')).toBe('5 November 2026');
  });
});
