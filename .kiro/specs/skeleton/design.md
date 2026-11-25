# Design Document

## Overview

The Marrow skeleton is three packages — `@marrow/core`, `@marrow/server`, and `@marrow/ui` — that together provide a complete proof-of-done infrastructure for AI agent jobs. An application supplies an `AppDefinition` (spec shape, agent runner, agent identity, checks, gate policy, labels, seed data) and the skeleton handles the rest: event-sourced state, check execution, HTTP API, and review screens.

Core is a pure, dependency-free library. The server is a Hono application that runs on Node 22 and Cloudflare Workers. The UI is a set of React components that any app mounts and extends.

The central design choice is **append-only event sourcing**: every domain occurrence is recorded as an immutable event; job and claim state are always derived by replaying the log. This makes every rule of proof mechanically verifiable and every historical decision auditable.

---

## Architecture

### 1. Package Layout

```
skeleton/
  core/                        @marrow/core
    src/
      types.ts                 All exported TypeScript types and interfaces
      events.ts                Discriminated event union and event constructors
      result.ts                Result<T,E> type and helpers (ok, err, isOk, isErr)
      replay.ts                applyEvent, replayLog
      commands.ts              Command functions: validate + return events to append
      app-definition.ts        AppDefinition, GatePolicy, FieldDescriptor, SeedDefinition
      agent-runner.ts          AgentRunner interface
      storage-adapter.ts       StorageAdapter interface
      scripted-runner.ts       ScriptedRunner implementation
      identity.ts              IdentityProvider type, makeStaticIdentityProvider
      validate-app-def.ts      validateAppDefinition (run at init time)
      index.ts                 Re-exports all public symbols
    test/
      replay.test.ts
      commands.test.ts
      scripted-runner.test.ts
      properties.test.ts       All fast-check property-based tests
    package.json
    tsconfig.json
    README.md

  server/                      @marrow/server
    src/
      factory.ts               createApp(storage, appDef, identityProvider, opts?) → Hono
      routes/
        jobs.ts                POST /jobs, GET /jobs, GET /jobs/:id
        runs.ts                POST /jobs/:id/runs
        claims.ts              POST /jobs/:id/claims
        verdicts.ts            POST /jobs/:id/claims/:cid/verdict
        criteria.ts            POST /jobs/:id/criteria/:cid
        reset.ts               POST /reset  (registered only when demo:true)
      check-runner.ts          runChecks(checks, evidence, snapshot) → CheckResult[]
      seed-loader.ts           loadSeed(appDef, storage) — called at start-up
      validate-seed.ts         validateSeedAtStartup(appDef) — runs checks against seed evidence
      adapters/
        memory.ts              MemoryAdapter implements StorageAdapter
        sqlite.ts              SqliteAdapter implements StorageAdapter  (node:sqlite)
        d1.ts                  D1Adapter implements StorageAdapter
      ids.ts                   newId(), nowIso() — produce IDs and timestamps for the server
      identity.ts              makeHeaderIdentityProvider (demo), re-exports makeStaticIdentityProvider
    test/
      routes.test.ts
      check-runner.test.ts
      adapters/
        memory.test.ts
        sqlite.test.ts
    package.json               subpath exports: ".", "./sqlite", "./d1"
    tsconfig.json
    README.md

  ui/                          @marrow/ui
    src/
      components/
        JobList.tsx             Job list screen
        JobDetail.tsx           Job detail screen
        ReviewQueue.tsx         Review queue screen
        ClaimRow.tsx            Shared claim row (evidence, checks, verdict controls)
        VerdictForm.tsx         Accept / return form with reason field
        StatusBadge.tsx         Renders job or claim status as text + optional icon
        ActingAsBar.tsx         "Acting as" identity switcher
        EvidenceSlot.tsx        Renders app-supplied evidence kind; falls back to JSON display
        LoadingSpinner.tsx      Reusable loading state indicator
        ErrorBanner.tsx         Reusable error state with retry action
      hooks/
        useJobs.ts              Fetches and polls job list
        useJob.ts               Fetches and polls single job
        useReviewQueue.ts       Fetches and polls awaiting-review jobs
        useActingAs.ts          Manages current identity/role state
      api-client.ts             Thin fetch wrapper matching server routes
      types.ts                  UI-side view types (mirrors core types, no core import needed)
      index.ts                  Re-exports all public components and hooks
    test/
      JobList.test.tsx
      JobDetail.test.tsx
      ReviewQueue.test.tsx
      VerdictForm.test.tsx
    package.json
    tsconfig.json
    README.md
```

**Package entry points.** `@marrow/server/package.json` uses the `"exports"` field with three subpaths so that `node:sqlite` is never bundled into a Cloudflare Worker:

```jsonc
{
  "exports": {
    ".":         "./src/factory.ts",          // createApp + MemoryAdapter only
    "./sqlite":  "./src/adapters/sqlite.ts",  // SqliteAdapter (node:sqlite)
    "./d1":      "./src/adapters/d1.ts"       // D1Adapter (D1Database type)
  }
}
```

A Worker imports only `@marrow/server` and `@marrow/server/d1`. A Node server imports `@marrow/server` and `@marrow/server/sqlite`. Neither runtime sees the other's storage module.

Anything that only one application needs stays in that application's `src/app.ts` and `sample/` directory. The skeleton exports no document-parsing logic, no CLI, no MCP server, and no domain-specific check implementations.

### 2. Replay Model

#### 2.1 `applyEvent`

Defined in `skeleton/core/src/replay.ts`. Pure function; never throws for domain errors.

```
applyEvent(state: JobState, event: JobEvent): Result<JobState, AppError>
```

Each event kind has a handler that returns a new `JobState` value:

| Event | State change |
|---|---|
| `spec-created` | Initialises a `JobState` from scratch; rejects if `state` already has an id |
| `criterion-changed` | Updates the criterion's wording; re-derives `status` of all its claims |
| `agent-run-started` | Sets `runStartedAt`; updates job status to `running` |
| `agent-run-completed` | Sets `runCompletedAt`; records optional error text; updates job status |
| `claim-submitted` | Appends a new `Claim` with `status: 'submitted'`; records `expectedChecks`; updates job status to `in_review` |
| `check-result-recorded` | Appends a `CheckResult` to the matching claim; re-derives claim status |
| `verdict-recorded` | Sets the claim's verdict; re-derives claim status and job status |

Derived status rules applied after every event:

- **Claim status** (evaluated in this order):
  - `retired` if the criterion's current wording differs from the wording stored on the `claim-submitted` event.
  - `accepted` / `returned` if a `verdict-recorded` event exists for this claim.
  - `rejected_by_check` if any check result has `passed: false`.
  - `awaiting_review` if every name in `expectedChecks` has a recorded result with that exact `checkName` and `passed: true` (matched by name identity, never by count alone), and no recorded result has `passed: false`.
  - `submitted` otherwise (checks still pending or not yet recorded).
