# Requirements Document

## Introduction

The Marrow skeleton is a shared foundation for AI agent jobs that must be proven before they count
as done. It consists of three packages: `@marrow/core` (pure business logic and state machine),
`@marrow/server` (Hono HTTP API), and `@marrow/ui` (shared React screens). Both applications built
on the skeleton — `vetting-desk` and `done-checker` — depend on these three packages and supply
their own definitions on top. Requirements in this document apply to the skeleton only; nothing here
is specific to either application.

## Glossary

- **Job**: A unit of work tracked from spec to done. A job has one or more criteria. Its status is derived from its Event Log and is one of: `draft` (spec written, no run started), `running` (an agent run is in progress), `in_review` (at least one claim exists and the job is not yet done), `done` (every criterion has an accepted claim; terminal).
- **Criterion**: A single acceptance criterion attached to a job's spec. A job has one or more criteria.
- **Claim**: An assertion by an agent that a specific criterion is satisfied, with attached evidence. A claim's state is one of: `submitted` (received, checks not yet complete), `rejected_by_check` (at least one check failed), `awaiting_review` (all checks passed, no verdict yet), `accepted` (reviewer accepted), `returned` (reviewer returned with a reason), `retired` (the criterion's wording changed after the claim was submitted).
- **Evidence**: Material submitted by an agent to support a claim that a criterion is met.
- **Check**: A mechanical, automated test applied to evidence. Checks are registered in the `AppDefinition` and run by the Server on claim submission. No client can submit a check result. Every registered evidence kind must have at least one check.
- **Verdict**: A human reviewer's decision to accept or return a claim. A return verdict requires a reason of 1–1000 characters. An accept verdict may carry an optional reason of up to 1000 characters.
- **Review Gate**: The point at which a human reviewer inspects claims in `awaiting_review` state and records verdicts.
- **Event Log**: The append-only sequence of domain events that represents the complete history of a job. Current job and claim state is derived by replaying the log from first event to last.
- **AppDefinition**: The typed object an app supplies to the skeleton at initialisation, containing the spec shape, agent runner, agent identity, evidence kinds with checks, gate policy, labels, and seed data.
- **AgentRunner**: The interface defined in `@marrow/core` that an app-supplied agent implements to perform work and produce claims.
- **StorageAdapter**: The abstract interface in `@marrow/core` that all persistence operations go through. Concrete adapters are supplied outside core.
- **Gate Policy**: An object in `AppDefinition` specifying which roles may record a verdict and whether self-review is permitted (`allowSelfReview`, default `false`).
- **Self-reviewed verdict**: A verdict recorded by the same identity that submitted the evidence. Permitted only when `allowSelfReview` is `true` in the Gate Policy. The verdict event carries a `selfReviewed: true` flag, and every UI surface that displays the verdict also displays a "self-reviewed" label.
- **Identity Provider**: A function supplied to the Server at start-up that returns the acting identity and role for each request. This is not a security boundary; it is used for gate-policy enforcement and audit. The demo supplies `makeHeaderIdentityProvider`, which reads identity and role from request headers.
- **Core**: The `@marrow/core` package. Every import specifier in its source files is a relative path inside the package; it imports nothing from outside itself.
- **Server**: The `@marrow/server` package. Imports Core; never imports an app.
- **UI**: The `@marrow/ui` package. Imports Core; never imports an app.
- **Scripted Runner**: An `AgentRunner` implementation that produces deterministic, fabricated evidence from a fixed script without calling an external model API.
- **Seed Data**: A fixed set of sample jobs an app registers so the system starts in a demonstrable state and can be restored by a reset.

---

## Requirements

### Requirement 1: Job Status and Claim State

**User Story:** As a developer building an app on the skeleton, I want job status and claim state to be values derived from the event log, so that the system reflects the real state of the work without imposing an artificial pipeline on the whole job.

#### Acceptance Criteria

