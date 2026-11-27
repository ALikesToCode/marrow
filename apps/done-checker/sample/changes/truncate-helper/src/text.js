/**
 * Shortens text to at most max characters. Text that fits is returned unchanged; longer text is
 * cut and ends with "…", which counts towards max: truncate("Blue mug", 6) is "Blue …".
 */
export function truncate(text, max) {
  if (!Number.isInteger(max) || max < 1) throw new RangeError('max must be a whole number of at least 1');
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}
