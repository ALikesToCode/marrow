---
inclusion: always
---

# Product

Marrow is a guard that people put on AI agent work: a done contract the person writes, evidence the
agent must supply, checks the agent cannot influence, and a gate only a person can open. It is a
skeleton for agent jobs that must be proven before they count as done. It is an entry
for Kiroween 2026 in the Skeleton Crew category, so the skeleton has to stay lean and two different
applications have to be built on it.

## The problem

Agents report work as done without proof. A coding agent says the tests pass when it never ran them.
A document agent says a report meets its checklist and quotes a passage the report does not contain.
The person responsible finds out later, or never.

## Position

Marrow is about control and oversight of agents, not about letting agents do more alone. The person
sets the contract, sees every claim and its evidence, and makes the final decision. In wording,
screens and documentation, describe what the person can check and decide. Never describe Marrow as
making agents autonomous or as removing the reviewer.

## What every Marrow app does

A job moves through five steps, in order:

1. **Spec.** A person writes the task and its acceptance criteria.
2. **Agent run.** An agent does the work, or assesses someone else's work.
3. **Claim.** The agent claims each criterion is met and attaches evidence.
4. **Checks.** The app runs mechanical checks on the evidence.
5. **Review gate.** A person accepts or returns each claim, with a reason. Only then is the job done.

## Rules of proof

These hold in every app and are the reason the skeleton exists. Do not weaken them.

- Evidence never proves itself. Someone other than whoever submitted it must accept it.
- Checks can only reject. Passing every check earns a place in the review queue, nothing more.
- A job is done only when every criterion has accepted evidence.
- Changing a criterion retires the evidence given for it. Proof of one wording is not proof of another.
- The record is append-only. Evidence, check results and verdicts are never edited or deleted.
- A returned claim carries the reviewer's reason, and the agent or a person can try again.

## What an app supplies

An app is a small definition on top of the skeleton:

- the shape of its task spec and criteria
- an agent runner
- its evidence kinds and their checks
- its gate policy (who may review, whether self-review is allowed)
- its wording and sample data

Everything else comes from the skeleton: the state machine, the rules above, storage, the HTTP API
and the review screens.

## The two apps

**Vetting desk** (`apps/vetting-desk`). A programme officer in a government education programme vets
deliverables such as training modules and monthly reports. The agent reads a deliverable against its
checklist and claims each criterion with quoted passages. Checks confirm that each quote appears in
the document, that required sections exist, and that dates and counts match the spec. The officer
approves or returns it with reasons. All sample data is invented. Never use real programme documents,
real names or personal data.

**Done-checker** (`apps/done-checker`). A developer checks a coding agent's "done" claim. A CLI
re-runs the test and build commands named in the task, checks that the diff touches the files the
task named, and submits the results as evidence. It also runs as a Kiro hook and as an MCP server, so
a coding agent can fetch its task and submit evidence but cannot review it.

## Who it is for

Programme officers who sign off other people's deliverables, and developers who hand tasks to coding
agents. Both must be able to use their app without reading documentation.

## Demo needs

- Each app ships a scripted demo agent, so it runs with no API key and no cost.
- Each app has seeded sample jobs and a way to reset them.
- At least one sample job in each app contains a false claim that a check catches.
