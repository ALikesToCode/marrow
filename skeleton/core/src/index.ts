export { ok, err, isOk, isErr } from './result';
export { validateAppDefinition, REQUIRED_LABEL_KEYS } from './validate-app-def';
export { applyEvent, replayLog, deriveClaimStatus, deriveJobStatus, EMPTY_STATE } from './replay';
export {
  createJob,
  createSeedJob,
  startRun,
  completeRun,
  submitClaim,
  recordCheckResult,
  changeCriterion,
  recordVerdict,
} from './commands';
export type { Result } from './result';

export type {
  IsoTimestamp,
  Id,
  ErrorCode,
  AppError,
  FieldType,
  FieldDescriptor,
  Evidence,
  CheckResult,
  Verdict,
  ClaimStatus,
  Claim,
  Criterion,
  CriterionInput,
  CriterionRule,
  JobStatus,
  JobSpec,
  JobState,
  GatePolicy,
  ClaimInput,
  AgentRunner,
  ActingIdentity,
  SeedClaim,
  SeedJob,
  SeedDefinition,
  CheckFn,
  Check,
  AppDefinition,
  ListEntry,
  StorageAdapter,
} from './types';

export type {
  JobEvent,
  SpecCreatedEvent,
  CriterionChangedEvent,
  AgentRunStartedEvent,
  AgentRunCompletedEvent,
  ClaimSubmittedEvent,
  CheckResultRecordedEvent,
  VerdictRecordedEvent,
  EventKind,
} from './events';

export { ScriptedRunner } from './scripted-runner';
export type { ScriptEntry } from './scripted-runner';
export { criterionNeedsClaim } from './agent-runner';
export { checkContractAuthor, isAgentIdentity, normaliseIdentity, sameIdentity } from './acting-rules';
export { isBlank, trimInvisible, withoutFormatCharacters } from './text';
export { isIsoDate } from './dates';
export { MAX_REASON_LENGTH, normaliseVerdictReason } from './verdict-reason';

export type { IdentityProvider, IdentityRequest } from './identity';
export { makeStaticIdentityProvider } from './identity';
