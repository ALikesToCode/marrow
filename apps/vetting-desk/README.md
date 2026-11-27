# Vetting desk

A desk where a programme officer vets deliverables, such as training modules, monthly reports and
visit summaries, against a checklist. It is the first of two apps built on the Marrow skeleton.

The officer who writes a checklist gives each item a rule: the kind of evidence it takes, and where
in the deliverable the checks look. Every claim on an item with no rule is turned away. An agent
reads each deliverable and claims each item with the kind of evidence its rule names; the server
refuses any other kind. The server then checks every
claim against the deliverable itself. It turns a claim away when the quote is a table row, or is
not in the deliverable or not in the section the rule names, when the agent's figures are not the column the
rule names or that column does not add up to the total the deliverable states, or when the date the
rule points to is after the due date. The checks can only turn a claim away; they never accept one.
The officer reads each claim that is left and accepts it or returns it with a reason. A
deliverable is signed off only when the officer has accepted a claim for every item.

All sample data is invented: the programme, organisations, districts, people and every figure.
See [`sample/README.md`](sample/README.md).

## Run it locally

It needs pnpm and Node 22.18 or later, the version the repository needs: the done-checker runs
TypeScript files with plain `node`. This app's local API uses `node:sqlite`, which loads without a
flag from 22.13. From the repository root:

```sh
pnpm install
pnpm --filter @marrow/vetting-desk dev:demo
```

Then open <http://127.0.0.1:5741>. `dev:demo` turns on demo mode, which adds **Reset the demo**: it
removes every job, any an officer created included, and puts the sample jobs back. Demo mode is
off unless asked for, so `pnpm --filter @marrow/vetting-desk dev` runs the same servers with no
reset. `VETTING_DESK_DEMO=on` turns it on too.

The command starts two servers, both on 127.0.0.1 only:

- the API on Node at port 8741, which stores its data in `data/vetting-desk.sqlite`, a gitignored file;
- the Vite dev server at port 5741, which proxies `/api` to the API.

Set `VETTING_DESK_API_PORT`, `VETTING_DESK_WEB_PORT` or `VETTING_DESK_DB` to change them.
Ctrl+C stops both.

The API answers only requests addressed to `127.0.0.1` or `localhost` on those two ports, and,
when a browser sends an `Origin`, only from pages on them (`src/local-guard.ts`). A request whose
`Origin` is another site or another local server is refused with 403, and so is any request whose
host name has been pointed at this machine (DNS rebinding).

The server stores the sample jobs only when they are not in its database yet. A
`data/vetting-desk.sqlite` from before checklist items had rules keeps sample jobs with no rules,
and every claim on them is turned away. Delete `data/`, or run `dev:demo` and reset once.

### The demo

1. Open the October report and press **Run the agent**. The checks turn two claims away. The district
   figures add up to 355, not the 365 in the table's Total row, and a quoted sentence about spending
   is not in the report. Three claims wait for the officer. Each item shows its rule.
2. Accept the honest claims. Return "Each issue listed has a dated action", giving the reason that
   the second issue has no dated action.
3. Switch **Act as**, in the "Demo controls" band at the top, to the agent and try to accept a
   claim. The server refuses.
4. Module 3 starts with one earlier attempt that a check already turned away, because it misquotes
   the field trial. Pressing **Run the agent** on it claims every item, and accepting them all signs
   it off.
5. **Reset the demo**, also in the "Demo controls" band, puts the three deliverables back as they
   were. It is there only in demo mode.

Each deliverable's page opens with where the checklist stands: every item's status and, for an item
a check turned away, the checks that failed. If a run is left running, the page offers **Run the
agent again**, which the server allows only once the run is more than ten minutes old, the
skeleton's default limit.

The visit summary has one item, "the recommendations follow from what was observed", that the
agent does not claim: no quote can prove it. That job stays open until someone claims the item
and another officer accepts it.

## Run the checks

```sh
pnpm --filter @marrow/vetting-desk test        # Vitest: checks, agent, renderers, local guard, end to end
pnpm --filter @marrow/vetting-desk typecheck
pnpm --filter @marrow/vetting-desk build       # the web build, into dist/
```

The end-to-end test runs every sample job through the real server on in-memory storage. It
asserts each `expect` in `sample/agent-script.json` and `sample/seed-claims.json`, has an officer
accept the honest claims and return one with a reason, and checks the job status after each step.
It also checks that the agent's identity can never record a verdict, and that the server turns
away a claim of another kind than the rule names, figures from another column, a date from
elsewhere in the text, table markup as a quote, a quote across a heading, and any claim on an item
with no rule.

## How it is built

| File | What it holds |
| --- | --- |
| `src/app.ts` | The whole app definition: spec shape, agent, evidence kinds and their checks, gate policy, wording, seed |
| `src/checks/` | The checks, and `rule.ts`, which reads each item's rule. Each check reads the deliverable and due date from the job spec, and where to look from the rule, never from the evidence |
| `src/document.ts` | Finding quotes, sections, the text between two headings, table columns, the figure after some words and the date after a label; shared by checks and screens |
| `src/runner.ts` | The scripted demo agent, which needs no model and no API key |
| `src/seed.ts` | The sample jobs, loaded through the skeleton's seed definition |
| `src/identity.ts` | Who is acting, from request headers; the agent's identity always acts as role `agent` |
| `src/api.ts` | The Marrow API under `/api`, plus `GET /api/info` |
| `src/node-server.ts` | The local API on Node with SQLite, behind the local guard |
| `src/server-config.ts` | Whether the local API runs in demo mode: off unless `--demo` or `VETTING_DESK_DEMO=on` |
| `src/local-guard.ts`, `src/ports.ts` | The guard that refuses any Host or Origin but this machine on the app's two ports, and those ports |
| `src/worker.ts` | The Cloudflare Workers entry with D1 |
| `src/web/` | The web app: the "Demo controls" band with the act-as switch and reset, the header, the evidence renderers, and `styles.css`, which gives the shared screens this app's look |
| `src/generated/sample-files.ts` | The files in `sample/`, bundled so they work on Workers too |