1. THE Core SHALL derive job status by replaying the job's Event_Log; the derived status SHALL be one of: `draft`, `running`, `in_review`, or `done`, according to these rules: `draft` when a spec-created event is present and no agent-run-started event follows it; `running` while an agent run is in progress; `in_review` when at least one claim has been submitted and the job status is not `done`; `done` when every criterion has at least one claim in `accepted` state.
2. THE Core SHALL derive each claim's state by replaying the job's Event_Log; the derived state SHALL be one of: `submitted`, `rejected_by_check`, `awaiting_review`, `accepted`, `returned`, or `retired`.
3. IF an operation is attempted on a job whose status is `done`, THEN THE Core SHALL return a typed error result without throwing.
4. WHEN a claim is returned, THE Core SHALL set that claim's state to `returned` and SHALL allow a new claim to be submitted for the same criterion without changing the status of any other claim.
5. THE Core SHALL represent all job and claim state as values derived from replaying the Event_Log, never as mutable in-memory state.

---

### Requirement 2: Rule of Proof — Independent Review [PBT]

**User Story:** As a programme officer or developer, I want the skeleton to record who submitted evidence so that the gate policy can enforce independent review, ensuring evidence cannot prove itself by default.

#### Acceptance Criteria

1. THE Core SHALL record the submitter identity on every claim event in the Event_Log.
2. WHEN a reviewer attempts to record a verdict on a claim, THE Core SHALL evaluate the `AppDefinition`'s `GatePolicy.allowSelfReview` flag; IF `allowSelfReview` is `false` and the reviewer identity matches the identity that submitted any evidence attached to that claim, THEN THE Core SHALL return a typed error result identifying the conflicting identities without throwing, leaving the Event_Log unchanged.
3. IF `GatePolicy.allowSelfReview` is `true` and the reviewer identity matches the evidence submitter identity, THEN THE Core SHALL record the verdict event with a `selfReviewed: true` flag in the Event_Log.
4. WHEN a reviewer attempts to record a verdict on a claim, THE Core SHALL reject the verdict and return a typed error result if the reviewer identity is absent or empty.

---

### Requirement 3: Rule of Proof — Checks Can Only Reject [PBT]

**User Story:** As a programme officer or developer, I want passing all checks to place a claim in the review queue but not approve it, so that human review is always required.

#### Acceptance Criteria

1. WHEN all checks for a claim pass, THE Core SHALL transition the claim to the `awaiting_review` state; "all checks passed" means every name in the claim's `expectedChecks` list has exactly one recorded result with a matching `checkName` and `passed: true`, and no recorded result has `passed: false`; matching is by name identity, never by count alone.
2. WHEN all checks for a claim pass, THE Core SHALL NOT assign the claim an `accepted` state.
3. IF a verdict of `accept` is submitted for a claim and the reviewer identity is absent or empty, THEN THE Core SHALL return a typed error result and SHALL NOT record the verdict.
4. IF a verdict of `accept` is submitted for a claim that is not in the `awaiting_review` state, THEN THE Core SHALL return a typed error result and SHALL NOT transition the claim to `accepted`.
5. WHEN a check result is recorded for a claim, THE Core SHALL match the result against the claim's `expectedChecks` by check name; IF the `checkName` is not present in `expectedChecks`, THEN THE Core SHALL return a typed error result with code `CHECK_NOT_EXPECTED` and SHALL NOT produce a `check-result-recorded` event.
6. IF a check result is submitted for a check name that already has a recorded result on that claim, THEN THE Core SHALL return a typed error result with code `CHECK_ALREADY_RECORDED` and SHALL NOT produce a `check-result-recorded` event.
7. IF a check result is submitted for a claim that already has a verdict or whose criterion wording has changed (retired), THEN THE Core SHALL return a typed error result and SHALL NOT produce a `check-result-recorded` event.
8. WHEN a claim is submitted, THE Core SHALL require the `expectedChecks` list to be non-empty and to contain no duplicate names; IF either condition fails, THE Core SHALL return a typed error result and SHALL NOT produce a `claim-submitted` event.
9. WHEN `applyEvent` replays a `check-result-recorded` event, THE Core SHALL apply the same name-matching, duplicate, retired, and verdict guards; IF any guard fails, `applyEvent` SHALL return a typed error result, causing `replayLog` to report a `REPLAY_ERROR` for that event.

---

### Requirement 4: Rule of Proof — All Criteria Must Be Accepted [PBT]

**User Story:** As a programme officer or developer, I want a job to reach `done` status only when every criterion has an accepted claim, so that partial proof cannot close a job.

