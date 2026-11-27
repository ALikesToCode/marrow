# Implementation Plan

## Overview

Implementation of the Marrow skeleton across three packages: `@marrow/core` (pure event-sourced domain), `@marrow/server` (Hono HTTP layer with storage adapters), and `@marrow/ui` (React review screens). Tasks proceed in dependency order with checkpoints after each package.

## Tasks

- [x] 1. Workspace tooling
  - **Files:** `package.json` (root), `pnpm-workspace.yaml`, `tsconfig.base.json`, `skeleton/core/package.json`, `skeleton/core/tsconfig.json`, `skeleton/server/package.json`, `skeleton/server/tsconfig.json`, `skeleton/ui/package.json`, `skeleton/ui/tsconfig.json`
  - Configure the pnpm workspace and per-package TypeScript projects. The root `package.json` already exists; add workspace `test` and `typecheck` scripts that delegate to `pnpm -r`. Each package gets a `tsconfig.json` extending `tsconfig.base.json` with `composite: true` and project references so `skeleton/server` references `skeleton/core` and `skeleton/ui` references `skeleton/core`. Add Vitest and fast-check as dev-dependencies in `skeleton/core`; add Vitest and Hono in `skeleton/server`; add Vitest, React, and Vite in `skeleton/ui`. All packages use ES modules (`"type": "module"`). Running `pnpm test` and `pnpm typecheck` from the root should succeed (no source files yet, so tests pass trivially).
  - [x] 1.1 — Configure `pnpm-workspace.yaml` to include `skeleton/*` and `apps/*`
  - [x] 1.2 — Add per-package `package.json` files with correct names (`@marrow/core`, `@marrow/server`, `@marrow/ui`), `"type": "module"`, and dev-dependencies (Vitest + fast-check for core; Vitest + Hono for server; Vitest + React + Vite for ui)
  - [x] 1.3 — Add per-package `tsconfig.json` files extending `tsconfig.base.json`; set `composite: true`; add project references (`server` → `core`, `ui` → `core`)
  - [x] 1.4 — Add `test` and `typecheck` scripts to each `package.json`; verify `pnpm test` and `pnpm typecheck` pass from root
  - _Requirements: 18_

- [x] 2. Core — Result type and primitives
  - **Files:** `skeleton/core/src/result.ts`, `skeleton/core/src/types.ts` (partial — primitives only), `skeleton/core/src/index.ts` (stub)
  - Create the `Result<T,E>` type with `ok()`, `err()`, `isOk()`, `isErr()` helpers, and the primitive aliases `Id` and `IsoTimestamp`. Export from `index.ts`. All imports are relative. No runtime dependencies.
  - [x] 2.1 — Write `result.ts`: `Result<T,E>` discriminated union; `ok`, `err`, `isOk`, `isErr` as pure functions
  - [x] 2.2 — Write primitive section of `types.ts`: `Id`, `IsoTimestamp`
  - [x] 2.3 — Stub `index.ts` re-exporting from `result.ts` and the primitives
  - _Requirements: 18_

- [x] 3. Core — Error catalogue and AppError
  - **Files:** `skeleton/core/src/types.ts` (error section)
  - Add the `ErrorCode` union and `AppError` interface to `types.ts`. Every code documented in the design error catalogue must be present: `JOB_NOT_FOUND`, `JOB_DONE`, `CRITERION_NOT_FOUND`, `CLAIM_NOT_FOUND`, `WORDING_MISMATCH`, `CRITERION_RETIRED`, `CLAIM_NOT_AWAITING_REVIEW`, `CLAIM_ALREADY_DECIDED`, `SELF_REVIEW_FORBIDDEN`, `ROLE_NOT_PERMITTED`, `IDENTITY_MISSING`, `VERDICT_REASON_INVALID`, `SPEC_SHAPE_INVALID`, `ZERO_CLAIMS`, `UNKNOWN_EVIDENCE_KIND`, `UNKNOWN_EVENT_KIND`, `REPLAY_ERROR`, `STORAGE_ERROR`, `RUN_IN_PROGRESS`, `LABEL_MISSING`, `SEED_INVALID`, `CONFLICT`, `AGENT_RUN_ERROR`.
  - [x] 3.1 — Add `ErrorCode` union and `AppError` interface to `types.ts`; export from `index.ts`
  - _Requirements: 18_

