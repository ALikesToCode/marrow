import type { AppError } from './types';
import { ok, err } from './result';
import type { Result } from './result';
import { trimInvisible } from './text';

/** The longest reason a verdict may give, in characters, once trimmed. */
export const MAX_REASON_LENGTH = 1000;

/**
 * A verdict's reason as it is recorded, or why it may not be: without the whitespace and format
 * characters at either end (see `trimInvisible`), and null when nothing visible is left. A return
 * needs a reason of 1 to 1000 characters; an accept may give one of up to 1000.
 *
 * recordVerdict uses it to record the reason, and replay to refuse a stored verdict whose reason
 * the command would have refused.
 */
export function normaliseVerdictReason(
  decision: 'accept' | 'return',
  reason: unknown,
): Result<string | null, AppError> {
  if (reason !== null && typeof reason !== 'string') {
    return err({ code: 'VERDICT_REASON_INVALID', message: 'the reason must be text' });
  }
  const trimmed = reason === null ? '' : trimInvisible(reason);
  if (decision === 'return' && (trimmed.length < 1 || trimmed.length > MAX_REASON_LENGTH)) {
    return err({
      code: 'VERDICT_REASON_INVALID',
      message: `a reason between 1 and ${MAX_REASON_LENGTH} characters is required when returning a claim`,
    });
  }
  if (trimmed.length > MAX_REASON_LENGTH) {
    return err({
      code: 'VERDICT_REASON_INVALID',
      message: `reason must be ${MAX_REASON_LENGTH} characters or fewer`,
    });
  }
  return ok(trimmed === '' ? null : trimmed);
}
