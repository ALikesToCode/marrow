import type { Check, Criterion, CriterionRule, FieldDescriptor } from '@marrow/core';
import { fail, pass } from './evidence';
import type { Lookup } from './evidence';

/**
 * The rule the officer set on a checklist item: the evidence kind it takes, and the params that
 * tell the checks where in the deliverable to look. The checks read those from the criterion,
 * never from the evidence the agent gives.
 */

export type RuleParams = CriterionRule['params'];

/**
 * The params each kind's rule takes, as the readers below read them. The skeleton refuses a job
 * whose rule gives any other param, leaves out a required one, or gives one that is not text, so a
 * misspelt name such as "Section" is turned away when the job is created, not ignored by a check.
 * Whether a figure-sum rule names its total in exactly one way, by "totalRow" or "totalPhrase",
 * is more than a list of params can say, so `criterionHasRule` still checks that.
 */
export const RULE_PARAMS: Readonly<Record<string, FieldDescriptor[]>> = {
  'quoted-passage': [{ name: 'section', type: 'string', required: false }],
  'figure-sum': [
    { name: 'section', type: 'string', required: true },
    { name: 'column', type: 'string', required: true },
    { name: 'totalRow', type: 'string', required: false },
    { name: 'totalPhrase', type: 'string', required: false },
  ],
  'date-not-after': [{ name: 'label', type: 'string', required: true }],
};

const NO_RULE =
  'This item has no rule, so nobody has said what evidence proves it, and every claim on it is turned away. ' +
  'Create the job again with a rule for each item.';

/** The params of the criterion's rule, when it has one for evidence of this kind. */
export function ruleParams(criterion: Readonly<Criterion>, evidenceKind: string): Lookup<RuleParams> {
  const rule = criterion.rule;
  if (rule === null) return { ok: false, reason: NO_RULE };
  if (rule.evidenceKind !== evidenceKind) {
    return { ok: false, reason: `This item's rule takes ${rule.evidenceKind} evidence, not ${evidenceKind}.` };
  }
  return { ok: true, value: rule.params };
}

/** A param the rule sets as a string with some text in it, without its surrounding spaces. */
function textParam(params: RuleParams, name: string): string | null {
  const value = Object.hasOwn(params, name) ? params[name] : undefined;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/** Where a quoted-passage item's quote must come from, as the officer set it. */
export interface QuoteRule {
  /** The section the quote must be in, or null for any one section. */
  section: string | null;
}

export function quoteRule(criterion: Readonly<Criterion>): Lookup<QuoteRule> {
  const params = ruleParams(criterion, 'quoted-passage');
  if (!params.ok) return params;
  const section = textParam(params.value, 'section');
  if (section === null && Object.hasOwn(params.value, 'section')) {
    return { ok: false, reason: 'This item\'s rule gives a "section" param that is not a section heading. Give the heading, or leave the param out.' };
  }
  return { ok: true, value: { section } };
}

/** Where a figure-sum item's figures and their stated total are, as the officer set it. */
export interface SumRule {
  /** The section that holds the table. */
  section: string;
  /** The heading of the table column whose figures are added up. */
  column: string;
  /**
   * Where the stated total is: in the table row with this first cell, or the first figure after
   * these words in the section's text.
   */
  total: { kind: 'row'; label: string } | { kind: 'phrase'; phrase: string };
}

export function sumRule(criterion: Readonly<Criterion>): Lookup<SumRule> {
  const params = ruleParams(criterion, 'figure-sum');
  if (!params.ok) return params;
  const section = textParam(params.value, 'section');
  const column = textParam(params.value, 'column');
  const row = textParam(params.value, 'totalRow');
  const phrase = textParam(params.value, 'totalPhrase');
  if (section === null) {
    return { ok: false, reason: 'This item\'s rule does not name the section that holds the figures (param "section").' };
  }
  if (column === null) {
    return { ok: false, reason: 'This item\'s rule does not name the table column to add up (param "column").' };
  }
  if ((row === null) === (phrase === null)) {
    return {
      ok: false,
      reason:
        'This item\'s rule must say in one way where the stated total is: "totalRow", the label of the table\'s ' +
        'total row, or "totalPhrase", the words just before the total in the text.',
    };
  }
  const total: SumRule['total'] = row !== null ? { kind: 'row', label: row } : { kind: 'phrase', phrase: phrase ?? '' };
  return { ok: true, value: { section, column, total } };
}

/** Which date a date-not-after item compares with the due date, as the officer set it. */
export interface DateRule {
  /** The words written just before the date, such as "Submitted". */
  label: string;
}

export function dateRule(criterion: Readonly<Criterion>): Lookup<DateRule> {
  const params = ruleParams(criterion, 'date-not-after');
  if (!params.ok) return params;
  const label = textParam(params.value, 'label');
  if (label === null) {
    return {
      ok: false,
      reason: 'This item\'s rule does not name the label written just before the date, such as "Submitted" (param "label").',
    };
  }
  return { ok: true, value: { label } };
}

/** What each evidence kind needs from its rule's params, beyond the kind itself. */
const READERS: Readonly<Record<string, (criterion: Readonly<Criterion>) => Lookup<unknown>>> = {
  'quoted-passage': quoteRule,
  'figure-sum': sumRule,
  'date-not-after': dateRule,
};

/**
 * The item has a rule for this kind of evidence, and the rule sets the params the kind's checks
 * need. A claim on an item with no rule never passes.
 */
export const criterionHasRule: Check = {
  name: 'criterion-has-rule',
  run(evidence, _snapshot, criterion) {
    const name = 'criterion-has-rule';
    const params = ruleParams(criterion, evidence.evidenceKind);
    if (!params.ok) return fail(name, params.reason);
    const reader = Object.hasOwn(READERS, evidence.evidenceKind) ? READERS[evidence.evidenceKind] : undefined;
    const read = reader?.(criterion);
    if (read !== undefined && !read.ok) return fail(name, read.reason);
    return pass(name, `This item's rule takes ${evidence.evidenceKind} evidence.`);
  },
};
