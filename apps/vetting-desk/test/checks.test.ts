import { describe, expect, it } from 'vitest';
import type { Check, CheckResult, Criterion, Evidence, JobState } from '@marrow/core';
import { dateMatchesDocument, onOrBeforeDueDate } from '../src/checks/date-checks';
import { citesJobDeliverable, quoteInDeliverable } from '../src/checks/deliverable-checks';
import { figuresAddUp, figuresMatchTable, sectionExists, totalIsStated } from '../src/checks/figure-checks';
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

const octoberTotals = { deliverable: OCTOBER_FILE, parts: [148, 86, 121], statedTotal: 365 };
const moduleDuration = { deliverable: MODULE_FILE, parts: [30, 45, 40, 45, 20], statedTotal: 180 };

/** The sample rules: Teachers trained with its Total row, and Minutes with the total after "The module runs for". */
const totalsRule = sampleCriterion(OCTOBER, 'oct-totals');
const durationRule = sampleCriterion(MODULE, 'm3-duration');

/** The October report's "Submitted" date, and the same rule on a Module 3 item. */
const submitted = { deliverable: OCTOBER_FILE, date: '2026-11-04' };
const ontimeRule = sampleCriterion(OCTOBER, 'oct-ontime');
const moduleSubmittedRule = sampleCriterion(MODULE, 'm3-trial', { evidenceKind: 'date-not-after', params: { label: 'Submitted' } });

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

