// Public API of @marrow/ui: the shared review screens, their parts, the data
// hooks and the API client.

// Screens
export { JobList, type JobListProps } from './components/job-list';
export { JobDetail, type JobDetailProps } from './components/job-detail';
export { ReviewQueue, type ReviewQueueProps } from './components/review-queue';

// Parts of the screens
export { ClaimRow, type ClaimRowProps } from './components/claim-row';
export { VerdictForm, VERDICT_REASON_MAX, type VerdictFormProps } from './components/verdict-form';
export { StatusBadge, statusText, type BadgeStatus } from './components/status-badge';
export {
  ActingAsBar,
  ACTING_AS_DISCLAIMER,
  type ActingAsBarProps,
} from './components/acting-as-bar';
export { EvidenceSlot, type EvidenceSlotProps } from './components/evidence-slot';
export { LoadingSpinner } from './components/loading-spinner';
export { ErrorBanner, type ErrorBannerProps } from './components/error-banner';
export { LastUpdated } from './components/last-updated';

// Labels
export {
  DEFAULT_LABELS,
  LabelsContext,
  LabelsProvider,
  type LabelsProviderProps,
  type UiLabelKey,
  type UiLabels,
} from './components/labels-context';
export { useLabels, type Labels } from './hooks/use-labels';

// Acting identity
export {
  createActingAsStore,
  DEFAULT_ACTING_AS_STORAGE_KEY,
  useActingAs,
  type ActingAsStore,
  type ActingAsStoreOptions,
} from './hooks/use-acting-as';

// Data hooks
export {
  useJobs,
  loadAllJobs,
  loadJobRows,
  JOB_LIST_POLL_MS,
  type UseJobsOptions,
} from './hooks/use-jobs';
export { useJob, JOB_DETAIL_POLL_MS, type UseJobOptions } from './hooks/use-job';
export {
  useReviewQueue,
  REVIEW_QUEUE_POLL_MS,
  type UseReviewQueueOptions,
} from './hooks/use-review-queue';

// API client
export {
  ACTING_IDENTITY_HEADER,
  ACTING_ROLE_HEADER,
  ApiError,
  createApiClient,
  type ApiClient,
  type ApiClientConfig,
  type ApiErrorCode,
  type ChangeCriterionResponse,
  type ClientErrorCode,
  type CreateJobInput,
  type CreateJobResponse,
  type RequestOptions,
  type SubmitClaimResponse,
  type VerdictInput,
} from './api-client';

// Helpers
export { buildReviewQueue, criterionStatus, type CriterionStatus } from './derive';
export { claimAnchorId, defaultClaimHref, defaultJobHref } from './format';

// Types
export type * from './types';
