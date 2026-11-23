# Requirements Document

## Introduction

The Marrow skeleton is a shared foundation for AI agent jobs that must be proven before they count
as done. It consists of three packages: `@marrow/core` (pure business logic and state machine),
`@marrow/server` (Hono HTTP API), and `@marrow/ui` (shared React screens). Both applications built
on the skeleton — `vetting-desk` and `done-checker` — depend on these three packages and supply
their own definitions on top. Requirements in this document apply to the skeleton only; nothing here
is specific to either application.

## Glossary

- **Job**: A unit of work that moves through the five lifecycle steps from Spec to done.
- **Criterion**: A single acceptance criterion attached to a job's spec. A job has one or more criteria.
- **Evidence**: Material submitted by an agent to support a claim that a criterion is met.
- **Claim**: An assertion by an agent that a specific criterion is satisfied, with attached evidence.
- **Check**: A mechanical, automated test applied to evidence. Checks can only reject; passing all checks does not approve a claim.
- **Verdict**: A human reviewer's decision to accept or return a claim, always accompanied by a reason when the claim is returned.
- **Review Gate**: The step at which a human reviewer inspects claims and records verdicts.
- **Event Log**: The append-only sequence of domain events that represents the complete history of a job. Current job state is derived by replaying the log.
- **State Machine**: The component in `@marrow/core` that enforces the legal transitions between job lifecycle steps.
- **AgentRunner**: The interface defined in `@marrow/core` that an app-supplied agent implements to perform work and submit claims.
- **Storage Interface**: The abstract interface in `@marrow/core` that all persistence operations go through. Concrete adapters are supplied outside core.
- **Gate Policy**: An app-supplied object that specifies who may record a verdict and whether self-review is permitted.
- **Core**: The `@marrow/core` package. Imports nothing outside itself.
- **Server**: The `@marrow/server` package. Imports Core; never imports an app.
- **UI**: The `@marrow/ui` package. Imports Core; never imports an app.
- **Scripted Runner**: An `AgentRunner` implementation that produces deterministic, fabricated evidence from a script without calling an external model API.
- **Seed Data**: A fixed set of sample jobs an app registers so the system starts in a demonstrable state.

---

## Requirements

### Requirement 1: Job Lifecycle State Machine

**User Story:** As a developer building an app on the skeleton, I want the skeleton to enforce the five-step job lifecycle, so that jobs always progress through Spec → Agent Run → Claim → Checks → Review Gate in the correct order and cannot skip or reverse steps.

#### Acceptance Criteria

1. THE State_Machine SHALL define exactly five lifecycle steps for every job: Spec, Agent_Run, Claim, Checks, and Review_Gate, in that order.
2. IF a requested transition would skip a step, move to a previous step, or move out of sequence from the current step, THEN THE State_Machine SHALL reject the transition and return a typed error result without throwing.
3. WHEN every criterion on a job has an accepted verdict recorded in the job's Event_Log, THE State_Machine SHALL record a done event and mark the job as done.
4. WHEN a job is returned at the Review_Gate step, THE State_Machine SHALL record a return event on the job's Event_Log and accept a subsequent transition back to the Agent_Run step.
5. IF a transition is attempted on a job that does not exist or on a job whose Event_Log already contains a done event, THEN THE State_Machine SHALL return a typed error result without throwing.
6. THE State_Machine SHALL represent job state as a value derived from replaying the job's Event_Log, never as mutable in-memory state.

---

### Requirement 2: Rule of Proof — Independent Review [PBT]

**User Story:** As a programme officer or developer, I want the skeleton to prevent the submitter of evidence from also approving it, so that evidence cannot prove itself.

#### Acceptance Criteria

1. THE State_Machine SHALL record the identity of the agent or person who submitted each piece of Evidence as part of the Event_Log.
2. WHEN a reviewer attempts to record a Verdict on a Claim, THE State_Machine SHALL reject the Verdict if the reviewer identity matches the identity that submitted any Evidence attached to that Claim.
3. IF the reviewer identity matches the Evidence submitter identity, THEN THE State_Machine SHALL return a typed error result identifying the conflicting identities without throwing an exception, leaving the Event_Log unchanged.
4. WHEN a reviewer attempts to record a Verdict on a Claim, THE State_Machine SHALL reject the Verdict if the reviewer identity is absent or empty.

