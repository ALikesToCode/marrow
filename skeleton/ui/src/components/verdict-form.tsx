import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { fill } from '../format';
import { useLabels } from '../hooks/use-labels';
import type { Decision } from '../types';

/** The longest reason the server accepts. */
export const VERDICT_REASON_MAX = 1000;

export interface VerdictFormProps {
  /**
   * Records the verdict. The reason is trimmed, and null for an accept with no
   * reason. Throw to show an error; its message is shown to the reviewer.
   */
  onSubmit: (decision: Decision, reason: string | null) => Promise<void>;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'error'; message: string }
  | { kind: 'done' };

/**
 * Accept or return a claim. Returning needs a reason of 1 to 1000 characters;
 * accepting takes an optional one.
 */
export function VerdictForm({ onSubmit }: VerdictFormProps) {
  const labels = useLabels();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [reason, setReason] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const reasonId = useId();
  const hintId = useId();
  const counterId = useId();

  useEffect(() => {
    if (decision === 'return') reasonRef.current?.focus();
  }, [decision]);

  if (phase.kind === 'done') {
    return (
      <p className="marrow-verdict__status" role="status">
        {labels.verdictRecorded}
      </p>
    );
  }

  const trimmed = reason.trim();
  const missingReason = decision === 'return' && trimmed.length === 0;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (decision === null || missingReason || phase.kind === 'submitting') return;
    setPhase({ kind: 'submitting' });
    try {
      await onSubmit(decision, trimmed.length > 0 ? trimmed : null);
      setPhase({ kind: 'done' });
    } catch (error) {
      setPhase({
        kind: 'error',
        message:
          error instanceof Error && error.message
            ? error.message
            : 'The verdict was not recorded. Try again.',
      });
    }
  }

  return (
    <form className="marrow-verdict" onSubmit={handleSubmit} noValidate>
      <fieldset className="marrow-verdict__fieldset">
        <legend>{labels.verdictLegend}</legend>
        <div className="marrow-verdict__choices">
          <button
            type="button"
            className="marrow-button marrow-verdict__choice marrow-verdict__choice--accept"
            aria-pressed={decision === 'accept'}
            onClick={() => setDecision('accept')}
          >
            {labels.acceptButton}
          </button>
          <button
            type="button"
            className="marrow-button marrow-verdict__choice marrow-verdict__choice--return"
            aria-pressed={decision === 'return'}
            onClick={() => setDecision('return')}
          >
            {labels.returnButton}
          </button>
        </div>

        {decision !== null && (
          <div className="marrow-field marrow-verdict__reason">
            <label htmlFor={reasonId}>
              {decision === 'return' ? labels.returnReasonLabel : labels.acceptReasonLabel}
            </label>
            {decision === 'return' && (
              <p id={hintId} className="marrow-hint">
                {labels.returnReasonHint}
              </p>
            )}
            <textarea
              id={reasonId}
              ref={reasonRef}
              rows={3}
              value={reason}
              maxLength={VERDICT_REASON_MAX}
              required={decision === 'return'}
              aria-describedby={decision === 'return' ? `${hintId} ${counterId}` : counterId}
              onChange={(event) => setReason(event.target.value)}
            />
            <p id={counterId} className="marrow-verdict__counter">
              {fill(labels.reasonCounter, { count: reason.length, max: VERDICT_REASON_MAX })}
            </p>
          </div>
        )}

        {decision !== null && (
          <button
            type="submit"
            className="marrow-button marrow-button--primary"
            disabled={missingReason}
          >
            {decision === 'accept' ? labels.recordAcceptButton : labels.recordReturnButton}
          </button>
        )}

        <p className="marrow-verdict__status" role="status">
          {phase.kind === 'submitting' ? labels.recordingVerdict : ''}
        </p>
        {phase.kind === 'error' && (
          <p className="marrow-verdict__error" role="alert">
            {phase.message}
          </p>
        )}
      </fieldset>
    </form>
  );
}
