/**
 * Text that shows nothing on screen: whitespace, and the Unicode format characters (`\p{Cf}`),
 * such as the zero-width space, the zero-width joiner, the word joiner, the byte-order mark and the
 * direction marks. `String.prototype.trim` keeps most format characters, so a reason or an identity
 * of a zero-width space would pass a check that only trims.
 */

const INVISIBLE_EDGES = /^[\s\p{Cf}]+|[\s\p{Cf}]+$/gu;
const FORMAT_CHARACTERS = /\p{Cf}/gu;

/**
 * The text without the whitespace and format characters at either end. Format characters inside
 * it stay, since some belong there, such as the joiner inside an emoji.
 */
export function trimInvisible(text: string): string {
  return text.replace(INVISIBLE_EDGES, '');
}

/** True when nothing in the text shows: it is empty, or only whitespace and format characters. */
export function isBlank(text: string): boolean {
  return trimInvisible(text) === '';
}

/** The text with every format character taken out, inside it as well as at its ends. */
export function withoutFormatCharacters(text: string): string {
  return text.replace(FORMAT_CHARACTERS, '');
}
