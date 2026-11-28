# Marrow: a guard on agent work

Draft of the Devpost submission text. Every feature named here works in the code at the time of
writing. Kiro's part follows `docs/kiro-usage-log.md`.

- Try it: TODO(url). Neither app is deployed yet.
- Video: TODO(url)
- Code: https://github.com/ALikesToCode/marrow

## Inspiration

Agents report work as done without proof. A coding agent says the tests pass when it never ran
them. A document agent says a report meets its checklist and quotes a passage the report does not
contain. The person responsible finds out later, or never.

Giving the agent more freedom does not fix that. A check the agent cannot steer does, as long as a
person still makes the call. I wanted one small foundation that makes "done" mean "proven to a
person". I also wanted to show that it holds for two very different kinds of agent work.

## What it does

Marrow is a skeleton for agent jobs that must be proven before they count as done. A person writes
the task and its criteria. An agent does the work and claims each criterion with evidence. The
server runs checks on that evidence, and the checks can only reject. A person accepts each claim
that survives, or returns it with a reason. The job is done only when every criterion has an
accepted claim.

The rules of proof live in the skeleton's core, so both apps get them:

- The agent's identity can never record a verdict, whatever role it sends.
- Passing every check puts a claim in the review queue. Only a person accepts it.
- Each criterion carries a rule, set by the person who writes it. The rule names the evidence kind
  the criterion takes and where its checks look. A claim of any other kind is refused before any
  check runs. An app can declare the params each kind's rule takes, and a rule that does not match
  them is refused when the job is created.
- Only a person in a reviewing role writes or changes the criteria.
- Rewording a criterion retires every claim made for it, for good.
- The record is append-only, apart from a reset that exists only in demo mode.
- A returned claim carries the reviewer's reason, and the agent can claim again.

Two apps run on the skeleton.

**Vetting desk.** A programme officer vets deliverables against a checklist. The samples are a
training module, a monthly report and a school visit summary. The officer gives each checklist
item a rule, and a scripted agent claims each item with a quoted passage, a column of figures or a
date. The checks read the deliverable itself. They reject a quote that is not in the section the
rule names, or that holds table markup. They reject figures that are not the named column, or that
do not add up to the stated total, and a date later than the due date.

Run the agent on the October report and the checks reject two claims. The district figures add up
to 355, not the 365 in the report's Total row, and a quoted sentence about spending is not in the
report. Three claims wait for the officer, who accepts or returns each with a reason. Switch to the
agent, try to accept one, and the server refuses.

**Done-checker.** A developer writes a coding task. It names the repository, the test and build
commands and the files the change must touch, and lists the done criteria. For each criterion the
developer picks what proves it: tests pass, build passes or files changed. A coding agent claims
through the `marrow-done` CLI or an MCP server. The MCP server has four tools, to list tasks, get a
task, submit a claim and get the status. It has no verdict tool.

The checks ignore what the agent says it ran. Every claim names a full commit hash, which the CLI
and the MCP server fill in from the repository's HEAD unless the agent names another commit. The
checks clone that commit into a fresh folder, run the task's own commands there, and read the diff
from a base commit pinned when the task was written. In the sample, the agent reports exit code 0
for the tests. The check runs them, gets exit code 1 and shows the failing assertion. A file list
offered as proof that the tests pass is refused before any check runs. A fix the agent has not
committed does not count. Every live claim of a task must be about the same commit. A claim is
live while its checks run, while it waits for review and once a developer accepts it. To move to a
new commit, the developer returns the claims about the old one that still wait for review. An
accepted claim stays until its criterion is reworded. A claim on a commit that holds a
symlink pointing outside the clone is rejected, so the tests cannot read a file that was never
committed.

Both apps run with no API key and at no cost, because each ships a scripted demo agent. Each starts
with seeded sample jobs, and in demo mode a reset puts them back. All the sample data is invented.
In the vetting desk that means the programme, districts, organisations, people and figures. In the
done-checker it means the small library and its three tasks.

The two apps share the skeleton's screens, and each gives them its own look through CSS custom
properties. A job page opens with a summary of where each criterion stands.

Both apps also have a Cloudflare Workers build configured. Neither is deployed yet. Workers cannot
start processes, so the done-checker's Workers build replays results recorded by running the local
done-checker on the sample tasks. Its screens say so.

## How we built it

This is a solo entry, started on 23 November 2026.

**Steering first.** Before the first Kiro session I wrote three steering files outside Kiro, each marked
`inclusion: always`. `product.md` states the problem, the position, the rules of proof and the two
apps. `tech.md` sets the stack and the rules for the core: no runtime dependencies, pure functions
over plain data, time and ids passed in, and errors returned as typed results. `structure.md` sets
the package boundaries. Every spec started from those rules.

**The skeleton spec, with Kiro.** I ran Kiro CLI 3.5.0 in spec mode, headless, and resumed the same
session from phase to phase.

