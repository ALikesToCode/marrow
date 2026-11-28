# Demo video script

Target length 2:45. The limit is 3:00, and judges need not watch past it. Use no third-party logos
and no copyrighted music. Record at 1080p, with the browser and terminal zoomed so the text can be
read on a phone.

Every step below works in the local apps, run in demo mode. Lines marked `TODO(kiro):` describe an
alternative that needs Kiro work not done yet. Do not record them until that work exists.

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00-0:15 | Done-checker, the "negative-prices" task. The agent's evidence: its note "Done. All tests pass." and the exit code it reports, 0. Then what the checks found: `node --test` run in a fresh clone of the commit, exit code 1, and the failing assertion, which shows `-$-12.50` where the test expects `-$12.50`. | "The agent says it's done and all the tests pass. The checker ran the tests itself, on the agent's commit. They fail. Marrow is a guard that people put on agent work." |
| 0:15-0:30 | The five steps as a simple diagram made for the video: spec, agent run, claim, checks, review gate. | "A person writes the contract. The agent claims each criterion with evidence. The server's checks can only reject. A person accepts or returns what is left, with a reason. The agent never records a verdict." |
| 0:30-1:10 | Vetting desk, the October report. Run the agent. Two claims are rejected by a check: the district figures add up to 355, not the stated 365, and a quoted sentence about spending is not in the report. Three claims wait for the officer. Show one item's rule. Accept the on-time claim. Return "Each issue listed has a dated action" with the reason "The second issue has no dated action." Switch "Act as" to the agent and try to accept a claim: the server refuses. | "App one is a vetting desk for programme deliverables. The officer sets a rule for each checklist item. The agent claims each item with a quote, figures or a date, and the checks read the report itself. A total that doesn't add up and a quote the report never contained are rejected before the officer sees them. The officer judges the rest, and returns one with a reason. The agent can't approve anything." |
| 1:10-2:00 | Done-checker, in a terminal, using the `marrow-done` CLI, which always acts as the coding agent. First, `marrow-done claim negative-prices tests --kind files-changed --files src/price.js,test/price.test.js`: refused (exit 3), because the criterion takes `tests-pass` evidence only. Second, fix `src/price.js` in the sample repository without committing, then `marrow-done claim negative-prices tests`: rejected (exit 1), because the clone of the claimed commit leaves out uncommitted changes, and the test still shows `-$-12.50`. Third, `git commit -am "Put the minus sign before the dollar sign"`, then `marrow-done claim negative-prices tests` again: rejected (exit 1) before any test runs. The files claim, still waiting for a developer, is about the old commit, and the reason says every live claim of a task must be about one commit. Fourth, in the browser, as the developer, return the files claim with the reason "Claim it again about the fixed commit." Fifth, in the terminal, `marrow-done claim negative-prices tests` and `marrow-done claim negative-prices files --files src/price.js,test/price.test.js`: both pass their checks on the new commit and wait for a developer (exit 0). `marrow-done status negative-prices` says all clear and that a developer decides the rest (exit 0). Last, in the browser, as the developer, accept both claims. The task is done. | "App two checks coding agents. The developer chose what proves each criterion, so a file list can't stand in for a test run. A fix the agent hasn't committed doesn't count either, because the checks run on a fresh clone of the commit. Once the fix is committed, the claim is still rejected. The files claim waiting for review is about the old commit, and every live claim of a task must be about one commit. The developer returns that claim, the agent claims both criteria on the new commit, and both pass. Passing isn't done. The agent has no verdict command. The developer accepts, and the task is done." |
| 2:00-2:20 | Two editor panes: `apps/vetting-desk/src/app.ts` and `apps/done-checker/src/app.ts`. Highlight the same parts in each: spec shape, agent runner, evidence kinds and checks, gate policy. | "Both apps sit on the same skeleton. Each app's definition is one file: what a task looks like, the agent, the evidence and its checks, and who may decide. The rules of proof live in the core and have property-based tests." |
| 2:20-2:45 | The `.kiro` folder: the three steering files, then `specs/skeleton` with `requirements.md`, `design.md`, `tasks.md` and `bugfix.md`. Then the git log of the spec commits: Kiro's first drafts, then the revisions after review. End on the repository and the links: https://github.com/ALikesToCode/marrow for the code and TODO(url) for each live app. | "Kiro wrote the skeleton's spec from three steering files: EARS requirements, a design with correctness properties, and a task list, each revised after a review. Kiro built the core and turned a hole found in review into a bugfix spec. The server and screens were built on that design while my Kiro account was at its monthly limit. The code is open source. The links are below." |

TODO(kiro): once the done-checker's MCP server is registered with Kiro, the 1:10-2:00 terminal steps
can be replaced by a Kiro session that fetches the task with `get_task` and claims with
`submit_claim`, showing that the MCP server has no verdict tool. If a Kiro hook that runs
`marrow-done status` is added, show Kiro being told to keep working while a claim is rejected. Then
add both to the 2:20-2:45 voice-over.

## Before recording

- Start both apps in demo mode: `pnpm --filter @marrow/vetting-desk dev:demo` and
  `pnpm --filter @marrow/done-checker dev --demo`.
- Reset both demos, so the sample jobs are in their starting state. The reset buttons, "Reset the
  demo" and "Reset the sample tasks", are in the "Demo controls" band at the top of each app, next
  to the "Act as" presets. A done-checker reset also rebuilds the sample repositories, which undoes
  the fix and its commit from the last take. It re-runs the sample checks before the page reloads,
  so wait for the task list to come back.
- Record 0:00-0:15 before 1:10-2:00, or reset in between. The 1:10-2:00 steps add claims to the same
  task.
- In the browser, act as the officer and the developer. The CLI always acts as the coding agent.
- Make `marrow-done` a shell alias for `node <repository>/apps/done-checker/bin/marrow-done.js`,
  with the repository's full path, so it also works inside the sample repository.
  `marrow-done show negative-prices` prints where that repository is.
- The fix in the second step is one line in `src/price.js`: format `Math.abs(cents) / 100` instead of
  `cents / 100`. Git needs a user name and email set to commit it.
- The new commit's hash changes with every take. Nobody types it: `marrow-done claim` fills it in
  from the sample repository's HEAD.
- Cut the pauses while the checks clone the commit and run the tests.
- Rehearse the done-checker part twice. It has the most moving parts.
- Check that the final cut is under 3:00, then upload it as a public video and put its link in the
  write-up.
