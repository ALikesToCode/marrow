# Design Document

## Overview

The Marrow skeleton is three packages — `@marrow/core`, `@marrow/server`, and `@marrow/ui` — that together provide a complete proof-of-done infrastructure for AI agent jobs. An application supplies an `AppDefinition` (spec shape, agent runner, checks, gate policy, labels, seed data) and the skeleton handles the rest: event-sourced state, check execution, HTTP API, and review screens.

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
      factory.ts               createApp(storage, appDef, identityProvider) → Hono
      routes/
        jobs.ts                POST /jobs, GET /jobs/:id
        runs.ts                POST /jobs/:id/runs
        claims.ts              POST /jobs/:id/claims
        verdicts.ts            POST /jobs/:id/claims/:cid/verdict
        reset.ts               POST /reset
      check-runner.ts          runChecks(checks, evidence, snapshot) → CheckResult[]
      seed-loader.ts           loadSeed(appDef, storage) — called at start-up
      validate-seed.ts         validateSeedAtStartup(appDef) — runs checks against seed evidence
      adapters/
        memory.ts              MemoryAdapter implements StorageAdapter
        sqlite.ts              SqliteAdapter implements StorageAdapter
        d1.ts                  D1Adapter implements StorageAdapter
      ids.ts                   newId(), nowIso() — produce IDs and timestamps for the server
    test/
      routes.test.ts
      check-runner.test.ts
      adapters/
        memory.test.ts
        sqlite.test.ts
    package.json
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
| `agent-run-completed` | Sets `runCompletedAt`; updates job status |
| `claim-submitted` | Appends a new `Claim` with `status: 'submitted'`; updates job status to `in_review` |
| `check-result-recorded` | Appends a `CheckResult` to the matching claim; re-derives claim status |
| `verdict-recorded` | Sets the claim's verdict; re-derives claim status and job status |

Derived status rules applied after every event:

- **Claim status**: `submitted` → `rejected_by_check` if any check failed; → `awaiting_review` if all checks passed and no verdict; → `accepted` / `returned` from verdict decision; → `retired` if criterion wording changed after submission.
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

The server calls the command, checks the result, then calls `storage.append` for each returned event.

**Core never calls `storage.append`.** This keeps core pure and allows the server to handle concurrency (see §3).

