# Kiro usage log

Raw notes for the hackathon write-up. One entry per Kiro session: date, surface, what was asked, what
Kiro produced, what was changed afterwards and why.

Kiro wrote the skeleton's requirements, design and tasks, `@marrow/core` and the bugfix spec. The
steering files were written before the first Kiro session. While the Kiro account was at its
monthly limit, the server and the screens were built with Opus 5.5 from Kiro's `design.md` and
`tasks.md`, and both apps, the two reviews and their fixes with Opus 5.5 on that skeleton.

## 23 Nov 2026

- Installed Kiro CLI 3.5.0.
- The three steering files (`product.md`, `tech.md`, `structure.md`) were written before any Kiro
  session, so that every spec starts from the same rules of proof and package boundaries.
- The repository layout, licence and workspace config were set up before the first session too. No
  application code exists yet.
- Session 1, Kiro CLI 3.5.0, V3 engine, spec mode, headless (`kiro-cli chat --v3 --no-interactive
  --mode spec`), tools limited to file read and write. Prompt: create the `skeleton` spec, requirements
  only, EARS criteria, one requirement per rule of proof, mark the ones for property-based tests.
  Kiro used its `requirement-detailer` sub-agents and wrote 18 requirements. It took over ten minutes
  and hit one rate limit (`CREDIT_CONSUMPTION_RATE_EXCEEDED`, five-minute retry) on the free allowance.
- Review of that draft found contradictions that would have become bugs: self-review is forbidden in
  requirement 2 but configurable in requirement 8; the event list differs between requirements 6 and
  10; an accept verdict needs no reason in requirement 6 but needs one in requirement 12; the job is a
  strict five-step line in requirement 1 although claims are accepted and returned per criterion; and
  the API lets a client post its own check results, which would let an agent forge a pass.
- Session 2, same surface, resumed with `--resume`. Gave Kiro the ten review points. It rewrote
  requirement 1 as derived job status plus per-claim state, made self-review a gate-policy flag with a
  visible label, kept one event list, removed the check-result endpoint so only the server records
  check results, and added requirements 19 (pluggable identity, not a security boundary) and 20 (an
  agent can submit claims but cannot review its own). No rate limit this time.
- Session 3, same session resumed, design phase. Kiro wrote a 1,000-line `design.md`: package layout,
  the replay model (`applyEvent`, `replayLog`, command functions that return events for the server to
  append), expected-sequence-number appends, the route table, three storage adapters, the shared
  screens and ten correctness properties for fast-check.
- Review of the design found: a claim with no check results yet counted as "all checks passed", so it
  could reach the review queue before its checks ran; the conflict-guard SQL was not valid SQLite; the
  run route never said who calls the agent runner; importing `node:sqlite` from the server's main
  entry would break the Workers build; and the reset route was always on.
- Session 4, design revision. Kiro applied all eight points: claims carry `expectedChecks` and reach
  review only when each has passed; checks run first and the claim plus results are appended as one
  atomic batch; conflicts come from the `(job_id, seq)` primary key; the run route calls the runner
  and can be repeated; SQLite and D1 adapters are subpath exports; reset exists only in demo mode.
- Session 5, tasks phase. Kiro wrote `tasks.md`: 32 top-level tasks (tooling, core 2 to 13, server 14
  to 21, ui 22 to 32) with requirement references, each correctness property as its own test task and
  a checkpoint after each package. Six rate-limit pauses in this session.
- Session 6, implementation of tasks 1 to 13. Kiro set up the workspace tooling (per-package
  `package.json` and `tsconfig.json`, Vitest, fast-check, TypeScript) and then stopped: the free
  monthly allowance ran out (`MONTHLY_REQUEST_COUNT`). `pnpm test` and `pnpm typecheck` pass on the
  empty packages. Task 1 is left unticked for Kiro to confirm when it resumes at task 2.

## 25 Nov 2026

- No Kiro session: the account is still at its monthly limit (`MONTHLY_REQUEST_COUNT`) and the
  hackathon credits have not been redeemed. `product.md` was edited to state the position
  (a guard on agent work, with the person setting the contract and holding the gate).

## 26 Nov 2026

- The CLI was switched to the Kiro account that will receive the hackathon credits (GitHub sign-in).
- Session 7, spec mode, tasks 1 to 13, all tools trusted inside the repository. Kiro implemented
  `@marrow/core`: result helpers, types, the seven-event union, `applyEvent` and `replayLog`, seven
  command functions, app-definition validation, the scripted runner and a static identity provider,
  with 51 unit tests and 14 property tests for 11 properties. All 65 pass and the typecheck is clean.
  Kiro reported that fast-check found no counterexamples. One deviation from the design: the identity
  provider takes a minimal request shape instead of the Web `Request`, to keep core free of DOM types.
