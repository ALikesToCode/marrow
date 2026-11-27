# Done-checker

A developer writes a coding task: what to change, in which repository, the test and build
commands, the files the change must touch, and the done criteria. A coding agent then claims that
each criterion is met, about one commit it names. The done-checker does not take the agent's word.
Its checks clone exactly that commit into a fresh folder, re-run the task's own commands there and
read the change themselves, and they reject any claim the results contradict. A check can only
reject a claim.
Every claim that survives waits for the developer, who accepts or returns it with a reason.

The agent can fetch tasks and submit claims through the API, the `marrow-done` CLI and an MCP
server. It cannot record a verdict: the API refuses any verdict from the agent's identity (compared
trimmed and in any case, so `Coding-Agent` is the agent too) or the agent role, and neither the CLI
nor the MCP server has a verdict command. Passing the checks does
not make a task done. The developer decides.

The done-checker is the second app built on the Marrow skeleton (`skeleton/`). Compare
`src/app.ts` with `apps/vetting-desk/src/app.ts`.

## What the checks do

Each criterion takes one kind of evidence, which the developer sets when writing the task: the
criterion's rule. A claim names a criterion and gives evidence of that kind, and the checks for that
kind run on the server. A claim of any other kind is refused with `EVIDENCE_KIND_NOT_ALLOWED` before
any check runs, so the agent cannot prove "The tests pass." with a file list and skip the test run.
A criterion with no rule, in a task stored before criteria had rules, would take any kind, so every
check rejects a claim on it.

| Evidence kind   | Check                      | Rejects the claim when                                                         |
| --------------- | -------------------------- | ------------------------------------------------------------------------------ |
| `tests-pass`    | `test-command-passes`      | the task's setup command (if any) or its test command exits non-zero or times out. The reason shows the output tail. |
| `build-passes`  | `build-command-passes`     | the task's setup command (if any) or its build command exits non-zero or times out. The reason shows the output tail. |
| `files-changed` | `named-files-touched`      | a file the task names is not in the change                                     |
| `files-changed` | `claimed-files-match-diff` | the agent's list of changed files differs from the change                      |

### Only committed work counts

The agent works in the task's repository, so everything in that folder is under its control: the
working tree, ignored folders such as `node_modules/`, the index, the refs and tags, and the
repository's own git config and hooks. The checks therefore never run anything in it:

- **Each claim names the commit it is about**, as the full hash in its evidence (`"commit"`).
  `marrow-done claim` and the MCP tool `submit_claim` fill it in from the repository's HEAD, or
  from the commit you name; the server never resolves a name itself. A claim that names no commit,
  or not a full hash, is rejected.
- **Every live claim of a task is about the same commit.** A check rejects a claim whose commit
  differs from the commit of any other live claim of the task (one whose checks are running, that
  waits for review, or that a developer accepted; not one that is retired, rejected or returned),
  and the reason names both commits. Without this rule, the agent could prove "the tests pass" on a
  commit that only weakened the tests, then reset and prove "the change touches `lib.js`" on another
  commit that still fails them. To move on to a new commit, have the developer return the claims
  about the old one. An accepted claim cannot be returned; rewording its criterion retires it.
- **Each check works on a fresh clone of exactly that commit**, in a new temporary folder that is
  deleted when the check ends. The commit must be on a branch or tag of the repository (a clone
  copies nothing else) and must be the task's base or descend from it. The clone has it checked
  out, detached, and its HEAD is read back to confirm it. The test and build checks run the task's
  optional setup command (such as `npm ci`) in the clone, then the test or build command. Each
  reason names the commit that was checked.
- **Uncommitted changes are not part of the claim.** Edited files, new files and anything in an
  ignored folder stay out of the clone, so the tests cannot use them, and a file the agent lists
  but has not committed is rejected as not in the change. Commit before you claim.
- **No committed symlink may point outside the clone.** Git commits a symlink as the path it points
  to, so `lib.js` committed as a symlink to a file in the agent's scratch folder would be checked
  out in the clone and run the tests on a file that was never committed. Every check reads the
  claimed commit's symlinks (`git ls-tree -r`, then `git cat-file blob` for each target) and
  rejects the claim, naming each one, when a target is an absolute path or climbs out of the
  repository with `..`, directly or through other symlinks in the commit, or loops. A symlink that
  stays inside the repository is fine, even to a file the commit does not hold, such as one the
  setup command makes. A commit with more than 1,000 symlinks, or a file list over 16 MiB, is
  rejected unchecked.
