import { useLabels } from '../hooks/use-labels';

/** A loading indicator with visible text. */
export function LoadingSpinner() {
  const labels = useLabels();
  return (
    <div className="marrow-spinner" role="status" aria-label={labels.loadingLabel}>
      <span className="marrow-spinner__icon" aria-hidden="true" />
      <span className="marrow-spinner__text">{labels.loadingLabel}</span>
    </div>
  );
}