---

### Requirement 3: Rule of Proof — Checks Can Only Reject [PBT]

**User Story:** As a programme officer or developer, I want passing all checks to place a claim in the review queue but not approve it, so that human review is always required.

#### Acceptance Criteria

1. WHEN all Checks for a Claim pass, THE State_Machine SHALL transition the Claim to the `awaiting_review` state.
2. WHEN all Checks for a Claim pass, THE State_Machine SHALL NOT assign the Claim an `accepted` status.
3. IF a Verdict of `accept` is submitted for a Claim and the reviewer identity field is absent or empty, THEN THE State_Machine SHALL return a typed error result and SHALL NOT record the Verdict.
4. IF a Verdict of `accept` is submitted for a Claim that is not in the `awaiting_review` state, THEN THE State_Machine SHALL return a typed error result and SHALL NOT transition the Claim to `accepted`.

---

### Requirement 4: Rule of Proof — All Criteria Must Be Accepted [PBT]

**User Story:** As a programme officer or developer, I want a job to be marked done only when every criterion has accepted evidence, so that partial proof cannot close a job.

#### Acceptance Criteria

1. THE State_Machine SHALL track the accepted/unaccepted status of every Criterion independently, such that each Criterion's status can be evaluated without reference to any other Criterion's status.
2. WHEN a Verdict of "accept" is recorded for a Claim, THE State_Machine SHALL mark exactly the one Criterion covered by that Claim as accepted and leave all other Criteria statuses unchanged.
3. WHILE one or more Criteria in a job have no accepted Claim, THE State_Machine SHALL keep the job in a non-done state, regardless of how many other Criteria have accepted Claims.
4. WHEN every Criterion in a job has at least one accepted Claim, THE State_Machine SHALL transition the job to done status in the same operation that records the final accepting Verdict.
5. IF a job has zero Criteria, THEN THE State_Machine SHALL keep the job in a non-done state.

---

### Requirement 5: Rule of Proof — Criterion Change Retires Evidence [PBT]

**User Story:** As a programme officer or developer, I want any change to a criterion's wording to invalidate all previously submitted evidence for that criterion, so that proof of one wording cannot stand for a different wording.

#### Acceptance Criteria

1. WHEN the wording of a Criterion is changed, THE State_Machine SHALL record a criterion-changed event in the Event_Log containing the criterion identifier, the previous wording, and the new wording.
2. WHEN a criterion-changed event is replayed, THE State_Machine SHALL mark all Evidence records whose criterion identifier and wording match the previous wording as retired, regardless of their prior check or review status.
3. WHILE a Criterion has no Evidence with accepted status under its current wording, THE State_Machine SHALL treat that Criterion as unsatisfied.
4. WHEN a Criterion has retired Evidence and no accepted Evidence under its current wording, THE State_Machine SHALL accept submission of a new Claim with new Evidence referencing the current wording.
5. IF a Claim references a wording that does not exactly match the Criterion's current wording, THEN THE State_Machine SHALL reject the Claim with an error indicating a wording mismatch.

---

### Requirement 6: Rule of Proof — Append-Only Record [PBT]

**User Story:** As a programme officer or developer, I want the event log to be strictly append-only, so that the complete history of a job is always preserved and nothing can be retroactively altered.

#### Acceptance Criteria

1. THE Event_Log SHALL accept only append operations; it SHALL provide no update or delete operation for any event already written to the log.
2. IF a component attempts to mutate or delete a past event, THEN THE Storage_Interface SHALL return a typed error without throwing.
3. THE State_Machine SHALL derive all current job state exclusively by replaying events from the Event_Log in the order they were appended, from first to last.
4. THE Event_Log SHALL record events for each of the following occurrences: spec created, criterion text changed, agent run started, agent run completed, claim submitted, check result recorded, evidence retired (triggered by a criterion text change), verdict accepted (with no required reason), verdict returned (with a non-empty reason), and job completed.

---

### Requirement 7: Rule of Proof — Returned Claim Carries Reason [PBT]

**User Story:** As an agent or person resubmitting work, I want a returned claim to carry the reviewer's reason, so that the next attempt can address the specific problem identified.

#### Acceptance Criteria

