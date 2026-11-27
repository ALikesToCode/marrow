import type { Check, Criterion, JobState } from '@marrow/core';
import {
  columnIndex,
  figureAfter,
  findQuotes,
  findSection,
  parseFigure,
  sameLabel,
  sectionTitles,
  tablesIn,
} from '../document';
import type { Section, Table } from '../document';
import { fail, figuresField, jobDeliverable, numberField, pass } from './evidence';
import type { JobDeliverable, Lookup } from './evidence';
import { sumRule } from './rule';
import type { SumRule } from './rule';

/**
 * The figure-sum checks. The section, the column and where the stated total is all come from the
 * item's rule; the figures and the total come from the deliverable. The agent's figures and total
 * are held to the deliverable's, and the sum is worked out from the deliverable's own column.
 */

interface SumSection {
  deliverable: JobDeliverable;
  rule: SumRule;
  section: Section;
}

interface SumColumn extends SumSection {
  table: Table;
  /** The column's heading as the deliverable writes it. */
  name: string;
  /** The figures in the column, total rows left out. */
  values: number[];
}

interface SumTotal extends SumColumn {
  total: number;
}

function readSection(snapshot: Readonly<JobState>, criterion: Readonly<Criterion>): Lookup<SumSection> {
  const deliverable = jobDeliverable(snapshot);
  if (!deliverable.ok) return deliverable;
  const rule = sumRule(criterion);
  if (!rule.ok) return rule;
  const { code, text } = deliverable.value;
  const section = findSection(text, rule.value.section);
  if (section === undefined) {
    return {
      ok: false,
      reason:
        `Deliverable ${code} has no section headed "${rule.value.section}", the section this item's rule names. ` +
        `Its sections are: ${sectionTitles(text).join(', ')}.`,
    };
  }
  return { ok: true, value: { deliverable: deliverable.value, rule: rule.value, section } };
}

/** A row that holds a total rather than a figure to add: "Total", or the total row the rule names. */
function isTotalRow(row: readonly string[], rule: SumRule): boolean {
  const label = row[0] ?? '';
  return /^total$/i.test(label) || (rule.total.kind === 'row' && sameLabel(label, rule.total.label));
}

function readColumn(snapshot: Readonly<JobState>, criterion: Readonly<Criterion>): Lookup<SumColumn> {
  const found = readSection(snapshot, criterion);
  if (!found.ok) return found;
  const { deliverable, rule, section } = found.value;
  const tables = tablesIn(deliverable.text, section);
  const holding = tables.filter((table) => columnIndex(table, rule.column) >= 0);
  if (holding.length === 0) {
    const headings = tables.flatMap((table) => table.header);
    return {
      ok: false,
      reason:
        `No table under "${section.title}" has a column headed "${rule.column}", the column this item's rule names.` +
        (headings.length === 0 ? ' That section has no table.' : ` Its table columns are: ${headings.join(', ')}.`),
    };
  }
  if (holding.length > 1) {
    return {
      ok: false,
      reason: `${holding.length} tables under "${section.title}" have a column headed "${rule.column}", so the rule does not say which one to add up.`,
    };
  }
  const table = holding[0] as Table;
  const index = columnIndex(table, rule.column);
  const name = table.header[index] ?? rule.column;
  const rows = table.rows.filter((row) => !isTotalRow(row, rule));
  const values: number[] = [];
  for (const row of rows) {
    const value = parseFigure(row[index] ?? '');
    if (value === null) {
      return {
        ok: false,
        reason: `The "${name}" column under "${section.title}" has a cell that is not a figure: "${row[index] ?? ''}" in the row "${row[0] ?? ''}".`,
      };
    }
    values.push(value);
  }
  if (values.length === 0) return { ok: false, reason: `The "${name}" column under "${section.title}" has no figures to add up.` };
  return { ok: true, value: { ...found.value, table, name, values } };
}