- [x] 4. Core — Domain types
  - **Files:** `skeleton/core/src/types.ts` (domain section), `skeleton/core/src/index.ts`
  - Add all remaining domain types to `types.ts`: `FieldType`, `FieldDescriptor`, `Evidence`, `CheckResult`, `Verdict`, `ClaimStatus`, `Claim` (with `expectedChecks: string[]`), `Criterion`, `JobStatus`, `JobSpec`, `JobState` (with `lastRunError`), `GatePolicy`, `ClaimInput`, `AgentRunner`, `ActingIdentity`, `SeedClaim`, `SeedJob`, `SeedDefinition`, `CheckFn`, `Check` (with `name: string; run: CheckFn`), `AppDefinition` (with `agentIdentity` and `evidenceKinds: Record<string, Check[]>`), `ListEntry`, `StorageAdapter` (with `appendBatch`). All imports relative.
  - [x] 4.1 — Add field descriptor and evidence types
  - [x] 4.2 — Add `CheckResult`, `Verdict`, `ClaimStatus`, `Claim` (including `expectedChecks`)
  - [x] 4.3 — Add `Criterion`, `JobStatus`, `JobSpec`, `JobState` (including `lastRunError`)
  - [x] 4.4 — Add `GatePolicy`, `ClaimInput`, `AgentRunner`, `ActingIdentity`
  - [x] 4.5 — Add `SeedClaim`, `SeedJob`, `SeedDefinition`
  - [x] 4.6 — Add `CheckFn`, `Check`, `AppDefinition` (with `agentIdentity` and `evidenceKinds: Record<string, Check[]>`)
  - [x] 4.7 — Add `ListEntry` and `StorageAdapter` interface (with `appendBatch(jobId, events[], expectedSeq)`)
  - [x] 4.8 — Update `index.ts` to re-export all new types
  - _Requirements: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11_

- [x] 5. Core — Event union
  - **Files:** `skeleton/core/src/events.ts`, `skeleton/core/src/index.ts`
  - Define the `JobEvent` discriminated union with all seven event kinds: `spec-created`, `criterion-changed`, `agent-run-started`, `agent-run-completed` (with optional `error`), `claim-submitted` (with `expectedChecks: string[]` and `criterionWording`), `check-result-recorded`, `verdict-recorded`. Export `EventKind`. Update `index.ts`.
  - [x] 5.1 — Write `events.ts` with `BaseEvent`, all seven event interfaces, `JobEvent` union, `EventKind`
  - [x] 5.2 — Update `index.ts` to re-export event types
  - _Requirements: 6, 10_

- [x] 6. Core — Replay (`applyEvent` and `replayLog`)
  - **Files:** `skeleton/core/src/replay.ts`, `skeleton/core/src/index.ts`
  - Implement `applyEvent(state, event): Result<JobState, AppError>` as a pure function with one handler per event kind. Implement the claim-status derivation rules (retired → accepted/returned → awaiting_review → rejected_by_check → submitted), including the `expectedChecks` completeness check for `awaiting_review`. Implement `replayLog(events): Result<JobState, AppError>` as a fold over `applyEvent` with early-exit on first error. All imports relative.
  - [x] 6.1 — Implement `spec-created` and `criterion-changed` handlers in `applyEvent`
  - [x] 6.2 — Implement `agent-run-started` and `agent-run-completed` handlers
  - [x] 6.3 — Implement `claim-submitted` handler (sets `expectedChecks`, status `submitted`)
  - [x] 6.4 — Implement `check-result-recorded` handler with full claim-status derivation (all five states in order)
  - [x] 6.5 — Implement `verdict-recorded` handler with claim-status and job-status derivation
  - [x] 6.6 — Implement `replayLog` as fold with early-exit; handle empty array; return `REPLAY_ERROR` with index on failure
  - [x] 6.7 — Update `index.ts` to export `applyEvent` and `replayLog`
  - _Requirements: 1, 3, 4, 5, 6, 7, 10_

- [x] 7. Core — Command functions
  - **Files:** `skeleton/core/src/commands.ts`, `skeleton/core/src/index.ts`
  - Implement all seven command functions. Each accepts current `JobState` (and `AppDefinition` where needed), validates, and returns `Result<JobEvent[], AppError>`. Core never appends. The `submitClaim` command receives `expectedChecks: string[]` from the caller. The `recordVerdict` command enforces all six validation rules (claim state, identity present, role permitted, self-review, return reason length, accept reason length). The `startRun` command guards against `done` and `running` states.
  - [x] 7.1 — Implement `createJob`: validate spec shape fields; build `SpecCreatedEvent`
  - [x] 7.2 — Implement `startRun` (guards: `JOB_DONE`, `RUN_IN_PROGRESS`) and `completeRun`
  - [x] 7.3 — Implement `submitClaim`: validate job not done, criterion exists, wording matches, evidence kind known; build `ClaimSubmittedEvent` with `expectedChecks`
  - [x] 7.4 — Implement `recordCheckResult`: validate claim exists; build `CheckResultRecordedEvent`
  - [x] 7.5 — Implement `changeCriterion`: validate job not done, criterion exists; build `CriterionChangedEvent`
  - [x] 7.6 — Implement `recordVerdict` with all six validation rules; build `VerdictRecordedEvent` with `selfReviewed` flag
  - [x] 7.7 — Update `index.ts` to export all command functions
  - _Requirements: 1, 2, 3, 4, 5, 7, 8, 9, 20_