- *Requirements.* I asked for one requirement per rule of proof, with EARS acceptance criteria, and
  for the ones to test with properties to be marked. Kiro used its `requirement-detailer`
  sub-agents and wrote 18 requirements. A review of that draft found contradictions that would have
  become bugs, described under Challenges. I gave Kiro the ten review points. It rewrote job status
  as a derived value with a state for each claim, made self-review a gate-policy flag with a
  visible label, kept one event list and removed the endpoint for posting check results. It also
  added two requirements. Requirement 19 makes identity pluggable and says it is not a security
  boundary. Requirement 20 lets an agent submit claims but never review its own.
- *Design.* Kiro wrote `design.md`. It covers the package layout and the replay model, where
  `applyEvent` and `replayLog` derive state and commands return events for the server to append.
  It also covers appends that carry an expected sequence number, the route table, three storage
  adapters, the shared screens and ten correctness properties for fast-check. A review found
  problems, also under Challenges, and Kiro applied all eight review points. A claim now lists the
  checks it expects and reaches review only when each has passed. The checks run first, and the
  claim and its results are stored as one atomic batch. Conflicts come from the primary key, the
  run route calls the agent runner, the SQLite and D1 adapters are subpath exports, and the reset
  exists only in demo mode.
- *Tasks.* Kiro wrote `tasks.md`: 32 top-level tasks with requirement references, each correctness
  property as its own test task, and a checkpoint after each package.
- *Implementation.* Kiro set up the workspace tooling. In a later session it implemented
  `@marrow/core`, tasks 1 to 13: the result helpers, the types, the seven-event union, `applyEvent`
  and `replayLog`, seven command functions, app-definition validation, the scripted runner and a
  static identity provider. It wrote 51 unit tests and 14 property tests for 11 properties, and all
  passed.
- *Bugfix spec.* A review of the core found a hole the properties missed, described under
  Challenges. Kiro treated it as a bugfix spec. It wrote `.kiro/specs/skeleton/bugfix.md` with the
  defect, the expected behaviour and the behaviour that must not change, then changed the code. It
  added a property that generates duplicate and unexpected check names. The tests went from 65 to
  81, all passing.

The git history keeps Kiro's first drafts of the requirements and the design, and the revisions,
as separate commits.

**Outside Kiro.** The Kiro account reached its monthly limit at the end of the bugfix session and
was still there when the rest was built. Tasks 14 to 32, the server and the screens, were built
outside Kiro on Kiro's design and task list, and their task boxes are ticked. Both apps were built
outside Kiro on the finished skeleton, and neither has a Kiro spec of its own. A code review of the
skeleton and both apps, also outside Kiro, found the holes listed under Challenges. Each one was
reproduced before it was fixed. A second review outside Kiro found four more gaps, described under
Challenges, and each was fixed with regression tests. A design pass gave the two apps distinct
themes on the shared screens.

TODO(kiro): if a Kiro hook or an MCP registration for the done-checker is added under `.kiro/`,
describe it here: what triggers it, what it runs, and what happened when Kiro used it.

**Stack.** TypeScript in strict mode, pnpm workspaces, Vitest and fast-check, Hono on Node and on
Cloudflare Workers, React with Vite, SQLite through `node:sqlite` locally and Cloudflare D1 for
the Workers builds.

## Challenges we ran into

**Rate and monthly limits.** Kiro hit the rate limit `CREDIT_CONSUMPTION_RATE_EXCEEDED` in the
first session and paused six times for rate limits while writing the tasks. The free monthly
allowance ran out, with `MONTHLY_REQUEST_COUNT`, right after the workspace tooling was set up.
After a switch to another Kiro account, Kiro built the core. The bugfix session then ended at that
account's monthly limit, before Kiro added the fix to `tasks.md`. Everything after that was built
outside Kiro, on Kiro's design.

**A first draft that contradicted itself.** The first requirements forbade self-review in one
requirement and made it configurable in another. Two requirements listed different events. One
required a reason for an accept verdict and another did not. The job was a strict five-step line,
although claims are accepted and returned one criterion at a time. Worst, the API let a client
post its own check results, which would have let an agent forge a pass.

**A design that let unchecked claims through.** In the first design, a claim with no check results
yet counted as "all checks passed". It could reach the review queue before its checks ran.

**Property tests that passed over a hole.** In the first core, a claim reached review when the
number of check results equalled the number of expected checks. Two passing results for check "a"
could stand in for a check "b" that never ran, and recording a result accepted any check name. A
four-event log reproduced it. Kiro had reported that fast-check found no counterexamples, and that
was true, because the generators only ever produced one result per expected check. Claim status
now matches checks by name, and the bugfix spec added a property whose generators produce
duplicates and unknown names.