- **Job status**: `done` if every criterion has ≥ 1 claim in `accepted` state; `in_review` if any claim exists and not done; `running` while `runStartedAt` set and `runCompletedAt` not set; `draft` otherwise.

`applyEvent` returns `err({ code: 'UNKNOWN_EVENT_KIND', ... })` if the event kind is unrecognised, leaving the state unchanged.

#### 2.2 `replayLog`

```
replayLog(events: JobEvent[]): Result<JobState, AppError>
```

Starts from the empty state `{ id: '', spec: ..., criteria: [], status: 'draft', ... }` (a sentinel that `spec-created` replaces) and folds over the array with `applyEvent`. On the first error from `applyEvent`, returns `err({ code: 'REPLAY_ERROR', message: 'event at index N (kind: ...) was rejected: ...' })` without processing subsequent events.

#### 2.3 Command functions

Defined in `skeleton/core/src/commands.ts`. Each command:
1. Accepts the **current derived state** (a `JobState` returned by `replayLog`) plus the action parameters.
2. Validates the action against the state and the `AppDefinition`.
3. Returns `Result<JobEvent[], AppError>` — the events to append, or an error.

The server calls the command, checks the result, then calls `storage.appendBatch` with the full set of events at once.

**Core never calls `storage.appendBatch`.** This keeps core pure and allows the server to handle concurrency.

```typescript
createJob(
  appDef: AppDefinition,
  spec: JobSpec,
  criteriaWordings: string[],
  ids: { jobId: Id; criterionIds: Id[]; eventId: Id },
  now: IsoTimestamp,
): Result<[SpecCreatedEvent], AppError>

startRun(
  state: JobState,
  id: Id,
  now: IsoTimestamp,
): Result<[AgentRunStartedEvent], AppError>
// Guard: state.status must not be 'done' and must not be 'running'

completeRun(
  state: JobState,
  errorText: string | null,
  id: Id,
  now: IsoTimestamp,
): Result<[AgentRunCompletedEvent], AppError>

submitClaim(
  state: JobState,
  appDef: AppDefinition,
  input: ClaimInput,
  submitterIdentity: string,
  expectedChecks: string[],      // check names from AppDefinition (Check.name)
  ids: { claimId: Id; eventId: Id },
  now: IsoTimestamp,
): Result<[ClaimSubmittedEvent], AppError>

recordCheckResult(
  state: JobState,
  claimId: Id,
  checkResult: CheckResult,
  id: Id,
  now: IsoTimestamp,
): Result<[CheckResultRecordedEvent], AppError>
changeCriterion(
  state: JobState,
  criterionId: Id,
  newWording: string,
  id: Id,
  now: IsoTimestamp,
): Result<[CriterionChangedEvent], AppError>

recordVerdict(
  state: JobState,
  appDef: AppDefinition,
  claimId: Id,
  actingIdentity: ActingIdentity,
  decision: 'accept' | 'return',
  reason: string | null,
  id: Id,
  now: IsoTimestamp,
): Result<[VerdictRecordedEvent], AppError>
```

Validation checks inside `recordCheckResult`:
1. Claim exists → else `CLAIM_NOT_FOUND`.
2. Claim is not retired (stored wording matches current criterion wording) → else `CRITERION_RETIRED`.
3. Claim has no verdict → else `CLAIM_ALREADY_DECIDED`.
4. `checkResult.checkName` is in the claim's `expectedChecks` → else `CHECK_NOT_EXPECTED`.
5. No result for that `checkName` is already recorded → else `CHECK_ALREADY_RECORDED`.

`applyEvent` applies the same five guards when replaying a `check-result-recorded` event, so a log not produced by the commands is rejected with `REPLAY_ERROR`.

Validation checks inside `submitClaim`:
1. Job is not `done` → else `JOB_DONE`.
2. Criterion exists → else `CRITERION_NOT_FOUND`.
3. Claim wording matches the current criterion wording → else `WORDING_MISMATCH`.
4. Evidence kind is registered in `appDef.evidenceKinds` → else `UNKNOWN_EVIDENCE_KIND`.
5. `expectedChecks` is non-empty and contains no duplicate names → else `ZERO_CLAIMS` (empty) / `CHECK_ALREADY_RECORDED` (duplicates).

Validation checks inside `recordVerdict`:
1. Claim exists and is in `awaiting_review` state → else `CLAIM_NOT_AWAITING_REVIEW`.
2. Reviewer identity is non-empty → else `IDENTITY_MISSING`.
3. Reviewer role is in `gatePolicy.allowedRoles` → else `ROLE_NOT_PERMITTED`.
4. `allowSelfReview === false` and identities match → `SELF_REVIEW_FORBIDDEN`.
5. `decision === 'return'`: reason must be 1–1000 chars → else `VERDICT_REASON_INVALID`.
6. `decision === 'accept'`: reason, if present, must be ≤ 1000 chars → else `VERDICT_REASON_INVALID`.

Validation checks inside `startRun`:
1. Job status is `done` → `JOB_DONE`.
2. Job status is `running` → `RUN_IN_PROGRESS`.

### 3. Concurrency

Two HTTP requests operating on the same job may both read the log, derive state, and attempt to append events. Without a guard, one write overwrites the other's assumptions.

**Mechanism: expected sequence number on `appendBatch`.**

Every event row has a `seq` column (0-based integer, monotonically increasing per job). `StorageAdapter.appendBatch` accepts `expectedSeq: number` — the number of events the caller read before deciding to append — and assigns `seq = expectedSeq + i` for each event in the batch (`i` being the 0-based index within the batch). The `PRIMARY KEY (job_id, seq)` constraint makes duplicate seq values a uniqueness violation, which the adapter treats as `CONFLICT`.

```typescript
// Pseudocode for SQLite adapter
for (let i = 0; i < events.length; i++) {
  try {
    db.prepare(
      'INSERT INTO events (job_id, seq, kind, payload, occurred_at) VALUES (?,?,?,?,?)'
    ).run(jobId, expectedSeq + i, events[i].kind, JSON.stringify(events[i]), events[i].occurredAt);
  } catch (e) {
    if (isUniqueViolation(e)) return err({ code: 'CONFLICT', message: '...' });
    return err({ code: 'STORAGE_ERROR', message: String(e) });
  }
}
return ok(undefined);
```

For the **D1 adapter**, `db.batch([...statements])` is used so the entire batch is atomic and a uniqueness violation on any statement returns `CONFLICT` for the whole operation.

For the **in-memory adapter**, a synchronous `if (log.length !== expectedSeq) return err(CONFLICT)` check is sufficient because Node's event loop serialises microtasks.

**Server retry policy:** On `CONFLICT`, the server retries the entire read-derive-command-appendBatch cycle up to **3 times**. After 3 failures it responds with HTTP 409 (`CONFLICT`). This covers the common case (two tabs clicking "start run" at the same time) without requiring distributed locks.

### 4. Check Execution

Checks run in `skeleton/server/src/check-runner.ts`, invoked by the claim-submission handler **before** any events are appended.

