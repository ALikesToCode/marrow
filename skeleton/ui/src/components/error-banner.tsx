import { useLabels } from '../hooks/use-labels';

export interface ErrorBannerProps {
  message: string;
  retry?: () => void;
}

/** An error message, and a button to try again when there is a retry. */
export function ErrorBanner({ message, retry }: ErrorBannerProps) {
  const labels = useLabels();
  return (
    <div className="marrow-error" role="alert">
      <p className="marrow-error__message">{message}</p>
      {retry && (
        <button type="button" className="marrow-button" onClick={retry}>
          {labels.tryAgainLabel}
        </button>
      )}
    </div>
  );
}