- **"The change" is every file that differs between the task's base commit and the claimed
  commit**, read in the clone with `git diff --no-renames --name-only <base> <commit>`. With
  `--no-renames`, a moved or renamed file counts under both its old and its new path, so a deleted
  test cannot hide behind its new name.
- **The base is pinned when the task is written.** Whatever branch, tag or commit the developer
  names is resolved once, then, and the task stores the full commit hash. With no base named, the
  base is the repository's HEAD at that moment, so the change is what the agent commits after the
  task was written. Moving a tag or branch later changes nothing. A task whose base is not a full
  hash (one written before this rule, say) is rejected by the file checks.
- **Git runs with settings the repository cannot change.** The clone is made with
  `git clone --no-local --template=`, which copies objects through git's own transfer rather than
  the agent's `.git` folder, gives the clone a fresh config and no hooks, and fetches branches and
  tags only, never `refs/replace`. Every git command ignores the system and global config and
  replace refs (`GIT_NO_REPLACE_OBJECTS=1`), and sets `core.fsmonitor=false` and
  `core.hooksPath=/dev/null` at command-line level (`GIT_CONFIG_COUNT`), above any repository
  config, with `core.warnAmbiguousRefs=false` so a branch named like a commit hash adds nothing to
  the output. The commit is checked out as `<hash>^{commit}`, which cannot name a branch. The
  server's own `GIT_*` variables are not passed on. Only two git commands the server runs touch the
  agent's repository: the `git rev-parse` that pins the base when a task is written, and the
  `git clone` that reads its committed objects. The CLI and the MCP server run one more on the
  agent's side, the `git rev-parse` that reads the commit to claim.
- **The repository must be the top folder of a git repository**, the folder that holds `.git`. A
  subfolder of a repository is refused when the task is written.

The agent may attach the exit code and output it saw, and a note. The developer sees them, but the
checks never use them. They run the command from the task instead.

## Security: do not expose the local server

**The local server runs the commands in its task specs, so it must not be exposed.** Anyone who can
reach it can write a task with any command and have the server run it on your machine.

- Commands come only from the task spec, never from claim evidence. A claim cannot add or change a
  command.
- Each command runs in a fresh clone of the claimed commit (see above), with a timeout (120
  seconds each for copying the commit, for checking it against the base, for the setup command
  and for the test or build command; the git commands of each of the first two share their 120
  seconds) and an output cap (64 KiB, keeping the tail). A claim's checks thus wait through at most
  4 timeouts (6 for `files-changed`, which has two checks), and a run of the demo agent through at
  most 14. The local server lets a new run replace one still marked running only after 140 minutes,
  above that worst case even if every claim's checks run again on each of the 4 write attempts
  (`staleRunLimitMs` in `src/api.ts`). Each command runs in its own process group, and at the timeout the
  whole group is killed. The check then answers within about a second, even if something still holds
  the command's output open.
- A process that leaves the group (started with `setsid`, or a daemon that detaches itself) is out
  of reach. It may keep running after the check has answered, and the reason says so when it still
  held the output open.