```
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

completeRun(
  state: JobState,
  id: Id,
  now: IsoTimestamp,
): Result<[AgentRunCompletedEvent], AppError>

submitClaim(
  state: JobState,
  appDef: AppDefinition,
  input: ClaimInput,
  submitterIdentity: string,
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

Validation checks inside `recordVerdict`:
1. Claim exists and is in `awaiting_review` state → else `CLAIM_NOT_AWAITING_REVIEW`.
2. Reviewer identity is non-empty → else `IDENTITY_MISSING`.
3. Reviewer role is in `gatePolicy.allowedRoles` → else `ROLE_NOT_PERMITTED`.
4. `allowSelfReview === false` and identities match → `SELF_REVIEW_FORBIDDEN`.
5. If `decision === 'return'`: reason must be 1–1000 chars → else `VERDICT_REASON_INVALID`.
6. If `decision === 'accept'`: reason, if present, must be ≤ 1000 chars → else `VERDICT_REASON_INVALID`.

### 3. Concurrency

Two HTTP requests operating on the same job may both read the log, derive state, and attempt to append an event. Without a guard, one write overwrites the other's assumptions.

**Mechanism: expected sequence number on `append`.**

Every event row has a `seq` column (0-based integer, monotonically increasing per job). The `StorageAdapter.append` method accepts `expectedSeq: number` — the number of events the caller read before deciding to append. The adapter performs an atomic check:

```sql
-- SQLite / D1
INSERT INTO events (job_id, seq, kind, payload, occurred_at)
VALUES (?, (SELECT COUNT(*) FROM events WHERE job_id = ?), ?, ?, ?)
WHERE (SELECT COUNT(*) FROM events WHERE job_id = ?) = ?
-- If the WHERE condition fails, zero rows are inserted → CONFLICT returned.
```

For the **in-memory adapter**, a simple `if (log.length !== expectedSeq) return err(CONFLICT)` check inside a synchronous block is sufficient because Node's event loop serialises microtasks.

**Server retry policy:** The server retries the entire read-derive-command-append cycle up to **3 times** on `CONFLICT`. After 3 failures it responds with HTTP 409 and error code `CONFLICT`. This covers the common case (two tabs clicking "start run" at the same time) without requiring distributed locks.

The check-results append loop (§4, steps 5–6) uses the latest `seq` after each successful append so that multiple check results accumulate correctly.

### 4. Check Execution

Checks run in `skeleton/server/src/check-runner.ts`, invoked by the claim-submission handler.

```typescript
export async function runChecks(
  checks: CheckFn[],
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
        checkName: check.name || '(anonymous)',
        passed: false,
        reason: thrown instanceof Error ? thrown.message : String(thrown),
      });
    }
  }
  return results;
}
```

The claim-submission route handler in `routes/claims.ts` does the following:
1. Read the job's events and replay to get current state.
2. Call `submitClaim(...)` command → get `[ClaimSubmittedEvent]` or error.
3. Append `ClaimSubmittedEvent` via `storage.append(..., expectedSeq)`.
4. Look up `appDef.evidenceKinds[evidence.evidenceKind]` → get check list (error `UNKNOWN_EVIDENCE_KIND` if missing).
5. Call `runChecks(checks, evidence, state)` to get `CheckResult[]`.
6. For each `CheckResult`, call `recordCheckResult(...)` command and append the event.
7. Re-replay the full log to derive the updated state.
8. Return the claim id and the updated claim state to the caller.

Checks run sequentially to keep the per-job sequence numbers predictable. If a check is slow, the total latency is their sum; this is acceptable for the demo target.

### 5. HTTP Routes

The server is a Hono application created by:

```typescript
export function createApp(
  storage: StorageAdapter,
  appDef: AppDefinition,
  identityProvider: IdentityProvider,
): Hono
```

All routes share a middleware that calls `identityProvider(c.req.raw)` and stores the result in `c.var.acting`.

#### Route table

| Method | Path | Handler | Success | Error codes |
|--------|------|---------|---------|-------------|
| `POST` | `/jobs` | Create job | `201` body: `{ jobId, status: 'draft' }` | 400 SPEC_SHAPE_INVALID |
| `GET` | `/jobs` | List jobs | `200` body: `{ jobs: ListEntry[] }` | 500 STORAGE_ERROR |
| `GET` | `/jobs/:jobId` | Get job state | `200` body: `JobState` | 404 JOB_NOT_FOUND |
| `POST` | `/jobs/:jobId/runs` | Start agent run | `200` body: `{ jobId, status: 'running' }` | 404, 409 JOB_NOT_DRAFT |
| `POST` | `/jobs/:jobId/claims` | Submit claim + run checks | `201` body: `{ claimId, claimStatus }` | 404, 409 (WORDING_MISMATCH, CRITERION_RETIRED, JOB_DONE, ZERO_CLAIMS, UNKNOWN_EVIDENCE_KIND, CONFLICT) |
| `POST` | `/jobs/:jobId/criteria/:criterionId` | Change criterion wording | `200` body: `{ criterionId }` | 404, 409 JOB_DONE |
| `POST` | `/jobs/:jobId/claims/:claimId/verdict` | Record verdict | `200` body: `JobState` | 404, 403 (SELF_REVIEW_FORBIDDEN, ROLE_NOT_PERMITTED), 409 (CLAIM_NOT_AWAITING_REVIEW, CLAIM_ALREADY_DECIDED, JOB_DONE), 400 VERDICT_REASON_INVALID |
| `POST` | `/reset` | Demo reset | `200` body: `{ ok: true }` | 500 STORAGE_ERROR |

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
// Response 200
{ "jobId": "abc123", "status": "running" }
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

### 6. Storage Adapters

#### 6.1 Table schema (shared by SQLite and D1)

```sql
CREATE TABLE IF NOT EXISTS events (
  job_id      TEXT    NOT NULL,
  seq         INTEGER NOT NULL,          -- 0-based, per-job monotonic
  kind        TEXT    NOT NULL,
  payload     TEXT    NOT NULL,          -- JSON-serialised JobEvent
  occurred_at TEXT    NOT NULL,          -- ISO 8601 UTC
  PRIMARY KEY (job_id, seq)
);

-- Index used by listJobs to find the first event (spec-created) per job.
CREATE INDEX IF NOT EXISTS idx_events_job_seq ON events (job_id, seq);
```

`listJobs` returns one row per distinct `job_id` where `seq = 0`, extracting `occurred_at` from the payload as `createdAt`.

#### 6.2 In-memory adapter (`adapters/memory.ts`)

```typescript
export class MemoryAdapter implements StorageAdapter {
  #store: Map<Id, JobEvent[]> = new Map();