- [x] 8. Core — AppDefinition validation
  - **Files:** `skeleton/core/src/validate-app-def.ts`, `skeleton/core/src/index.ts`
  - Implement `validateAppDefinition(appDef: AppDefinition): Result<void, AppError>`. Checks: spec shape has ≥ 1 field; `agentRunner` is present; `gatePolicy.allowedRoles` has ≥ 1 entry; `labels` contains every required key (defined as a constant exported from core); `evidenceKinds` has ≥ 1 entry; each evidence kind has ≥ 1 `Check`; `Check.name` values are unique within each kind; `seedDefinition.jobs` has 1–20 entries.
  - [x] 8.1 — Define `REQUIRED_LABEL_KEYS` constant (exported); validate labels completeness
  - [x] 8.2 — Validate spec shape, agentRunner presence, gatePolicy allowedRoles
  - [x] 8.3 — Validate `evidenceKinds`: non-empty map, each kind has ≥ 1 `Check`, names unique within kind
  - [x] 8.4 — Validate `seedDefinition`: 1–20 jobs, required fields present
  - [x] 8.5 — Update `index.ts` to export `validateAppDefinition` and `REQUIRED_LABEL_KEYS`
  - _Requirements: 8_

- [x] 9. Core — AgentRunner interface and ScriptedRunner
  - **Files:** `skeleton/core/src/agent-runner.ts`, `skeleton/core/src/scripted-runner.ts`, `skeleton/core/src/index.ts`
  - `agent-runner.ts` is a thin re-export of the `AgentRunner` type already defined in `types.ts` (or just the interface if kept separate). Implement `ScriptedRunner` in `scripted-runner.ts`: accepts a `Record<string, Evidence>` script keyed by criterion ID; `run(snapshot)` maps each criterion in the snapshot to its scripted evidence, returning a `ClaimInput[]` or `err(CLAIM_NOT_FOUND)` if any criterion ID is missing from the script.
  - [x] 9.1 — Write `agent-runner.ts` (interface or re-export)
  - [x] 9.2 — Write `scripted-runner.ts`: constructor takes script map; `run` iterates snapshot criteria; returns typed error for missing criterion
  - [x] 9.3 — Update `index.ts` to export `ScriptedRunner`
  - _Requirements: 9, 16_

- [x] 10. Core — Identity helpers
  - **Files:** `skeleton/core/src/identity.ts`, `skeleton/core/src/index.ts`
  - Implement `IdentityProvider` type and `makeStaticIdentityProvider(identity, role): IdentityProvider`. Export both.
  - [x] 10.1 — Write `identity.ts`: `IdentityProvider` type; `makeStaticIdentityProvider`
  - [x] 10.2 — Update `index.ts` to export `IdentityProvider` and `makeStaticIdentityProvider`
  - _Requirements: 19_

- [x] 11. Core — Unit tests (replay and commands)
  - **Files:** `skeleton/core/test/replay.test.ts`, `skeleton/core/test/commands.test.ts`, `skeleton/core/test/scripted-runner.test.ts`
  - Write example-based unit tests covering every event handler in `applyEvent`, every error branch in every command function, and the `ScriptedRunner` happy path and error path. These are conventional Vitest `test()` / `it()` tests, not property-based.
  - [x] 11.1 — `replay.test.ts`: one test per event kind (happy path); unknown-kind error; `replayLog` empty array; `replayLog` error at index N
  - [x] 11.2 — `replay.test.ts`: claim status derivation — all five states; `awaiting_review` only after all `expectedChecks` present and passing
  - [x] 11.3 — `commands.test.ts`: `createJob` valid and invalid spec shapes
  - [x] 11.4 — `commands.test.ts`: `startRun` guards (`JOB_DONE`, `RUN_IN_PROGRESS`); `completeRun` with and without error
  - [x] 11.5 — `commands.test.ts`: `submitClaim` — wording mismatch, criterion not found, job done
  - [x] 11.6 — `commands.test.ts`: `recordVerdict` — all six validation rules (each as a separate test)
  - [x] 11.7 — `commands.test.ts`: `changeCriterion`; `recordCheckResult`
  - [x] 11.8 — `scripted-runner.test.ts`: present key returns evidence; absent key returns `CLAIM_NOT_FOUND`
  - _Requirements: 1, 2, 3, 4, 5, 6, 7, 8, 9, 16_