describe('quoted-passage rules', () => {
  it('rejects a section param that is not a section heading', async () => {
    const criterion = sampleCriterion(OCTOBER, 'oct-target', { evidenceKind: 'quoted-passage', params: { section: 42 } });
    const result = await run(criterionHasRule, quoted('A total of 365 teachers were trained'), snapshotFor(OCTOBER), criterion);
    expect(result).toMatchObject({ passed: false });
    expect(result.reason).toMatch(/gives a "section" param that is not a section heading/);
  });

  it('takes a quote from any one section when the rule names none', async () => {
    const criterion = sampleCriterion(OCTOBER, 'oct-target', { evidenceKind: 'quoted-passage', params: {} });
    const rule = await run(criterionHasRule, quoted('A total of 365 teachers were trained'), snapshotFor(OCTOBER), criterion);
    const quote = await run(quoteInDeliverable, quoted('Training continued in three districts during October.'), snapshotFor(OCTOBER), criterion);
    expect([rule.passed, quote.passed]).toEqual([true, true]);
    expect(quote.reason).toBe('Found in deliverable D-021, under "Summary".');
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

  it('counts only words with letters, so figures and a date are not a quote', async () => {
    for (const quote of ['4 November 2026', '148 86 121', 'Total 15 365']) {
      const result = await run(quoteInDeliverable, quoted(quote), snapshotFor(OCTOBER));
      expect([quote, result.passed]).toEqual([quote, false]);
      expect(result.reason, quote).toMatch(/is too short to show anything: it has [01] words? with letters in it, and a quote needs at least 3/);
    }
  });

  it('turns away table markup, a table row with enough words included, and points to figure-sum', async () => {
    for (const quote of [
      '| District | Sessions held | Teachers trained |',
      'Sessions held | Teachers trained',
      '--- | ---',
      '| --- | --- | --- |',
      '| 6 | 148 |',
      '| Total | 15 | 365 |',
    ]) {
      const result = await run(quoteInDeliverable, quoted(quote), snapshotFor(OCTOBER));
      expect([quote, result.passed]).toEqual([quote, false]);
      expect(result.reason, quote).toBe(
        `The quote "${quote}" has table markup in it ("|"), so it is part of a table, not a passage of text. ` +
          'Quote a sentence from the text. Figures in a table are proved by an item with a figure-sum rule, whose checks read the column and add it up.',
      );
    }
    // Words from one table cell, with no markup, are still a quote.
    const cell = await run(quoteInDeliverable, quoted('Demonstration of the oral check, then practice in pairs', MODULE_FILE), snapshotFor(MODULE));
    expect(cell.passed).toBe(true);
  });

  it('rejects a quote that runs across a heading, even when every word is in the deliverable', async () => {
    for (const quote of [
      '241 passed. ## Issues and risks - Road closures in Brackenholt cancelled two sessions.',
      '## Field trial The module was trialled with 42 teachers',
    ]) {
      const snapshot = quote.includes('Field trial') ? snapshotFor(MODULE) : snapshotFor(OCTOBER);
      const result = await run(quoteInDeliverable, quoted(quote, quote.includes('Field trial') ? MODULE_FILE : OCTOBER_FILE), snapshot);
      expect(result.reason, quote).toMatch(/^The quoted passage runs across a heading in deliverable D-0\d\d, so it is not from one section/);
    }
  });

  it('names the opening lines when the quote is above the first section', async () => {
    const result = await run(quoteInDeliverable, quoted('Northfell Teacher Development Programme'), snapshotFor(OCTOBER));
    expect(result).toMatchObject({ passed: true, reason: 'Found in deliverable D-021, in its opening lines, before the first section.' });
  });

  it('passes a quote in the section the rule names, and names it', async () => {
    const result = await run(
      quoteInDeliverable,
      quoted('The module was trialled with 42 teachers from 6 schools in Aldermere district', MODULE_FILE),
      snapshotFor(MODULE),
      sampleCriterion(MODULE, 'm3-trial'),
    );
    expect(result).toMatchObject({
      passed: true,
      reason: 'Found in deliverable D-014, under "Field trial", the section this item\'s rule names.',
    });
    // "the oral check" is first in the session plan, but also in the assessment task.
    const later = await run(
      quoteInDeliverable,
      quoted('the oral check', MODULE_FILE),
      snapshotFor(MODULE),
      sampleCriterion(MODULE, 'm3-assessment'),
    );
    expect(later.reason).toBe('Found in deliverable D-014, under "Assessment task", the section this item\'s rule names.');
  });

  it('rejects a real quote from another section than the rule names', async () => {
    const summary = quoted('Attendance was lower in Brackenholt because of road closures in the second week.');
    const target = await run(quoteInDeliverable, summary, snapshotFor(OCTOBER), sampleCriterion(OCTOBER, 'oct-target'));
    expect(target).toMatchObject({
      passed: false,
      reason:
        'The quoted passage is under "Summary" in deliverable D-021, not under "Training delivered", ' +
        'the section this item\'s rule takes its quote from.',
    });
    // The report has no expenditure section, so no quote can prove that it has one.
    const spend = await run(quoteInDeliverable, summary, snapshotFor(OCTOBER), sampleCriterion(OCTOBER, 'oct-spend'));
    expect(spend.passed).toBe(false);
    expect(spend.reason).toMatch(/which has no section headed "Expenditure against budget", the section this item's rule takes its quote from/);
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

describe('figure-sum rules', () => {
  it('rejects a rule that does not name the section, the column, or one place for the total', async () => {
    const cases: Array<[Record<string, string>, RegExp]> = [
      [{ column: 'Teachers trained', totalRow: 'Total' }, /does not name the section/],
      [{ section: 'Training delivered', totalRow: 'Total' }, /does not name the table column/],
      [{ section: 'Training delivered', column: 'Teachers trained' }, /must say in one way where the stated total is/],
      [{ section: 'Training delivered', column: 'Teachers trained', totalRow: 'Total', totalPhrase: 'A total of' }, /in one way/],
    ];
    for (const [params, reason] of cases) {
      const criterion = sampleCriterion(OCTOBER, 'oct-totals', { evidenceKind: 'figure-sum', params });
      for (const check of [criterionHasRule, sectionExists, figuresMatchTable, totalIsStated, figuresAddUp]) {
        const result = await run(check, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), criterion);
        expect([check.name, result.passed], JSON.stringify(params)).toEqual([check.name, false]);
        expect(result.reason, check.name).toMatch(reason);
      }
    }
  });
});

describe('section-exists', () => {
  it('passes when the section the rule names is in the deliverable, ignoring case', async () => {
    const criterion = sampleCriterion(OCTOBER, 'oct-totals', {
      evidenceKind: 'figure-sum',
      params: { section: 'training DELIVERED', column: 'Teachers trained', totalRow: 'Total' },
    });
    const result = await run(sectionExists, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), criterion);
    expect(result).toMatchObject({
      passed: true,
      reason: 'Deliverable D-021 has a section headed "Training delivered", the section this item\'s rule names.',
    });
  });

  it('reads the section from the rule, not from the evidence', async () => {
    const criterion = sampleCriterion(OCTOBER, 'oct-totals', {
      evidenceKind: 'figure-sum',
      params: { section: 'Expenditure against budget', column: 'Spent', totalRow: 'Total' },
    });
    const result = await run(
      sectionExists,
      evidence('figure-sum', { ...octoberTotals, section: 'Training delivered' }),
      snapshotFor(OCTOBER),
      criterion,
    );
    expect(result).toEqual({
      checkName: 'section-exists',
      passed: false,
      reason:
        'Deliverable D-021 has no section headed "Expenditure against budget", the section this item\'s rule names. ' +
        'Its sections are: Summary, Training delivered, Assessment results, Issues and risks, Plan for November.',
    });
  });
});

describe('figures-match-table', () => {
  it('passes figures that are the whole column the rule names, in order', async () => {
    const result = await run(figuresMatchTable, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), totalsRule);
    expect(result).toMatchObject({
      passed: true,
      reason: '148, 86, 121 are the "Teachers trained" column of the table under "Training delivered", the column this item\'s rule names.',
    });
  });

  it('rejects figures from another column of the same table: Sessions held with a total of 15', async () => {
    const sessions = evidence('figure-sum', { ...octoberTotals, section: 'Training delivered', column: 'Sessions held', parts: [6, 4, 5], statedTotal: 15 });
    const result = await run(figuresMatchTable, sessions, snapshotFor(OCTOBER), totalsRule);
    expect(result).toEqual({
      checkName: 'figures-match-table',
      passed: false,
      reason:
        'The evidence gives the figures 6, 4, 5, but the "Teachers trained" column under "Training delivered", ' +
        'which this item\'s rule names, holds 148, 86, 121.',
    });
    // The other checks hold too: the total is not the one the table states, and the sum is the document's own.
    expect((await run(totalIsStated, sessions, snapshotFor(OCTOBER), totalsRule)).reason).toBe(
      'The evidence states a total of 15, but the deliverable gives 365 in the "Total" row under "Training delivered".',
    );
    expect((await run(figuresAddUp, sessions, snapshotFor(OCTOBER), totalsRule)).reason).toMatch(/add up to 355 \(148 \+ 86 \+ 121\)/);
  });

  it('rejects a part of the column, the column out of order, or the column with its total row', async () => {
    for (const parts of [[148, 86], [86, 148, 121], [148, 86, 121, 365], [30, 45, 40, 30, 20]]) {
      const result = await run(figuresMatchTable, evidence('figure-sum', { ...octoberTotals, parts }), snapshotFor(OCTOBER), totalsRule);
      expect([parts, result.passed]).toEqual([parts, false]);
    }
    const none = await run(figuresMatchTable, evidence('figure-sum', { ...octoberTotals, parts: 'many' }), snapshotFor(OCTOBER), totalsRule);
    expect(none.reason).toBe('The evidence lists no figures to compare with the "Teachers trained" column.');
  });

  it('rejects a column the section has no table for, and lists the columns it has', async () => {
    const criterion = sampleCriterion(OCTOBER, 'oct-totals', {
      evidenceKind: 'figure-sum',
      params: { section: 'Training delivered', column: 'Teachers passed', totalRow: 'Total' },
    });
    const result = await run(figuresMatchTable, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), criterion);
    expect(result.reason).toBe(
      'No table under "Training delivered" has a column headed "Teachers passed", the column this item\'s rule names. ' +
        'Its table columns are: District, Sessions held, Teachers trained.',
    );
  });

  it('rejects a column that holds something other than figures', async () => {
    const criterion = sampleCriterion(MODULE, 'm3-duration', {
      evidenceKind: 'figure-sum',
      params: { section: 'Session plan', column: 'Activity', totalPhrase: 'The module runs for' },
    });
    const result = await run(figuresMatchTable, evidence('figure-sum', moduleDuration), snapshotFor(MODULE), criterion);
    expect(result.passed).toBe(false);
    expect(result.reason).toMatch(/^The "Activity" column under "Session plan" has a cell that is not a figure/);
  });
});

describe('total-is-stated', () => {
  it('passes a total in the row the rule names, or after the words it names', async () => {
    const row = await run(totalIsStated, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), totalsRule);
    expect(row).toMatchObject({
      passed: true,
      reason: 'The deliverable gives 365 in the "Total" row under "Training delivered", the total the evidence states.',
    });
    const phrase = await run(totalIsStated, evidence('figure-sum', moduleDuration), snapshotFor(MODULE), durationRule);
    expect(phrase).toMatchObject({
      passed: true,
      reason: 'The deliverable gives 180 after "The module runs for" under "Session plan", the total the evidence states.',
    });
  });

  it('rejects a total the deliverable does not state where the rule says, whatever the evidence quotes', async () => {
    const result = await run(
      totalIsStated,
      evidence('figure-sum', { ...octoberTotals, statedTotal: 400, quote: 'against a target of 400.' }),
      snapshotFor(OCTOBER),
      totalsRule,
    );
    expect(result).toMatchObject({
      passed: false,
      reason: 'The evidence states a total of 400, but the deliverable gives 365 in the "Total" row under "Training delivered".',
    });
  });

  it('rejects a total row or phrase the section does not have', async () => {
    const noRow = sampleCriterion(OCTOBER, 'oct-totals', {
      evidenceKind: 'figure-sum',
      params: { section: 'Training delivered', column: 'Teachers trained', totalRow: 'Grand total' },
    });
    expect((await run(totalIsStated, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), noRow)).reason).toBe(
      'The table under "Training delivered" has no row labelled "Grand total", the total row this item\'s rule names.',
    );
    // The words are in the deliverable, but under "Summary", not the section the rule names.
    const elsewhere = sampleCriterion(OCTOBER, 'oct-totals', {
      evidenceKind: 'figure-sum',
      params: { section: 'Training delivered', column: 'Teachers trained', totalPhrase: 'Training continued in' },
    });
    expect((await run(totalIsStated, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), elsewhere)).reason).toBe(
      'The words "Training continued in", which this item\'s rule says come just before the stated total, are not under "Training delivered".',
    );
  });

  it('reads the first figure after the words, in the same sentence only', async () => {
    const target = sampleCriterion(OCTOBER, 'oct-totals', {
      evidenceKind: 'figure-sum',
      params: { section: 'Training delivered', column: 'Teachers trained', totalPhrase: 'against a target of' },
    });
    const result = await run(totalIsStated, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), target);
    expect(result.reason).toBe(
      'The evidence states a total of 365, but the deliverable gives 400 after "against a target of" under "Training delivered".',
    );
    const none = sampleCriterion(OCTOBER, 'oct-totals', {
      evidenceKind: 'figure-sum',
      params: { section: 'Training delivered', column: 'Teachers trained', totalPhrase: 'against a target of 400.' },
    });
    expect((await run(totalIsStated, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), none)).reason).toBe(
      'No figure follows "against a target of 400." in its sentence under "Training delivered".',
    );
  });
});

