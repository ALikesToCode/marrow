import type { Check } from '@marrow/core';
import { collapseSpaces, findQuote, sectionAt } from '../document';
import { fail, jobDeliverable, pass, specField, textField } from './evidence';

/** The fewest words a quote may have. A two-word quote is found almost anywhere and proves nothing. */
export const MIN_QUOTE_WORDS = 3;

/** The evidence names the deliverable from the job spec, so the screen shows the right document. */
export const citesJobDeliverable: Check = {
  name: 'cites-job-deliverable',
  run(evidence, snapshot) {
    const name = 'cites-job-deliverable';
    const expected = specField(snapshot, 'deliverable');
    if (expected === null) return fail(name, 'The job spec names no deliverable, so the evidence cannot cite it.');
    const code = specField(snapshot, 'deliverableCode') ?? expected;
    const cited = textField(evidence, 'deliverable');
    if (cited === null) {
      return fail(name, `The evidence does not say which deliverable it quotes. It must cite ${code} ("${expected}").`);
    }
    if (cited !== expected) return fail(name, `The evidence cites "${cited}", but this job vets ${code} ("${expected}").`);
    return pass(name, `The evidence cites ${code}, the deliverable named in the job spec.`);
  },
};

/** The quoted passage appears in the deliverable the job spec names. */
export const quoteInDeliverable: Check = {
  name: 'quote-in-deliverable',
  run(evidence, snapshot) {
    const name = 'quote-in-deliverable';
    const deliverable = jobDeliverable(snapshot);
    if (!deliverable.ok) return fail(name, deliverable.reason);
    const { code, text } = deliverable.value;
    const quote = textField(evidence, 'quote');
    if (quote === null) return fail(name, 'The evidence has no quoted passage.');
    if (collapseSpaces(quote).split(' ').length < MIN_QUOTE_WORDS) {
      return fail(name, `The quote "${collapseSpaces(quote)}" is too short to show anything. Quote the whole sentence.`);
    }
    const found = findQuote(text, quote);
    if (found === null) {
      return fail(name, `The quoted passage is not in deliverable ${code}, even allowing for line breaks.`);
    }
    const section = sectionAt(text, found.start);
    return pass(name, section ? `Found in deliverable ${code}, under "${section.title}".` : `Found in deliverable ${code}.`);
  },
};
