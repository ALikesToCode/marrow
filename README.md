# Marrow

Marrow is a guard that people put on AI agent work. A person writes the done contract. The agent
claims each criterion and attaches evidence. Checks run by the server can only reject a claim, and
only a person accepts one.

Marrow is a small skeleton with two different apps built on it. It is an entry for Kiroween 2026,
in the Skeleton Crew category.

## The problem

Agents report work as done without proof. A coding agent says the tests pass when it never ran
them. A document agent says a report meets its checklist and quotes a passage the report does not
contain. The person responsible finds out later, or never.

## The position

Marrow is for oversight of agents. It does not let them do more on their own.

- The person writes the contract: the criteria, and for each one the kind of evidence that proves
  it.
- The agent submits claims with evidence. It cannot write or change the contract, and it cannot
  record a verdict.
- The server runs the checks. They can only reject a claim. A claim that passes every check waits
  for a person.
- A person accepts each claim, or returns it with a reason. A job is done only when every criterion
  has an accepted claim.

There is no sign-in. Who is acting comes from the `X-Acting-Identity` and `X-Acting-Role` request
headers, which the screens set from an "Act as" switch. That switch is for demos. It is not
authentication.

## Rules of proof

The rules live in `@marrow/core`, so every app gets them. `skeleton/core/test/` tests each one,
mostly with fast-check property tests.

- **Evidence never proves itself.** The agent's identity never records a verdict, whatever role it
  sends. Self-review by a person is a gate-policy flag. Both apps turn it off, and when it is on,
  the verdict is labelled "self-reviewed". Identities are compared trimmed, in any case and without
  invisible format characters such as the zero-width space, so ` Coding-Agent ` is the
  done-checker's agent too.
- **Checks can only reject.** Passing every check puts a claim in the review queue, nothing more.
  A claim gets there only when each check it expects, matched by name, has passed.
- **Done means every criterion is accepted.** A job is done only when every criterion has an
  accepted claim. A job with no criteria is never done.
- **Changing a criterion retires its evidence.** Rewording a criterion retires every claim made for
  it, for good. Putting the old wording back does not revive them.
- **The person sets what proves each criterion.** Each criterion carries a rule: the evidence kind
  it takes and the params its checks read. A claim of any other kind is refused before any check
  runs. An app can declare the params each kind's rule takes. Then a rule with a param the kind does
  not take, without a required one, or with one of the wrong type is refused when the job is
  created, and the sample jobs are held to the same list when they load.
- **Only a person writes the contract.** Writing or changing criteria needs a role the gate policy
  allows to review, and is refused to the agent's identity.
- **The record is append-only.** Claims, check results and verdicts are events in a log. They are
  never edited or deleted. The one exception is the reset, which exists only in demo mode and puts
  the sample jobs back.
- **A returned claim carries the reviewer's reason.** A return whose reason is only spaces or
  invisible format characters is refused. The agent or a person can then claim again.

## Layout

| Path | What it is |
| --- | --- |
| `skeleton/core/` | `@marrow/core`: the rules of proof, the event log and the state derived from it. No runtime dependencies. |
| `skeleton/server/` | `@marrow/server`: the Hono HTTP API, and the in-memory, SQLite and Cloudflare D1 storage adapters |
| `skeleton/ui/` | `@marrow/ui`: the shared React screens |
| `apps/vetting-desk/` | App 1: a programme officer vets deliverables against a checklist |
| `apps/done-checker/` | App 2: a developer checks a coding agent's "done" claims |
| `.kiro/steering/` | The three Kiro steering files |
| `.kiro/specs/skeleton/` | Kiro's spec for the skeleton: requirements, design, tasks and a bugfix spec |
| `docs/` | The Kiro usage log, the prior-work note, the demo script and the write-up draft |

## The skeleton

- **Core** holds the state machine as pure functions over plain data. A job is a log of seven event
  kinds, and its status and each claim's state are derived by replaying the log. Commands return
  events for the server to append. Core imports nothing outside itself, and time and ids are
  passed in.
- **Server** is a Hono app that runs on Node and on Cloudflare Workers. It runs every check itself,
  then stores the claim and its check results as one atomic batch, so no client can post a check
  result. The reset route exists only when the server is created in demo mode. Before each write,
  an agent run checks that it is still the job's current run. If a reset or a newer run has
  replaced it, the run stores nothing more and answers `RUN_SUPERSEDED`.
- **UI** holds the job list, the job detail screen and the review queue, with the verdict form and
  the "Act as" switch. A job page opens with a summary of where each criterion stands. On a job
  left running it offers to start a new run, which the server allows only after its time limit for
  a run. Apps fill in the wording through labels, show their own evidence through renderers, and
  set their own look through CSS custom properties.

An app supplies one `AppDefinition`, kept in its `src/app.ts`:

- the shape of its task spec;
- an agent runner and the agent's identity;
- its evidence kinds, each with its checks;
- optionally, `ruleParams`, the params each evidence kind's rule takes. A kind left out takes any
  string, number or true-or-false params, and its checks must refuse the ones they cannot use;
- its gate policy: which roles may review, and whether self-review is allowed;
- its wording and its sample jobs.