describe('figures-add-up', () => {
  it("passes when the deliverable's column adds up to the total it states", async () => {
    const result = await run(figuresAddUp, evidence('figure-sum', moduleDuration), snapshotFor(MODULE), durationRule);
    expect(result).toMatchObject({
      passed: true,
      reason: '30 + 45 + 40 + 45 + 20 = 180, the stated total after "The module runs for".',
    });
  });

  it("rejects a column that does not add up, naming the deliverable's figures and both totals", async () => {
    const result = await run(figuresAddUp, evidence('figure-sum', octoberTotals), snapshotFor(OCTOBER), totalsRule);
    expect(result).toEqual({
      checkName: 'figures-add-up',
      passed: false,
      reason:
        'The "Teachers trained" figures under "Training delivered" add up to 355 (148 + 86 + 121), ' +
        'not the stated total of 365 in the "Total" row.',
    });
  });

  it("adds up the deliverable's column, not the figures the evidence gives", async () => {
    // Figures and a total that add up between themselves do not help: the deliverable's do not.
    const madeUp = evidence('figure-sum', { ...octoberTotals, parts: [148, 86, 131], statedTotal: 365 });
    const result = await run(figuresAddUp, madeUp, snapshotFor(OCTOBER), totalsRule);
    expect(result.passed).toBe(false);
    expect(result.reason).toMatch(/add up to 355 \(148 \+ 86 \+ 121\), not the stated total of 365/);
  });
});