```typescript
export async function runChecks(
  checks: Check[],
  evidence: Evidence,
  snapshot: Readonly<JobState>,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    try {
      const result = await check(evidence, snapshot);
      results.push(result);
    } catch (thrown: unknown) {
      // A check that throws is treated as a failure. The thrown value is
      // stringified as the reason so the reviewer sees why the check crashed.
      results.push({
        checkName: check.name,
        passed: false,
        reason: thrown instanceof Error ? thrown.message : String(thrown),
      });
    }
  }
  return results;
}
```

**Claim-submission flow in `routes/claims.ts`:**

1. Read the job's events and replay to get current state.
2. Look up `appDef.evidenceKinds[evidence.evidenceKind]` → `checks` (error `UNKNOWN_EVIDENCE_KIND` if missing; never empty because zero-check kinds are rejected at start-up).
3. Collect `expectedChecks = checks.map(c => c.name)`.
4. Call `submitClaim(state, appDef, input, submitterIdentity, expectedChecks, ids, now)` → `[ClaimSubmittedEvent]` or error.
5. Call `runChecks(checks, evidence, state)` → `CheckResult[]` (all checks run before writing).
6. For each `CheckResult`, call `recordCheckResult(...)` → `[CheckResultRecordedEvent]`.
7. Call `storage.appendBatch(jobId, [claimSubmittedEvent, ...checkResultEvents], currentSeq)` atomically.
8. Re-replay the full log to derive the updated state.
9. Return the claim id and updated claim state to the caller.

A crash between steps 4 and 7 leaves nothing in storage because nothing has been written yet. A crash after step 7 leaves a complete, consistent batch. The claim-status derivation requires all `expectedChecks` to have passing results before transitioning to `awaiting_review`, so a partial write of an incomplete check set (which cannot happen with batch append) would be safe anyway — the claim would remain `submitted`.

**Zero-check and duplicate-name validation.** `validateAppDefinition` (called at start-up before accepting any jobs) iterates `appDef.evidenceKinds` and returns an error for the first evidence kind whose `Check` array is empty, or whose `Check.name` values are not all unique within that kind. The server fails to start.

Checks run sequentially to keep the per-job sequence numbers predictable.

### 5. Agent Run Flow

`POST /jobs/:jobId/runs` is the built-in run endpoint. External agents submit claims directly via `POST /jobs/:jobId/claims` under their own identity.

**Built-in run flow in `routes/runs.ts`:**

1. Read and replay the job's events.
2. Call `startRun(state, eventId, now)` → `[AgentRunStartedEvent]` or error (`JOB_DONE` / `RUN_IN_PROGRESS`).
3. `appendBatch(jobId, [agentRunStartedEvent], currentSeq)`.
4. Call `appDef.agentRunner.run(snapshot)` with a read-only snapshot.
   - On success: for each `ClaimInput` in the returned list, run the full claim-submission flow (§4) under the identity `appDef.agentIdentity`.
   - On runner error or uncaught throw: record the error text; skip claim submission.
5. Call `completeRun(latestState, errorText | null, eventId, now)` → `[AgentRunCompletedEvent]`.
6. `appendBatch(jobId, [agentRunCompletedEvent], latestSeq)`.
7. Respond with the final job state (HTTP 200) or, if the runner failed, HTTP 500 with the error text and the final job state (which now reflects the completed-with-error run).

The `AgentRunCompletedEvent` gains an optional `error` field:

```typescript
export interface AgentRunCompletedEvent extends BaseEvent {
  kind: 'agent-run-completed';
  jobId: Id;
  error?: string;  // set when the runner returned an error or threw
}
```

The guard in `startRun` replaces the old `JOB_NOT_DRAFT` rule:
- Job is `done` → `JOB_DONE` (HTTP 409).
- Job is `running` → `RUN_IN_PROGRESS` (HTTP 409, new error code).
- Otherwise (job is `draft` or `in_review` with no run in progress) → proceed.

This allows re-running after a claim is returned without requiring the job to return to `draft`.

### 6. HTTP Routes

The server is a Hono application created by:

```typescript
export function createApp(
  storage: StorageAdapter,
  appDef: AppDefinition,
  identityProvider: IdentityProvider,
  opts?: { demo?: boolean },
): Hono
```

All routes share a middleware that calls `identityProvider(c.req.raw)` and stores the result in `c.var.acting`. The `/reset` route is registered only when `opts?.demo === true`.

#### Route table

| Method | Path | Handler | Success | Error codes |
|--------|------|---------|---------|-------------|
| `POST` | `/jobs` | Create job | `201` body: `{ jobId, status: 'draft' }` | 400 SPEC_SHAPE_INVALID |
| `GET` | `/jobs` | List jobs | `200` body: `{ jobs: ListEntry[] }` | 500 STORAGE_ERROR |
| `GET` | `/jobs/:jobId` | Get job state | `200` body: `JobState` | 404 JOB_NOT_FOUND |
| `POST` | `/jobs/:jobId/runs` | Start agent run | `200` body: `JobState` | 404, 409 JOB_DONE, 409 RUN_IN_PROGRESS |
| `POST` | `/jobs/:jobId/claims` | Submit claim + run checks | `201` body: `{ claimId, claimStatus }` | 404, 409 (WORDING_MISMATCH, CRITERION_RETIRED, JOB_DONE, CONFLICT), 400 (ZERO_CLAIMS, UNKNOWN_EVIDENCE_KIND) |
| `POST` | `/jobs/:jobId/criteria/:criterionId` | Change criterion wording | `200` body: `{ criterionId }` | 404, 409 JOB_DONE |
| `POST` | `/jobs/:jobId/claims/:claimId/verdict` | Record verdict | `200` body: `JobState` | 404, 403 (SELF_REVIEW_FORBIDDEN, ROLE_NOT_PERMITTED), 409 (CLAIM_NOT_AWAITING_REVIEW, CLAIM_ALREADY_DECIDED, JOB_DONE), 400 (VERDICT_REASON_INVALID, IDENTITY_MISSING) |
| `POST` | `/reset` | Demo reset (demo:true only) | `200` body: `{ ok: true }` | 404 (when demo:false), 500 STORAGE_ERROR |

#### Request / response shapes

**POST /jobs**
```jsonc
// Request
{ "spec": { "title": "...", "fields": { ... } }, "criteria": ["wording 1", "wording 2"] }
// Response 201
{ "jobId": "abc123", "status": "draft" }
```

**POST /jobs/:jobId/runs**
```jsonc
// No request body
// Response 200: full JobState
// Response 500 (runner error): { "error": { "code": "AGENT_RUN_ERROR", "message": "..." }, "jobState": JobState }
```

**POST /jobs/:jobId/claims**
```jsonc
// Request
{
  "criterionId": "crit-1",
  "criterionWording": "The report includes a summary section.",
  "evidence": { "evidenceKind": "quoted-passage", "payload": { "quote": "..." } }
}
// Response 201
{ "claimId": "clm-7", "claimStatus": "awaiting_review" }
```

