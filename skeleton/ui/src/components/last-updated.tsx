import { formatClock } from '../format';
import { useLabels } from '../hooks/use-labels';

/** "Last updated: HH:MM:SS" for live data. */
export function LastUpdated({ at }: { at: Date }) {
  const labels = useLabels();
  return (
    <p className="marrow-last-updated">
      {labels.lastUpdatedLabel} <time dateTime={at.toISOString()}>{formatClock(at)}</time>
    </p>
  );
}
