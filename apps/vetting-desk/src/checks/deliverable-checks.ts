import type { Check } from '@marrow/core';
import { collapseSpaces, describeRegion, findQuotes, findSection, hasTableMarkup, regionOf, sectionTitles, wordsIn } from '../document';
import { fail, jobDeliverable, pass, specField, textField } from './evidence';
import { quoteRule } from './rule';

/**
 * The fewest words a quote may have, counting only words with letters in them. A two-word quote is
 * found almost anywhere and proves nothing, and figures such as "148 86 121" are no text.
 */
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

/**
 * The quoted passage is text, not a table row: it has no table markup ("|"). Figures in a table are
 * for a figure-sum item, whose checks read the column. The passage appears in the deliverable the
 * job spec names, within one section: not across a heading. When the item's rule names a section,
 * the passage must be in that one.
 */
export const quoteInDeliverable: Check = {
  name: 'quote-in-deliverable',
  run(evidence, snapshot, criterion) {
    const name = 'quote-in-deliverable';
    const deliverable = jobDeliverable(snapshot);
    if (!deliverable.ok) return fail(name, deliverable.reason);
    const { code, text } = deliverable.value;
    const quote = textField(evidence, 'quote');
    if (quote === null) return fail(name, 'The evidence has no quoted passage.');
    if (hasTableMarkup(quote)) {
      return fail(
        name,
        `The quote "${collapseSpaces(quote)}" has table markup in it ("|"), so it is part of a table, not a passage of text. ` +
          'Quote a sentence from the text. Figures in a table are proved by an item with a figure-sum rule, whose checks read the column and add it up.',
      );
    }
    const words = wordsIn(quote).length;
    if (words < MIN_QUOTE_WORDS) {
      return fail(
        name,
        `The quote "${collapseSpaces(quote)}" is too short to show anything: it has ${words === 1 ? '1 word' : `${words} words`} ` +
          `with letters in it, and a quote needs at least ${MIN_QUOTE_WORDS}. Quote the whole sentence.`,
      );
    }
    const matches = findQuotes(text, quote);
    if (matches.length === 0) {
      return fail(name, `The quoted passage is not in deliverable ${code}, even allowing for line breaks.`);
    }
    const placed = matches.flatMap((span) => {
      const region = regionOf(text, span);
      return region === null ? [] : [{ span, region }];
    });
    const first = placed[0];
    if (first === undefined) {
      return fail(name, `The quoted passage runs across a heading in deliverable ${code}, so it is not from one section. Quote one section only.`);
    }
    const rule = quoteRule(criterion);
    const wanted = rule.ok ? rule.value.section : null;
    if (wanted === null) return pass(name, `Found in deliverable ${code}, ${describeRegion(first.region)}.`);

    const section = findSection(text, wanted);
    if (section === undefined) {
      return fail(
        name,
        `The quoted passage is ${describeRegion(first.region)} in deliverable ${code}, which has no section headed "${wanted}", ` +
          `the section this item's rule takes its quote from. Its sections are: ${sectionTitles(text).join(', ')}.`,
      );
    }
    const inside = placed.find(({ span }) => span.start >= section.bodyStart && span.end <= section.end);
    if (inside === undefined) {
      return fail(
        name,
        `The quoted passage is ${describeRegion(first.region)} in deliverable ${code}, not under "${section.title}", ` +
          `the section this item's rule takes its quote from.`,
      );
    }
    const within = inside.region.section?.start === section.start ? '' : `, within "${section.title}"`;
    return pass(name, `Found in deliverable ${code}, ${describeRegion(inside.region)}${within}, the section this item's rule names.`);
  },
};