**POST /jobs/:jobId/claims/:claimId/verdict**
```jsonc
// Request
{ "decision": "return", "reason": "The quoted passage is not in the document." }
// Response 200: full JobState
```

**POST /jobs/:jobId/criteria/:criterionId**
```jsonc
// Request
{ "newWording": "The report includes an executive summary section." }
// Response 200
{ "criterionId": "crit-1" }
```

**Error response envelope (all errors)**
```jsonc
{ "error": { "code": "WORDING_MISMATCH", "message": "The claim references wording '...' but the criterion currently reads '...'. Submit a new claim using the current wording." } }
```

All user-facing error messages follow the convention: state what happened, then say what to do next.

### 7. Storage Adapters

#### 7.1 Table schema (shared by SQLite and D1)

```sql
CREATE TABLE IF NOT EXISTS events (
  job_id      TEXT    NOT NULL,
  seq         INTEGER NOT NULL,   -- 0-based, per-job monotonic
  kind        TEXT    NOT NULL,
  payload     TEXT    NOT NULL,   -- JSON-serialised JobEvent
  occurred_at TEXT    NOT NULL,   -- ISO 8601 UTC
  PRIMARY KEY (job_id, seq)       -- also the conflict-detection key
);

-- No additional index needed; PRIMARY KEY (job_id, seq) covers all queries.

CREATE TABLE IF NOT EXISTS meta (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL
);
-- Used for: INSERT OR REPLACE INTO meta (key, value) VALUES ('last_reset_at', '<iso>');
```

`listJobs` selects one row per distinct `job_id` where `seq = 0` (the `spec-created` event), extracting `occurred_at` as `createdAt`.

#### 7.2 In-memory adapter (`adapters/memory.ts`)

```typescript
export class MemoryAdapter implements StorageAdapter {
  #store: Map<Id, JobEvent[]> = new Map();

  async appendBatch(jobId: Id, events: JobEvent[], expectedSeq: number) {
    const log = this.#store.get(jobId) ?? [];
    if (log.length !== expectedSeq) return err({ code: 'CONFLICT', message: '...' });
    this.#store.set(jobId, [...log, ...events]);
    return ok(undefined);
  }

  async readEvents(jobId: Id) {
    const log = this.#store.get(jobId);
    if (!log) return err({ code: 'JOB_NOT_FOUND', message: '...' });
    return ok([...log]);
  }

  async listJobs() {
    const entries: ListEntry[] = [];
    for (const [id, log] of this.#store) {
      const first = log[0];
      entries.push({ id, createdAt: first?.occurredAt ?? '' });
    }
    return ok(entries);
  }

  async clear() {
    this.#store.clear();
    return ok(undefined);
  }
}
```

#### 7.3 SQLite adapter (`adapters/sqlite.ts`)

Uses **`node:sqlite`** (`DatabaseSync`) introduced as experimental in Node 22.5 and stabilised in Node 22.x. This is chosen over `better-sqlite3` because it requires no native build tooling, ships with Node, and fits the zero-extra-dependency goal for local dev. The adapter is guarded with a runtime version check; if the host Node is below 22.5, start-up fails with a clear message.

Conflict detection relies on the `PRIMARY KEY (job_id, seq)` uniqueness constraint. Each event in the batch is inserted with `seq = expectedSeq + i`. A uniqueness violation means another writer inserted the same seq first; the adapter catches the exception and returns `CONFLICT`.

```typescript
import { DatabaseSync } from 'node:sqlite';

export class SqliteAdapter implements StorageAdapter {
  #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(SCHEMA_SQL);  // creates events + meta tables
  }

  appendBatch(jobId: Id, events: JobEvent[], expectedSeq: number): Result<void, AppError> {
    const insert = this.#db.prepare(
      'INSERT INTO events (job_id, seq, kind, payload, occurred_at) VALUES (?,?,?,?,?)'
    );
    for (let i = 0; i < events.length; i++) {
      try {
        insert.run(jobId, expectedSeq + i, events[i].kind,
                   JSON.stringify(events[i]), events[i].occurredAt);
      } catch (e) {
        if (isUniqueViolation(e)) return err({ code: 'CONFLICT', message: '...' });
        return err({ code: 'STORAGE_ERROR', message: String(e) });
      }
    }
    return ok(undefined);
  }
  // readEvents / listJobs / clear as before; all return Result<T, AppError>, never throw.
}
```

`DatabaseSync` is synchronous; wrapping its calls in an `async` method is fine because Vitest and Node's HTTP server both handle synchronous adapters correctly.

#### 7.4 Cloudflare D1 adapter (`adapters/d1.ts`)

