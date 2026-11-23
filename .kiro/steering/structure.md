---
inclusion: always
---

# Structure

```
.kiro/                 specs, steering, hooks, agents and MCP settings (always committed)
skeleton/
  core/                rules of proof, state machine, types, storage interface (no dependencies)
  server/              Hono API over core, storage adapters
  ui/                  shared React screens: job list, job detail, review queue
apps/
  vetting-desk/        application 1, built on the skeleton
  done-checker/        application 2, built on the skeleton (web app, CLI, MCP server)
docs/                  notes for the hackathon write-up
```

## Boundaries

- `skeleton/core` imports nothing outside itself.
- `skeleton/server` and `skeleton/ui` import `core`, never an app.
- An app imports the skeleton packages. Apps never import each other.
- If both apps need the same code, it moves into the skeleton. If only one needs it, it stays in the
  app. Keep the skeleton small: anything in it must be used by both apps.

## Package names

`@marrow/core`, `@marrow/server`, `@marrow/ui`, `@marrow/vetting-desk`, `@marrow/done-checker`.

## Inside a package

- `src/` for source, `test/` for tests, `README.md` for how to run it.
- An app keeps its whole definition (spec shape, runner, checks, gate policy) in `src/app.ts`, so a
  reader can compare the two apps by opening two files.
- Sample data lives in `sample/` inside the app and is invented.

## Specs

One spec folder per unit of work under `.kiro/specs/`: the skeleton first, then one per app, then
smaller ones for later features. Tasks reference the requirements they satisfy.
