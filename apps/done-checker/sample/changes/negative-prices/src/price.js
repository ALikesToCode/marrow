/** Formats an amount in cents as dollars: formatPrice(1250) is "$12.50", formatPrice(-1250) is "-$12.50". */
export function formatPrice(cents) {
  if (!Number.isInteger(cents)) throw new TypeError('cents must be a whole number');
  const sign = cents < 0 ? '-' : '';
  return `${sign}$${(cents / 100).toFixed(2)}`;
}