1. WHEN a reviewer records a Verdict of "return" for a Claim, THE State_Machine SHALL require a reason string of between 1 and 1000 characters as part of that Verdict.
2. IF a "return" Verdict is submitted without a reason string, or with a reason string that is empty or exceeds 1000 characters, THEN THE State_Machine SHALL return a `ValidationError` typed result without throwing.
3. WHEN a Claim is returned, THE State_Machine SHALL record the reason in the Event_Log as part of the verdict event.
4. WHEN a "return" Verdict is recorded, THE State_Machine SHALL set the Claim's state to "returned" and SHALL NOT accept further Verdicts against that Claim.
5. WHEN a Claim is in "returned" state, THE State_Machine SHALL allow the agent or a person to submit a new Claim with new Evidence for the same Criterion.

---

### Requirement 8: Application Definition Interface

**User Story:** As a developer building an app on the skeleton, I want to supply a small, typed definition that the skeleton reads to configure the app's behaviour, so that both apps can share all skeleton infrastructure while differing in their domain logic.

#### Acceptance Criteria

1. THE Core SHALL export a typed `AppDefinition` interface that an app populates and passes to the skeleton at initialisation time, before any job is created or processed.
2. THE `AppDefinition` interface SHALL include a spec shape comprising one or more named field descriptors, where each descriptor declares the field's name and its value type (string, number, boolean, or date), so the skeleton can validate a submitted task spec without knowing domain details.
3. THE `AppDefinition` interface SHALL include an `AgentRunner` field typed to the Core-defined `AgentRunner` interface; the `AgentRunner` interface SHALL declare a single function that accepts a read-only job snapshot and returns either a list of Claims or an error result, with no import from any module outside Core.
4. WHEN a Claim is submitted, THE Core SHALL invoke every Check function registered for that Claim's evidence kind in `AppDefinition`; each `Check` function SHALL accept the Claim's evidence value and the job snapshot, and SHALL return either a passing result or a failing result that carries a non-empty reason string.
5. THE `AppDefinition` interface SHALL include a `GatePolicy` object with an `allowedRoles` field listing one or more role identifiers that may record a Verdict, and a boolean `allowSelfReview` field that defaults to `false`; IF `allowSelfReview` is `false`, THEN THE Core SHALL reject a Verdict recorded by the same identity that submitted the evidence under review.
6. THE `AppDefinition` interface SHALL include a `labels` object supplying, at minimum, a string value for each label key that Core documents as required; IF the `labels` object omits a required key, THEN THE Core SHALL report an error at initialisation time and SHALL NOT proceed to accept jobs.

---

### Requirement 9: AgentRunner Interface

**User Story:** As a developer building an app on the skeleton, I want the skeleton to define an `AgentRunner` interface that my app implements, so that core remains independent of any model SDK or external API.

#### Acceptance Criteria

1. THE Core SHALL export an `AgentRunner` interface with a `run` method that accepts a job spec and a list of criteria, and returns a list of Claims where each Claim references a criterion by its identifier and includes at least one Evidence item.
2. THE Core SHALL NOT import any module from outside its own package boundary, including model SDKs, HTTP clients, external API modules, and Node.js built-in modules.
3. WHEN an app-supplied `AgentRunner` returns a list of Claims, THE Server SHALL pass those Claims into Core using Core's public intake function, without Core invoking the runner directly.
4. IF an app-supplied `AgentRunner` returns a result containing zero Claims, THEN THE Server SHALL reject the submission and return an error indicating that at least one Claim is required.
5. THE Core SHALL accept an ID value and a timestamp as explicit parameters on every function that creates a new record; Core SHALL NOT read from `Date.now()`, `crypto.randomUUID()`, `Math.random()`, or any equivalent environment API.

---

### Requirement 10: Append-Only Event Log — Event Types and Structure

**User Story:** As a developer, I want the event log to define a typed event for every domain occurrence, so that state can be fully reconstructed from the log without additional storage.

#### Acceptance Criteria

