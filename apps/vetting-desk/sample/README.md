# Sample data

Everything in this folder is invented. The programme, the districts, the organisations, the people
and every number are made up for the demo. No real programme document or personal data is used.

| File | What it is |
| --- | --- |
| `deliverables/module-3-classroom-assessment.md` | A training module that meets its checklist |
| `deliverables/monthly-report-october.md` | A monthly report with two gaps for the checks to catch |
| `deliverables/school-visit-summary.md` | A visit summary with one criterion a person must judge |
| `jobs.json` | The task spec and acceptance criteria for each deliverable |
| `agent-script.json` | What the scripted demo agent claims for each criterion, including false claims |
| `seed-claims.json` | One earlier, rejected attempt that is already on record when the demo starts |

`agent-script.json` marks each claim with what should happen to it (`expect`), so the tests can
check that the false claims are rejected and the honest ones reach the review queue.

The agent's claims never carry the due date or the deliverable text. The checks read both from the
job spec the officer set, and the deliverable text that is bundled with the app.

After changing any file here, run `pnpm --filter @marrow/vetting-desk sample` to rebuild
`src/generated/sample-files.ts`. A test fails when the two disagree.

The deliverables are hard-wrapped, so a quote can span a line break. A quote matches when it appears
in the document after runs of whitespace are collapsed to one space.
