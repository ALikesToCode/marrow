import { useContext, useMemo } from 'react';
import { DEFAULT_LABELS, LabelsContext, type UiLabels } from '../components/labels-context';

export type Labels = UiLabels & Readonly<Record<string, string>>;

/** The labels in effect: the app's labels over the skeleton defaults. */
export function useLabels(): Labels {
  const labels = useContext(LabelsContext);
  return useMemo(() => ({ ...DEFAULT_LABELS, ...labels }), [labels]);
}