1. THE Core SHALL define a discriminated union type covering all legal event kinds: `spec-created`, `criterion-changed`, `agent-run-started`, `agent-run-completed`, `claim-submitted`, `check-result-recorded`, `verdict-recorded`.
2. WHEN an event is appended to the Event_Log, THE Core SHALL include a caller-supplied timestamp and a caller-supplied ID in every event record, where the timestamp is an ISO 8601 UTC string and the ID is a non-empty string unique within the log.
3. THE Core SHALL export a pure `applyEvent` function that takes a job state value and an event and returns a new job state value without mutating the input.
4. IF an event's `kind` field does not match any member of the discriminated union, THEN THE Core SHALL return an error result from `applyEvent` without modifying the job state.
5. THE Core SHALL export a pure `replayLog` function that takes an ordered array of events and returns the current job state by applying each event in array order from index 0 to the last index.
6. IF `replayLog` encounters an event that `applyEvent` would reject, THEN THE Core SHALL return an error result identifying the index and event kind of the first failing event without applying any subsequent events.

---

### Requirement 11: Storage Interface

**User Story:** As a developer, I want all persistence operations to go through an abstract storage interface, so that core logic is independent of the runtime environment and tests can use an in-memory adapter.

#### Acceptance Criteria

1. THE Core SHALL export a `StorageAdapter` interface with four operations: append a single event for a given job ID, read the ordered list of all events for a given job ID, list the IDs and creation timestamps of all jobs, and read the ordered event list for a single job ID; each operation SHALL return a discriminated-union result type with a success variant carrying the return value and a failure variant carrying an error description string.
2. THE Core SHALL NOT import SQLite, Cloudflare D1, or any other concrete storage library.
3. WHERE the in-memory adapter is used, THE Storage_Interface SHALL keep all job event lists in a plain JavaScript object held in the same process memory, with no writes to disk or external services.
4. WHERE the SQLite adapter is used, THE Storage_Interface SHALL persist each appended event as a row containing the job ID, a sequence number, the event type, and the serialised event payload to a local SQLite database file.
5. WHERE the Cloudflare D1 adapter is used, THE Storage_Interface SHALL persist event rows with the same columns as the SQLite adapter to a D1 database.
6. IF a `StorageAdapter` method call fails for any reason, THEN THE Storage_Interface SHALL return the failure variant of the result type to the caller, with an error description string, without throwing an exception.

---

### Requirement 12: HTTP API

**User Story:** As a developer building an app on the skeleton, I want a Hono-based HTTP API that exposes all skeleton operations, so that both Node and Cloudflare Workers can serve the same handlers without modification.

#### Acceptance Criteria

1. THE Server SHALL export a Hono application as a named export from `@marrow/server` that runs without modification on Node 22 and on Cloudflare Workers, verified by executing the same handler module in both runtimes and receiving identical responses.
2. WHEN a request arrives to create a job, THE Server SHALL validate the request body against the `AppDefinition`'s spec shape and, if valid, persist the job and respond with the new job's identifier and a `pending` status.
3. IF a request to create a job contains a body that does not conform to the `AppDefinition`'s spec shape, THEN THE Server SHALL respond with HTTP 400 and an error message indicating which field failed validation and what the expected format is.
4. WHEN a request arrives to start an agent run for a job, THE Server SHALL invoke the `AgentRunner` with the job's spec and respond with the job identifier and an `in_progress` status.
5. IF a request to start an agent run references a job that is not in `pending` state, THEN THE Server SHALL respond with HTTP 409 and an error message indicating the current state of the job and that the agent run cannot be started.
6. WHEN a request arrives to submit a Claim with Evidence for a Criterion, THE Server SHALL append the Claim event to the job's Event_Log and respond with the Claim identifier and the updated job state.
7. WHEN a request arrives to record a Check result against a Claim, THE Server SHALL append the Check_Result event to the job's Event_Log and respond with the updated job state.
8. WHEN a request arrives to submit a Verdict for a Claim, THE Server SHALL accept a reviewer identity string of 1–256 characters, a decision of exactly `"accept"` or `"return"`, and a non-empty reason string of 1–1024 characters, append the Verdict event to the Event_Log, and respond with the updated job state.
9. IF a request to submit a Verdict references a Claim whose evidence was submitted by the same identity as the reviewer and the `AppDefinition`'s gate policy prohibits self-review, THEN THE Server SHALL respond with HTTP 403 and an error message indicating that self-review is not permitted.
10. IF a request references a job, Claim, or Criterion identifier that does not exist, THEN THE Server SHALL respond with HTTP 404 and an error message indicating which identifier was not found.
11. IF a request violates any other Rule_of_Proof (such as re-opening an accepted Criterion or submitting evidence for a retired Criterion), THEN THE Server SHALL respond with HTTP 409 and an error message describing which rule was violated and what action the caller should take instead.
12. WHEN a request arrives to query the current state of a job, THE Server SHALL respond with the full state derived by replaying the job's Event_Log, including the status of each Criterion, each Claim, each Check_Result, and each Verdict.
13. THE Server SHALL accept a `StorageAdapter` instance and an `AppDefinition` as arguments to its factory function and SHALL NOT read storage configuration or app config from the environment or module scope.

