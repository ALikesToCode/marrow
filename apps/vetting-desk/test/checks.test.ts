import { describe, expect, it } from 'vitest';
import type { Check, CheckResult, Criterion, Evidence, JobState } from '@marrow/core';
import { dateMatchesQuote, onOrBeforeDueDate } from '../src/checks/date-checks';
import { citesJobDeliverable, quoteInDeliverable } from '../src/checks/deliverable-checks';
import { figuresAddUp, figuresMatchTable, sectionExists, totalIsQuoted } from '../src/checks/figure-checks';
import { criterionHasRule } from '../src/checks/rule';
import { evidence, sampleCriterion, snapshotFor } from './support/fixtures';

const MODULE = 'job-module-3';
const OCTOBER = 'job-october-report';
const MODULE_FILE = 'deliverables/module-3-classroom-assessment.md';
const OCTOBER_FILE = 'deliverables/monthly-report-october.md';

const NO_RULE: Criterion = { id: 'c1', wording: 'A criterion.', rule: null, claims: [], satisfied: false, changedBy: null };

async function run(check: Check, ev: Evidence, snapshot: JobState, criterion: Criterion = NO_RULE): Promise<CheckResult> {
  return check.run(ev, snapshot, criterion);
}

function quoted(quote: unknown, deliverable: unknown = OCTOBER_FILE): Evidence {
  return evidence('quoted-passage', { deliverable, quote });
}

const octoberTotals = {
  deliverable: OCTOBER_FILE,
  section: 'Training delivered',
  parts: [148, 86, 121],
  statedTotal: 365,
  quote: 'A total of 365 teachers were trained in October',
};

const moduleDuration = {
  deliverable: MODULE_FILE,
  section: 'Session plan',
  parts: [30, 45, 40, 45, 20],
  statedTotal: 180,
  quote: 'The module runs for 180 minutes in one sitting.',
};

describe('criterion-has-rule', () => {
  it('passes evidence of the kind the rule names', async () => {
    const result = await run(
      criterionHasRule,
      evidence('figure-sum', octoberTotals),
      snapshotFor(OCTOBER),
      sampleCriterion(OCTOBER, 'oct-totals'),
    );
    expect(result).toEqual({ checkName: 'criterion-has-rule', passed: true, reason: "This item's rule takes figure-sum evidence." });
  });

  it('rejects a claim on an item with no rule, so the agent never chooses the checks', async () => {
    const result = await run(criterionHasRule, quoted('A total of 365 teachers were trained in October'), snapshotFor(OCTOBER));
    expect(result.passed).toBe(false);
    expect(result.reason).toMatch(/^This item has no rule, so nobody has said what evidence proves it/);
  });

  it('rejects evidence of another kind than the rule names', async () => {
    const result = await run(
      criterionHasRule,
      quoted('A total of 365 teachers were trained in October'),
      snapshotFor(OCTOBER),
      sampleCriterion(OCTOBER, 'oct-totals'),
    );
    expect(result).toMatchObject({ passed: false, reason: "This item's rule takes figure-sum evidence, not quoted-passage." });
  });
});

describe('cites-job-deliverable', () => {
  it('passes when the evidence cites the deliverable in the job spec', async () => {
    const result = await run(citesJobDeliverable, quoted('anything'), snapshotFor(OCTOBER));
    expect(result).toEqual({
      checkName: 'cites-job-deliverable',
      passed: true,
      reason: 'The evidence cites D-021, the deliverable named in the job spec.',
    });
  });

  it('rejects evidence that cites another deliverable or none', async () => {
    const other = await run(citesJobDeliverable, quoted('anything', MODULE_FILE), snapshotFor(OCTOBER));
    expect(other.passed).toBe(false);
    expect(other.reason).toBe(`The evidence cites "${MODULE_FILE}", but this job vets D-021 ("${OCTOBER_FILE}").`);

    const none = await run(citesJobDeliverable, evidence('quoted-passage', { quote: 'x' }), snapshotFor(OCTOBER));
    expect(none.passed).toBe(false);
    expect(none.reason).toMatch(/does not say which deliverable it quotes/);
  });
});