function readTotal(snapshot: Readonly<JobState>, criterion: Readonly<Criterion>): Lookup<SumTotal> {
  const found = readColumn(snapshot, criterion);
  if (!found.ok) return found;
  const { deliverable, rule, section, table, name } = found.value;
  if (rule.total.kind === 'row') {
    const label = rule.total.label;
    const rows = table.rows.filter((row) => sameLabel(row[0] ?? '', label));
    if (rows.length !== 1) {
      return {
        ok: false,
        reason:
          rows.length === 0
            ? `The table under "${section.title}" has no row labelled "${label}", the total row this item's rule names.`
            : `The table under "${section.title}" has ${rows.length} rows labelled "${label}", so the rule does not point to one total.`,
      };
    }
    const cell = rows[0]?.[columnIndex(table, rule.column)] ?? '';
    const total = parseFigure(cell);
    if (total === null) {
      return { ok: false, reason: `The "${label}" row of the "${name}" column under "${section.title}" holds "${cell}", which is not a figure.` };
    }
    return { ok: true, value: { ...found.value, total } };
  }
  const phrase = rule.total.phrase;
  const places = findQuotes(deliverable.text, phrase).filter(
    (span) => span.start >= section.bodyStart && span.end <= section.end,
  );
  if (places.length === 0) {
    return {
      ok: false,
      reason: `The words "${phrase}", which this item's rule says come just before the stated total, are not under "${section.title}".`,
    };
  }
  const figures = places.map((span) => figureAfter(deliverable.text, span, section.end));
  if (figures.some((figure) => figure === null)) {
    return { ok: false, reason: `No figure follows "${phrase}" in its sentence under "${section.title}".` };
  }
  const distinct = [...new Set(figures)];
  if (distinct.length > 1) {
    return {
      ok: false,
      reason: `"${phrase}" comes before different figures under "${section.title}" (${distinct.join(', ')}), so the rule does not point to one total.`,
    };
  }
  return { ok: true, value: { ...found.value, total: distinct[0] as number } };
}

/** Where the stated total is, for messages: 'in the "Total" row' or 'after "The module runs for"'. */
function whereTotal(rule: SumRule): string {
  return rule.total.kind === 'row' ? `in the "${rule.total.label}" row` : `after "${rule.total.phrase}"`;
}

/** The section the rule names exists in the deliverable. */
export const sectionExists: Check = {
  name: 'section-exists',
  run(_evidence, snapshot, criterion) {
    const name = 'section-exists';
    const found = readSection(snapshot, criterion);
    if (!found.ok) return fail(name, found.reason);
    const { deliverable, section } = found.value;
    return pass(name, `Deliverable ${deliverable.code} has a section headed "${section.title}", the section this item's rule names.`);
  },
};

/** The agent's figures are exactly the column the rule names, in order and in full. */
export const figuresMatchTable: Check = {
  name: 'figures-match-table',
  run(evidence, snapshot, criterion) {
    const name = 'figures-match-table';
    const found = readColumn(snapshot, criterion);
    if (!found.ok) return fail(name, found.reason);
    const { name: column, section, values } = found.value;
    const parts = figuresField(evidence, 'parts');
    if (parts === null || parts.length === 0) return fail(name, `The evidence lists no figures to compare with the "${column}" column.`);
    const same = parts.length === values.length && parts.every((part, i) => part === values[i]);
    if (!same) {
      return fail(
        name,
        `The evidence gives the figures ${parts.join(', ')}, but the "${column}" column under "${section.title}", ` +
          `which this item's rule names, holds ${values.join(', ')}.`,
      );
    }
    return pass(name, `${parts.join(', ')} are the "${column}" column of the table under "${section.title}", the column this item's rule names.`);
  },
};

/** The agent's total is the one the deliverable states where the rule says the total is. */
export const totalIsStated: Check = {
  name: 'total-is-stated',
  run(evidence, snapshot, criterion) {
    const name = 'total-is-stated';
    const found = readTotal(snapshot, criterion);
    if (!found.ok) return fail(name, found.reason);
    const { rule, section, total } = found.value;
    const stated = numberField(evidence, 'statedTotal');
    const where = `${whereTotal(rule)} under "${section.title}"`;
    if (stated === null) return fail(name, `The evidence states no total. The deliverable gives ${total} ${where}.`);
    if (stated !== total) return fail(name, `The evidence states a total of ${stated}, but the deliverable gives ${total} ${where}.`);
    return pass(name, `The deliverable gives ${total} ${where}, the total the evidence states.`);
  },
};

/** The deliverable's own column adds up to the total it states. Reads nothing from the evidence. */
export const figuresAddUp: Check = {
  name: 'figures-add-up',
  run(_evidence, snapshot, criterion) {
    const name = 'figures-add-up';
    const found = readTotal(snapshot, criterion);
    if (!found.ok) return fail(name, found.reason);
    const { rule, name: column, section, values, total } = found.value;
    const sum = values.reduce((running, value) => running + value, 0);
    const working = values.join(' + ');
    if (Math.abs(sum - total) > 1e-9) {
      return fail(
        name,
        `The "${column}" figures under "${section.title}" add up to ${sum} (${working}), not the stated total of ${total} ${whereTotal(rule)}.`,
      );
    }
    return pass(name, `${working} = ${sum}, the stated total ${whereTotal(rule)}.`);
  },
};