#### Acceptance Criteria

1. THE Core SHALL evaluate the accepted/unaccepted status of every criterion independently, such that each criterion's status can be evaluated without reference to any other criterion's status.
2. WHEN a verdict of `accept` is recorded for a claim, THE Core SHALL mark exactly the one criterion covered by that claim as satisfied and leave all other criteria statuses unchanged.
3. WHILE one or more criteria in a job have no claim in `accepted` state, THE Core SHALL derive the job status as a value other than `done`, regardless of how many other criteria are satisfied.
4. WHEN every criterion in a job has at least one claim in `accepted` state, THE Core SHALL derive the job status as `done`; `done` is a terminal status and no further events may be appended to that job's Event_Log.
5. IF a job has zero criteria, THEN THE Core SHALL derive the job status as `draft` and SHALL NOT derive it as `done`.

---

### Requirement 5: Rule of Proof — Criterion Change Retires Evidence [PBT]

**User Story:** As a programme officer or developer, I want any change to a criterion's wording to invalidate all previously submitted evidence for that criterion, so that proof of one wording cannot stand for a different wording.

#### Acceptance Criteria

1. WHEN the wording of a criterion is changed, THE Core SHALL record a `criterion-changed` event in the Event_Log containing the criterion identifier, the previous wording, and the new wording.
2. WHEN a `criterion-changed` event is encountered during replay, THE Core SHALL derive the state of all existing claims for that criterion as `retired`, regardless of their state prior to the change.
3. WHILE a criterion has no claim in `accepted` state under its current wording, THE Core SHALL treat that criterion as unsatisfied.
4. WHEN a criterion has only retired claims, THE Core SHALL accept submission of a new claim referencing the current wording.
5. IF a claim submission references a wording that does not exactly match the criterion's current wording, THEN THE Core SHALL return a typed error result indicating a wording mismatch without throwing.

---

### Requirement 6: Rule of Proof — Append-Only Record [PBT]

**User Story:** As a programme officer or developer, I want the event log to be strictly append-only, so that the complete history of a job is always preserved and nothing can be retroactively altered.

#### Acceptance Criteria

1. THE StorageAdapter interface SHALL provide no operation that updates or deletes an individual event already written to the log; the only write operation for normal use is the atomic batch append.
2. THE Core SHALL derive all current job and claim state exclusively by replaying events from the Event_Log in the order they were appended, from first to last.
3. THE Event_Log SHALL record separate events for each of the following occurrences: `spec-created`, `criterion-changed`, `agent-run-started`, `agent-run-completed`, `claim-submitted`, `check-result-recorded`, `verdict-recorded`; states such as `retired` and `done` are derived values computed during replay and are not stored as separate events.

---

### Requirement 7: Rule of Proof — Returned Claim Carries Reason [PBT]

**User Story:** As an agent or person resubmitting work, I want a returned claim to carry the reviewer's reason, so that the next attempt can address the specific problem identified.

#### Acceptance Criteria

1. WHEN a reviewer records a verdict of `return` for a claim, THE Core SHALL require a reason string of between 1 and 1000 characters as part of that verdict.
2. IF a `return` verdict is submitted with a reason string that is absent, empty, or exceeds 1000 characters, THEN THE Core SHALL return a `ValidationError` typed result without throwing.
3. WHEN a claim is returned, THE Core SHALL record the reason in the Event_Log as part of the `verdict-recorded` event.
4. WHEN a `return` verdict is recorded, THE Core SHALL derive the claim's state as `returned` and SHALL NOT accept further verdicts against that claim.
5. WHEN a claim is in `returned` state, THE Core SHALL allow the agent or a person to submit a new claim with new evidence for the same criterion.
6. WHEN a reviewer records a verdict of `accept` for a claim, THE Core SHALL accept an optional reason string of up to 1000 characters; IF a reason is supplied, THE Core SHALL record it in the Event_Log as part of the `verdict-recorded` event.

---

### Requirement 8: Application Definition Interface

**User Story:** As a developer building an app on the skeleton, I want to supply a small, typed definition that the skeleton reads to configure the app's behaviour, so that both apps can share all skeleton infrastructure while differing in their domain logic.

#### Acceptance Criteria