describe('date-not-after rules', () => {
  it('rejects a rule that names no label for the date', async () => {
    const criterion = sampleCriterion(OCTOBER, 'oct-ontime', { evidenceKind: 'date-not-after', params: {} });
    for (const check of [criterionHasRule, dateMatchesDocument, onOrBeforeDueDate]) {
      const result = await run(check, evidence('date-not-after', submitted), snapshotFor(OCTOBER), criterion);
      expect([check.name, result.passed]).toEqual([check.name, false]);
      expect(result.reason, check.name).toMatch(/does not name the label written just before the date/);
    }
  });
});

describe('date-matches-document', () => {
  it('passes the date the deliverable writes after the label the rule names', async () => {
    const result = await run(dateMatchesDocument, evidence('date-not-after', submitted), snapshotFor(OCTOBER), ontimeRule);
    expect(result).toEqual({
      checkName: 'date-matches-document',
      passed: true,
      reason: 'Deliverable D-021 gives "Submitted 4 November 2026", the date the evidence gives.',
    });
  });

  it('rejects another date, even one the deliverable writes elsewhere and the evidence quotes', async () => {
    // Module 3 was submitted on 12 October. 28 September is the field trial, in another section.
    const trial = evidence('date-not-after', {
      deliverable: MODULE_FILE,
      date: '2026-09-28',
      quote: 'The module was trialled with 42 teachers from 6 schools in Aldermere district on 28 September 2026.',
    });
    const result = await run(dateMatchesDocument, trial, snapshotFor(MODULE, { dueDate: '2026-10-01' }), moduleSubmittedRule);
    expect(result).toMatchObject({
      passed: false,
      reason: 'The evidence gives 28 September 2026, but deliverable D-014 gives "Submitted 12 October 2026".',
    });
  });

  it('rejects evidence with no date, and a label the deliverable writes no date after', async () => {
    const none = await run(
      dateMatchesDocument,
      evidence('date-not-after', { deliverable: OCTOBER_FILE }),
      snapshotFor(OCTOBER),
      ontimeRule,
    );
    expect(none.reason).toBe('The evidence gives no date in the form YYYY-MM-DD. Deliverable D-021 gives "Submitted 4 November 2026".');
    const version = sampleCriterion(OCTOBER, 'oct-ontime', { evidenceKind: 'date-not-after', params: { label: 'Deliverable' } });
    const noDate = await run(dateMatchesDocument, evidence('date-not-after', submitted), snapshotFor(OCTOBER), version);
    expect(noDate.reason).toBe('Deliverable D-021 has no date written straight after "Deliverable", the label this item\'s rule names.');
  });
});

