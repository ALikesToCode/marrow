/**
 * Reading a deliverable: finding a quote, its sections, the tables in a section and the dates in
 * a passage. Pure functions over plain text, shared by the checks and the evidence renderers, so
 * the screen highlights exactly the passage the check found.
 */

export interface Span {
  /** Offset of the first character in the original text. */
  start: number;
  /** Offset just after the last character in the original text. */
  end: number;
}

/** Collapses every run of whitespace, line breaks included, to one space and trims the ends. */
export function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/**
 * The words in a passage: runs of letters, such as "teachers" or "don't". Table markup ("| --- |"),
 * figures and dots are not words, so they do not make a short quote look long. "Five-minute" is
 * two words.
 */
export function wordsIn(passage: string): string[] {
  return passage.match(/\p{L}+(?:['’]\p{L}+)*/gu) ?? [];
}

/**
 * Whether a passage has Markdown table markup in it: the "|" between table cells. A quote with one
 * is a table row or part of one, not a passage of text.
 */
export function hasTableMarkup(passage: string): boolean {
  return passage.includes('|');
}

/**
 * Where a quote first appears in the text. The deliverables are hard-wrapped, so the quote matches
 * when it appears after runs of whitespace in both are collapsed to one space. The span is in the
 * original text. Returns null when the quote is blank or not in the text.
 */
export function findQuote(text: string, quote: string): Span | null {
  return findQuotes(text, quote)[0] ?? null;
}

/** Every place the quote appears in the text, in order and not overlapping, matched as findQuote does. */
export function findQuotes(text: string, quote: string): Span[] {
  const needle = collapseSpaces(quote);
  if (needle === '') return [];
  const collapsed: string[] = [];
  const origin: number[] = [];
  let inSpace = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] ?? '';
    if (/\s/.test(char)) {
      if (!inSpace) {
        collapsed.push(' ');
        origin.push(i);
      }
      inSpace = true;
    } else {
      collapsed.push(char);
      origin.push(i);
      inSpace = false;
    }
  }
  const haystack = collapsed.join('');
  const spans: Span[] = [];
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
    const start = origin[at];
    const last = origin[at + needle.length - 1];
    if (start !== undefined && last !== undefined) spans.push({ start, end: last + 1 });
  }
  return spans;
}

export interface Section {
  title: string;
  /** 1 for "#", 2 for "##" and so on. */
  level: number;
  /** Offset where the heading line starts. */
  start: number;
  /** Offset just after the heading line. */
  bodyStart: number;
  /** Offset where the next heading of the same or a higher level starts, or the end of the text. */
  end: number;
}

/** Every Markdown heading in the text, with the span of the section it opens. */
export function sectionsOf(text: string): Section[] {
  const headings: Array<Omit<Section, 'end'>> = [];
  const pattern = /^(#{1,6})[ \t]+(.+?)[ \t#]*$/gm;
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    const hashes = match[1] ?? '';
    headings.push({
      title: collapseSpaces(match[2] ?? ''),
      level: hashes.length,
      start: match.index,
      bodyStart: match.index + match[0].length,
    });
  }
  return headings.map((heading, i) => {
    const next = headings.slice(i + 1).find((later) => later.level <= heading.level);
    return { ...heading, end: next?.start ?? text.length };
  });
}

/** The document's title: its first top-level heading. */
export function documentTitle(text: string): string | undefined {
  return sectionsOf(text).find((section) => section.level === 1)?.title;
}

/** The section headed `name` (ignoring case and spacing), not counting the document title. */
export function findSection(text: string, name: string): Section | undefined {
  const wanted = collapseSpaces(name).toLowerCase();
  if (wanted === '') return undefined;
  return sectionsOf(text).find((section) => section.level > 1 && section.title.toLowerCase() === wanted);
}

/** Titles of the sections below the document title, in order. */
export function sectionTitles(text: string): string[] {
  return sectionsOf(text)
    .filter((section) => section.level > 1)
    .map((section) => section.title);
}

/** The part of a deliverable between one heading line and the next. */
export interface Region {
  /** The heading above the region, or null for the opening lines: the title and what follows it. */
  section: Section | null;
  /** Offset just after the heading line above, or 0 for the opening lines. */
  start: number;
  /** Offset where the next heading line starts, or the end of the text. */
  end: number;
}

/**
 * The region that holds the whole span, or null when the span runs into or across a heading line,
 * so that it is not text from one section.
 */
export function regionOf(text: string, span: Span): Region | null {
  const headings = sectionsOf(text);
  if (headings.some((heading) => heading.start < span.end && span.start < heading.bodyStart)) return null;
  const above = headings.filter((heading) => heading.bodyStart <= span.start).at(-1);
  const next = headings.find((heading) => heading.start > span.start);
  return {
    section: above !== undefined && above.level > 1 ? above : null,
    start: above?.bodyStart ?? 0,
    end: next?.start ?? text.length,
  };
}

/** Where a region is, for messages: 'under "Field trial"' or 'in its opening lines'. */
export function describeRegion(region: Region): string {
  return region.section === null ? 'in its opening lines, before the first section' : `under "${region.section.title}"`;
}

export interface TableColumn {
  /** The column's heading cell. */
  name: string;
  /** The heading of the table's first column, such as "District". */
  labelHeading: string;
  /** The first cell of each row, such as a district name. */
  rowLabels: string[];
  values: number[];
}

/** A Markdown table: its heading cells and its body rows, each row as its cells. */
export interface Table {
  header: string[];
  rows: string[][];
}