describe('quote-in-deliverable', () => {
  it('passes a real quote, also across a line break, and says where it was found', async () => {
    const result = await run(
      quoteInDeliverable,
      quoted('complete for all five pupils and each pupil is placed in a group', MODULE_FILE),
      snapshotFor(MODULE),
    );
    expect(result).toEqual({
      checkName: 'quote-in-deliverable',
      passed: true,
      reason: 'Found in deliverable D-014, under "Assessment task".',
    });
  });

  it('rejects a passage the deliverable does not contain', async () => {
    const result = await run(
      quoteInDeliverable,
      quoted('Expenditure in October was 92 per cent of the approved monthly budget.'),
      snapshotFor(OCTOBER),
    );
    expect(result).toEqual({
      checkName: 'quote-in-deliverable',
      passed: false,
      reason: 'The quoted passage is not in deliverable D-021, even allowing for line breaks.',
    });
  });

  it('reads the document the job spec names, not the one the evidence cites', async () => {
    // The quote is in Module 3, but this job vets the October report.
    const result = await run(
      quoteInDeliverable,
      quoted('All materials are provided in English and Hindi.', MODULE_FILE),
      snapshotFor(OCTOBER),
    );
    expect(result.passed).toBe(false);
  });

  it('rejects a missing, blank or too short quote', async () => {
    for (const quote of [undefined, '   ', 42]) {
      const result = await run(quoteInDeliverable, quoted(quote), snapshotFor(OCTOBER));
      expect(result).toMatchObject({ passed: false, reason: 'The evidence has no quoted passage.' });
    }
    const short = await run(quoteInDeliverable, quoted('teachers  trained'), snapshotFor(OCTOBER));
    expect(short).toMatchObject({ passed: false });
    expect(short.reason).toMatch(/too short/);
  });

  it('rejects when the job names a deliverable that is not on file', async () => {
    const result = await run(
      quoteInDeliverable,
      quoted('A total of 365 teachers were trained in October'),
      snapshotFor(OCTOBER, { deliverable: 'deliverables/missing.md' }),
    );
    expect(result.passed).toBe(false);
    expect(result.reason).toMatch(/is not on file/);
  });
});

describe('section-exists', () => {
  it('passes when the named section is in the deliverable, ignoring case', async () => {
    const result = await run(
      sectionExists,
      evidence('figure-sum', { ...octoberTotals, section: 'training delivered' }),
      snapshotFor(OCTOBER),
    );
    expect(result).toMatchObject({ passed: true, reason: 'Deliverable D-021 has a section headed "Training delivered".' });
  });

  it('rejects a section the deliverable does not have and lists the ones it has', async () => {
    const result = await run(
      sectionExists,
      evidence('figure-sum', { ...octoberTotals, section: 'Expenditure against budget' }),
      snapshotFor(OCTOBER),
    );
    expect(result).toEqual({
      checkName: 'section-exists',
      passed: false,
      reason:
        'Deliverable D-021 has no section headed "Expenditure against budget". Its sections are: Summary, ' +
        'Training delivered, Assessment results, Issues and risks, Plan for November.',
    });
  });
});

describe('figures-match-table', () => {
  it('passes figures that are a whole column of the table in that section', async () => {
    const result = await run(figuresMatchTable, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER));
    expect(result).toMatchObject({
      passed: true,
      reason: 'They are the "Teachers trained" column of the table under "Training delivered".',
    });
  });

  it('rejects figures the table does not hold, such as an out-of-date session time', async () => {
    const result = await run(
      figuresMatchTable,
      evidence('figure-sum', { ...moduleDuration, parts: [30, 45, 40, 30, 20] }),
      snapshotFor(MODULE),
    );
    expect(result.passed).toBe(false);
    expect(result.reason).toBe(
      'The figures 30, 45, 40, 30, 20 are not a column of any table under "Session plan". ' +
        'Its table columns hold: Part (1, 2, 3, 4, 5); Minutes (30, 45, 40, 45, 20).',
    );
  });

  it('rejects fewer than two figures, or a section that is missing', async () => {
    const one = await run(figuresMatchTable, evidence('figure-sum', { ...octoberTotals, parts: [355] }), snapshotFor(OCTOBER));
    expect(one.passed).toBe(false);
    const missing = await run(
      figuresMatchTable,
      evidence('figure-sum', { ...octoberTotals, section: 'Budget' }),
      snapshotFor(OCTOBER),
    );
    expect(missing.passed).toBe(false);
    expect(missing.reason).toMatch(/no section headed "Budget"/);
  });
});

