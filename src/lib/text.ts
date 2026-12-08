// Text helpers shared across the server: HTML escaping and slugs. No imports, so any module can use them.

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** Escape text for HTML element content and quoted attribute values. */
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c])

/** Slug of a text, uncapped: NFKD transliteration, lowercase, non-alphanumerics → "-", no dashes at either end. */
export const slugBase = (s: string): string =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/**
 * TES-744: what a slug field stores: letters of any script and digits (with their combining marks), in parts joined by
 * "-", "_" or "/". Stored NFC-normalized; the URL carries a non-ASCII slug percent-encoded.
 */
export const SLUG_RE = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[-_/][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*$/u

/** Slug capped at `maxLength`, without a dash left at the cut. */
export const slugify = (s: string, maxLength = 96): string => slugBase(s).slice(0, maxLength).replace(/-+$/, '')

/**
 * TES-750: the slug a slug field generates from a title, in any script. Letters and digits of every script stay (with
 * their combining marks, NFC, lower-cased); Latin letters drop their diacritics (é → e), and the Latin letters that have
 * no ASCII form (ß, ø, đ) and everything else separate the parts with "-", so a Latin title gives the slug slugBase gives.
 * The Studio has the same function (admin/src/lib/slug.ts contentSlug); keep them identical.
 */
export const contentSlugBase = (s: string): string =>
  s.normalize('NFKD').replace(/([\p{Script=Latin}\p{Script=Common}])\p{M}+/gu, '$1').normalize('NFC').toLowerCase()
    .replace(/[\p{Script=Latin}\u02b0-\u02ff]/gu, (c) => (c >= 'a' && c <= 'z' ? c : '-'))
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').replace(/(^|-)\p{M}+/gu, '$1').replace(/-+/g, '-').replace(/^-+|-+$/g, '')

/** TES-750: contentSlugBase capped at `maxLength` UTF-16 units (as a slug field counts), never inside a character. */
export const contentSlug = (s: string, maxLength = 96): string =>
  contentSlugBase(s).slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '').replace(/-+$/, '')
