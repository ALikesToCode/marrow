import { describe, expect, it } from 'vitest';
import * as ui from '../src/index';

describe('@marrow/ui entry', () => {
  it('exports the screens, hooks and client', () => {
    for (const name of [
      'JobList',
      'JobDetail',
      'ReviewQueue',
      'ClaimRow',
      'VerdictForm',
      'StatusBadge',
      'ActingAsBar',
      'EvidenceSlot',
      'LoadingSpinner',
      'ErrorBanner',
      'LastUpdated',
      'LabelsProvider',
      'useLabels',
      'createActingAsStore',
      'useActingAs',
      'useJobs',
      'useJob',
      'useReviewQueue',
      'createApiClient',
      'ApiError',
    ] as const) {
      expect(typeof ui[name], name).toBe('function');
    }
  });
});