- [x] 12. Core — Property-based tests
  - **Files:** `skeleton/core/test/properties.test.ts`
  - Implement all eleven correctness properties from the design using `fast-check`. Each property is a required sub-task.
  - [x] 12.1 — **Property 1**: Replay consistency (model-based). For any sequence of valid and invalid commands, `replayLog(allEvents)` equals step-by-step application and `allEvents.length` never decreases. [Req 1, 6, 10]
  - [x] 12.2 — **Property 2**: Independent review. For any claim and reviewer identity = submitter identity with `allowSelfReview: false`, `recordVerdict` returns `SELF_REVIEW_FORBIDDEN` and no event is produced. [Req 2]
  - [x] 12.3 — **Property 3**: Checks can only reject. A claim never reaches `accepted` without a `verdict-recorded` event with `decision: 'accept'`; `awaiting_review` requires all checks passed. [Req 3]
  - [x] 12.4 — **Property 4**: All criteria required for done. `status === 'done'` iff every criterion has an accepted claim. [Req 4]
  - [x] 12.5 — **Property 5**: Criterion change retires evidence. All prior claims for a criterion are `retired` after a `criterion-changed` event. [Req 5]
  - [x] 12.6 — **Property 6**: Append-only log length never decreases. Prefix replays are consistent; no event is mutated in place. [Req 6]
  - [x] 12.7 — **Property 7**: Return requires reason; accept reason is optional. Biconditional for all reason/decision combinations. [Req 7]
  - [x] 12.8 — **Property 8**: Core imports only relative paths. Static check via regex over all `.ts` files in `skeleton/core/src/`. [Req 18]
  - [x] 12.9 — **Property 9**: Self-reviewed verdict carries flag. `verdict.selfReviewed === true` in event and replayed state when `allowSelfReview: true` and identities match. [Req 2, 14]
  - [x] 12.10 — **Property 10**: Zero criteria → never done. Any event sequence on a zero-criteria job never produces `status === 'done'`. [Req 4]
  - [x] 12.11 — **Property 11**: `awaiting_review` only after all expected checks recorded. Claim stays `submitted` for any prefix missing checks; transitions to `awaiting_review` exactly when all N checks are present and passing. [Req 3, 8]
  - _Requirements: 1, 2, 3, 4, 5, 6, 7, 8, 18_

- [x] 13. Core checkpoint — full test and typecheck
  - Run `pnpm test` and `pnpm typecheck` from the workspace root. All `@marrow/core` tests must pass and typecheck must report zero errors before proceeding to `@marrow/server`.
  - [x] 13.1 — Run `pnpm --filter @marrow/core test` and confirm all tests pass
  - [x] 13.2 — Run `pnpm --filter @marrow/core typecheck` and confirm zero type errors
  - [x] 13.3 — Run `pnpm test` and `pnpm typecheck` from root; confirm both pass
  - _Requirements: 18_

- [x] 14. Server — MemoryAdapter
  - **Files:** `skeleton/server/src/adapters/memory.ts`
  - Implement `MemoryAdapter` as described in the design: `Map<Id, JobEvent[]>`; `appendBatch` with `expectedSeq` conflict guard; `readEvents` returning `JOB_NOT_FOUND` for unknown jobs; `listJobs`; `clear`.
  - [x] 14.1 — Write `MemoryAdapter` class with all four `StorageAdapter` methods
  - [x] 14.2 — Write `adapters/memory.test.ts`: `appendBatch` happy path and conflict; `readEvents` unknown job; `listJobs`; `clear`
  - _Requirements: 11_

- [x] 15. Server — SQLite adapter
  - **Files:** `skeleton/server/src/adapters/sqlite.ts`, `skeleton/server/test/adapters/sqlite.test.ts`
  - Implement `SqliteAdapter` using `node:sqlite` (`DatabaseSync`). Create the `events` and `meta` tables from `SCHEMA_SQL`. Implement `appendBatch` using sequential inserts with `seq = expectedSeq + i`, catching uniqueness violations as `CONFLICT`. Implement `readEvents` (ORDER BY seq ASC), `listJobs` (seq = 0 rows), `clear`. Guard constructor with a Node version check (≥ 22.5).
  - [x] 15.1 — Write `SCHEMA_SQL` constant (events table with PK, meta table)
  - [x] 15.2 — Implement `SqliteAdapter` constructor with version guard and schema init
  - [x] 15.3 — Implement `appendBatch` with uniqueness-violation conflict detection
  - [x] 15.4 — Implement `readEvents`, `listJobs`, `clear`
  - [x] 15.5 — Write `sqlite.test.ts` using a temporary file: same cases as memory test plus uniqueness conflict
  - _Requirements: 11_