  async append(jobId: Id, event: JobEvent, expectedSeq: number) {
    const log = this.#store.get(jobId) ?? [];
    if (log.length !== expectedSeq) return err({ code: 'CONFLICT', message: '...' });
    this.#store.set(jobId, [...log, event]);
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

#### 6.3 SQLite adapter (`adapters/sqlite.ts`)

Uses **`node:sqlite`** (`DatabaseSync`) introduced as experimental in Node 22.5 and stabilised in Node 22.x. This is chosen over `better-sqlite3` because it requires no native build tooling, ships with Node, and fits the zero-extra-dependency goal for local dev. The adapter is guarded with a runtime version check; if the host Node is below 22.5, start-up fails with a clear message.

The adapter wraps every `INSERT` in an `IF NOT EXISTS` guard using the sequence-number trick in §3. Reads use a simple `SELECT … ORDER BY seq ASC`.

```typescript
import { DatabaseSync } from 'node:sqlite';

export class SqliteAdapter implements StorageAdapter {
  #db: DatabaseSync;

  constructor(path: string) {
    this.#db = new DatabaseSync(path);
    this.#db.exec(SCHEMA_SQL);
  }
  // append / readEvents / listJobs / clear implementations follow the
  // schema above; each returns Result<T, AppError>, never throws.
}
```

#### 6.4 Cloudflare D1 adapter (`adapters/d1.ts`)

Accepts a D1 `Database` object injected at construction (from the Worker's `env` binding). Uses `db.prepare(...).bind(...).run()` / `.all()`. Conflict detection uses the same `expectedSeq` row-count guard. The same `SCHEMA_SQL` constant is used for migrations, applied with `db.exec`.

```typescript
export class D1Adapter implements StorageAdapter {
  constructor(private db: D1Database) {}
  // Same four methods; all return Result<T, AppError>.
}
```

The `D1Database` type is imported only in this file, inside `@marrow/server`, which is permitted (server may import platform types; core may not).

---

## Components and Interfaces

### 7. UI Design

#### 7.1 Data fetching and refresh

All screens use polling via `setInterval` (30-second interval for the job list, 5-second interval for the job detail and review queue while a job is in an active state). React's `useSyncExternalStore` is not needed; `useState` + `useEffect` with an `AbortController` for cleanup is sufficient and avoids adding a state-management dependency.

The `api-client.ts` module wraps `fetch` with a base URL and injects the `X-Acting-Identity` and `X-Acting-Role` headers read from the `useActingAs` hook's current state.

#### 7.2 "Acting as" switcher

`ActingAsBar` renders a `<select>` listing all roles from `appDef.gatePolicy.allowedRoles` and a free-text `<input>` for the identity string. Changes are stored in `localStorage` and in React state via `useActingAs`. Every API call reads from `useActingAs` to populate the headers. This is explicitly not a security boundary (Req 19.3).

#### 7.3 App-supplied evidence rendering

Apps can render evidence in a custom way by passing an `evidenceRenderers` prop to the shared screens:

```typescript
export type EvidenceRenderer = (evidence: Evidence) => React.ReactNode;

// Passed as a prop to JobDetail and ReviewQueue:
evidenceRenderers?: Record<string, EvidenceRenderer>;
```

`EvidenceSlot` checks whether a renderer is registered for the claim's `evidenceKind`; if yes, it calls it; if not, it falls back to a formatted JSON display. This keeps the skeleton screens general-purpose while allowing each app to render quotes, test output, or other domain types properly.

#### 7.4 Labels

Apps pass their `AppDefinition.labels` object to the UI via a React context (`LabelsContext`). The `useLabels()` hook returns the labels object. All user-facing strings in skeleton UI components that an app would want to customise come from `useLabels()` with a sensible default defined in core.

#### 7.5 Components

**`JobList`**
- Renders a `<table>` (accessible, sortable by status or title).
- Each row shows job ID (truncated), title, status as a `<StatusBadge>`, and a link to the job detail.
- Polls every 30 s via `useJobs`.

**`JobDetail`**
- Header: job title, overall status badge, "acting as" bar.
- For each criterion: wording, then one `<ClaimRow>` per claim.
- `<ClaimRow>`: evidence (via `EvidenceSlot`), submitter + timestamp, check results list, verdict if present (with "self-reviewed" label when applicable), and a `<VerdictForm>` when the claim is `awaiting_review`.
- Polls every 5 s via `useJob` while status is not `done`.

**`ReviewQueue`**
- Renders only criteria with claims in `awaiting_review` state, grouped by job.
- Each entry shows the job identifier, criterion text, and links directly to the matching `<ClaimRow>` anchor on the job detail screen.
- Shows empty-queue message when nothing qualifies.
- Polls every 5 s via `useReviewQueue`.

**`VerdictForm`**
- `<form>` with two `<button>` elements: Accept and Return.
- When Return is selected, a `<textarea>` for the reason appears (required, maxLength 1000, character counter).
- When Accept is selected, an optional `<textarea>` for the reason appears (maxLength 1000).
- Submit is disabled until the Return path has a non-empty reason.
- All form controls are keyboard-reachable; focus moves to the reason field automatically when Return is chosen.

**`StatusBadge`**
- Renders a `<span>` with a `role="status"` aria attribute, a text label, and an optional SVG icon.
- Colour is supplementary only; the text label is always present.

#### 7.6 Accessibility implementation

- All interactive elements use native HTML controls (`<button>`, `<a>`, `<select>`, `<input>`, `<textarea>`), giving keyboard access and focus management for free.
- Focus indicators: a CSS custom property `--focus-ring` is applied via `:focus-visible` on all interactive elements, with a default value that meets WCAG 2.4.11 (3:1 contrast, ≥ perimeter × 2 px area). Apps may override the custom property.
- Status is never shown by colour alone: every `<StatusBadge>` includes a text label; check pass/fail uses ✓/✗ symbols with `aria-label` text.
- The `<VerdictForm>` reason textarea has an associated `<label>` and an `aria-describedby` pointing to the character counter.

---

## Data Models

### 8. Core Types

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
  | 'JOB_NOT_DRAFT'
  | 'LABEL_MISSING'
  | 'SEED_INVALID'
  | 'CONFLICT';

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

/**
 * Evidence is an open record. Core treats it as unknown; checks supplied by
 * the app inspect its contents. The only constraint enforced by core is that
 * the evidenceKind string must exist in AppDefinition.evidenceKinds.
 */
export interface Evidence {
  evidenceKind: string;
  payload: unknown;
}

// ── Check result ──────────────────────────────────────────────────────────

export interface CheckResult {
  checkName: string;
  passed: boolean;
  reason: string | null; // non-null when passed === false
}

// ── Verdict ───────────────────────────────────────────────────────────────

export interface Verdict {
  decision: 'accept' | 'return';
  reviewerIdentity: string;
  reason: string | null;    // required for 'return', optional for 'accept'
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
  checkResults: CheckResult[];
  verdict: Verdict | null;
  status: ClaimStatus;      // derived during replay; not stored separately
  submittedAt: IsoTimestamp;
}

// ── Criterion ─────────────────────────────────────────────────────────────

export interface Criterion {
  id: Id;
  wording: string;
  /**
   * Claims in insertion order. A criterion may accumulate multiple claims
   * (e.g. after a return or after a wording change retires earlier claims).
   */
  claims: Claim[];
  /** Derived: true when at least one claim is in 'accepted' state. */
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
  status: JobStatus;        // derived during replay
  createdAt: IsoTimestamp;
  runStartedAt: IsoTimestamp | null;
  runCompletedAt: IsoTimestamp | null;
}

// ── Gate Policy ───────────────────────────────────────────────────────────

export interface GatePolicy {
  allowedRoles: string[];   // at least one entry
  allowSelfReview: boolean; // default false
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
  identity: string; // non-empty
  role: string;     // non-empty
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
  claims?: SeedClaim[];     // optional pre-created claims
}

export interface SeedDefinition {
  jobs: SeedJob[];          // 1–20 entries
}

// ── App definition ────────────────────────────────────────────────────────

export type CheckFn = (
  evidence: Evidence,
  snapshot: Readonly<JobState>,
) => Promise<CheckResult> | CheckResult;

export interface AppDefinition {
  specShape: FieldDescriptor[];
  agentRunner: AgentRunner;
  evidenceKinds: Record<string, CheckFn[]>;
  gatePolicy: GatePolicy;
  labels: Record<string, string>;
  seedDefinition: SeedDefinition;
}

// ── Storage adapter ───────────────────────────────────────────────────────

export type ListEntry = { id: Id; createdAt: IsoTimestamp };

export interface StorageAdapter {
  /**
   * Append one event to a job's log.
   * expectedSeq is the length of the log before this append. If the actual
   * stored length differs, returns CONFLICT so the caller can retry.
   */
  append(
    jobId: Id,
    event: JobEvent,
    expectedSeq: number,
  ): Promise<Result<void, AppError>>;

  /** Read all events for a job in append order. */
  readEvents(jobId: Id): Promise<Result<JobEvent[], AppError>>;

  /** List all jobs (id + creation timestamp). */
  listJobs(): Promise<Result<ListEntry[], AppError>>;

  /**
   * Delete all stored events for all jobs. Demo reset only.
   * The server appends a reset-performed audit record after a successful clear.
   */
  clear(): Promise<Result<void, AppError>>;
}
```

> **Why `expectedSeq` on `append`?** See §3 (Concurrency). Core never appends; it validates commands and returns events. The server reads the log, derives state, calls the relevant command function, then calls `storage.append(jobId, event, currentLogLength)`. If two requests raced, one will find the stored length no longer matches and receives `CONFLICT`.

### 9. Event Union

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
}

export interface ClaimSubmittedEvent extends BaseEvent {
  kind: 'claim-submitted';
  jobId: Id;
  claimId: Id;
  criterionId: Id;
  criterionWording: string;    // wording at time of submission; used for retirement check
  submitterIdentity: string;
  evidence: Evidence;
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

The `criterionWording` field on `ClaimSubmittedEvent` is what enables retirement: when `replayLog` processes a later `criterion-changed` event, it marks all claims whose stored wording no longer matches the criterion's current wording as `retired`.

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

> The claim's status was not `accepted` before a verdict event was processed, and `awaiting_review` was set only after a `check-result-recorded` event with `passed: true` for every check on that claim.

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

---

## Error Handling

### Error Catalogue

| Code | Meaning | HTTP status |
|---|---|---|
| `JOB_NOT_FOUND` | No job with the given ID in storage | 404 |
| `JOB_DONE` | The job is already done; no further events are permitted | 409 |
| `JOB_NOT_DRAFT` | An agent run was requested but the job is not in `draft` status | 409 |
| `CRITERION_NOT_FOUND` | No criterion with the given ID on this job | 404 |
| `CLAIM_NOT_FOUND` | No claim with the given ID on this job | 404 |
| `WORDING_MISMATCH` | The submitted claim references a criterion wording that does not match the current wording | 409 |
| `CRITERION_RETIRED` | The claim targets a criterion whose wording changed; the claim is retired | 409 |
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
| `LABEL_MISSING` | A required label key is absent from `AppDefinition.labels` | 500 (start-up failure) |
| `SEED_INVALID` | The `SeedDefinition` fails start-up validation | 500 (start-up failure) |
| `CONFLICT` | Two concurrent writes raced; the server retried 3 times and failed | 409 |

---

## Testing Strategy

### Unit tests (Vitest, `skeleton/core/test/`)

- `replay.test.ts`: one test per event kind in `applyEvent`; boundary tests for unknown kind; `replayLog` with empty array, single event, error at index N.
- `commands.test.ts`: each command function tested with valid input (expect `ok`) and each invalid-input branch (expect `err` with specific code).
- `scripted-runner.test.ts`: present key → returns evidence; absent key → typed error; invalid evidence in script → check rejection (integration with a stub check).
- `properties.test.ts`: P1–P10 as described in the Correctness Properties section above.

### Integration tests (Vitest, `skeleton/server/test/`)

- `routes.test.ts`: uses `MemoryAdapter` and a stub `AppDefinition`; tests each route for success and each documented error code; verifies that posting a check result directly is not possible (no such endpoint).
- `check-runner.test.ts`: synchronous passing check, synchronous failing check, async passing check, async failing check, check that throws — asserts the resulting `CheckResult` in each case.
- `adapters/memory.test.ts`: append, readEvents, listJobs, clear; conflict detection.
- `adapters/sqlite.test.ts`: same cases against a temporary file; sequence-number conflict; start-up against missing Node version.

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
- **Audit log beyond the event log.** The event log itself is the audit trail; no separate log is needed.
