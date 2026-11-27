import type { Check } from '@marrow/core';
import { findSection, matchingColumn, mentionsFigure, numericColumns, sectionTitles } from '../document';
import { fail, figuresField, jobDeliverable, numberField, pass, textField } from './evidence';

/** The section the figures come from exists in the deliverable. */
export const sectionExists: Check = {
  name: 'section-exists',
  run(evidence, snapshot) {
    const name = 'section-exists';
    const deliverable = jobDeliverable(snapshot);
    if (!deliverable.ok) return fail(name, deliverable.reason);
    const { code, text } = deliverable.value;
    const wanted = textField(evidence, 'section');
    if (wanted === null) return fail(name, 'The evidence does not name the section its figures come from.');
    const section = findSection(text, wanted);
    if (section === undefined) {
      return fail(name, `Deliverable ${code} has no section headed "${wanted}". Its sections are: ${sectionTitles(text).join(', ')}.`);
    }
    return pass(name, `Deliverable ${code} has a section headed "${section.title}".`);
  },
};

/** The figures are read from the deliverable: they are one whole column of a table in that section. */
export const figuresMatchTable: Check = {
  name: 'figures-match-table',
  run(evidence, snapshot) {
    const name = 'figures-match-table';
    const deliverable = jobDeliverable(snapshot);
    if (!deliverable.ok) return fail(name, deliverable.reason);
    const { code, text } = deliverable.value;
    const parts = figuresField(evidence, 'parts');
    if (parts === null || parts.length < 2) return fail(name, 'The evidence must list at least two figures to add up.');
    const wanted = textField(evidence, 'section') ?? '';
    const section = findSection(text, wanted);
    if (section === undefined) {
      return fail(name, `The figures cannot be read, because deliverable ${code} has no section headed "${wanted}".`);
    }
    const column = matchingColumn(text, section, parts);
    if (column === undefined) {
      const columns = numericColumns(text, section);
      const held = columns.map((c) => `${c.name} (${c.values.join(', ')})`).join('; ');
      return fail(
        name,
        `The figures ${parts.join(', ')} are not a column of any table under "${section.title}".` +
          (held === '' ? ' That section has no table of figures.' : ` Its table columns hold: ${held}.`),
      );
    }
    return pass(name, `They are the "${column.name}" column of the table under "${section.title}".`);
  },
};

/** The stated total is the one the quoted passage gives. */
export const totalIsQuoted: Check = {
  name: 'total-is-quoted',
  run(evidence) {
    const name = 'total-is-quoted';
    const total = numberField(evidence, 'statedTotal');
    if (total === null) return fail(name, 'The evidence states no total.');
    const quote = textField(evidence, 'quote');
    if (quote === null) return fail(name, 'The evidence has no quoted passage that states the total.');
    if (!mentionsFigure(quote, total)) return fail(name, `The quoted passage does not state the total of ${total}.`);
    return pass(name, `The quoted passage states the total of ${total}.`);
  },
};

/** The figures add up to the stated total. */
export const figuresAddUp: Check = {
  name: 'figures-add-up',
  run(evidence, snapshot) {
    const name = 'figures-add-up';
    const parts = figuresField(evidence, 'parts');
    const total = numberField(evidence, 'statedTotal');
    if (parts === null || parts.length === 0) return fail(name, 'The evidence lists no figures to add up.');
    if (total === null) return fail(name, 'The evidence states no total to compare the figures with.');
    const sum = parts.reduce((running, part) => running + part, 0);
    const working = parts.join(' + ');
    if (Math.abs(sum - total) > 1e-9) {
      return fail(name, `${describeFigures(evidence, snapshot, parts)} add up to ${sum} (${working}), not the stated total of ${total}.`);
    }
    return pass(name, `${working} = ${sum}, the stated total.`);
  },
};

/** 'The "Teachers trained" figures under "Training delivered"', or 'The figures' when unknown. */
function describeFigures(
  evidence: Parameters<Check['run']>[0],
  snapshot: Parameters<Check['run']>[1],
  parts: readonly number[],
): string {
  const deliverable = jobDeliverable(snapshot);
  if (!deliverable.ok) return 'The figures';
  const section = findSection(deliverable.value.text, textField(evidence, 'section') ?? '');
  if (section === undefined) return 'The figures';
  const column = matchingColumn(deliverable.value.text, section, parts);
  return column === undefined
    ? `The figures under "${section.title}"`
    : `The "${column.name}" figures under "${section.title}"`;
}