1. THE Core SHALL export a typed `AppDefinition` interface that an app populates and passes to the skeleton at initialisation time, before any job is created or processed.
2. THE `AppDefinition` interface SHALL include a spec shape comprising one or more named field descriptors, where each descriptor declares the field's name and its value type (string, number, boolean, or date), so the skeleton can validate a submitted task spec without knowing domain details.
3. THE `AppDefinition` interface SHALL include an `agentRunner` field typed to the Core-defined `AgentRunner` interface; the `AgentRunner` interface SHALL declare a single function that accepts a read-only job snapshot and returns either a list of claims or a typed error result, with no import from any module outside Core.
4. THE `AppDefinition` interface SHALL include an `evidenceKinds` map from evidence kind name to one or more `Check` functions; WHEN a claim is submitted, THE Server SHALL run all registered checks before appending any events, then append the `claim-submitted` event and all `check-result-recorded` events as a single atomic batch; each `Check` function SHALL accept the claim's evidence value and the job snapshot and return either a passing result or a failing result that carries a non-empty reason string; checks MAY be asynchronous; IF an evidence kind has no registered check functions, THE Server SHALL reject the `AppDefinition` at start-up with an error identifying the empty evidence kind.
5. THE `AppDefinition` interface SHALL include a `gatePolicy` object with an `allowedRoles` field listing one or more role identifiers that may record a verdict, and a boolean `allowSelfReview` field that defaults to `false`; IF `allowSelfReview` is `false`, THEN THE Core SHALL reject a verdict recorded by the same identity that submitted the evidence under review, per Requirement 2.
6. THE `AppDefinition` interface SHALL include a `labels` object supplying, at minimum, a string value for each label key that Core documents as required; IF the `labels` object omits a required key, THEN THE Core SHALL report a typed error at initialisation time and SHALL NOT proceed to accept jobs.
7. THE `AppDefinition` interface SHALL include a `seedDefinition` field typed to the Core-defined `SeedDefinition` type, per Requirement 17.
8. THE `AppDefinition` interface SHALL include an `agentIdentity` string that the Server uses as the submitter identity when the built-in agent run flow submits claims on behalf of the app's `AgentRunner`.

---

### Requirement 9: AgentRunner Interface

**User Story:** As a developer building an app on the skeleton, I want the skeleton to define an `AgentRunner` interface that my app implements, so that core remains independent of any model SDK or external API.

#### Acceptance Criteria

1. THE Core SHALL export an `AgentRunner` interface with a `run` method that accepts a read-only job snapshot and returns either a list of claims — where each claim references a criterion by its identifier and includes at least one evidence item — or a typed error result.
2. Every import specifier in Core source files SHALL be a relative path inside the package; Core SHALL import nothing from outside its own package boundary.
3. WHEN an app-supplied `AgentRunner` returns a list of claims, THE Server SHALL pass those claims into Core using Core's public claim-intake function, without Core invoking the runner directly.
4. IF an app-supplied `AgentRunner` returns a list containing zero claims, THEN THE Server SHALL return an error to the caller indicating that at least one claim is required, without appending any events.
5. THE Core SHALL accept an ID value and a timestamp as explicit parameters on every function that creates a new record; Core SHALL NOT read from `Date.now()`, `crypto.randomUUID()`, `Math.random()`, or any equivalent environment API.

---

### Requirement 10: Append-Only Event Log — Event Types and Structure

**User Story:** As a developer, I want the event log to define a typed event for every domain occurrence, so that state can be fully reconstructed from the log without additional storage.

#### Acceptance Criteria

1. THE Core SHALL define a discriminated union type whose members are exactly the following event kinds: `spec-created`, `criterion-changed`, `agent-run-started`, `agent-run-completed`, `claim-submitted`, `check-result-recorded`, `verdict-recorded`; this is the sole canonical list of stored event kinds; derived states such as `retired` and `done` are computed during replay and do not correspond to stored event kinds.
2. WHEN an event is appended to the Event_Log, THE Core SHALL include a caller-supplied timestamp (ISO 8601 UTC string) and a caller-supplied ID (non-empty string, unique within the log) in every event record.
3. THE Core SHALL export a pure `applyEvent` function that takes a job state value and an event and returns a new job state value without mutating the input.
4. IF an event's `kind` field does not match any member of the discriminated union, THEN THE Core SHALL return a typed error result from `applyEvent` without modifying the job state.
5. THE Core SHALL export a pure `replayLog` function that takes an ordered array of events and returns the current job state by applying each event in array order from index 0 to the last.
6. IF `replayLog` encounters an event that `applyEvent` would reject, THEN THE Core SHALL return a typed error result identifying the index and event kind of the first failing event without applying any subsequent events.