describe('on-or-before-due-date', () => {
  it("passes when the deliverable's date is before or on the due date in the job spec", async () => {
    const before = await run(onOrBeforeDueDate, evidence('date-not-after', submitted), snapshotFor(OCTOBER), ontimeRule);
    expect(before).toMatchObject({
      passed: true,
      reason: '4 November 2026, the date after "Submitted" in deliverable D-021, is on or before the due date of 5 November 2026.',
    });
    const onTheDay = await run(
      onOrBeforeDueDate,
      evidence('date-not-after', submitted),
      snapshotFor(OCTOBER, { dueDate: '2026-11-04' }),
      ontimeRule,
    );
    expect(onTheDay.passed).toBe(true);
  });

  it("compares the deliverable's own date, whatever date or limit the evidence gives", async () => {
    const early = evidence('date-not-after', { deliverable: MODULE_FILE, date: '2026-09-28', limit: '2026-12-31' });
    const result = await run(onOrBeforeDueDate, early, snapshotFor(MODULE, { dueDate: '2026-10-01' }), moduleSubmittedRule);
    expect(result).toEqual({
      checkName: 'on-or-before-due-date',
      passed: false,
      reason: '12 October 2026, the date after "Submitted" in deliverable D-014, is after the due date of 1 October 2026 set in the job spec.',
    });
  });

  it('rejects when the job spec has no due date', async () => {
    const result = await run(
      onOrBeforeDueDate,
      evidence('date-not-after', submitted),
      snapshotFor(OCTOBER, { dueDate: 'soon' }),
      ontimeRule,
    );
    expect(result).toMatchObject({ passed: false, reason: 'The job spec has no due date to compare the date with.' });
  });
});
