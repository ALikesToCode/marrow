# Sample data

Everything in this folder is invented: the `tiny-shop-utils` library, its functions, the tasks and
what the demo agent claims. No real project, person or personal data is used.

| Path | What it is |
| --- | --- |
| `project/` | A tiny JavaScript library with tests run by `node --test` and a `node build.js` build step. It is the base commit of every sample repository. |
| `changes/<task>/` | The files the scripted agent changed for each task, copied over the base as a second commit. |
| `tasks.json` | The three sample tasks as a developer (`dev-reviewer`, the developer in the screens' "Act as" bar) wrote them, each criterion with the one evidence kind that proves it, and the claims the scripted agent makes. |
| `recorded-results.json` | Results of really running the checks on the sample repositories (each in a fresh clone), replayed by the hosted demo. Written by `scripts/record-results.ts`, never by hand. |

`scripts/build-sample.ts` builds one throwaway git repository per task: the project as the base
commit, tagged `base`, then the agent's change. The local server builds them in
`.data/sample-repos/` (gitignored) when they are missing, and again on a demo reset. The builds use a
fixed author, dates and hash format, so the hashes of both commits never change. `tasks.json`
stores the base commit's hash as each task's base, as the done-checker does when a developer writes
a task, and the agent's commit as `commit`: every sample claim, and every claim of the demo agent,
is about that commit, since each claim names the commit it is about. A build that makes a different
commit stops and prints the new hash. After changing `project/` or `changes/` on purpose, put the
new hashes in `tasks.json`.

## The three tasks

| Task | The agent's claims | What the checks do |
| --- | --- | --- |
| `negative-prices` | Tests pass (it reports exit code 0); the files it changed | The test run fails (the change prints `-$-12.50`), so the tests claim is rejected. The file list matches the change, so that claim waits for the developer. |
| `slug-max-length` | Tests pass; the files it changed, including `README.md` | The tests pass. The change never touches `README.md`, which the task names and the agent lists, so the files claim is rejected by both file checks. |
| `truncate-helper` | Tests pass; build passes; the files it changed | Every check passes. All three claims wait for the developer. |

Each criterion in `tasks.json` names its `evidenceKind`, which the seed stores as the criterion's
rule. A claim carries only its payload: the scripted agent claims with the kind its criterion takes,
since the server refuses any other kind. Each claim has an `expect` field (`review` or `rejected`),
which the tests use to check that the false claims are rejected and the honest ones reach the review
queue.

After changing anything here, run `pnpm --filter @marrow/done-checker record` so the hosted demo
replays results of the current sample.