---

### Requirement 13: Job List Screen

**User Story:** As a programme officer or developer, I want a job list screen that shows all jobs and their current status, so that I can see the state of the work at a glance.

#### Acceptance Criteria

1. THE Job_List_Screen SHALL display every job returned by the Server, showing at minimum the job ID, the spec title, and the current lifecycle step, where the lifecycle step is one of: spec, agent_run, claim, checks, or review.
2. WHEN a job's status changes on the Server, THE Job_List_Screen SHALL reflect the updated status within 30 seconds without user-initiated navigation.
3. THE Job_List_Screen SHALL be keyboard-reachable; every interactive element SHALL be reachable via Tab key, activatable via Enter or Space, and SHALL not require a mouse or pointer device.
4. THE Job_List_Screen SHALL display visible focus indicators on all interactive elements that meet the WCAG 2.2 AA minimum focus indicator requirements (2.4.11): a focus indicator area of at least the perimeter of the component times 2 CSS pixels, with a contrast ratio of at least 3:1 between focused and unfocused states.
5. THE Job_List_Screen SHALL convey job status through text or iconography with a text label, not through colour alone.

---

### Requirement 14: Job Detail Screen

**User Story:** As a programme officer or developer, I want a job detail screen that shows criteria, evidence, check results, and verdict controls for a single job, so that I can review a job completely from one screen.

#### Acceptance Criteria

1. THE Job_Detail_Screen SHALL display each Criterion for the job alongside its current status, where status is one of: pending (no evidence submitted), checks passed (all checks passed and awaiting review), accepted (reviewer accepted), or returned (reviewer returned).
2. THE Job_Detail_Screen SHALL display the Evidence submitted for each Claim, including the name or identifier of the submitter and the date and time of submission.
3. THE Job_Detail_Screen SHALL display each Check result (pass or fail) for each submitted Claim.
4. IF a Claim has passed all Checks and no verdict has been recorded for it, THEN THE Job_Detail_Screen SHALL display accept and return verdict controls for that Claim.
5. WHEN a reviewer submits a "return" verdict, THE Job_Detail_Screen SHALL require a non-empty reason of no more than 1000 characters before accepting the submission.
6. THE Job_Detail_Screen SHALL display the overall job status (in progress or done) in the job header, where done requires every Criterion to have an accepted Claim.
7. IF a Criterion has no submitted Claim, THEN THE Job_Detail_Screen SHALL display that Criterion in pending status with no Check results and no verdict controls.
8. THE Job_Detail_Screen SHALL be keyboard-reachable, with visible focus indicators meeting WCAG 2.2 AA, and all status and verdict information conveyed by text label, not by colour alone.

---

### Requirement 15: Review Queue Screen

**User Story:** As a programme officer or developer acting as a reviewer, I want a review queue screen that shows only jobs awaiting review, so that I can focus on work that needs my attention without scanning through completed or in-progress jobs.

#### Acceptance Criteria

1. THE Review_Queue_Screen SHALL display only jobs that have at least one Claim where all associated Checks have passed and no Verdict has been recorded for that Claim.
2. WHEN a Verdict is recorded for a Claim, THE Review_Queue_Screen SHALL remove that job from the queue if no other Claims on that job remain unreviewed, within 2 seconds of the Verdict being submitted.
3. WHEN the Review_Queue_Screen contains no qualifying jobs, THE Review_Queue_Screen SHALL display a text message indicating the queue is empty.
4. THE Review_Queue_Screen SHALL display, for each queued job, at minimum: the job identifier, the criterion text, and the number of unreviewed Claims awaiting a Verdict.
5. THE Review_Queue_Screen SHALL be keyboard-reachable, with all interactive elements operable via keyboard alone, visible focus indicators on every focusable element, and all job and Claim status conveyed by visible text in addition to any colour cue.
6. THE Review_Queue_Screen SHALL meet WCAG 2.2 AA contrast requirements for all text and interactive elements.

