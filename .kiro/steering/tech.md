---
inclusion: always
---

# Tech

## Stack

- TypeScript in strict mode, ES modules, Node 22 or later. Settings come from `tsconfig.base.json`.
- pnpm workspaces. Use `pnpm`, never `npm` or `yarn`.
- Vitest for tests. fast-check for property-based tests.
- Hono for HTTP, because the same handlers run on Node and on Cloudflare Workers.
- React with Vite for screens.
- Storage sits behind an interface with three adapters: in-memory (tests), SQLite (local), Cloudflare
  D1 (hosted).
- Hosting target: Cloudflare Workers, free tier.

## Rules for `skeleton/core`

- No runtime dependencies and no imports from Node, Hono, React or Cloudflare. It must run unchanged
  in any JavaScript runtime, because it will later be reused inside a different host.
- Pure functions over plain data. State changes are events appended to a log; current state is
  derived from the log.
- Time and ids are passed in, never read from the environment inside core.
- Errors that a caller can act on are returned as typed results, not thrown.

## Agents and models

- Core defines an `AgentRunner` interface and knows nothing about models.
- Each app ships a scripted runner for demos and tests.
- A runner for OpenAI-compatible endpoints lives outside core and reads its URL and key from the
  environment. No key is ever committed. The apps must work fully without it.

## Testing

- Every rule of proof in `product.md` has a property-based test in `skeleton/core`.
- Checks are tested with both passing and failing evidence.
- Each app has an end-to-end test that takes one job from spec to done and one to returned.
- Run `pnpm test` and `pnpm typecheck` before calling a task complete.

## Conventions

- Conventional Commits, one logical change per commit. The message holds only the change description.
- No default exports. Name files in kebab-case.
- User-facing text is plain English with short sentences. Say what happened and what to do next.
- Accessibility: keyboard reachable, visible focus, WCAG 2.2 AA contrast, state never shown by
  colour alone.
- Add a dependency only when it removes real work, and say why in the commit body.