---

### Requirement 11: Storage Interface

**User Story:** As a developer, I want all persistence operations to go through an abstract storage interface, so that core logic is independent of the runtime environment and tests can use an in-memory adapter.

#### Acceptance Criteria

1. THE Core SHALL export a `StorageAdapter` interface with exactly four operations: (a) atomically append a batch of one or more events for a given job ID, using an expected sequence number to detect concurrent writes; (b) read the ordered list of all events for a given job ID; (c) list the IDs and creation timestamps of all jobs; (d) clear all data for all jobs, available only for demo reset as described in Requirement 17; each operation SHALL return a discriminated-union result type with a success variant carrying the return value and a failure variant carrying an error description string.
2. THE Core SHALL NOT import SQLite, Cloudflare D1, or any other concrete storage library.
3. WHERE the in-memory adapter is used, THE StorageAdapter SHALL keep all job event lists in a plain JavaScript object held in the same process memory, with no writes to disk or external services.
4. WHERE the SQLite adapter is used, THE StorageAdapter SHALL persist each appended event as a row containing the job ID, a sequence number, the event kind, and the serialised event payload to a local SQLite database file.
5. WHERE the Cloudflare D1 adapter is used, THE StorageAdapter SHALL persist event rows with the same columns as the SQLite adapter to a D1 database using an atomic batch operation so that all events in a batch are written or none are.
6. IF a `StorageAdapter` method call fails for any reason, THEN THE StorageAdapter SHALL return the failure variant of the result type to the caller, with an error description string, without throwing an exception.
7. THE `clear` operation SHALL be the single exception to append-only behaviour; it exists solely to support demo reset, SHALL delete all stored events for all jobs, and THE Server SHALL record the reset timestamp in a separate `meta` table after a successful clear so that the action is auditable independently of the event log.

---

### Requirement 12: HTTP API

**User Story:** As a developer building an app on the skeleton, I want a Hono-based HTTP API that exposes all skeleton operations, so that both Node and Cloudflare Workers can serve the same handlers without modification.

#### Acceptance Criteria

1. THE Server SHALL export a Hono application as a named export from `@marrow/server` that runs without modification on Node 22 and on Cloudflare Workers, verified by executing the same handler module in both runtimes and receiving identical responses.
2. WHEN a request arrives to create a job, THE Server SHALL validate the request body against the `AppDefinition`'s spec shape and, if valid, persist the job and respond with the new job's identifier and a `draft` status.
3. IF a request to create a job contains a body that does not conform to the `AppDefinition`'s spec shape, THEN THE Server SHALL respond with HTTP 400 and an error message indicating which field failed validation and what the expected format is.
4. WHEN a request arrives at `POST /jobs/:jobId/runs`, THE Server SHALL check that the job status is neither `done` nor `running`; if either condition holds, THE Server SHALL respond with HTTP 409 and an error message stating the current status and that a run cannot be started from that status.
5. WHEN a valid run request is received, THE Server SHALL: append the `agent-run-started` event; call `appDef.agentRunner.run` with a read-only job snapshot; for each `ClaimInput` returned, submit the claim through the same claim-submission path under `appDef.agentIdentity`; then append the `agent-run-completed` event; IF the runner throws or returns an error, THE Server SHALL still append `agent-run-completed` with the error text recorded in the event, and respond with the error details and HTTP 500.
6. WHEN a request arrives to submit a claim with evidence for a criterion, THE Server SHALL run all registered checks for that evidence kind before writing anything, then append the `claim-submitted` event and all `check-result-recorded` events as a single atomic batch, and respond with the claim identifier and updated claim state; no client may supply or override check results.
7. WHEN a request arrives to submit a verdict for a claim, THE Server SHALL accept a reviewer identity string of 1–256 characters, a decision of exactly `"accept"` or `"return"`, and for `"return"` a mandatory reason of 1–1000 characters or for `"accept"` an optional reason of up to 1000 characters; THE Server SHALL append the `verdict-recorded` event and respond with the updated job state.
8. IF a request to submit a verdict references a claim whose evidence was submitted by the same identity as the reviewer and `GatePolicy.allowSelfReview` is `false`, THEN THE Server SHALL respond with HTTP 403 and an error message stating that self-review is not permitted.
9. IF a request references a job, claim, or criterion identifier that does not exist, THEN THE Server SHALL respond with HTTP 404 and an error message indicating which identifier was not found.
10. IF a request violates any Rule_of_Proof (such as submitting evidence for a retired criterion or recording a verdict on an already-decided claim), THEN THE Server SHALL respond with HTTP 409 and an error message describing which rule was violated and what the caller should do instead.
11. WHEN a request arrives to query the current state of a job, THE Server SHALL respond with the full state derived by replaying the job's Event_Log, including the status of each criterion, the state of each claim, and all check results and verdicts.
12. THE Server factory function SHALL accept a `StorageAdapter` instance, an `AppDefinition`, an identity provider function, and an optional `{ demo: boolean }` options object; THE Server SHALL register the `POST /reset` route only when `demo` is `true`; otherwise that route SHALL not exist.