---

### Requirement 16: Scripted Demo AgentRunner Interface

**User Story:** As a demo presenter, I want a scripted runner interface that any app can implement to produce realistic but fabricated evidence with no API key, so that demos and tests run without external dependencies or cost.

#### Acceptance Criteria

1. THE Core SHALL export a `ScriptedRunner` base type that extends `AgentRunner` and accepts a fixed script: a mapping from criterion identifiers to pre-written Evidence values, where criterion identifiers are non-empty strings and each script contains at least one entry.
2. WHEN a `ScriptedRunner` is invoked with a criterion identifier present in its script, THE Core SHALL return the corresponding pre-written Evidence value without making any network call.
3. IF a `ScriptedRunner` is invoked with a criterion identifier that is absent from its script, THEN THE Core SHALL return a typed error result indicating the criterion identifier was not found, without throwing an exception.
4. THE Core SHALL allow a `ScriptedRunner` script to include Evidence values that are intentionally invalid, so that the app's Checks will reject them and demonstrate the rejection path.
5. WHEN the Server invokes an `AgentRunner`, THE Server SHALL accept any value that satisfies the `AgentRunner` interface, including a `ScriptedRunner`, without requiring changes to the Server invocation code.

---

### Requirement 17: Seed Data and Reset

**User Story:** As a demo presenter, I want the skeleton to provide a mechanism for registering seed jobs and resetting them, so that each app can start in a demonstrable state and recover from demo mistakes.

#### Acceptance Criteria

1. THE Core SHALL export a `SeedDefinition` type that an app uses to declare a list of at most 20 sample jobs, each with a spec, criteria, and optionally pre-created Claims and Check results.
2. WHEN a reset request is received, THE Server SHALL delete all current job data, replay the seed events to restore the original sample state, and respond with a success status once restoration is complete; IF the reset fails, THEN THE Server SHALL respond with an error message indicating the failure reason and leave the previous state intact.
3. THE Core SHALL require that a valid `SeedDefinition` contains at least one sample job with a Claim whose Evidence causes at least one Check to return a rejected result.
4. IF the `AppDefinition` passed at startup contains a `SeedDefinition` that is missing required fields, THEN THE Server SHALL fail to start and report an error message identifying the missing fields.
5. THE Server SHALL use only the `SeedDefinition` supplied in the `AppDefinition` passed at startup as the source of sample data, with no sample data for any specific app present in the skeleton packages.

---

### Requirement 18: Core Package Constraints [PBT]

**User Story:** As a developer, I want `@marrow/core` to have no runtime dependencies and no platform-specific imports, so that it runs unchanged in any JavaScript runtime.

#### Acceptance Criteria

1. THE Core SHALL declare no runtime dependencies in its `package.json`; all dependencies SHALL be `devDependencies` or `peerDependencies`.
2. THE Core SHALL contain no static `import` declaration or dynamic `import()` expression that references a Node.js built-in module (any specifier that is a bare name without a slash, prefixed with `node:`, or listed as a Node.js built-in such as `fs`, `path`, `crypto`, `http`, `os`, `stream`, `buffer`, `url`, `net`, `tls`, `child_process`, or `worker_threads`), Hono, React, or any Cloudflare-specific module (any specifier beginning with `cloudflare:` or `@cloudflare/`).
3. THE Core SHALL implement all state transitions as pure functions: functions whose parameters and return values are limited to primitives, plain objects, arrays, and `null` or `undefined`, and that produce no observable side effects (no mutation of arguments, no I/O, no module-level state changes).
4. THE Core SHALL return all domain errors — errors arising from invalid inputs, rule violations, or business-logic failures — as typed result values using a discriminated union with an `ok` field; Core SHALL NOT throw for these cases. Programming errors (violations of function preconditions such as passing `null` to a parameter typed as non-nullable) MAY be thrown.
5. WHEN a time value is needed inside Core, THE Core SHALL require the caller to pass the value in; Core SHALL NOT call `Date.now()` or `new Date()` internally.
6. WHEN an ID value is needed inside Core, THE Core SHALL require the caller to pass the value in; Core SHALL NOT call `crypto.randomUUID()` or any equivalent internally.