**An agent choosing its own proof.** A later review found that the agent could reword the
officer's criteria. It could also choose which evidence kind, and so which checks, a criterion
got. On one done-checker sample task, a claim that the tests pass, backed by the right list of
changed files, passed both file checks and reached review while the tests still failed. That is
where the criterion rule came from. Each criterion now carries a rule set by the person who writes
the contract: the evidence kind it takes and the params its checks read. The server refuses a claim
of any other kind with `EVIDENCE_KIND_NOT_ALLOWED`. Only a person in a reviewing role, never the
agent identity, can write or change the contract, record a verdict or reset the demo.

The same review found more:

- restoring a criterion's old wording brought back its retired evidence;
- a done job could keep a claim that no one could decide;
- a stuck run blocked every later run;
- a demo reset could race a write;
- the done-checker's diff could be hidden with git tricks in the agent's own repository.

Every write now needs the acting-identity header, which blocks cross-site posts. The done-checker
runs its checks on a fresh clone of the committed work, against a base pinned to a commit hash.

**A second review.** It confirmed that the first review's findings were closed, except a stuck run,
which was closed in the API only. A job left running now offers a new run on its page, and
the server allows it only after its time limit for a run. The review also found four new gaps:

- *Claims on different commits.* Each done-checker check cloned whatever HEAD was when it ran, so an
  agent could prove "the tests pass" on a commit that weakened the tests, then prove "the change
  touches the right files" on another commit that still failed them. Every claim now names a full
  commit hash, and a claim is rejected when its commit differs from that of any other live claim on
  the task.
- *Committed symlinks.* Git commits a symlink as the path it points to, so a file committed as a
  symlink into the agent's scratch folder let the tests run on code that was never committed. A
  claim is now rejected when its commit holds a symlink whose target is an absolute path, climbs
  out of the repository with `..`, directly or through other symlinks, or loops.
- *Runs writing after a reset.* An agent run started before a demo reset kept storing its claims on
  the fresh sample jobs, and a run replaced as stale kept writing after the newer run. Before each
  write, a run now checks that it is still the job's current run. If a reset or a newer run has
  replaced it, the run stores nothing more and answers `RUN_SUPERSEDED`.
- *Unvalidated rule params.* A vetting desk rule with `Section` for `section` was stored, and its
  quote check then took a quote from any section. A figure-sum rule with no column was accepted
  and failed every claim on it. An app can now declare the params each evidence kind's rule takes.
  The vetting desk does, and the server refuses a rule that does not match them when a job is
  created and when the sample jobs load. The done-checker's rules take no params, and its server
  refuses a rule that gives any.

These later rules came from work outside Kiro, and the Kiro spec does not include them.

## Accomplishments that we're proud of

- One skeleton, and two apps that share no domain code. One checks documents by reading their
  text. The other checks code changes by running commands and reading git. Each app's whole
  definition is in its `src/app.ts`.
- The rules of proof sit in a core with no runtime dependencies, under fast-check properties. The
  workspace has 750 tests, and all of them pass.
- The done-checker does not trust the agent's repository. Its tests reproduce each trick that hid
  an edit from the earlier checks: moving the base tag, `assume-unchanged`, `.git/info/exclude`,
  edits in an ignored `node_modules/`, renames, `git replace`, a `core.fsmonitor` hook, claims
  proven on different commits and a committed symlink out of the clone.
- An agent can work through the MCP server or the CLI. Neither offers a verdict, and the API
  refuses one from the agent whatever role it sends.
- Both apps run with no API key and no cost. Each app's sample jobs include a false claim that a
  check catches, and the server will not start without one.

## What we learned

- A spec draft needs a review before it is built. Kiro's first drafts read well and still held
  contradictions that would have become bugs.
- A property test is only as strong as its generators. The count-versus-name hole passed every
  property until a generator produced duplicates.
- Who picks the checks is part of the contract. If the agent can choose the evidence kind, it can
  choose the weakest check.
- Checks should read the source of truth themselves, meaning the deliverable or the committed
  repository. The done-checker shows the developer the exit code the agent reports, and the checks
  ignore it.
- A spec outlives the session that wrote it. When the Kiro account hit its limit, the design and
  the task list let the server and screens follow the same plan.

## What's next

- TODO(kiro): connect the done-checker to Kiro itself, through an MCP registration or a hook that
  runs `marrow-done status` when Kiro reports a task complete. Then move this item into "How we
  built it".
- Write Kiro specs for both apps, and bring the later rules into the skeleton spec: criterion
  rules and their declared params, who may write the contract, the acting-identity header,
  recovery from a stuck run and stopping a run that has been replaced.
- Close the two items the bugfix session left open: the fix's entry in `tasks.md`, and whether the
  same count-instead-of-name mistake appears anywhere else.
- Deploy both apps to Cloudflare Workers. TODO(url)
- Replace the demo "Act as" switch with real sign-in.