---

### Requirement 13: Job List Screen

**User Story:** As a programme officer or developer, I want a job list screen that shows all jobs and their current status, so that I can see the state of the work at a glance.

#### Acceptance Criteria

1. THE Job_List_Screen SHALL display every job returned by the Server, showing at minimum the job ID, the spec title, and the current job status, where the status is one of: `draft`, `running`, `in_review`, or `done`.
2. WHEN a job's status changes on the Server, THE Job_List_Screen SHALL reflect the updated status within 30 seconds without user-initiated navigation.
3. THE Job_List_Screen SHALL be keyboard-reachable; every interactive element SHALL be reachable via Tab key, activatable via Enter or Space, and SHALL not require a mouse or pointer device.
4. THE Job_List_Screen SHALL display visible focus indicators on all interactive elements that meet the WCAG 2.2 AA minimum focus indicator requirements (2.4.11): a focus indicator area of at least the perimeter of the component times 2 CSS pixels, with a contrast ratio of at least 3:1 between focused and unfocused states.
5. THE Job_List_Screen SHALL convey job status through text or iconography with a text label, not through colour alone.

---

### Requirement 14: Job Detail Screen

**User Story:** As a programme officer or developer, I want a job detail screen that shows criteria, evidence, check results, and verdict controls for a single job, so that I can review a job completely from one screen.

#### Acceptance Criteria

1. THE Job_Detail_Screen SHALL display each criterion alongside its current derived status, where the displayed status reflects the state of the most recent claim for that criterion: `draft` (no claim submitted), `submitted` (checks in progress), `rejected_by_check` (at least one check failed), `awaiting_review` (all checks passed), `accepted`, or `returned`.
2. THE Job_Detail_Screen SHALL display the evidence submitted for each claim, including the name or identifier of the submitter and the date and time of submission.
3. THE Job_Detail_Screen SHALL display each check result (pass or fail with reason) for each submitted claim.
4. IF a claim is in `awaiting_review` state, THEN THE Job_Detail_Screen SHALL display accept and return verdict controls for that claim.
5. WHEN a reviewer submits a `return` verdict, THE Job_Detail_Screen SHALL require a reason of 1–1000 characters before accepting the submission.
6. WHEN a reviewer submits an `accept` verdict, THE Job_Detail_Screen SHALL accept an optional reason of up to 1000 characters.
7. THE Job_Detail_Screen SHALL display the overall job status (`draft`, `running`, `in_review`, or `done`) in the job header.
8. WHEN a verdict was recorded with `selfReviewed: true`, THE Job_Detail_Screen SHALL display a "self-reviewed" label alongside that verdict wherever the verdict is shown.
9. THE Job_Detail_Screen SHALL be keyboard-reachable, with visible focus indicators meeting WCAG 2.2 AA, and all status and verdict information conveyed by text label, not by colour alone.

