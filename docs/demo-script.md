# Demo video script

Target length 2:45. The limit is 3:00 and judges need not watch past it. No third-party logos, no
copyrighted music. Record at 1080p with the browser zoomed so text is readable on a phone.

This is a plan. Lines marked "to confirm" depend on features that are not built yet.

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00–0:15 | A chat window: an agent says "Done. All tests pass." Cut to a failing test run. | "Agents say done. Nobody checks. Marrow is a skeleton for agent jobs that must be proven before they count as done." |
| 0:15–0:30 | The five steps as a diagram: spec, agent run, claim, checks, review gate. | "Every job gets a spec, an agent run, claims with evidence, automatic checks and a human review gate. Checks can only reject. Nobody accepts their own evidence." |
| 0:30–1:15 | Vetting desk. Open the October report job. Run the agent. Two claims turn red: the totals do not add up (355, not 365) and a quoted sentence is not in the report. Open one honest claim, accept it. Return the "dated action" claim with a reason. | "App one: a vetting desk for programme deliverables. The agent claims each criterion with a quote. The checks catch a total that does not add up and a quote the report never contained. The officer reviews only what survived, and returns one with a reason." |
| 1:15–2:00 | Done-checker. In a terminal, Kiro finishes a task and claims done. The hook runs the done-checker: tests fail, the claim is rejected. Kiro fixes it, the checks pass, the claim lands in the review queue. Switch identity to the reviewer and accept. Try to accept as the agent: refused. (to confirm) | "App two: a checker for coding agents. It re-runs the tests itself instead of trusting the agent. We used it on Kiro while Kiro built this project. The agent can submit evidence but cannot review it." |
| 2:00–2:25 | Two editor panes: `apps/vetting-desk/src/app.ts` and `apps/done-checker/src/app.ts`. Highlight the four parts in each: spec shape, agent runner, checks, gate policy. | "Both apps are one small file on the same skeleton. The rules of proof live in the core and are held by property-based tests." |
| 2:25–2:45 | The `.kiro` folder: specs, steering, hooks, agent. Then the repository page and the two live URLs. | "Built with Kiro: specs for the skeleton and each app, steering for the rules, hooks that gate Kiro's own work. The code is open source. Try both apps at the links below." |

## Before recording

- Reset both demos so the seeded jobs are in their starting state.
- Sign in as the reviewer in one browser profile and keep the agent identity in the terminal.
- Rehearse the done-checker part twice; it has the most moving parts.
- Check the final cut is under 3:00 and upload it to YouTube as public.