- Review of the core found a hole the properties missed. A claim reached `awaiting_review` when the
  number of check results equalled the number of expected checks, so two passing results for check
  "a" stood in for a check "b" that never ran, and `recordCheckResult` accepted any check name. A
  four-event log reproduced it. The generators only ever produced one result per expected check.
- Session 8, the fix. Kiro treated the finding as a bugfix spec and wrote
  `.kiro/specs/skeleton/bugfix.md` (defect, expected and unchanged behaviour), then changed the code:
  claim status matches checks by name; `recordCheckResult` and `applyEvent` reject unexpected and
  duplicate check names and results for decided or retired claims; `submitClaim` rejects empty or
  duplicate expected checks; a new property generates duplicates and unexpected names. Tests went
  from 65 to 81, all passing. The session ended at the account's monthly limit before Kiro added the
  task entry to `tasks.md` or reported on point 7 (the same mistake elsewhere), so both are open.
  Kiro had switched the spec's type to "bugfix" in `.config.kiro`; that one line was set back
  afterwards.

## 27 Nov 2026

- No Kiro session: a one-line test prompt still returns `MONTHLY_REQUEST_COUNT` on the GitHub-linked
  account, so the hackathon credits have not been redeemed.
- Tasks 14 to 32 (`@marrow/server` and `@marrow/ui`) were implemented with Opus 5.5 while the
  account is at its limit, following Kiro's `design.md` and `tasks.md`; the task boxes are ticked.
  Nothing under `.kiro/` was changed apart from those ticks. Server: three storage adapters with one
  shared contract suite, the check runner, the seed loader and the HTTP routes, 169 tests. UI: the API
  client, polling hooks, the review screens and a plain stylesheet, 85 tests. A throwaway run of the UI
  client against the real server confirmed the contract: an agent's own verdict and a return without
  a reason are refused, a false quote is rejected by a check, and rewording a criterion retires its
  claims.
- Gaps in core found while building the server: `recordVerdict` and `completeRun` did not refuse a
  done job, evidence kinds were looked up with `in`, and the scripted runner re-submitted criteria that
  were already accepted. Fixed the same day, test first, with three new properties
  (core 81 to 110 tests).
- Both apps were built on 27 Nov, on the finished skeleton and without a Kiro spec of
  their own. The vetting desk: quote, section, figure-sum and date checks on bundled invented
  deliverables, its own scripted agent, a local Node server and a Workers entry, 52 tests. The
  done-checker: checks that re-run the task's own test and build commands and read the git diff, a
  recorded executor for the hosted demo (results recorded by really running the local executor on the
  invented sample project), the `marrow-done` CLI and an MCP server with no verdict tool, 74 tests.
  `wrangler deploy --dry-run` and a local `wrangler dev` run pass for both; nothing is deployed.
  Whole workspace: 494 tests pass.
- A code review of the skeleton and both apps found holes that the tests had missed.
  Each one was reproduced before it was fixed:
  - an agent could reword the officer's criteria;
  - an agent could choose which evidence kind, and so which checks, a criterion got;
  - restoring a criterion's old wording brought back retired evidence;
  - a done job could keep a claim no one could decide;
  - a stuck run blocked every later run;
  - a demo reset could race a write;
  - the done-checker's diff could be hidden with git tricks in the agent's own repository.
- The fixes:
  - Each criterion now carries a rule, set by the person who writes the contract: the evidence kind
    it takes and the params the checks read.
  - Only a person in a reviewer role, never the agent identity, can write or change the contract,
    record a verdict or reset.
  - Writes need the acting-identity header, which blocks cross-site posts.
  - The done-checker runs its checks on a fresh clone of the committed work, against a base pinned to
    a commit hash.
  - Whole workspace: 688 tests pass.
- A second review confirmed that 15 of those findings were closed and that the
  sixteenth, a stuck run, was closed in the API only. It found new gaps:
  - a done-checker task's claims could each be proven on a different commit;
  - a committed symlink let the tests read files that were never committed;
  - a run interrupted by a demo reset could still write claims;
  - rule params were never validated.
  All were fixed with regression tests: the claims of a task must now be about one commit, symlinks
  pointing out of the clone are rejected, a run stops writing once it is no longer the job's current
  run, and apps declare the params each rule takes. A design pass gave the two apps distinct themes
  on the shared screens, and the README, write-up draft and demo script were written. Whole
  workspace: 750 tests pass. None of this round touched `.kiro/`, so the skeleton's design document
  does not list the error codes added since.

## 29 Nov 2026

- No Kiro session: a one-line test prompt still returns the monthly usage limit, so the hackathon
  credits have not been redeemed.
- Vitest was upgraded from 3.2 to 4.1.12 with Opus 5.5, which clears GitHub's security alerts on
  the test runner. Core's `tsconfig.json` now loads Node's types itself, as Vitest 3's type
  definitions used to. Whole workspace: 750 tests pass.