---

### Requirement 15: Review Queue Screen

**User Story:** As a programme officer or developer acting as a reviewer, I want a review queue screen that shows only jobs awaiting review, so that I can focus on work that needs my attention without scanning through completed or in-progress jobs.

#### Acceptance Criteria

1. THE Review_Queue_Screen SHALL display only jobs that have at least one claim in `awaiting_review` state.
2. WHEN a verdict is recorded for a claim, THE Review_Queue_Screen SHALL remove that job from the queue if no other claims on that job remain in `awaiting_review` state, within 2 seconds of the verdict being submitted.
3. WHEN the Review_Queue_Screen contains no qualifying jobs, THE Review_Queue_Screen SHALL display a text message indicating the queue is empty.
4. THE Review_Queue_Screen SHALL display, for each queued job, at minimum: the job identifier, the criterion text for each claim in `awaiting_review` state, and the total count of claims awaiting a verdict on that job.
5. THE Review_Queue_Screen SHALL be keyboard-reachable, with all interactive elements operable via keyboard alone, visible focus indicators on every focusable element, and all job and claim status conveyed by visible text in addition to any colour cue.
6. THE Review_Queue_Screen SHALL meet WCAG 2.2 AA contrast requirements for all text and interactive elements.

---

### Requirement 16: Scripted Demo AgentRunner Interface

**User Story:** As a demo presenter, I want a scripted runner interface that any app can implement to produce realistic but fabricated evidence with no API key, so that demos and tests run without external dependencies or cost.

#### Acceptance Criteria

1. THE Core SHALL export a `ScriptedRunner` base type that satisfies the `AgentRunner` interface and accepts a fixed script: a mapping from criterion identifiers to pre-written evidence values, where criterion identifiers are non-empty strings and each script contains at least one entry.
2. WHEN a `ScriptedRunner` is invoked with a criterion identifier present in its script, THE Core SHALL return the corresponding pre-written evidence value without making any network call.
3. IF a `ScriptedRunner` is invoked with a criterion identifier that is absent from its script, THEN THE Core SHALL return a typed error result indicating the criterion identifier was not found, without throwing.
4. THE Core SHALL allow a `ScriptedRunner` script to include evidence values that are intentionally invalid, so that the app's checks will reject them and demonstrate the rejection path.
5. WHEN the Server invokes an `AgentRunner`, THE Server SHALL accept any value that satisfies the `AgentRunner` interface, including a `ScriptedRunner`, without requiring changes to the Server invocation code.

---

### Requirement 17: Seed Data and Reset

**User Story:** As a demo presenter, I want the skeleton to provide a mechanism for registering seed jobs and resetting them, so that each app can start in a demonstrable state and recover from demo mistakes.

#### Acceptance Criteria

1. THE Core SHALL export a `SeedDefinition` type that an app uses to declare a list of at most 20 sample jobs, each with a spec, criteria, and optionally pre-created claims with pre-written evidence.
2. WHEN a reset request is received, THE Server SHALL invoke the `StorageAdapter`'s `clear` operation to delete all job events, replay the seed events to restore the original sample state, record the reset timestamp in the `meta` table, and respond with a success status once restoration is complete; IF the reset fails at any step, THE Server SHALL respond with an error message indicating the failure reason.
3. THE Server SHALL validate at start-up that the `SeedDefinition` contains at least one sample job with a claim whose evidence causes at least one registered check to return a failing result; IF this condition is not met, THE Server SHALL fail to start and report an error message describing the missing scenario.
4. IF the `AppDefinition` passed at start-up contains a `SeedDefinition` that is missing required fields, THEN THE Server SHALL fail to start and report an error message identifying the missing fields.
5. THE Server SHALL use only the `SeedDefinition` supplied in the `AppDefinition` passed at start-up as the source of sample data, with no sample data for any specific app present in the skeleton packages.
6. THE `POST /reset` route SHALL exist only when the Server is created with the `demo: true` option; a request to that path on a server created without `demo: true` SHALL receive HTTP 404.

---

### Requirement 18: Core Package Constraints [PBT]

**User Story:** As a developer, I want `@marrow/core` to have no runtime dependencies and no platform-specific imports, so that it runs unchanged in any JavaScript runtime.

