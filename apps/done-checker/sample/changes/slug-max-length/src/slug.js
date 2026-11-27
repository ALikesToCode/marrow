/**
 * Turns a product title into a URL slug: slugify("Blue Mug, Large") is "blue-mug-large".
 * With { maxLength }, the slug is cut to at most that many characters and never ends in a hyphen.
 */
export function slugify(title, { maxLength } = {}) {
  let slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (maxLength !== undefined && slug.length > maxLength) {
    slug = slug.slice(0, maxLength).replace(/-+$/g, '');
  }
  return slug;
}