- [x] 16. Server — D1 adapter
  - **Files:** `skeleton/server/src/adapters/d1.ts`
  - Implement `D1Adapter` using `db.batch([...])` for `appendBatch` (atomic; uniqueness violation → `CONFLICT`). Implement `readEvents`, `listJobs`, `clear`. The `D1Database` type is imported only in this file.
  - [x] 16.1 — Write `D1Adapter` class with all four methods; use `db.batch` in `appendBatch`
  - _Requirements: 11_

- [x] 17. Server — ids, identity, and check-runner
  - **Files:** `skeleton/server/src/ids.ts`, `skeleton/server/src/identity.ts`, `skeleton/server/src/check-runner.ts`, `skeleton/server/test/check-runner.test.ts`
  - `ids.ts`: `newId()` using `crypto.randomUUID()` and `nowIso()` using `new Date().toISOString()`. `identity.ts`: `makeHeaderIdentityProvider(defaultIdentity, defaultRole)` reading `X-Acting-Identity` / `X-Acting-Role` headers; re-exports `makeStaticIdentityProvider` from core. `check-runner.ts`: `runChecks(checks: Check[], evidence, snapshot)` — iterates, calls `check.run(evidence, snapshot)`, catches throws, produces `CheckResult[]` using `check.name`.
  - [x] 17.1 — Write `ids.ts`: `newId()` and `nowIso()`
  - [x] 17.2 — Write `identity.ts`: `makeHeaderIdentityProvider`; re-export `makeStaticIdentityProvider`
  - [x] 17.3 — Write `check-runner.ts` using `Check` objects (not bare functions); name comes from `check.name`
  - [x] 17.4 — Write `check-runner.test.ts`: sync pass, sync fail, async pass, async fail, throwing check
  - _Requirements: 19, 8, 3_

- [x] 18. Server — seed loader and start-up validation
  - **Files:** `skeleton/server/src/seed-loader.ts`, `skeleton/server/src/validate-seed.ts`
  - `seed-loader.ts`: `loadSeed(appDef, storage, now)` — iterates `SeedDefinition.jobs`; for each job calls `createJob` command and `appendBatch`; for each seed claim calls `submitClaim`, runs checks via `runChecks`, appends batch. `validate-seed.ts`: `validateSeedAtStartup(appDef)` — runs checks against each seed claim's evidence; confirms ≥ 1 claim produces a failing check result; returns error if not. Both are called during `createApp` before the Hono app is returned.
  - [x] 18.1 — Write `seed-loader.ts`: replay seed jobs and claims into storage using command functions
  - [x] 18.2 — Write `validate-seed.ts`: run checks against seed evidence; assert ≥ 1 failing result
  - [x] 18.3 — Integrate both into `factory.ts` start-up sequence (called before returning the Hono app)
  - _Requirements: 8, 17_

- [x] 19. Server — HTTP routes
  - **Files:** `skeleton/server/src/factory.ts`, `skeleton/server/src/routes/jobs.ts`, `skeleton/server/src/routes/runs.ts`, `skeleton/server/src/routes/claims.ts`, `skeleton/server/src/routes/verdicts.ts`, `skeleton/server/src/routes/criteria.ts`, `skeleton/server/src/routes/reset.ts`
  - Implement `createApp(storage, appDef, identityProvider, opts?)` returning a Hono app. Register the identity middleware on all routes. Implement each route: `jobs.ts` (`POST /jobs`, `GET /jobs`, `GET /jobs/:jobId`); `runs.ts` (full agent run flow with retry on `CONFLICT`); `claims.ts` (check-first batch-append flow with retry); `verdicts.ts` and `criteria.ts`; `reset.ts` (registered only when `opts?.demo === true`). Map every `AppError.code` to its documented HTTP status using the error catalogue.
  - [x] 19.1 — Write `factory.ts`: `createApp` wiring, identity middleware, start-up validation, conditional reset route
  - [x] 19.2 — Write `routes/jobs.ts`: `POST /jobs`, `GET /jobs`, `GET /jobs/:jobId`
  - [x] 19.3 — Write `routes/runs.ts`: full agent run flow with retry
  - [x] 19.4 — Write `routes/claims.ts`: check-first batch-append flow with retry
  - [x] 19.5 — Write `routes/verdicts.ts` and `routes/criteria.ts`
  - [x] 19.6 — Write `routes/reset.ts`; integrate conditional registration in `factory.ts`
  - [x] 19.7 — Add `src/index.ts` to `@marrow/server` re-exporting `createApp` and `MemoryAdapter`; configure subpath exports in `package.json`
  - _Requirements: 1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 17, 19, 20_

