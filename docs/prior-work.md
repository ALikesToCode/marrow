# Prior work disclosure

The rules ask entrants to disclose pre-existing work. Marrow was started on 23 November 2026, inside
the submission period, and contains no code from any earlier project.

The idea has a relative: `proof-of-done`, a separate app for Jira by the same author, also started on
23 November 2026 for a different contest. The two share the idea (acceptance criteria as a contract,
evidence, checks that can only reject, a human gate) and no code.

Everything in this repository was built during the submission period. `docs/kiro-usage-log.md` records
which parts Kiro produced (the skeleton's requirements, design and task list, `@marrow/core` and the
bugfix spec) and which were built with Opus 5.5 while the Kiro account was at its monthly limit (the
server, the screens, both apps and the later fixes).

Standard development resources used: TypeScript, pnpm, Vitest, fast-check, Hono, React, Vite,
Wrangler (Cloudflare Workers and D1) and the Model Context Protocol TypeScript SDK.
