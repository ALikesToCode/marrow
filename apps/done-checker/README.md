# Done-checker

A developer writes a coding task: what to change, in which repository, the test and build
commands, the files the change must touch, and the done criteria. A coding agent then claims that
each criterion is met. The done-checker does not take the agent's word. Its checks re-run the
task's own commands and read the git diff themselves, and they reject any claim the results
contradict. A check can only reject a claim. Every claim that survives waits for the developer, who
accepts or returns it with a reason.

The agent can fetch tasks and submit claims through the API, the `marrow-done` CLI and an MCP
server. It cannot record a verdict: the API refuses any verdict from the agent's identity or the
agent role, and neither the CLI nor the MCP server has a verdict command. Passing the checks does
not make a task done. The developer decides.

The done-checker is the second app built on the Marrow skeleton (`skeleton/`). Compare
`src/app.ts` with `apps/vetting-desk/src/app.ts`.

## What the checks do

A claim names a criterion and one kind of evidence. The checks for that kind run on the server.

| Evidence kind   | Check                      | Rejects the claim when                                                         |
| --------------- | -------------------------- | ------------------------------------------------------------------------------ |
| `tests-pass`    | `test-command-passes`      | the task's test command exits non-zero or times out. The reason shows the output tail. |
| `build-passes`  | `build-command-passes`     | the task's build command exits non-zero or times out. The reason shows the output tail. |
| `files-changed` | `named-files-touched`      | a file the task names is not in the change                                     |
| `files-changed` | `claimed-files-match-diff` | the agent's list of changed files differs from the change                      |

"The change" is every file that differs from the task's base commit: commits since the base
(`git diff --name-only <base>...HEAD`), uncommitted changes, and new untracked files.

The base is pinned when the task is written. Whatever branch, tag or commit the developer names is
resolved once, then, and the task stores the full commit hash. With no base named, the base is the
repository's HEAD at that moment, so the change is what the agent does after the task was written.
Moving a tag or branch later changes nothing. The repository must be the top folder of a git
repository (the folder that holds `.git`); a subfolder is refused when the task is written. Git
runs there with the system and global config, replace refs, `core.fsmonitor` and hooks switched
off, and the server's own `GIT_*` variables are not passed on to any command.

The agent may attach the exit code and output it saw, and a note. The developer sees them, but the
checks never use them. They run the command from the task instead.

## Security: do not expose the local server

**The local server runs the commands in its task specs, so it must not be exposed.** Anyone who can
reach it can write a task with any command and have the server run it on your machine.

- Commands come only from the task spec, never from claim evidence. A claim cannot add or change a
  command.
- Each command runs in the task's repository folder, with a timeout (120 seconds) and an output
  cap (64 KiB, keeping the tail). Each command runs in its own process group, and at the timeout the
  whole group is killed. The check then answers within about a second, even if something still holds
  the command's output open.
- A process that leaves the group (started with `setsid`, or a daemon that detaches itself) is out
  of reach. It may keep running after the check has answered, and the reason says so when it still
  held the output open. The done-checker is not a sandbox.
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

Use the "Act as" bar to switch between the developer, the coding agent and a viewer. Acting as the
agent, try to accept a claim in the review queue: the server refuses it.

### Demo mode and reset

Demo mode is **off** by default on the local server, so nothing can wipe the tasks you wrote. In
demo mode the server has a reset route (`POST /api/reset`) and the screens show "Reset the sample
tasks". A reset rebuilds the sample repositories, removes every task, and puts the sample tasks
back. Only the developer role can reset; the server refuses a reset from the coding agent's
identity whatever role it sends, and from any other role. Turn demo mode on with either of:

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
this machine, an optional base commit, the test and build commands, the files the change must
touch, and the done criteria, one per line. Saving the task stores the base as a full commit hash,
or the repository's current HEAD when you name none; a base or repository that cannot be resolved
is refused with the reason. Only the developer role can write a task. The form appears only in the
local version, since the hosted demo cannot run a new task's commands; the hosted API refuses new
tasks and criterion changes too.

## The `marrow-done` CLI

The CLI talks to a running server. It always acts as the coding agent.

```sh
node apps/done-checker/bin/marrow-done.js list
node apps/done-checker/bin/marrow-done.js show <task>
node apps/done-checker/bin/marrow-done.js claim <task> <criterion> --kind <kind> [options]
node apps/done-checker/bin/marrow-done.js status <task>
```

`<criterion>` is a criterion id or its number (1 for the first). The kinds are `tests-pass`,
`build-passes` and `files-changed`. Claim options:

- `--files <paths>`: the files you changed, comma-separated. Needed for `files-changed`, and you can
  repeat it.