- [x] 20. Server — route integration tests
  - **Files:** `skeleton/server/test/routes.test.ts`
  - Write integration tests using `MemoryAdapter` and a stub `AppDefinition` (with one evidence kind, two `Check` objects with distinct names, one valid and one failing). Cover each route's happy-path response shape; every documented error code; `/reset` absent/present; run flow (success, runner error, runner throw); claim submission; concurrent `appendBatch` conflict.
  - [x] 20.1 — Test `POST /jobs`, `GET /jobs`, `GET /jobs/:jobId`
  - [x] 20.2 — Test `POST /jobs/:jobId/runs` (success, runner error, runner throw)
  - [x] 20.3 — Test `POST /jobs/:jobId/claims` (success, all claim error codes)
  - [x] 20.4 — Test `POST /jobs/:jobId/claims/:claimId/verdict` (all verdict error codes, self-review flag)
  - [x] 20.5 — Test `POST /reset` presence/absence based on `demo` flag; confirms meta table written
  - [x] 20.6 — Test `CONFLICT` retry behaviour
  - _Requirements: 1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 17, 19, 20_

- [x] 21. Server checkpoint — full test and typecheck
  - Run `pnpm test` and `pnpm typecheck` from the workspace root. All `@marrow/core` and `@marrow/server` tests must pass before proceeding to `@marrow/ui`.
  - [x] 21.1 — Run `pnpm --filter @marrow/server test` and confirm all tests pass
  - [x] 21.2 — Run `pnpm --filter @marrow/server typecheck` and confirm zero type errors
  - [x] 21.3 — Run `pnpm test` and `pnpm typecheck` from root; confirm both pass
  - _Requirements: 12_

- [ ] 22. UI — shared types and API client
  - **Files:** `skeleton/ui/src/types.ts`, `skeleton/ui/src/api-client.ts`
  - Define UI-side view types in `types.ts` mirroring the core types (no import from `@marrow/core` needed in the UI bundle — types are duplicated or imported as type-only). Write `api-client.ts` as a thin `fetch` wrapper: one function per server route; injects `X-Acting-Identity` and `X-Acting-Role` headers from a passed-in `ActingIdentity`; returns typed response objects.
  - [~] 22.1 — Write `types.ts`: `JobStatus`, `ClaimStatus`, `JobState`, `Claim`, `Criterion`, `CheckResult`, `Verdict`, `ListEntry`, `FetchState<T>`
  - [~] 22.2 — Write `api-client.ts`: one exported function per route; header injection; typed responses
  - _Requirements: 12, 13, 14, 15_

- [ ] 23. UI — `useActingAs` hook and `ActingAsBar`
  - **Files:** `skeleton/ui/src/hooks/useActingAs.ts`, `skeleton/ui/src/components/ActingAsBar.tsx`
  - `useActingAs`: reads/writes `identity` and `role` from `localStorage`; returns `{ actingAs: ActingIdentity; setActingAs: (a: ActingIdentity) => void }`. `ActingAsBar`: `<select>` for role (populated from `allowedRoles` prop); free-text `<input>` for identity; displays the demo-only disclaimer ("This switcher is for demo purposes only. It is not an authentication control.").
  - [~] 23.1 — Write `useActingAs.ts` with `localStorage` persistence
  - [~] 23.2 — Write `ActingAsBar.tsx` with disclaimer text; keyboard-reachable
  - _Requirements: 19_

- [ ] 24. UI — data-fetching hooks
  - **Files:** `skeleton/ui/src/hooks/useJobs.ts`, `skeleton/ui/src/hooks/useJob.ts`, `skeleton/ui/src/hooks/useReviewQueue.ts`
  - Each hook wraps the corresponding `api-client` call in `useState` + `useEffect` with an `AbortController`. Polling: `useJobs` every 30 s; `useJob` and `useReviewQueue` every 5 s while not done. All three hooks return `FetchState<T>` with `lastUpdatedAt`. `useJob` and `useReviewQueue` expose a `refetch()` function for immediate post-verdict refresh.
  - [~] 24.1 — Write `useJobs.ts`: 30-second poll; `FetchState` variants; `lastUpdatedAt`
  - [~] 24.2 — Write `useJob.ts`: 5-second poll while not done; `refetch()` for immediate refresh
  - [~] 24.3 — Write `useReviewQueue.ts`: 5-second poll; `refetch()`
  - _Requirements: 13, 14, 15_