Accepts a `D1Database` object injected at construction (from the Worker's `env` binding). Uses `db.batch([...statements])` for `appendBatch`, which is atomic in D1: either all rows are inserted or none are. A uniqueness violation on any statement returns `CONFLICT` for the whole batch. Single-row reads use `db.prepare(...).bind(...).first()`.

```typescript
export class D1Adapter implements StorageAdapter {
  constructor(private db: D1Database) {}

  async appendBatch(jobId: Id, events: JobEvent[], expectedSeq: number) {
    const stmts = events.map((e, i) =>
      this.db.prepare(
        'INSERT INTO events (job_id, seq, kind, payload, occurred_at) VALUES (?,?,?,?,?)'
      ).bind(jobId, expectedSeq + i, e.kind, JSON.stringify(e), e.occurredAt)
    );
    try {
      await this.db.batch(stmts);
      return ok(undefined);
    } catch (e) {
      if (isUniqueViolation(e)) return err({ code: 'CONFLICT', message: '...' });
      return err({ code: 'STORAGE_ERROR', message: String(e) });
    }
  }
  // readEvents / listJobs / clear implementations follow.
}
```

The `D1Database` type is imported only in this file, inside `@marrow/server`, which is permitted (server may import platform types; core may not).

#### 7.5 Reset and audit

`POST /reset` (available only when `demo: true`) calls `storage.clear()`, then loads the seed events via `appendBatch`, then writes the reset timestamp to the `meta` table:

```sql
INSERT OR REPLACE INTO meta (key, value) VALUES ('last_reset_at', '<iso>');
```

This record survives independently of the `events` table, so the reset time is queryable even after a subsequent reset clears the events again. The first event appended after reset is the `spec-created` event of the first seed job, which also serves as an implicit anchor.

### 8. Identity

#### 8.1 IdentityProvider type

Defined in `skeleton/core/src/identity.ts`:

```typescript
export type IdentityProvider = (request: Request) => ActingIdentity;

export function makeStaticIdentityProvider(
  identity: string,
  role: string,
): IdentityProvider {
  return () => ({ identity, role });
}
```

`makeStaticIdentityProvider` is for tests and scripted demos only. It is exported from `@marrow/core`.

#### 8.2 makeHeaderIdentityProvider (demo)

Defined in `skeleton/server/src/identity.ts` (not in core — it reads HTTP headers, which is a server concern):

```typescript
export function makeHeaderIdentityProvider(
  defaultIdentity: string,
  defaultRole: string,
): IdentityProvider {
  return (request: Request) => ({
    identity: request.headers.get('X-Acting-Identity') ?? defaultIdentity,
    role:     request.headers.get('X-Acting-Role')     ?? defaultRole,
  });
}
```

`makeHeaderIdentityProvider` is the demo identity provider. It is **not a security boundary**: any caller can pass arbitrary header values and the server will use them without verification. This is documented in the README and stated explicitly in the UI's "Acting as" panel. Apps that need real authentication replace this with their own `IdentityProvider`.

---

## Components and Interfaces

### 9. UI Design

#### 9.1 Data fetching, refresh, and screen states

Each hook (`useJobs`, `useJob`, `useReviewQueue`) exposes a state object with four fields:

```typescript
type FetchState<T> =
  | { status: 'loading' }
  | { status: 'ok'; data: T; lastUpdatedAt: Date }
  | { status: 'empty' }     // ok response but zero items
  | { status: 'error'; message: string; retry: () => void };
```

Polling intervals:
- Job list (`useJobs`): every 30 seconds.
- Job detail (`useJob`) and review queue (`useReviewQueue`): every 5 seconds while the job or queue has an active state (`running` or `in_review`); paused when `done`.

After a verdict is submitted successfully, the `useJob` hook performs an immediate refetch (not waiting for the next poll tick). This ensures the job detail screen reflects the verdict within a few hundred milliseconds of submission.

The `api-client.ts` module wraps `fetch` with a base URL and injects the `X-Acting-Identity` and `X-Acting-Role` headers read from the `useActingAs` hook's current state.

**"Last updated" timestamp.** Every screen that shows live data displays a "Last updated: HH:MM:SS" line below the content area, derived from `state.lastUpdatedAt`. The timestamp updates on every successful poll or manual refetch.

#### 9.2 "Acting as" switcher

`ActingAsBar` renders a `<select>` listing all roles from `appDef.gatePolicy.allowedRoles` and a free-text `<input>` for the identity string. Changes are stored in `localStorage` and in React state via `useActingAs`. Every API call reads from `useActingAs` to populate the `X-Acting-Identity` and `X-Acting-Role` headers. This is explicitly not a security boundary (Req 19.3); a note in the UI reads: "This switcher is for demo purposes only. It is not an authentication control."

#### 9.3 App-supplied evidence rendering

Apps can render evidence in a custom way by passing an `evidenceRenderers` prop to the shared screens:

```typescript
export type EvidenceRenderer = (evidence: Evidence) => React.ReactNode;

// Passed as a prop to JobDetail and ReviewQueue:
evidenceRenderers?: Record<string, EvidenceRenderer>;
```

`EvidenceSlot` checks whether a renderer is registered for the claim's `evidenceKind`; if yes, it calls it; if not, it falls back to a formatted JSON display. This keeps the skeleton screens general-purpose while allowing each app to render quotes, test output, or other domain types properly.

#### 9.4 Labels

Apps pass their `AppDefinition.labels` object to the UI via a React context (`LabelsContext`). The `useLabels()` hook returns the labels object. All user-facing strings in skeleton UI components that an app would want to customise come from `useLabels()` with a sensible default defined in core.

#### 9.5 Components

**`JobList`**
- Renders a `<table>` (accessible, sortable by status or title).
- Each row shows job ID (truncated), title, status as a `<StatusBadge>`, and a link to the job detail.
- States: loading (`<LoadingSpinner>`), empty ("No jobs yet."), error (`<ErrorBanner>` with retry), data.
- Shows "Last updated: HH:MM:SS" below the table.
- Polls every 30 s via `useJobs`.

**`JobDetail`**
- Header: job title, overall status badge, "acting as" bar.
- For each criterion: wording, then one `<ClaimRow>` per claim.
- `<ClaimRow>`: evidence (via `EvidenceSlot`), submitter + timestamp, check results list, verdict if present (with "self-reviewed" label when applicable), and a `<VerdictForm>` when the claim is `awaiting_review`.
- States: loading, error (with retry), data.
- Shows "Last updated: HH:MM:SS" in the header.
- Polls every 5 s via `useJob` while status is not `done`. Performs immediate refetch after a verdict is submitted.

**`ReviewQueue`**
- Renders only criteria with claims in `awaiting_review` state, grouped by job.
- Each entry shows the job identifier, criterion text, and links directly to the matching `<ClaimRow>` anchor on the job detail screen.
- States: loading, empty ("Nothing to review."), error (with retry), data.
- Shows "Last updated: HH:MM:SS" below the list.
- Polls every 5 s via `useReviewQueue`. Performs immediate refetch after a verdict is submitted.

**`VerdictForm`**
- `<form>` with two `<button>` elements: Accept and Return.
- When Return is selected, a `<textarea>` for the reason appears (required, maxLength 1000, character counter).
- When Accept is selected, an optional `<textarea>` for the reason appears (maxLength 1000).
- Submit is disabled until the Return path has a non-empty reason.
- All form controls are keyboard-reachable; focus moves to the reason field automatically when Return is chosen.

**`StatusBadge`**
- Renders a `<span>` with a `role="status"` aria attribute, a text label, and an optional SVG icon.
- Colour is supplementary only; the text label is always present.

**`LoadingSpinner`** — an animated spinner with `aria-label="Loading"` and `role="status"`.

**`ErrorBanner`** — displays the error message and a "Try again" `<button>` that calls the `retry` function from `FetchState`.

#### 9.6 Accessibility implementation

- All interactive elements use native HTML controls (`<button>`, `<a>`, `<select>`, `<input>`, `<textarea>`), giving keyboard access and focus management for free.
- Focus indicators: a CSS custom property `--focus-ring` is applied via `:focus-visible` on all interactive elements, with a default value that meets WCAG 2.4.11 (3:1 contrast, ≥ perimeter × 2 px area). Apps may override the custom property.
- Status is never shown by colour alone: every `<StatusBadge>` includes a text label; check pass/fail uses ✓/✗ symbols with `aria-label` text.
- The `<VerdictForm>` reason textarea has an associated `<label>` and an `aria-describedby` pointing to the character counter.

---

## Data Models

### 10. Core Types

All types live in `skeleton/core/src/types.ts` and are re-exported from `index.ts`. No type imports a module outside the package.

```typescript
// ── Primitive helpers ──────────────────────────────────────────────────────

/** ISO 8601 UTC string, e.g. "2026-11-23T10:00:00.000Z" */
export type IsoTimestamp = string;

/** Non-empty string used as an opaque identifier. */
export type Id = string;

// ── Result ────────────────────────────────────────────────────────────────

export type Result<T, E = AppError> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}
export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}

// ── Error catalogue ────────────────────────────────────────────────────────

export type ErrorCode =
  | 'JOB_NOT_FOUND'
  | 'JOB_DONE'
  | 'CRITERION_NOT_FOUND'
  | 'CLAIM_NOT_FOUND'
  | 'WORDING_MISMATCH'
  | 'CRITERION_RETIRED'
  | 'CLAIM_NOT_AWAITING_REVIEW'
  | 'CLAIM_ALREADY_DECIDED'
  | 'SELF_REVIEW_FORBIDDEN'
  | 'ROLE_NOT_PERMITTED'
  | 'IDENTITY_MISSING'
  | 'VERDICT_REASON_INVALID'
  | 'SPEC_SHAPE_INVALID'
  | 'ZERO_CLAIMS'
  | 'UNKNOWN_EVIDENCE_KIND'
  | 'UNKNOWN_EVENT_KIND'
  | 'REPLAY_ERROR'
  | 'STORAGE_ERROR'
  | 'RUN_IN_PROGRESS'         // replaced JOB_NOT_DRAFT
  | 'LABEL_MISSING'
  | 'SEED_INVALID'
  | 'CONFLICT'
  | 'AGENT_RUN_ERROR';

export interface AppError {
  code: ErrorCode;
  message: string;
}

// ── Field descriptor (spec shape) ─────────────────────────────────────────

export type FieldType = 'string' | 'number' | 'boolean' | 'date';

export interface FieldDescriptor {
  name: string;
  type: FieldType;
  required: boolean;
}

// ── Evidence ──────────────────────────────────────────────────────────────

export interface Evidence {
  evidenceKind: string;
  payload: unknown;
}

// ── Check result ──────────────────────────────────────────────────────────

export interface CheckResult {
  checkName: string;
  passed: boolean;
  reason: string | null;
}

// ── Verdict ───────────────────────────────────────────────────────────────

export interface Verdict {
  decision: 'accept' | 'return';
  reviewerIdentity: string;
  reason: string | null;
  selfReviewed: boolean;
  recordedAt: IsoTimestamp;
}

// ── Claim ─────────────────────────────────────────────────────────────────

export type ClaimStatus =
  | 'submitted'
  | 'rejected_by_check'
  | 'awaiting_review'
  | 'accepted'
  | 'returned'
  | 'retired';

export interface Claim {
  id: Id;
  criterionId: Id;
  submitterIdentity: string;
  evidence: Evidence;
  /**
   * Names of the checks that must all pass before this claim can reach
   * awaiting_review. Stored on the claim-submitted event and used by the
   * replay model to determine when checks are complete.
   */
  expectedChecks: string[];
  checkResults: CheckResult[];
  verdict: Verdict | null;
  status: ClaimStatus;
  submittedAt: IsoTimestamp;
}

// ── Criterion ─────────────────────────────────────────────────────────────

export interface Criterion {
  id: Id;
  wording: string;
  claims: Claim[];
  satisfied: boolean;
}

// ── Job ───────────────────────────────────────────────────────────────────

export type JobStatus = 'draft' | 'running' | 'in_review' | 'done';

export interface JobSpec {
  title: string;
  fields: Record<string, string | number | boolean>;
}

export interface JobState {
  id: Id;
  spec: JobSpec;
  criteria: Criterion[];
  status: JobStatus;
  createdAt: IsoTimestamp;
  runStartedAt: IsoTimestamp | null;
  runCompletedAt: IsoTimestamp | null;
  lastRunError: string | null;    // from AgentRunCompletedEvent.error
}

// ── Gate Policy ───────────────────────────────────────────────────────────

export interface GatePolicy {
  allowedRoles: string[];
  allowSelfReview: boolean;
}

// ── Agent runner ──────────────────────────────────────────────────────────

export interface ClaimInput {
  criterionId: Id;
  criterionWording: string;
  evidence: Evidence;
}

export interface AgentRunner {
  run(snapshot: Readonly<JobState>): Promise<Result<ClaimInput[], AppError>>;
}

// ── Identity ──────────────────────────────────────────────────────────────

export interface ActingIdentity {
  identity: string;
  role: string;
}

// ── Seed definition ───────────────────────────────────────────────────────

export interface SeedClaim {
  criterionId: Id;
  criterionWording: string;
  submitterIdentity: string;
  evidence: Evidence;
}

export interface SeedJob {
  id: Id;
  spec: JobSpec;
  criteria: Array<{ id: Id; wording: string }>;
  claims?: SeedClaim[];
}

export interface SeedDefinition {
  jobs: SeedJob[];
}

// ── App definition ────────────────────────────────────────────────────────

export type CheckFn = (
  evidence: Evidence,
  snapshot: Readonly<JobState>,
) => Promise<CheckResult> | CheckResult;

/** A named check. Names must be unique within an evidence kind (validated at start-up). */
export interface Check {
  name: string;
  run: CheckFn;
}

export interface AppDefinition {
  specShape: FieldDescriptor[];
  agentRunner: AgentRunner;
  agentIdentity: string;          // identity used when the built-in run flow submits claims
  evidenceKinds: Record<string, Check[]>;  // each array must have ≥ 1 entry; names unique within kind
  gatePolicy: GatePolicy;
  labels: Record<string, string>;
  seedDefinition: SeedDefinition;
}

// ── Storage adapter ───────────────────────────────────────────────────────

export type ListEntry = { id: Id; createdAt: IsoTimestamp };

export interface StorageAdapter {
  /**
   * Atomically append one or more events to a job's log.
   * expectedSeq is the current log length. Each event gets seq = expectedSeq + i.
   * Returns CONFLICT if the actual log length differs (concurrent write detected).
   */
  appendBatch(
    jobId: Id,
    events: JobEvent[],
    expectedSeq: number,
  ): Promise<Result<void, AppError>>;

  readEvents(jobId: Id): Promise<Result<JobEvent[], AppError>>;
  listJobs(): Promise<Result<ListEntry[], AppError>>;

  /**
   * Delete all stored events for all jobs. Demo reset only.
   * The server writes the reset timestamp to the meta table after this returns ok.
   */
  clear(): Promise<Result<void, AppError>>;
}
```

### 11. Event Union

Defined in `skeleton/core/src/events.ts`.

```typescript
import type { Id, IsoTimestamp, Evidence, CheckResult, Verdict } from './types.ts';

interface BaseEvent {
  id: Id;
  occurredAt: IsoTimestamp;
}

export interface SpecCreatedEvent extends BaseEvent {
  kind: 'spec-created';
  jobId: Id;
  spec: { title: string; fields: Record<string, string | number | boolean> };
  criteria: Array<{ id: Id; wording: string }>;
}

export interface CriterionChangedEvent extends BaseEvent {
  kind: 'criterion-changed';
  jobId: Id;
  criterionId: Id;
  previousWording: string;
  newWording: string;
}

export interface AgentRunStartedEvent extends BaseEvent {
  kind: 'agent-run-started';
  jobId: Id;
}

export interface AgentRunCompletedEvent extends BaseEvent {
  kind: 'agent-run-completed';
  jobId: Id;
  error?: string;    // present when the runner failed or threw
}

export interface ClaimSubmittedEvent extends BaseEvent {
  kind: 'claim-submitted';
  jobId: Id;
  claimId: Id;
  criterionId: Id;
  criterionWording: string;    // wording at time of submission; used for retirement check
  submitterIdentity: string;
  evidence: Evidence;
  expectedChecks: string[];    // Check.name values; claim stays 'submitted' until all are recorded
}

export interface CheckResultRecordedEvent extends BaseEvent {
  kind: 'check-result-recorded';
  jobId: Id;
  claimId: Id;
  checkResult: CheckResult;
}

export interface VerdictRecordedEvent extends BaseEvent {
  kind: 'verdict-recorded';
  jobId: Id;
  claimId: Id;
  verdict: Verdict;
}

export type JobEvent =
  | SpecCreatedEvent
  | CriterionChangedEvent
  | AgentRunStartedEvent
  | AgentRunCompletedEvent
  | ClaimSubmittedEvent
  | CheckResultRecordedEvent
  | VerdictRecordedEvent;

export type EventKind = JobEvent['kind'];
```

The `criterionWording` field on `ClaimSubmittedEvent` enables retirement: when `replayLog` processes a later `criterion-changed` event, it marks all claims whose stored wording no longer matches the criterion's current wording as `retired`.

The `expectedChecks` field on `ClaimSubmittedEvent` closes the check-race: a claim stays `submitted` until every name in `expectedChecks` appears in `checkResults`. Because claim and check events are written as one atomic batch, partial check states only appear in test scenarios that deliberately truncate the log.

---

## Correctness Properties

All properties are implemented in `skeleton/core/test/properties.test.ts` using `fast-check`. Each property is universally quantified over arbitrary inputs generated by fast-check arbitraries.

### Property 1: Replay consistency (model-based) [Req 1, Req 6, Req 10]
**Validates: Requirements 1, 6, 10**

For any sequence of valid and invalid commands applied to an empty job:

> `replayLog(allAppendedEvents)` produces the same `JobState` as applying each command step by step and accumulating state incrementally, **and** `allAppendedEvents.length` is monotonically non-decreasing after each step (the log only grows).

**fast-check shape:** `fc.array(fc.oneof(validCommandArb, invalidCommandArb))` → simulate both paths; assert state equality and log-length monotonicity.

### Property 2: Independent review [Req 2]
**Validates: Requirements 2**

For any job, any claim, and any attempt to record a verdict where the reviewer identity equals the submitter identity and `allowSelfReview` is `false`:

> `recordVerdict(state, appDef, claimId, acting, ...)` returns `err` with code `SELF_REVIEW_FORBIDDEN` and the Event_Log is unchanged.

**fast-check shape:** `fc.string()` for identity, shared between submitter and reviewer; assert error code and that no event is produced.

### Property 3: Checks can only reject [Req 3]
**Validates: Requirements 3**

For any job state where a claim is in `awaiting_review` state:

> The claim's status was not `accepted` before a verdict event was processed, and `awaiting_review` was set only after every name in `expectedChecks` appears in `checkResults` with `passed: true`.

**fast-check shape:** Generate a valid claim-submission + check sequence; replay and assert the claim never reaches `accepted` without a `verdict-recorded` event with `decision: 'accept'`.

### Property 4: All criteria required for done [Req 4]
**Validates: Requirements 4**

For any job with N ≥ 1 criteria:

> `replayLog(events).value.status === 'done'` implies that for every criterion in the job, there exists at least one claim in the events with `decision: 'accept'` in its verdict.

**fast-check shape:** `fc.integer({ min: 1, max: 10 })` for criterion count; generate partial and complete accept sequences; assert the biconditional.

### Property 5: Criterion change retires evidence [Req 5]
**Validates: Requirements 5**

For any claim submitted before a `criterion-changed` event for the same criterion:

> After `replayLog`, the claim's status is `retired` regardless of its status before the change.

**fast-check shape:** Generate a claim-submitted + optional check/verdict sequence, then append a `criterion-changed` event; assert all prior claims for that criterion are `retired`.

### Property 6: Append-only: log length never decreases [Req 6]
**Validates: Requirements 6**

For any sequence of `applyEvent` calls on a growing event array:

> `events.slice(0, n)` produces a state that is a strict prefix of the state produced by `events` — no event is modified in place, and no earlier state is reachable from a later one by subtraction.

**fast-check shape:** `fc.array(validEventArb)` → replay prefixes and full array; assert referential inequality (new objects) and state consistency.

### Property 7: Return requires reason; accept reason is optional [Req 7]
**Validates: Requirements 7**

For any `recordVerdict` call:

> If `decision === 'return'` and `reason` is null, empty, or longer than 1000 chars → `err` with code `VERDICT_REASON_INVALID`. If `decision === 'return'` and reason is 1–1000 chars → `ok`. If `decision === 'accept'` → `ok` regardless of whether reason is null or a string of up to 1000 chars.

**fast-check shape:** `fc.oneof(fc.constant(null), fc.string())` for reason; `fc.constantFrom('accept', 'return')` for decision; assert the biconditional for each branch.

### Property 8: Core imports only relative paths [Req 18]
**Validates: Requirements 18**

> Every `import` specifier that appears in any `.ts` file under `skeleton/core/src/` begins with `./` or `../`.

**Implementation:** This property is verified statically via a Vitest test that reads every source file and checks import specifiers with a regex. It is listed here because it is a correctness invariant of the package, not a type check.

### Property 9: Self-reviewed verdict carries flag [Req 2, Req 14]
**Validates: Requirements 2, 14**

For any verdict recorded when `allowSelfReview` is `true` and reviewer identity equals submitter identity:

> The `verdict-recorded` event in the resulting event array has `verdict.selfReviewed === true`, and `replayLog` preserves this flag on the resulting `Claim`.

**fast-check shape:** shared `fc.string()` for identity; `allowSelfReview: true`; assert flag presence in event and in replayed state.

### Property 10: Zero criteria → never done [Req 4]
**Validates: Requirements 4**

For any job created with zero criteria, any sequence of events:

> `replayLog(events).value.status` is never `'done'`.

**fast-check shape:** `fc.array(validEventArb)` on a zero-criteria job; assert status never equals `'done'`.

### Property 11: Claim awaiting_review only after all expected checks recorded [Req 3, Req 8]
**Validates: Requirements 3, 8**

For any `claim-submitted` event with `expectedChecks` of length N:

> `replayLog(events)` never derives `awaiting_review` for that claim until every name in `expectedChecks` has a corresponding `check-result-recorded` event with that exact `checkName` and `passed: true`, and no result has `passed: false`. Matching is by name, not by count. A log that contains the `claim-submitted` event and fewer than all expected names with passing results always derives the claim status as `submitted` or `rejected_by_check`.

**fast-check shape:** `fc.integer({ min: 1, max: 5 })` for N; generate partial check sequences (0 to N−1 results); assert claim status is `submitted` for each prefix; then add the final passing result and assert `awaiting_review`.

### Property 12: awaiting_review only when every expected name has a passing result, matched by name [Req 3]
**Validates: Requirements 3**

For any claim with `expectedChecks` and any sequence of `check-result-recorded` events whose names are drawn from expected names, unexpected names, and duplicates — including exactly the scenario that exposed the bug (expected `["a","b"]`, results `[a-pass, a-pass]`) — the claim status is `awaiting_review` if and only if every expected name has a passing result and no result failed.

> This property is the direct formal witness for the count-vs-identity bug: the old `deriveClaimStatus` checked `checkResults.length === expectedChecks.length` and was satisfied by two results for name `"a"` with `expectedChecks = ["a","b"]`. The fixed derivation uses `expectedChecks.every((name) => passedNames.has(name))`.

**fast-check shape:** `fc.array(fc.constantFrom('alpha', 'beta', 'gamma'), …)` for `expectedChecks` (small alphabet to force collisions); `fc.array(fc.record({ checkName, passed }), …)` including unexpected names `'delta'` and `'epsilon'`; build a `Claim` directly and call `deriveClaimStatus`; also replay raw `check-result-recorded` events (bypassing command guards) to exercise the replay path.

---

## Error Handling

### Error Catalogue

| Code | Meaning | HTTP status |
|---|---|---|
| `JOB_NOT_FOUND` | No job with the given ID in storage | 404 |
| `JOB_DONE` | The job is already done; no further events are permitted | 409 |
| `RUN_IN_PROGRESS` | A run was requested but the job already has a run in progress | 409 |
| `CRITERION_NOT_FOUND` | No criterion with the given ID on this job | 404 |
| `CLAIM_NOT_FOUND` | No claim with the given ID on this job | 404 |
| `WORDING_MISMATCH` | The submitted claim references a criterion wording that does not match the current wording | 409 |
| `CRITERION_RETIRED` | The claim targets a criterion whose wording changed; the claim is retired | 409 |
| `CHECK_NOT_EXPECTED` | A `check-result-recorded` event or `recordCheckResult` call names a check that is not in the claim's `expectedChecks` | 409 |
| `CHECK_ALREADY_RECORDED` | A result for that check name is already recorded on the claim, or `expectedChecks` contains duplicate names | 409 |
| `CLAIM_NOT_AWAITING_REVIEW` | A verdict was submitted for a claim that is not in `awaiting_review` state | 409 |
| `CLAIM_ALREADY_DECIDED` | A verdict was submitted for a claim that already has a verdict | 409 |
| `SELF_REVIEW_FORBIDDEN` | The reviewer identity matches the evidence submitter and `allowSelfReview` is `false` | 403 |
| `ROLE_NOT_PERMITTED` | The reviewer's role is not in `gatePolicy.allowedRoles` | 403 |
| `IDENTITY_MISSING` | The reviewer identity string is absent or empty | 400 |
| `VERDICT_REASON_INVALID` | A `return` verdict has no reason or a reason outside 1–1000 chars; or an `accept` reason exceeds 1000 chars | 400 |
| `SPEC_SHAPE_INVALID` | The job creation request body does not conform to the `AppDefinition`'s spec shape | 400 |
| `ZERO_CLAIMS` | The `AgentRunner` returned an empty claims list | 400 |
| `UNKNOWN_EVIDENCE_KIND` | The claim's `evidenceKind` is not in `AppDefinition.evidenceKinds` | 400 |
| `UNKNOWN_EVENT_KIND` | A stored event has a `kind` not in the discriminated union; indicates data corruption | 500 |
| `REPLAY_ERROR` | `replayLog` encountered an event it could not apply; indicates data corruption | 500 |
| `STORAGE_ERROR` | The storage adapter returned a failure result | 500 |
| `LABEL_MISSING` | A required label key is absent from `AppDefinition.labels`, or an evidence kind has no checks | 500 (start-up failure) |
| `SEED_INVALID` | The `SeedDefinition` fails start-up validation | 500 (start-up failure) |
| `CONFLICT` | Two concurrent writes raced; the server retried 3 times and failed | 409 |
| `AGENT_RUN_ERROR` | The `AgentRunner` returned an error or threw; `agent-run-completed` was still appended | 500 |

---

## Testing Strategy

### Unit tests (Vitest, `skeleton/core/test/`)

- `replay.test.ts`: one test per event kind in `applyEvent`; boundary tests for unknown kind; `replayLog` with empty array, single event, error at index N; claim status derivation with partial `expectedChecks`.
- `commands.test.ts`: each command function tested with valid input (expect `ok`) and each invalid-input branch (expect `err` with specific code); `startRun` guarded against `done` and `running`.
- `scripted-runner.test.ts`: present key → returns evidence; absent key → typed error; invalid evidence in script → check rejection.
- `properties.test.ts`: Properties 1–11.

### Integration tests (Vitest, `skeleton/server/test/`)

- `routes.test.ts`: uses `MemoryAdapter` and a stub `AppDefinition`; tests each route for success and each documented error code; verifies no check-result endpoint exists; tests run flow with successful runner, error-returning runner, and throwing runner; tests `/reset` absent without `demo:true` and present with it.
- `check-runner.test.ts`: synchronous pass, synchronous fail, async pass, async fail, throwing check.
- `adapters/memory.test.ts`: `appendBatch`, `readEvents`, `listJobs`, `clear`; conflict detection with batch of 1 and batch of N.
- `adapters/sqlite.test.ts`: same cases against a temporary file; uniqueness-violation conflict; start-up below Node 22.5.

### End-to-end tests (one per app, in the app's `test/` directory)

Each app test drives one job from `POST /jobs` through to `done` and one through to a returned claim, using the app's own `AppDefinition` and seed data. These are out of scope for the skeleton test suite.

---

## What Is Explicitly Out of Scope

The following are **not** implemented in the skeleton. Each belongs in an individual application or is excluded from the project entirely.

- **Authentication and session management.** The identity provider is a policy hook, not an auth system (Req 19.3).
- **Document parsing.** Quote extraction, section detection, and date/count matching are vetting-desk concerns.
- **CLI and MCP server.** Done-checker concerns only.
- **OpenAI-compatible runner.** Lives outside core; reads URL and key from the environment; not part of the skeleton.
- **Per-app evidence kind implementations.** Each app's `evidenceKinds` map and check functions stay in `src/app.ts`.
- **Per-app sample data.** Seed jobs live in `sample/` inside each app.
- **Pagination.** `listJobs` returns all jobs. Pagination is not needed for the demo scale.
- **Websockets or SSE.** Polling is sufficient for the 30-second and 5-second freshness requirements.
- **Multi-tenancy.** All jobs in a deployment share one storage namespace.
- **Audit log beyond the event log.** The event log itself is the audit trail; the `meta` table records only the reset timestamp.