- `--note <text>`: a short note for the developer.
- `--exit-code <n>` and `--output-file <path>`: what you saw when you ran the command yourself. These
  are shown to the developer and ignored by the checks.
- `--server <url>` (default `$MARROW_DONE_URL` or `http://127.0.0.1:8787/api`) and `--json`.

Exit codes:

| Code | Meaning                                                                                       |
| ---- | --------------------------------------------------------------------------------------------- |
| 0    | All clear: every criterion has a claim that passed its checks and is waiting for review, or was accepted. |
| 1    | Needs work: a claim was rejected by a check or returned by the developer, or a criterion has no claim. The first reason is printed on stderr. |
| 2    | Usage error.                                                                                  |
| 3    | The server could not be reached or refused the request.                                       |

Exit 0 does not mean the task is done. It means that nothing is left for the agent to fix right
now. A false claim looks like this:

```text
$ marrow-done claim negative-prices tests --kind tests-pass --exit-code 0
Claim 836dcf60-… for criterion tests: rejected by a check.
- test-command-passes: FAILED
    Ran `node --test` in the task's repository: exit code 1, so the claim is rejected.
    Last lines of output:
    …
    + '-$-12.50'
    - '-$12.50'
    …
A check rejected this claim, so it will not reach the developer. Fix the work, then claim again.
Rejected: Ran `node --test` in the task's repository: exit code 1, so the claim is rejected.
$ echo $?
1
```

### Wiring the CLI into an agent hook

Most coding agents can run a command when they stop or before they report a task complete. Point
that hook at `marrow-done status`, so the agent cannot finish while a claim is rejected, returned or
missing:

```sh
#!/bin/sh
# done-hook.sh: run by the agent's stop hook. MARROW_TASK holds the task id.
node /path/to/marrow/apps/done-checker/bin/marrow-done.js status "$MARROW_TASK" >/dev/null
status=$?
# 0: nothing for the agent to fix; a developer reviews the claims.
# 1: the reason is already on stderr; tell the agent to keep working.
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
| `get_task`     | Returns one task: what to change, the commands, the named files and the criteria.         |
| `submit_claim` | Claims a criterion with one kind of evidence. Returns the check results, or the rejection reason. |
| `get_status`   | Says whether anything is left for the agent to fix, with the reasons.                     |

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
does not exist or the server cannot be reached.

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
- `sample/tasks.json`: the tasks, their criteria and the agent's claims.
- `sample/recorded-results.json`: real runs of the local executor on the sample repositories.
  Paths are shortened: `/sample-repos` stands for the temporary folder and `~` for the home folder.

The sample repositories are built the same way every time (fixed author, dates and hash format), so
their base commit always has the same hash, and `sample/tasks.json` stores that hash as each task's
base. A build that makes a different base commit stops with an error that gives the new hash.

```sh
pnpm --filter @marrow/done-checker sample   # build the sample repositories and print their paths
pnpm --filter @marrow/done-checker record   # re-run every sample command and rewrite the recordings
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
- pinning the base when a task is written, and moving the base tag afterwards
  (`test/agent-tricks.test.ts`);
- the local and recorded executors (timeouts, output caps, missing recordings);
- one end-to-end run through the real server for each sample task, live and recorded;
- the rule that the agent cannot record a verdict, whatever role it sends;
- the local-only guard;
- the CLI's exit codes, including the bin under plain Node;
- the MCP tools, in memory and over stdio;
- the Workers entry.

## Layout

| Path                         | What it is                                                         |
| ---------------------------- | ------------------------------------------------------------------ |
| `src/app.ts`                 | The app definition: spec shape, checks, gate policy, demo agent, labels, seed. |
| `src/executor.ts`            | The `CommandExecutor` interface and limits.                        |
| `src/local-executor.ts`      | Runs commands with `child_process`, a timeout and an output cap.   |
| `src/recorded-executor.ts`   | Replays recorded results for the hosted demo.                      |
| `src/git.ts`                 | The hardened git settings, and pinning a task's base to a hash.    |
| `src/changed-files.ts`       | Reads the change with git.                                         |
| `src/api.ts`                 | The marrow server plus the agent and developer guards, under `/api`. |
| `src/local-guard.ts`         | Refuses requests not addressed to the app's own local ports.         |
| `src/server-node.ts`         | The local server.                                                  |
| `src/worker.ts`              | The Workers entry for the hosted demo.                             |
| `src/client.ts`, `src/report.ts` | The API client and text reports shared by the CLI and the MCP server. |
| `src/cli.ts`, `src/mcp-server.ts` | The CLI and the MCP server; `bin/` starts them.              |
| `src/web/`                   | The screens.                                                       |
| `scripts/`                   | The dev command, the sample builder and the recorder.              |