Each app also picks the identity provider the server uses, and brings a Node server, a Workers
entry and evidence renderers for the screens.

## The two apps

Both apps run on the same skeleton and differ in everything an app supplies. Open
`apps/vetting-desk/src/app.ts` and `apps/done-checker/src/app.ts` side by side to compare them.

| | Vetting desk | Done-checker |
| --- | --- | --- |
| Who decides | A programme officer | A developer |
| The work | A deliverable: a training module, a monthly report or a visit summary | A code change committed in a git repository |
| Evidence kinds | `quoted-passage`, `figure-sum`, `date-not-after` | `tests-pass`, `build-passes`, `files-changed` |
| What the checks do | Read the deliverable: the quote is in the section the rule names and holds no table markup, the figures are the named column and add up to the stated total, the date after the named label is on or before the due date | Clone the commit the claim names into a fresh folder, re-run the task's own test and build commands there, and compare the git diff from a pinned base commit with the files the task names and the agent lists. Every claim of a task that is still live, with its checks running, waiting for review or accepted, must name the same commit. A claim on a commit holding a symlink that points outside the clone is rejected. |
| The agent | A scripted demo agent | A scripted demo agent for the sample tasks. A real coding agent claims through the `marrow-done` CLI or an MCP server, which fill in the commit from the repository's HEAD or take one with `--commit` or `commit`. Neither has a verdict command. |
| Sample data | Three invented deliverables | Three invented tasks on an invented library |

Each app has at least one sample job with a false claim that a check rejects. The server will not
start without one. Both demo agents are scripted, so neither app needs an API key.

See [`apps/vetting-desk/README.md`](apps/vetting-desk/README.md) and
[`apps/done-checker/README.md`](apps/done-checker/README.md) for each app's demo, checks and
settings.

## Quick start

You need Node.js 22.18 or later, pnpm and git. The done-checker runs its TypeScript scripts with
plain `node`, which needs 22.18. The repository pins pnpm 12.21.0. These steps were last run on
Node 26.13.1.

```sh
pnpm install
```

Run the vetting desk in demo mode, then open <http://127.0.0.1:5741>:

```sh
pnpm --filter @marrow/vetting-desk dev:demo
```

Run the done-checker in demo mode, then open <http://127.0.0.1:5173>:

```sh
pnpm --filter @marrow/done-checker dev --demo
```

On first start the done-checker builds three throwaway git repositories for its sample tasks under
`apps/done-checker/.data/`, then runs the real checks on the sample claims.

Each command starts an API server and a Vite dev server, both on 127.0.0.1, and Ctrl+C stops both.
The two apps use different ports, so both can run at once. Demo mode adds a reset that removes
every job and puts the sample jobs back. Without it there is no reset.

The done-checker's local server runs the commands written in its tasks, so do not expose it. Its
README explains why.

Run every package's tests, and the type check:

```sh
pnpm test
pnpm typecheck
```

## Cloudflare Workers

Both apps have a Workers build configured, and neither is deployed. Each has a `wrangler.jsonc` and
a `src/worker.ts` that serves the built screens as static assets and the API under `/api`, with
storage in Cloudflare D1. The D1 `database_id` in both `wrangler.jsonc` files is the placeholder
`00000000-0000-0000-0000-000000000000`.

Bundle both without uploading anything, and with no Cloudflare account:

```sh
pnpm --filter @marrow/vetting-desk worker:dry-run
pnpm --filter @marrow/done-checker build
cd apps/done-checker && pnpm exec wrangler deploy --dry-run
```

Workers cannot start processes, so the done-checker's Workers build never runs a command. Its checks
replay results recorded by running the local done-checker on the sample tasks, the screens say so,
and it refuses new tasks. Each app's README gives the steps to create the database and deploy.

## How Kiro was used

The full record, session by session, is in [`docs/kiro-usage-log.md`](docs/kiro-usage-log.md).

- The three steering files, `product.md`, `tech.md` and `structure.md`, were written before the
  first Kiro session. Each is marked `inclusion: always`.
- Kiro CLI, in spec mode, wrote the skeleton spec in `.kiro/specs/skeleton/`: requirements with EARS
  acceptance criteria, a design with correctness properties for property-based tests, and a task
  list. Reviews of the requirements and design drafts found contradictions and gaps, and Kiro
  revised both from the review points. The git history keeps the first drafts and the revisions.
- Kiro implemented `@marrow/core`, tasks 1 to 13, with unit and property-based tests.
- A review of the core found that two passing results for one check could stand in for a check that
  never ran. Kiro wrote a bugfix spec, `.kiro/specs/skeleton/bugfix.md`, then fixed the code and
  added a property that generates duplicate and unexpected check names.
- While the Kiro account was at its monthly limit, the server and the screens, tasks 14 to 32,
  were built with Opus 5.5 from Kiro's design and task list for the skeleton. Both apps, the two
  code reviews and their fixes were built with Opus 5.5 on that skeleton, and the apps have no Kiro
  spec of their own.

## Prior work

See [`docs/prior-work.md`](docs/prior-work.md).

## Licence

Source-available, not open source: free for noncommercial use, no AI training, and no rights for Anthropic, OpenAI, Google or Meta. See [LICENSE](LICENSE). Versions published before this change stay under the MIT License.