#### Acceptance Criteria

1. THE Core SHALL declare no runtime dependencies in its `package.json`; all dependencies SHALL be `devDependencies` or `peerDependencies`.
2. Every import specifier in Core source files SHALL be a relative path that begins with `./` or `../` and resolves to a file inside the `@marrow/core` package; no bare specifier, `node:` prefix, or absolute path SHALL appear in any Core source file.
3. THE Core SHALL implement all state transitions as pure functions: functions whose parameters and return values are limited to primitives, plain objects, arrays, and `null` or `undefined`, and that produce no observable side effects (no mutation of arguments, no I/O, no module-level state changes).
4. THE Core SHALL return all domain errors — errors arising from invalid inputs, rule violations, or business-logic failures — as typed result values using a discriminated union with an `ok` field; Core SHALL NOT throw for these cases. Programming errors (violations of function preconditions such as passing `null` to a parameter typed as non-nullable) MAY be thrown.
5. WHEN a time value is needed inside Core, THE Core SHALL require the caller to pass the value in; Core SHALL NOT call `Date.now()` or `new Date()` internally.
6. WHEN an ID value is needed inside Core, THE Core SHALL require the caller to pass the value in; Core SHALL NOT call `crypto.randomUUID()` or any equivalent internally.

---

### Requirement 19: Identity Provider and Acting Identity

**User Story:** As a developer building an app on the skeleton, I want identity and role resolution to be pluggable, so that the skeleton can enforce gate policies without implementing authentication, and so that demos can switch the acting identity without a login flow.

#### Acceptance Criteria

1. THE Server factory function SHALL accept an identity provider function alongside the `StorageAdapter` and `AppDefinition`; the identity provider function SHALL accept an HTTP request object and return an `{ identity: string; role: string }` value.
2. THE Server SHALL call the identity provider on every request and use the returned identity and role to enforce the `GatePolicy` (allowed roles check and self-review check) and to record the acting identity on every claim and verdict event.
3. THE Server SHALL treat the identity provider as a trust boundary for policy enforcement only, not as a security boundary; the requirements document does not specify authentication, authorisation, or session management.
4. THE Server SHALL export a `makeHeaderIdentityProvider` function that returns an identity provider reading the acting identity from the `X-Acting-Identity` request header and the role from the `X-Acting-Role` header; this is the demo identity provider and is explicitly not a security boundary. THE Core SHALL also export a `makeStaticIdentityProvider` helper that returns an identity provider always returning a fixed identity and role, for use in tests.
5. WHERE the demo switcher UI is used, THE UI SHALL display the current acting identity and provide a control to change it to any value from the `AppDefinition`'s `gatePolicy.allowedRoles` list; selecting a different identity SHALL cause subsequent requests to use that identity without requiring a page reload.

---

### Requirement 20: Agent Submission and Verdict Separation

**User Story:** As a programme officer or developer, I want an agent identity to be able to fetch jobs and submit claims but never record verdicts on claims it submitted evidence for, so that agents cannot approve their own work even when acting as an identified party.

#### Acceptance Criteria

1. THE Server SHALL allow any authenticated identity — human or agent — to fetch the current state of any job.
2. THE Server SHALL allow any authenticated identity to submit a claim with evidence for a criterion on a job that is not in `done` status.
3. WHEN a verdict is submitted, THE Server SHALL evaluate the `GatePolicy`; IF the reviewer's role is not in `gatePolicy.allowedRoles`, THEN THE Server SHALL respond with HTTP 403 and an error message stating the reviewer's role is not permitted to record verdicts.
4. WHEN a verdict is submitted by an identity that submitted evidence on the same claim and `GatePolicy.allowSelfReview` is `false`, THE Server SHALL respond with HTTP 403 and an error message stating that the submitter may not review their own evidence, per Requirement 2.
5. WHEN a verdict is submitted by an identity that submitted evidence on the same claim and `GatePolicy.allowSelfReview` is `true`, THE Server SHALL record the verdict with `selfReviewed: true` per Requirement 2 and respond with the updated claim state.
6. THE Server SHALL apply criteria 3–5 regardless of whether the acting identity is a human reviewer or an agent identity.

---

*End of requirements.*
