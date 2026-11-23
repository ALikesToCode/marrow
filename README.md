# Marrow

A skeleton for AI agent jobs that must be proven before they count as done.

A job goes through a task spec, an agent run, automatic evidence checks and a human review gate. The
skeleton holds the rules. An application supplies its spec shape, its agent, its checks and its gate
policy.

Built with [Kiro](https://kiro.dev) for Kiroween 2026, Skeleton Crew category.

## Status

Work started on 23 November 2026. The repository holds the layout and the Kiro steering files. The
skeleton and both applications are not built yet.

## Layout

| Folder | What it is |
| --- | --- |
| `skeleton/` | The foundation: rules of proof, HTTP API, shared review screens |
| `apps/vetting-desk/` | Application 1: vetting programme deliverables |
| `apps/done-checker/` | Application 2: checking a coding agent's "done" claims |
| `.kiro/` | Kiro specs, steering, hooks and settings used to build this |

## Run it

Run instructions will be added with the first working version.

## Licence

MIT. See [LICENSE](LICENSE).