- **The done-checker is not a sandbox.** The commands run as you, with your files and your network.
  The checks rule out uncommitted work in the clone and committed symlinks that point out of it, but
  not what the code does when it runs: committed code can still read any file by its full path
  (say, a file in the agent's scratch folder), make a symlink out of the clone while it runs, or
  fetch code and answers over the network, so a test can depend on things the change does not show.
  The symlink check also compares names exactly, as a case-sensitive file system does; on a
  case-insensitive one (macOS by default), a target that names a symlinked folder in another case
  is followed by the file system but not by the check. Read the diff before you accept.
- The server listens on 127.0.0.1 only. It refuses a request unless its `Host` names this machine
  (`127.0.0.1`, `localhost` or `[::1]`) on the API's port or the screens' port (5173), and refuses
  any `Origin` other than the app's own pages on those two ports. That blocks DNS rebinding,
  cross-site requests, and pages served by other local servers, such as `http://localhost:3000`. The
  CLI and the MCP server send no `Origin`, so they pass.
- There is no sign-in. The acting identity and role come from the `X-Acting-Identity` and
  `X-Acting-Role` headers. The gate refuses verdicts from the agent's identity or role, but anything
  that can reach the server can claim to be the developer. Treat it as a single-user tool on your
  own machine.

The hosted demo (below) never runs commands, so none of this applies to it.

## Run it locally

You need Node.js 22.18 or later, pnpm and git.

```sh
pnpm install
pnpm --filter @marrow/done-checker dev
```

This starts two processes and stops both together on Ctrl-C:

- the API on http://127.0.0.1:8787/api (`src/server-node.ts`, Hono on Node, SQLite storage);
- the screens on http://127.0.0.1:5173 (Vite), which forward `/api` to the API.

Open http://127.0.0.1:5173. On first start the server builds three throwaway git repositories for
the sample tasks in `.data/sample-repos/` and stores everything in `.data/done-checker.db`. Both are
gitignored. Then it runs the checks on the sample claims, so you see real results:

- **negative-prices**: the agent claims the tests pass, but they fail. The check rejects the
  claim and shows the failing assertion.
- **slug-max-length**: the task names `README.md`, the change does not touch it, and the agent
  lists it anyway. Both file checks reject the claim.
- **truncate-helper**: an honest change. Every claim passes its checks and waits for the developer.

A `.data/done-checker.db` made before tasks stored their base as a hash, or before each criterion
named its evidence kind, keeps its old sample tasks. Their file checks reject, and every check
rejects a claim on a criterion with no kind, since such a criterion would take any kind; `status`
counts such a criterion as needing work until a developer accepts it. Delete `.data/` to start
again.

Use the "Act as" presets in the "Demo controls" band at the top of every page to switch between the
developer, the coding agent and a viewer. Acting as the agent, try to accept a claim in the review
queue: the server refuses it.

A task's page opens with where each criterion stands, then the demo agent's last run and the task
itself. A task with no run of the demo agent in its record, such as a sample task as it starts or
one a coding agent claims through the CLI, says "No run of the demo agent is recorded for this
task."

### Demo mode and reset

Demo mode is **off** by default on the local server, so nothing can wipe the tasks you wrote. In
demo mode the server has a reset route (`POST /api/reset`) and the "Demo controls" band shows
"Reset the sample tasks". A reset rebuilds the sample repositories, removes every task, and puts the
sample tasks back. Only the developer role can reset; the server refuses a reset from the coding
agent's identity whatever role it sends, and from any other role. It checks who is asking before
it touches anything, so a refused reset leaves the sample repositories as they were. Turn demo mode
on with either of:

```sh
pnpm --filter @marrow/done-checker dev --demo
DONE_CHECKER_DEMO=on pnpm --filter @marrow/done-checker dev
```

Environment variables for the server:

| Variable            | Default | Effect                                                                     |
| ------------------- | ------- | -------------------------------------------------------------------------- |
| `PORT`              | `8787`  | The API port. The Vite proxy and the local guard follow it.                |
| `DONE_CHECKER_DEMO` | off     | `on` turns on demo mode and its reset route. Any value but on or off stops the server. |

To run the API alone: `pnpm --filter @marrow/done-checker server` (add `--demo` for demo mode).

### Your own tasks

Acting as the developer, open "Write a task". Give the full path of the repository's top folder on
this machine, an optional base commit, an optional setup command (such as `npm ci`, run in each
clone before the test or build command), the test and build commands, the files the change must
touch, and the done criteria. For each criterion, choose what proves it: tests pass (the checks run
the test command), build passes (they run the build command) or files changed (they compare the
change with the named files and the agent's list). The agent must claim each criterion with that
kind. Saving the task stores the base as a full commit hash, or the repository's current HEAD when
you name none; a base or repository that cannot be resolved is refused with the reason. Only the
developer role can write a task, and the server checks that before it runs any git command in the
folder named. The form appears only in the local version, since the hosted demo
cannot run a new task's commands; the hosted API refuses new tasks and criterion changes too.

Through the API (`POST /api/jobs`), give each criterion as
`{ "wording": "The tests pass.", "rule": { "evidenceKind": "tests-pass" } }`. A criterion with no
rule would take any kind, so the agent could choose which checks prove it; the local server refuses
it, and refuses a rule with `params`, since the checks read the commands and files from the task.
Rewording a criterion keeps its rule.

## The `marrow-done` CLI

The CLI talks to a running server. It always acts as the coding agent.

```sh
node apps/done-checker/bin/marrow-done.js list
node apps/done-checker/bin/marrow-done.js show <task>
node apps/done-checker/bin/marrow-done.js claim <task> <criterion> [--kind <kind>] [options]
node apps/done-checker/bin/marrow-done.js status <task>
```

`<criterion>` is a criterion id or its number (1 for the first). Each criterion takes one kind of
evidence, `tests-pass`, `build-passes` or `files-changed`, which the developer chose and `show`
prints as "proved by". Claim options:

- `--kind <kind>`: the evidence kind. Leave it out to claim with the kind the criterion takes. The
  server refuses any other kind before any check runs, and the CLI says so and exits 3.
- `--commit <rev>`: the commit the claim is about, as a full hash or a branch, tag or commit name
  read in the task's repository. Leave it out to claim the repository's HEAD. `show` and `status`
  print the commit each claim is about, and the one the task's live claims are about, which a new
  claim must match.
- `--files <paths>`: the files you changed, comma-separated. Needed for `files-changed`, and you can
  repeat it.
- `--note <text>`: a short note for the developer.
- `--exit-code <n>` and `--output-file <path>`: what you saw when you ran the command yourself. These
  are shown to the developer and ignored by the checks.
- `--server <url>` (default `$MARROW_DONE_URL` or `http://127.0.0.1:8787/api`) and `--json`.

Exit codes:

| Code | Meaning                                                                                       |
| ---- | --------------------------------------------------------------------------------------------- |
| 0    | All clear: every criterion has a claim of the kind it takes that passed its checks and is waiting for review, or was accepted. |
| 1    | Needs work: a claim was rejected by a check or returned by the developer, a criterion has no claim, or a criterion not yet accepted names no evidence kind (a task stored before criteria had to). The first reason is printed on stderr. |
| 2    | Usage error.                                                                                  |
| 3    | The server could not be reached or refused the request, such as a claim of another kind than the criterion takes (`EVIDENCE_KIND_NOT_ALLOWED`). |

Exit 0 does not mean the task is done. It means that nothing is left for the agent to fix right
now. A false claim looks like this:

```text
$ marrow-done claim negative-prices tests --exit-code 0
Claim 836dcf60-… for criterion tests, about commit b0dd34834fc63a7cc8d668b195d04959ae3901ce: rejected by a check.
- test-command-passes: FAILED
    Ran `node --test` in a fresh clone of commit b0dd34834fc6, the commit the claim names: exit code 1, so the claim is rejected.
    Only that commit counts: the clone leaves out uncommitted changes and ignored files such as node_modules, and the commit holds no symlink that points outside the clone. Code the command runs can still read files outside the clone by their full path, and use the network.
    Last lines of output:
    …
    + '-$-12.50'
    - '-$12.50'
    …
A check rejected this claim, so it will not reach the developer. Fix the work, then claim again.
Rejected: Ran `node --test` in a fresh clone of commit b0dd34834fc6, the commit the claim names: exit code 1, so the claim is rejected.
$ echo $?
1
```

Offering the right file list as proof that the tests pass does not get past the test run:

```text
$ marrow-done claim negative-prices tests --kind files-changed --files src/price.js,test/price.test.js
Refused: criterion tests ("The tests pass.") takes tests-pass evidence only, not files-changed. The developer chose what proves it, so no claim of another kind is stored or checked. Leave out --kind to claim it with tests-pass. (EVIDENCE_KIND_NOT_ALLOWED)
$ echo $?
3
```

### Wiring the CLI into an agent hook

Most coding agents can run a command when they stop or before they report a task complete. Point
that hook at `marrow-done status`, so the agent cannot finish while a claim is rejected, returned or
missing. Status reads each criterion's latest claim, and the server takes a claim only of the kind
the developer set for its criterion, so a passing file check cannot stand in for a failing test run:

```sh
#!/bin/sh
# done-hook.sh: run by the agent's stop hook. MARROW_TASK holds the task id.
node /path/to/marrow/apps/done-checker/bin/marrow-done.js status "$MARROW_TASK" >/dev/null
status=$?
# 0: nothing for the agent to fix; a developer reviews the claims.
# 1: the reason is already on stderr; tell the agent to keep working.
# 3: the server could not be reached or refused (an unknown task id, say); the reason is on stderr too.
# Map the exit code to whatever your agent's hook treats as "block" (often 2).
[ "$status" -eq 0 ] && exit 0
exit 2
```

Have the agent submit its claims with `marrow-done claim` first. A hook that runs `status` on a task
with no claims reports exit 1, "no claim yet".

## The MCP server

`bin/marrow-done-mcp.js` is an MCP server over stdio. It offers four tools:

| Tool           | What it does                                                                              |
| -------------- | ----------------------------------------------------------------------------------------- |
| `list_tasks`   | Lists the tasks with their status.                                                        |
| `get_task`     | Returns one task: what to change, the commands, the named files, and the criteria with the evidence kind each takes. |
| `submit_claim` | Claims a criterion with the evidence kind it takes (leave `kind` out), about the repository's HEAD or the `commit` given. Returns the check results, or the rejection reason. |
| `get_status`   | Says whether anything is left for the agent to fix, with the reasons and the commit each claim is about. |

There is no verdict tool. Every tool description tells the agent that a developer reviews every
claim that passes the checks, and that the agent cannot record a verdict.

Register it in any MCP client that starts stdio servers. The common configuration shape is:

```json
{
  "mcpServers": {
    "marrow-done": {
      "command": "node",
      "args": ["/path/to/marrow/apps/done-checker/bin/marrow-done-mcp.js"],
      "env": {
        "MARROW_DONE_URL": "http://127.0.0.1:8787/api"
      }
    }
  }
}
```

`MARROW_DONE_URL` points at the API, and `MARROW_DONE_IDENTITY` sets the identity that claims are
recorded under (default `coding-agent`). Both apply to the CLI too. Whatever the identity, the CLI
and the MCP server always send the agent role, which the gate never lets record a verdict.

When the checks reject a claim, `submit_claim` returns status `rejected_by_check` and each check's
reason, for example "The change does not touch README.md, which the task names." The tool call
itself succeeds. It returns an error result only when the request fails, for example when a task
does not exist, the server cannot be reached, or `kind` names another kind than the criterion takes.
That refusal says which kind the criterion takes, and nothing is stored.

The CLI and the MCP server run under plain Node (22.18 or later) and need the server running.

## The hosted demo

`src/worker.ts` is a Cloudflare Workers entry for a public demo. Workers cannot start processes, so
the demo **never runs a command**. Its checks replay results recorded by running the local
done-checker on the sample tasks (`sample/recorded-results.json`), and the screens say so:

- a banner at the top says the demo replays recorded runs;
- every check reason starts "Replayed a recorded run of `…` (recorded <date> by the local
  done-checker on the sample repository; the hosted demo does not run commands)";
- it refuses new tasks and changes to a task's criteria, from anyone, with a message saying it cannot
  run a new task's commands;
- a claim whose command has no recording is rejected with a reason saying the demo cannot run
  commands.

The demo stores tasks in D1, serves the built screens as static assets, keeps the API under `/api`,
and always runs in demo mode: acting as the developer, a visitor can reset the sample tasks.

```sh
pnpm --filter @marrow/done-checker build                      # builds dist/web
cd apps/done-checker
pnpm exec wrangler deploy --dry-run                           # bundles without uploading
pnpm exec wrangler dev                                        # local Workers runtime, local D1
```

`wrangler.jsonc` holds a placeholder D1 database id. To deploy under your own Cloudflare account,
create the database with `pnpm exec wrangler d1 create marrow-done-checker`, put its id in
`wrangler.jsonc`, and run `pnpm exec wrangler deploy`. The tables are created on first use.

## Sample data

Everything under `sample/` is invented: the `tiny-shop-utils` library, its tests, the three tasks,
the changes and the claims. There are no real projects, people or personal data.

- `sample/project/`: the library at the base commit, tested with `node --test`.
- `sample/changes/<task>/`: the files the agent's change writes over the base.
- `sample/tasks.json`: the tasks, their criteria, the agent's commit and its claims.
- `sample/recorded-results.json`: real runs of the checks with the local executor on the sample
  repositories, and the commit each clone held. Paths are shortened: `/clone` stands for the
  temporary clone a command ran in, and `~` for the home folder.

The sample repositories are built the same way every time (fixed author, dates and hash format), so
their base commit and the agent's commit always have the same hashes. `sample/tasks.json` stores
the base as each task's base and the agent's commit as `commit`, which every sample claim and every
demo agent claim is about. A build that makes a different commit stops with an error that gives the
new hash.

```sh
pnpm --filter @marrow/done-checker sample   # build the sample repositories and print their paths
pnpm --filter @marrow/done-checker record   # run the real checks on the sample and rewrite the recordings
```

Run `record` again after changing anything under `sample/`, or the demo replays stale results.

## Tests

```sh
pnpm --filter @marrow/done-checker test        # Vitest
pnpm --filter @marrow/done-checker typecheck   # tsc --noEmit
pnpm --filter @marrow/done-checker build       # Vite build of the screens
```

The tests cover:

- each check, with a fake executor and with real temporary git repositories;
- each way an agent hid an edit from the old checks (moving the base tag, `assume-unchanged`,
  `.git/info/exclude`, edits in an ignored `node_modules/`, renames, `git replace`, a
  `core.fsmonitor` hook, claims proven on different commits), on real repositories through the
  real API (`test/agent-tricks.test.ts`);
- the rules on a claim's commit: a full hash, the same for every live claim, on a branch or tag,
  descending from the base, not swapped for a branch named like it, and holding no symlink out of
  the clone (including one that escapes only through another symlink);
- pinning the base when a task is written, and deleting every clone;
- the local and recorded executors (clones, timeouts including a process that leaves its group,
  output caps, missing recordings);
- one end-to-end run through the real server for each sample task, live and recorded;
- the rule that the agent cannot record a verdict, whatever role it sends;
- the reset rule and demo mode (off by default locally, on in the hosted demo);
- the hosted demo's refusal of new tasks and criterion changes;
- the local-only guard and its two ports;
- the CLI's exit codes, including the bin under plain Node;
- the MCP tools, in memory and over stdio;
- the Workers entry.

## Layout

| Path                         | What it is                                                         |
| ---------------------------- | ------------------------------------------------------------------ |
| `src/app.ts`                 | The app definition: spec shape, checks, gate policy, demo agent, labels, seed. |
| `src/executor.ts`            | The `CommandExecutor` interface and limits.                        |
| `src/local-executor.ts`      | Clones a repository's committed work; runs commands with `child_process`, a timeout and an output cap. |
| `src/recorded-executor.ts`   | Replays recorded results for the hosted demo.                      |
| `src/git.ts`                 | The hardened git settings, and pinning a task's base to a hash.    |
| `src/claimed-commit.ts`      | The rules on a claim's commit: a full hash, one commit for every live claim, descending from the base, no symlink out of the clone. |
| `src/changed-files.ts`       | Reads the change in a clone, from the pinned base to the claimed commit. |
| `src/local-commit.ts`        | Reads the commit to claim in the task's repository, for the CLI and the MCP server. |
| `src/api.ts`                 | The marrow server plus the agent and developer guards, under `/api`. |
| `src/local-guard.ts`         | Refuses requests not addressed to the app's own local ports.         |
| `src/server-node.ts`         | The local server.                                                  |
| `src/server-config.ts`, `src/ports.ts` | The local server's port and demo mode settings, and the two ports. |
| `src/worker.ts`              | The Workers entry for the hosted demo.                             |
| `src/client.ts`, `src/report.ts` | The API client and text reports shared by the CLI and the MCP server. |
| `src/cli.ts`, `src/mcp-server.ts` | The CLI and the MCP server; `bin/` starts them.              |
| `src/web/`                   | The screens.                                                       |
| `scripts/`                   | The dev command, the sample builder and the recorder.              |
