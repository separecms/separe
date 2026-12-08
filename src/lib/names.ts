// Id and name formats shared by validation across the server (one definition per documented format).
// No imports, so any module can use them. The Studio-bundled modules (src/i18n/permalinks.ts, src/schema/fields/shared/)
// keep their own copies: the Docker studio stage copies only those folders.

/** Document ids: letters, digits, "_" and "-", up to 128 characters, optional "drafts." prefix. */
export const DOC_ID = /^(drafts\.)?[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/
/** A document id without the "drafts." prefix; also a safe path segment. */
export const BASE_DOC_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/
/** Is this a draft id (`drafts.<id>`)? */
export const isDraftId = (id: string) => id.startsWith('drafts.')
/** The published id of a document id: without the `drafts.` prefix. */
export const baseOf = (id: string) => id.replace(/^drafts\./, '')
/** The draft id of a document id. */
export const draftOf = (id: string) => `drafts.${baseOf(id)}`
/** Dataset names: lowercase letters, digits, "-" and "_", up to 64 characters. */
export const DATASET_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
/** Project ids accepted from files and remote targets (same alphabet as dataset names). */
export const PROJECT_ID = DATASET_NAME
/** Field, fieldset, layout and item names. */
export const FIELD_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
/** GROQ identifiers: attribute and parameter names (seo, _id, limit). */
export const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Dotted identifiers: document `_type` values (separe.imageAsset) and field paths (seo.title). */
export const DOTTED_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/
/** Locale and language ids: a 2-3 letter language code, then optional "-" or "_" parts (en, sk, pt-BR, pt_BR, zh-Hant-TW). The Studio-bundled src/i18n/permalinks.ts keeps its copy (LANGUAGE_ID_RE). */
export const LOCALE_ID = /^[a-z]{2,3}([-_][A-Za-z0-9]{2,8})*$/
/**
 * Loose email address check: local@domain.tld without spaces. TES-509: no control characters either (U+0000 cannot be
 * stored on Postgres: a lookup with it found nothing and the write that followed stored the address without it).
 */
export const EMAIL = /^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+\.[^\s@\u0000-\u001f\u007f]+$/
/** TES-509: does a value hold U+0000 anywhere (a string, or an object's keys and values at any depth)? */
export function holdsNul(v: unknown, keysOnly = false, depth = 0): boolean {
  if (typeof v === 'string') return !keysOnly && v.includes('\u0000')
  if (v === null || typeof v !== 'object' || depth > 200) return false
  if (Array.isArray(v)) return v.some((x) => holdsNul(x, keysOnly, depth + 1))
  for (const [k, x] of Object.entries(v)) if (k.includes('\u0000') || holdsNul(x, keysOnly, depth + 1)) return true
  return false
}