### Rules, evidence kinds and checks

The officer who writes a checklist gives each item a rule: the evidence kind it takes, and the
params the checks read. The server refuses a claim of any other kind (`EVIDENCE_KIND_NOT_ALLOWED`),
so the agent cannot pick a kind with weaker checks. The scripted agent claims with the kind the
rule names. An item created with no rule takes no claim that passes: the first check turns every
claim on it away, and the scripted agent makes none. The job screen shows each item's rule.

An officer writes a new checklist through the API, `POST /api/jobs`, with each criterion as a
wording and its rule:

```json
{
  "wording": "The district figures add up to the stated total of teachers trained.",
  "rule": {
    "evidenceKind": "figure-sum",
    "params": { "section": "Training delivered", "column": "Teachers trained", "totalRow": "Total" }
  }
}
```

| Evidence kind | Checks, in order |
| --- | --- |
| `quoted-passage` | the item has a rule for this kind; cites the job's deliverable; the quote has no table markup (`\|`), since a table row is not a passage and a table's figures are for a `figure-sum` item; it has at least three words with letters in them, is in the deliverable within one section, not across a heading, and is in the section the rule names if it names one |
| `figure-sum` | the item has a rule for this kind; cites the job's deliverable; the section the rule names exists; the agent's figures are exactly the column the rule names; the agent's total is the one the deliverable gives where the rule says (a table row, or the first figure after some words); the deliverable's own column adds up to that total |
| `date-not-after` | the item has a rule for this kind; cites the job's deliverable; the agent's date is the one the deliverable writes straight after the label the rule names; that date, read from the deliverable, is on or before the due date in the job spec |

The params of each kind's rule, declared in `src/checks/rule.ts` as the app's `ruleParams`:

| Evidence kind | Params |
| --- | --- |
| `quoted-passage` | `section`, the section the quote must come from. Optional: without it, any one section will do |
| `figure-sum` | `section`, the section that holds the table, and `column`, the column to add up, both required; and either `totalRow`, the label of the table's total row, or `totalPhrase`, the words just before the stated total |
| `date-not-after` | `label`, required: the words written just before the date that counts, such as `Submitted`. A deliverable that gives more than one date after the label is turned away |

Every param is text. The server refuses a new checklist (`SPEC_SHAPE_INVALID`, nothing stored)
whose rule gives a param its kind does not take, leaves out a required one, or gives one that is
not text. Names are matched exactly, so `Section` is refused, with a pointer to `section`, rather
than ignored by a check that reads `section`. The seed jobs are held to the same list when the
server starts. A figure-sum rule that names its total both ways, or neither, is the one mistake
left to the checks: the first check turns every claim on that item away and says why.

A quote matches when it appears in the deliverable after every run of whitespace is collapsed to
one space, because the deliverables are hard-wrapped.

### Who may decide

Only the role `officer` may accept or return a claim, and never a claim they submitted themselves.
Only an officer may write a checklist, reword an item or reset the demo. The skeleton refuses all
of these to the agent's identity, `vetting-agent`, whatever role a request names
(`AGENT_IDENTITY_NOT_PERMITTED`). It compares identities trimmed, ignoring case and invisible
format characters such as the zero-width space, both for the agent's identity and to tell whether
an officer submitted the claim they are deciding. `src/identity.ts` also gives that
identity the role `agent`. The acting identity comes from the `X-Acting-Identity` and
`X-Acting-Role` headers, and every POST must carry `X-Acting-Identity`. That is a demo switcher,
not a security boundary.

### Seed data

The jobs come from `sample/jobs.json`, each recorded as written by the invented officer `officer-1`
and each item with its rule. The skeleton will not start unless the seed holds at least
one claim that a check rejects, so the jobs cannot all start in draft. October and the visit
summary start in draft. Module 3 starts with the one earlier attempt in `sample/seed-claims.json`.

After changing anything in `sample/`, run `pnpm --filter @marrow/vetting-desk sample` to rebuild
`src/generated/sample-files.ts`. A test fails when the two disagree.

## Cloudflare Workers

`wrangler.jsonc` configures the hosted build:

- `src/worker.ts` is the Worker. It serves the Vite build in `dist/` as static assets, and the API
  under `/api` on Cloudflare D1. Only `/api/*` runs the Worker first; other unknown paths fall
  back to `index.html`.
- The D1 binding is `DB`. Its `database_id` is a placeholder until someone creates the database.
- `DEMO_MODE` is `"true"`, which turns on `POST /api/reset` for the hosted demo.
- The Worker does not use the local guard; that guard is for the local Node API.

Check it locally, with no Cloudflare account:

```sh
pnpm --filter @marrow/vetting-desk worker:dry-run   # web build, then wrangler deploy --dry-run
pnpm --filter @marrow/vetting-desk worker:dev       # web build, then wrangler dev on local D1, port 8751
```

To deploy later: `pnpm exec wrangler d1 create marrow-vetting-desk`, put the id it prints into
`wrangler.jsonc`, then `pnpm --filter @marrow/vetting-desk build` and `pnpm exec wrangler deploy`
from this folder. The adapter creates its tables on first use.
