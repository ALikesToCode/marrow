# Bugfix Requirements Document

## Introduction

A claim's `awaiting_review` status is derived by counting check results instead of matching them by check name. A log in which one expected check ran twice, and another expected check never ran, satisfies the count condition and the claim enters the review queue without complete proof. The recording path also accepts any check name, any number of times, so the corrupting events can be written in the first place. This weakens the Rule of Proof "checks can only reject" (a claim reaches review without all its checks passing) and the requirement that a claim is `awaiting_review` only after every registered check has run and passed.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN a claim's `checkResults` contains exactly as many results as the claim's `expectedChecks` list and every result passed, but a name in `expectedChecks` has no recorded result, THEN the system derives the claim's status as `awaiting_review` (matching by count, not by name).
1.2 WHEN a `check-result-recorded` event is appended whose `checkName` is not present in the claim's `expectedChecks` list, THEN the system accepts the event and records the result on the claim.
1.3 WHEN a `check-result-recorded` event is appended for a check name that already has a recorded result on that claim, THEN the system accepts the event and appends a duplicate result.
1.4 WHEN a `check-result-recorded` event is appended for a claim that already has a verdict or is retired, THEN the system accepts the event and appends the result.
1.5 WHEN a claim is submitted with an `expectedChecks` list that is empty or contains duplicate names, THEN the system accepts the claim-submitted event.

### Expected Behavior (Correct)

2.1 WHEN a claim's check results are evaluated, THEN the system SHALL derive `awaiting_review` only if every name in `expectedChecks` has a recorded result with that name and `passed: true`, and no recorded result has `passed: false`; matching SHALL be by name, never by count.
2.2 WHEN `recordCheckResult` is called with a check name not present in the claim's `expectedChecks`, THEN the system SHALL return a typed error with a new code `CHECK_NOT_EXPECTED` and SHALL NOT produce an event.
2.3 WHEN `recordCheckResult` is called for a check name that already has a recorded result on that claim, THEN the system SHALL return a typed error with a new code `CHECK_ALREADY_RECORDED` and SHALL NOT produce an event.
2.4 WHEN `recordCheckResult` is called for a claim that already has a verdict or is retired, THEN the system SHALL return a typed error and SHALL NOT produce an event.
2.5 WHEN `applyEvent` replays a `check-result-recorded` event whose check name is unexpected for the claim, already recorded, or whose claim already has a verdict or is retired, THEN the system SHALL return a typed error so that `replayLog` rejects the log.
2.6 WHEN `submitClaim` receives an `expectedChecks` list that is empty or contains duplicate names, THEN the system SHALL return a typed error and SHALL NOT produce an event.

### Unchanged Behavior (Regression Prevention)

3.1 WHEN every name in `expectedChecks` has exactly one passing result and no result failed, THEN the system SHALL CONTINUE TO derive the claim's status as `awaiting_review`.
3.2 WHEN any recorded result has `passed: false`, THEN the system SHALL CONTINUE TO derive the claim's status as `rejected_by_check`.
3.3 WHEN fewer than all expected names have recorded results (all passing so far), THEN the system SHALL CONTINUE TO derive the claim's status as `submitted`.
3.4 WHEN the claim's criterion wording no longer matches the claim's stored wording, THEN the system SHALL CONTINUE TO derive the claim's status as `retired` before any check-state consideration.
3.5 WHEN a verdict exists for the claim, THEN the system SHALL CONTINUE TO derive the claim's status as `accepted` or `returned` before any check-state consideration.
3.6 WHEN job status is derived, THEN the system SHALL CONTINUE TO require every criterion to have an accepted claim before `done`, to derive `done` from accepted claims only, and to derive `in_review` when any claim exists and the job is not `done`.
3.7 WHEN a verdict is recorded, all command guards (identity, role, self-review, reason length) and the append-only event log behaviour SHALL CONTINUE TO operate as before.
3.8 WHEN the record of check results is complete by name and the claim is `awaiting_review`, THEN the system SHALL CONTINUE TO allow a reviewer to record an accept or return verdict per the existing gate policy.
