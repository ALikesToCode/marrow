import type { Check } from '@marrow/core';
import { calendarDate, datesIn, longDate } from '../document';
import { fail, pass, specField, textField } from './evidence';

/** The date in the evidence is the one the quoted passage gives. */
export const dateMatchesQuote: Check = {
  name: 'date-matches-quote',
  run(evidence) {
    const name = 'date-matches-quote';
    const date = calendarDate(textField(evidence, 'date') ?? '');
    if (date === null) return fail(name, 'The evidence gives no date in the form YYYY-MM-DD.');
    const quote = textField(evidence, 'quote');
    if (quote === null) return fail(name, 'The evidence has no quoted passage that gives the date.');
    const written = datesIn(quote);
    if (written.length === 0) return fail(name, `The quoted passage contains no date, so it cannot show ${longDate(date)}.`);
    if (!written.includes(date)) {
      return fail(name, `The quoted passage gives ${written.map(longDate).join(' and ')}, not ${longDate(date)}.`);
    }
    return pass(name, `The quoted passage gives ${longDate(date)}.`);
  },
};

/** The date is on or before the due date in the job spec. */
export const onOrBeforeDueDate: Check = {
  name: 'on-or-before-due-date',
  run(evidence, snapshot) {
    const name = 'on-or-before-due-date';
    const due = calendarDate(specField(snapshot, 'dueDate') ?? '');
    if (due === null) return fail(name, 'The job spec has no due date to compare the date with.');
    const date = calendarDate(textField(evidence, 'date') ?? '');
    if (date === null) return fail(name, 'The evidence gives no date in the form YYYY-MM-DD.');
    if (date > due) return fail(name, `${longDate(date)} is after the due date of ${longDate(due)} set in the job spec.`);
    return pass(name, `${longDate(date)} is on or before the due date of ${longDate(due)}.`);
  },
};