describe('total-is-quoted', () => {
  it('passes when the quoted passage states the total', async () => {
    const result = await run(totalIsQuoted, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER));
    expect(result).toMatchObject({ passed: true, reason: 'The quoted passage states the total of 365.' });
  });

  it('rejects a total the quoted passage does not state', async () => {
    const result = await run(
      totalIsQuoted,
      evidence('figure-sum', { ...octoberTotals, statedTotal: 355 }),
      snapshotFor(OCTOBER),
    );
    expect(result).toMatchObject({ passed: false, reason: 'The quoted passage does not state the total of 355.' });
  });
});

describe('figures-add-up', () => {
  it('passes figures that add up to the stated total', async () => {
    const result = await run(figuresAddUp, evidence('figure-sum', moduleDuration), snapshotFor(MODULE));
    expect(result).toMatchObject({ passed: true, reason: '30 + 45 + 40 + 45 + 20 = 180, the stated total.' });
  });

  it('rejects figures that do not add up, naming the figures and both totals', async () => {
    const result = await run(figuresAddUp, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER));
    expect(result).toEqual({
      checkName: 'figures-add-up',
      passed: false,
      reason:
        'The "Teachers trained" figures under "Training delivered" add up to 355 (148 + 86 + 121), ' +
        'not the stated total of 365.',
    });
  });

  it('rejects evidence with no figures or no total', async () => {
    const noParts = await run(figuresAddUp, evidence('figure-sum', { ...octoberTotals, parts: 'many' }), snapshotFor(OCTOBER));
    const noTotal = await run(figuresAddUp, evidence('figure-sum', { ...octoberTotals, statedTotal: null }), snapshotFor(OCTOBER));
    expect([noParts.passed, noTotal.passed]).toEqual([false, false]);
  });
});

describe('date-matches-quote', () => {
  const submitted = { deliverable: OCTOBER_FILE, quote: 'Submitted 4 November 2026', date: '2026-11-04' };

  it('passes when the quoted passage gives the date', async () => {
    const result = await run(dateMatchesQuote, evidence('date-not-after', submitted), snapshotFor(OCTOBER));
    expect(result).toMatchObject({ passed: true, reason: 'The quoted passage gives 4 November 2026.' });
  });

  it('rejects a date the quoted passage does not give, or a passage with no date', async () => {
    const other = await run(
      dateMatchesQuote,
      evidence('date-not-after', { ...submitted, date: '2026-11-03' }),
      snapshotFor(OCTOBER),
    );
    expect(other).toMatchObject({ passed: false, reason: 'The quoted passage gives 4 November 2026, not 3 November 2026.' });
    const none = await run(
      dateMatchesQuote,
      evidence('date-not-after', { ...submitted, quote: 'Training continued in three districts' }),
      snapshotFor(OCTOBER),
    );
    expect(none.passed).toBe(false);
    expect(none.reason).toMatch(/contains no date/);
  });
});

describe('on-or-before-due-date', () => {
  const submitted = { deliverable: OCTOBER_FILE, quote: 'Submitted 4 November 2026', date: '2026-11-04' };

  it('passes a date before or on the due date in the job spec', async () => {
    const before = await run(onOrBeforeDueDate, evidence('date-not-after', submitted), snapshotFor(OCTOBER));
    expect(before).toMatchObject({ passed: true, reason: '4 November 2026 is on or before the due date of 5 November 2026.' });
    const onTheDay = await run(
      onOrBeforeDueDate,
      evidence('date-not-after', submitted),
      snapshotFor(OCTOBER, { dueDate: '2026-11-04' }),
    );
    expect(onTheDay.passed).toBe(true);
  });

  it('rejects a date after the due date, whatever limit the evidence names', async () => {
    const result = await run(
      onOrBeforeDueDate,
      evidence('date-not-after', { ...submitted, limit: '2026-12-31' }),
      snapshotFor(OCTOBER, { dueDate: '2026-11-03' }),
    );
    expect(result).toEqual({
      checkName: 'on-or-before-due-date',
      passed: false,
      reason: '4 November 2026 is after the due date of 3 November 2026 set in the job spec.',
    });
  });

  it('rejects when the date is not a date', async () => {
    const result = await run(
      onOrBeforeDueDate,
      evidence('date-not-after', { ...submitted, date: '4 November' }),
      snapshotFor(OCTOBER),
    );
    expect(result.passed).toBe(false);
  });
});
