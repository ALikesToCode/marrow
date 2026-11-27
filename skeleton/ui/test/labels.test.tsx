import { REQUIRED_LABEL_KEYS } from '@marrow/core';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LABELS, LabelsProvider } from '../src/components/labels-context';
import { fill, labelFor } from '../src/format';
import { useLabels } from '../src/hooks/use-labels';

describe('labels', () => {
  it('has a default for every label key core requires', () => {
    for (const key of REQUIRED_LABEL_KEYS) {
      expect(DEFAULT_LABELS).toHaveProperty(key);
    }
  });

  it('returns the defaults without a provider', () => {
    const { result } = renderHook(() => useLabels());
    expect(result.current.reviewQueueTitle).toBe('Review queue');
  });

  it("lays the app's labels over the defaults", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <LabelsProvider labels={{ reviewQueueTitle: 'Waiting for you', 'field.dueDate': 'Due date' }}>
        {children}
      </LabelsProvider>
    );
    const { result } = renderHook(() => useLabels(), { wrapper });
    expect(result.current.reviewQueueTitle).toBe('Waiting for you');
    expect(result.current.jobListTitle).toBe('Jobs');
    expect(labelFor(result.current, 'field', 'dueDate')).toBe('Due date');
    expect(labelFor(result.current, 'field', 'pages')).toBe('pages');
  });

  it('fills placeholders and leaves unknown ones alone', () => {
    expect(fill('{count} of {max} characters', { count: 3, max: 1000 })).toBe(
      '3 of 1000 characters',
    );
    expect(fill('Claim {id} {other}', { id: 'c1' })).toBe('Claim c1 {other}');
  });
});
