// Same algorithm as the server (src/lib/text.ts slugify).
export function slugify(input: string, maxLength = 96): string {
  return String(input ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, maxLength).replace(/-+$/, '')
}

/**
 * TES-750: the slug a slug field generates from a title, in any script. Letters and digits of every script stay (with
 * their combining marks, NFC, lower-cased); Latin letters drop their diacritics (é → e), and the Latin letters that have
 * no ASCII form (ß, ø, đ) and everything else separate the parts with "-", so a Latin title gives what slugify gives.
 * The same function as the server's (src/lib/text.ts contentSlug); keep them identical.
 */
export function contentSlug(input: string, maxLength = 96): string {
  return String(input ?? '').normalize('NFKD').replace(/([\p{Script=Latin}\p{Script=Common}])\p{M}+/gu, '$1').normalize('NFC').toLowerCase()
    .replace(/[\p{Script=Latin}\u02b0-\u02ff]/gu, (c) => (c >= 'a' && c <= 'z' ? c : '-'))
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').replace(/(^|-)\p{M}+/gu, '$1').replace(/-+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '').replace(/-+$/, '')
}