/** Every Markdown table in a section, subsections included. */
export function tablesIn(text: string, section: Section): Table[] {
  const lines = text.slice(section.bodyStart, section.end).split('\n');
  const tables: Table[] = [];
  let block: string[][] = [];
  const flush = () => {
    const [header, separator, ...rows] = block;
    if (header !== undefined && separator !== undefined && separator.every((cell) => /^:?-+:?$/.test(cell))) {
      tables.push({ header, rows });
    }
    block = [];
  };
  for (const line of lines) {
    if (line.trim().startsWith('|')) block.push(cellsOf(line));
    else flush();
  }
  flush();
  return tables;
}

/** True when two labels, such as a heading and a rule param, are the same, ignoring case and spacing. */
export function sameLabel(a: string, b: string): boolean {
  return collapseSpaces(a).toLowerCase() === collapseSpaces(b).toLowerCase();
}

/** The position of the column headed `name` in the table, ignoring case and spacing, or -1. */
export function columnIndex(table: Table, name: string): number {
  return table.header.findIndex((cell) => sameLabel(cell, name));
}

/**
 * The numeric columns of every Markdown table in a section. Rows whose first cell reads "Total"
 * are left out, since they are what the figures should add up to.
 */
export function numericColumns(text: string, section: Section): TableColumn[] {
  return tablesIn(text, section).flatMap(columnsOf);
}

function cellsOf(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => collapseSpaces(cell));
}

function columnsOf({ header, rows }: Table): TableColumn[] {
  const body = rows.filter((row) => !/^total$/i.test(row[0] ?? ''));
  if (body.length === 0) return [];
  const columns: TableColumn[] = [];
  header.forEach((name, index) => {
    const values = body.map((row) => parseFigure(row[index] ?? ''));
    if (values.every((value): value is number => value !== null)) {
      columns.push({ name, labelHeading: header[0] ?? '', rowLabels: body.map((row) => row[0] ?? ''), values });
    }
  });
  return columns;
}

/** "1,250" → 1250. Anything that is not a plain number → null. */
export function parseFigure(cell: string): number | null {
  const plain = cell.replace(/,/g, '').trim();
  return /^-?\d+(\.\d+)?$/.test(plain) ? Number(plain) : null;
}

/** The table column in the section whose figures are exactly `parts`, in order. */
export function matchingColumn(text: string, section: Section, parts: readonly number[]): TableColumn | undefined {
  return numericColumns(text, section).find(
    (column) => column.values.length === parts.length && column.values.every((value, i) => value === parts[i]),
  );
}

/** The first section, below the title, with a table column whose figures are exactly `parts`. */
export function findColumnWithFigures(
  text: string,
  parts: readonly number[],
): { section: Section; column: TableColumn } | undefined {
  for (const section of sectionsOf(text)) {
    if (section.level === 1) continue;
    const column = matchingColumn(text, section, parts);
    if (column !== undefined) return { section, column };
  }
  return undefined;
}

/**
 * The first figure after the span, in the same sentence: the rest of the text up to a full stop,
 * question or exclamation mark followed by a space, or up to a blank line. Null when there is none.
 */
export function figureAfter(text: string, span: Span, end = text.length): number | null {
  const rest = text.slice(span.end, end);
  const stop = /[.!?](?=\s|$)|\n[ \t]*\n/.exec(rest);
  const sentence = stop === null ? rest : rest.slice(0, stop.index);
  const found = /\d[\d,]*(\.\d+)?/.exec(sentence);
  return found === null ? null : parseFigure(found[0].replace(/,$/, ''));
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

/** A date written in a deliverable, as "YYYY-MM-DD", and where it is written. */
export interface WrittenDate {
  date: string;
  /** The label and the date after it, in the original text. */
  span: Span;
}

/**
 * Every date written straight after the label, such as "Submitted 4 November 2026",
 * "Submitted: 2026-11-04" or "Submitted on 4 November 2026". The label matches as whole words,
 * ignoring case and spacing. "Submitted by Larkspur" has no date after the label, so it is not one.
 */
export function labelledDates(text: string, label: string): WrittenDate[] {
  const words = collapseSpaces(label)
    .split(' ')
    .filter((word) => word !== '')
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (words.length === 0) return [];
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])${words.join('\\s+')}\\s*:?\\s*(?:on\\s+)?` +
      `(?:(\\d{1,2})\\s+(\\p{L}+)\\s+(\\d{4})|(\\d{4})-(\\d{2})-(\\d{2}))(?![\\p{L}\\p{N}])`,
    'giu',
  );
  const found: WrittenDate[] = [];
  for (const match of text.matchAll(pattern)) {
    const [, day, monthName, year, isoYear, isoMonth, isoDay] = match;
    // An unknown month name gives month 0, which isoDate refuses.
    const date =
      monthName === undefined
        ? isoDate(Number(isoYear), Number(isoMonth), Number(isoDay))
        : isoDate(Number(year), MONTHS.indexOf(monthName.toLowerCase()) + 1, Number(day));
    if (date !== null) found.push({ date, span: { start: match.index, end: match.index + match[0].length } });
  }
  return found;
}

/** "YYYY-MM-DD" for a real calendar date, otherwise null. */
export function isoDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

/** The calendar date at the start of an ISO date or timestamp, or null when it has none. */
export function calendarDate(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match === null ? null : isoDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** "2026-11-04" → "4 November 2026". Returns the input when it is not a date. */
export function longDate(iso: string): string {
  const date = calendarDate(iso);
  if (date === null) return iso;
  const [year, month, day] = date.split('-').map(Number);
  const name = MONTHS[(month ?? 1) - 1] ?? '';
  return `${day} ${name.charAt(0).toUpperCase()}${name.slice(1)} ${year}`;
}
