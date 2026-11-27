import type { Check, Criterion, CriterionRule } from '@marrow/core';
import { fail, pass } from './evidence';
import type { Lookup } from './evidence';

/**
 * The rule the officer set on a checklist item: the evidence kind it takes, and the params that
 * tell the checks where in the deliverable to look. The checks read those from the criterion,
 * never from the evidence the agent gives.
 */

export type RuleParams = CriterionRule['params'];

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

/** The item has a rule for this kind of evidence. A claim on an item with no rule never passes. */
export const criterionHasRule: Check = {
  name: 'criterion-has-rule',
  run(evidence, _snapshot, criterion) {
    const name = 'criterion-has-rule';
    const params = ruleParams(criterion, evidence.evidenceKind);
    if (!params.ok) return fail(name, params.reason);
    return pass(name, `This item's rule takes ${evidence.evidenceKind} evidence.`);
  },
};
