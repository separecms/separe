// TES-1004: which field names a type's documents, for every screen of the Studio. The rule is the server's own
// (src/schema/title.ts, Studio-safe): the editor's title field, else the field preview.select.title names, else the first
// title-like field the type has. lib/preview.ts re-exports these. Relative imports: test/title-rule.test.ts and the pure
// models that import this file run under Node.
import { TITLE_FIELDS, selectedField, titleField, type TitledType } from '../../../src/schema/title.ts'

export { TITLE_FIELDS }

type Titled<F> = Omit<TitledType, 'fields'> & { fields: readonly F[] }

/** The field that names documents of a type, or null when it has none. */
export function titleFieldOf<F extends { name: string; type: string }>(t: Titled<F> | null | undefined): F | null {
  const name = titleField(t ?? undefined)
  return (name && t?.fields.find((f) => f.name === name)) || null
}

/** The title field when a typed title goes in it as it is (a string field): creating and renaming documents in lists. */
export function textTitleFieldOf<F extends { name: string; type: string }>(t: Titled<F> | null | undefined): F | null {
  const f = titleFieldOf(t)
  return f?.type === 'string' ? f : null
}

/**
 * The GROQ-lite expression a list reads a document's title with: preview.select.title as written when it names the title
 * field or is an expression of its own ("coalesce(headline, title)", "_id"), else the title field. A type without one
 * shows its first string field, else the id.
 */
export function titleExprOf<F extends { name: string; type: string }>(t: Titled<F> | null | undefined): string {
  const select = t?.preview?.select?.title
  const sel = typeof select === 'string' ? select.trim() : ''
  const named = selectedField(sel)
  const field = titleFieldOf(t)?.name
  if (sel && (!named || named === field || named.startsWith('_'))) return sel
  const name = field ?? t?.fields.find((f) => f.type === 'string')?.name
  return name ? `separe::locale(${name}, $lang)` : '_id'
}
