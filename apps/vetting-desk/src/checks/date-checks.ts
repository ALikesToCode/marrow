import type { Check, Criterion, JobState } from '@marrow/core';
import { calendarDate, collapseSpaces, labelledDates, longDate } from '../document';
import { fail, jobDeliverable, pass, specField, textField } from './evidence';
import type { JobDeliverable, Lookup } from './evidence';
import { dateRule } from './rule';

/**
 * The date-not-after checks. Which date counts comes from the item's rule: the one written straight
 * after the label it names, such as "Submitted". The date itself comes from the deliverable, and
 * the due date from the job spec, never from the evidence.
 */

interface LabelledDate {
  deliverable: JobDeliverable;
  label: string;
  date: string;
  /** The label and date as the deliverable writes them, such as "Submitted 4 November 2026". */
  written: string;
}

function readDate(snapshot: Readonly<JobState>, criterion: Readonly<Criterion>): Lookup<LabelledDate> {
  const deliverable = jobDeliverable(snapshot);
  if (!deliverable.ok) return deliverable;
  const rule = dateRule(criterion);
  if (!rule.ok) return rule;
  const { code, text } = deliverable.value;
  const { label } = rule.value;
  const found = labelledDates(text, label);
  const first = found[0];
  if (first === undefined) {
    return {
      ok: false,
      reason: `Deliverable ${code} has no date written straight after "${label}", the label this item's rule names.`,
    };
  }
  const dates = [...new Set(found.map((written) => written.date))];
  if (dates.length > 1) {
    return {
      ok: false,
      reason: `Deliverable ${code} gives more than one date after "${label}" (${dates.map(longDate).join(', ')}), so the rule does not point to one date.`,
    };
  }
  const written = collapseSpaces(text.slice(first.span.start, first.span.end));
  return { ok: true, value: { deliverable: deliverable.value, label, date: first.date, written } };
}

/** The agent's date is the one the deliverable writes after the label the rule names. */
export const dateMatchesDocument: Check = {
  name: 'date-matches-document',
  run(evidence, snapshot, criterion) {
    const name = 'date-matches-document';
    const found = readDate(snapshot, criterion);
    if (!found.ok) return fail(name, found.reason);
    const { deliverable, date, written } = found.value;
    const given = calendarDate(textField(evidence, 'date') ?? '');
    if (given === null) {
      return fail(name, `The evidence gives no date in the form YYYY-MM-DD. Deliverable ${deliverable.code} gives "${written}".`);
    }
    if (given !== date) {
      return fail(name, `The evidence gives ${longDate(given)}, but deliverable ${deliverable.code} gives "${written}".`);
    }
    return pass(name, `Deliverable ${deliverable.code} gives "${written}", the date the evidence gives.`);
  },
};

/** The date the deliverable writes after the label is on or before the due date in the job spec. */
export const onOrBeforeDueDate: Check = {
  name: 'on-or-before-due-date',
  run(_evidence, snapshot, criterion) {
    const name = 'on-or-before-due-date';
    const due = calendarDate(specField(snapshot, 'dueDate') ?? '');
    if (due === null) return fail(name, 'The job spec has no due date to compare the date with.');
    const found = readDate(snapshot, criterion);
    if (!found.ok) return fail(name, found.reason);
    const { deliverable, label, date } = found.value;
    const which = `${longDate(date)}, the date after "${label}" in deliverable ${deliverable.code},`;
    if (date > due) return fail(name, `${which} is after the due date of ${longDate(due)} set in the job spec.`);
    return pass(name, `${which} is on or before the due date of ${longDate(due)}.`);
  },
};