- [ ] 25. UI — shared display components
  - **Files:** `skeleton/ui/src/components/StatusBadge.tsx`, `skeleton/ui/src/components/EvidenceSlot.tsx`, `skeleton/ui/src/components/LoadingSpinner.tsx`, `skeleton/ui/src/components/ErrorBanner.tsx`
  - `StatusBadge`: renders a `<span role="status">` with text label and optional icon; colour supplementary only. `EvidenceSlot`: accepts `evidence` and optional `EvidenceRenderer`; falls back to JSON display. `LoadingSpinner`: animated with `aria-label="Loading"`. `ErrorBanner`: message text and "Try again" button calling `retry()`.
  - [~] 25.1 — Write `StatusBadge.tsx`; text label always present; colour supplementary
  - [~] 25.2 — Write `EvidenceSlot.tsx`; renderer prop with JSON fallback
  - [~] 25.3 — Write `LoadingSpinner.tsx` and `ErrorBanner.tsx`
  - _Requirements: 13, 14, 15_

- [ ] 26. UI — `VerdictForm` and `ClaimRow`
  - **Files:** `skeleton/ui/src/components/VerdictForm.tsx`, `skeleton/ui/src/components/ClaimRow.tsx`
  - `VerdictForm`: Accept / Return buttons; Return shows required `<textarea>` (1–1000 chars, counter, `aria-describedby`); Accept shows optional `<textarea>` (≤ 1000 chars); submit disabled until Return path has non-empty reason; focus moves to reason field when Return chosen; calls `onSubmit(decision, reason)`. `ClaimRow`: renders evidence via `EvidenceSlot`, submitter identity + timestamp, check results (pass/fail with reason), verdict (with "self-reviewed" label when `verdict.selfReviewed`), and `VerdictForm` when claim is `awaiting_review`.
  - [~] 26.1 — Write `VerdictForm.tsx`: keyboard-reachable; focus management; character counter; submit guard
  - [~] 26.2 — Write `ClaimRow.tsx`: evidence, checks, verdict, conditional `VerdictForm`; self-reviewed label
  - _Requirements: 14, 2, 7_

- [ ] 27. UI — labels context
  - **Files:** `skeleton/ui/src/hooks/useLabels.ts`, `skeleton/ui/src/components/LabelsContext.tsx`
  - `LabelsContext.tsx` creates a React context typed `Record<string, string>` with a default of `{}`. `useLabels()` hook reads from the context. All skeleton UI strings that apps may customise come from `useLabels()`.
  - [~] 27.1 — Write `LabelsContext.tsx` with `LabelsProvider` and context
  - [~] 27.2 — Write `useLabels.ts`
  - _Requirements: 8_

- [ ] 28. UI — `JobList` screen
  - **Files:** `skeleton/ui/src/components/JobList.tsx`, `skeleton/ui/test/JobList.test.tsx`
  - `JobList` uses `useJobs`; renders a `<table>` with columns for job ID, title, status badge, and a link to job detail. Shows all four `FetchState` variants (loading spinner, empty message, error banner, data table). Shows "Last updated: HH:MM:SS" below the table. Status conveyed by text, not colour alone. Full keyboard navigation.
  - [~] 28.1 — Write `JobList.tsx` with all four screen states and "Last updated" timestamp
  - [~] 28.2 — Write `JobList.test.tsx`: loading state; empty state; error state with retry; data renders rows; status badge text present
  - _Requirements: 13_

- [ ] 29. UI — `ReviewQueue` screen
  - **Files:** `skeleton/ui/src/components/ReviewQueue.tsx`, `skeleton/ui/test/ReviewQueue.test.tsx`
  - `ReviewQueue` uses `useReviewQueue`; renders only jobs with ≥ 1 claim in `awaiting_review`; groups by job; shows job ID, criterion text, count of awaiting claims, link to job detail anchored to the claim. Shows all four `FetchState` variants with "Nothing to review." for empty. Shows "Last updated" timestamp. Calls `refetch()` after a verdict submission. Full keyboard navigation.
  - [~] 29.1 — Write `ReviewQueue.tsx` with empty-queue message, loading, error, data states
  - [~] 29.2 — Write `ReviewQueue.test.tsx`: empty queue; jobs with awaiting claims; immediate refetch after verdict
  - _Requirements: 15_

- [ ] 30. UI — `JobDetail` screen
  - **Files:** `skeleton/ui/src/components/JobDetail.tsx`, `skeleton/ui/test/JobDetail.test.tsx`
  - `JobDetail` uses `useJob`; renders job header (title, overall status badge, "Last updated"), `ActingAsBar`, and one `<ClaimRow>` per claim per criterion. Shows all four `FetchState` variants. Calls `refetch()` after a verdict is submitted via `VerdictForm`. Passes `evidenceRenderers` and `actingAs` to child components.
  - [~] 30.1 — Write `JobDetail.tsx`: header, criteria list, claim rows, loading/error/empty/data states
  - [~] 30.2 — Write `JobDetail.test.tsx`: renders criteria and claims; verdict submission triggers refetch; self-reviewed label shown; `awaiting_review` claim has verdict controls
  - _Requirements: 14_

- [ ] 31. UI — `index.ts` and package wiring
  - **Files:** `skeleton/ui/src/index.ts`, `skeleton/ui/package.json`
  - Re-export all public components and hooks from `index.ts`. Configure `package.json` with a single `"."` export pointing to `src/index.ts`.
  - [~] 31.1 — Write `index.ts` re-exporting all public symbols
  - [~] 31.2 — Update `package.json` exports field
  - _Requirements: 13, 14, 15_

- [ ] 32. UI checkpoint — full test and typecheck
  - Run `pnpm test` and `pnpm typecheck` from the workspace root. All packages must pass.
  - [~] 32.1 — Run `pnpm --filter @marrow/ui test` and confirm all tests pass
  - [~] 32.2 — Run `pnpm --filter @marrow/ui typecheck` and confirm zero type errors
  - [~] 32.3 — Run `pnpm test` and `pnpm typecheck` from root; confirm both pass
  - _Requirements: 13, 14, 15_

## Notes

- Tasks 13, 21, and 32 are package checkpoints. No task from the next package should begin until its preceding checkpoint passes.
- All `@marrow/core` source files must use only relative imports — Property 8 enforces this statically.
- The `Check` interface (not bare `CheckFn`) is used everywhere checks appear: `AppDefinition.evidenceKinds`, `runChecks`, and all route handlers.
- Subtask descriptions are implementation guidance; the design document is authoritative for details.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3", "1.4"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.3"] },
    { "id": 2, "tasks": ["3.1"] },
    { "id": 3, "tasks": ["4.1", "4.2", "4.3", "4.4", "4.5", "4.6", "4.7", "4.8"] },
    { "id": 4, "tasks": ["5.1", "5.2"] },
    { "id": 5, "tasks": ["6.1", "6.2", "6.3", "6.4", "6.5", "6.6", "6.7"] },
    { "id": 6, "tasks": ["7.1", "7.2", "7.3", "7.4", "7.5", "7.6", "7.7"] },
    { "id": 7, "tasks": ["8.1", "8.2", "8.3", "8.4", "8.5", "9.1", "9.2", "9.3", "10.1", "10.2"] },
    { "id": 8, "tasks": ["11.1", "11.2", "11.3", "11.4", "11.5", "11.6", "11.7", "11.8"] },
    { "id": 9, "tasks": ["12.1", "12.2", "12.3", "12.4", "12.5", "12.6", "12.7", "12.8", "12.9", "12.10", "12.11"] },
    { "id": 10, "tasks": ["13.1", "13.2", "13.3"] },
    { "id": 11, "tasks": ["14.1", "14.2", "15.1", "15.2", "15.3", "15.4", "15.5", "16.1"] },
    { "id": 12, "tasks": ["17.1", "17.2", "17.3", "17.4"] },
    { "id": 13, "tasks": ["18.1", "18.2", "18.3"] },
    { "id": 14, "tasks": ["19.1", "19.2", "19.3", "19.4", "19.5", "19.6", "19.7"] },
    { "id": 15, "tasks": ["20.1", "20.2", "20.3", "20.4", "20.5", "20.6"] },
    { "id": 16, "tasks": ["21.1", "21.2", "21.3"] },
    { "id": 17, "tasks": ["22.1", "22.2", "23.1", "23.2"] },
    { "id": 18, "tasks": ["24.1", "24.2", "24.3", "25.1", "25.2", "25.3"] },
    { "id": 19, "tasks": ["26.1", "26.2", "27.1", "27.2"] },
    { "id": 20, "tasks": ["28.1", "28.2", "29.1", "29.2", "30.1", "30.2"] },
    { "id": 21, "tasks": ["31.1", "31.2"] },
    { "id": 22, "tasks": ["32.1", "32.2", "32.3"] }
  ]
}
```
