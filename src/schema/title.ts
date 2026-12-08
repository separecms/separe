// TES-631: the one way the server names a document: review queues, activity, releases, media usage, translation, the
// calendar, search, views, imports and MCP resources. The type decides the field (its Notion-style editor title, else
// the field preview.select.title names, else the first title-like field it has); a localized value is read in the
// given locale, else its first text. The Studio's counterpart is admin/src/lib/preview.ts.
import type { FieldDef, TypeDef } from './types.ts'
import { editorOptions } from '../editor/expand.ts'
import { isObj } from '../lib/json.ts'
import { IDENT } from '../lib/names.ts'

/** Field names that hold a document's title when its type names none. */
export const TITLE_FIELDS = ['title', 'name', 'label', 'heading', 'headline', 'siteName'] as const

/** The field that names documents of a type, or undefined when it has none. */
export function titleField(t: { fields?: FieldDef[]; preview?: TypeDef['preview']; editor?: TypeDef['editor'] } | undefined): string | undefined {
  if (!t) return undefined
  const fields = Array.isArray(t.fields) ? t.fields : []
  const has = (n: string | null | undefined): n is string => !!n && fields.some((f) => f.name === n)
  const ed = editorOptions(t as TypeDef)?.title
  if (has(ed)) return ed
  const sel = typeof t.preview?.select?.title === 'string' ? t.preview.select.title.trim() : ''
  const named = IDENT.test(sel) ? sel : /^separe::locale\(\s*([a-zA-Z_]\w*)/.exec(sel)?.[1]
  if (has(named)) return named
  return TITLE_FIELDS.find((n) => has(n))
}

/** The text of a value: a string, or a localized object read in `locale`, else its first non-empty text. */
export function localizedText(v: unknown, locale?: string | null): string {
  if (typeof v === 'string') return v
  if (!isObj(v)) return ''
  const own = locale ? v[locale] : undefined
  if (typeof own === 'string' && own.trim()) return own
  const first = Object.values(v).find((x) => typeof x === 'string' && x.trim())
  return typeof first === 'string' ? first : ''
}

/**
 * The title of a document, '' when it has none. With its type: the type's title field (titleField). Without one: the
 * first title-like field of the document with text. `max` cuts it to that many characters.
 */
export function documentTitle(type: TypeDef | undefined | null, doc: Record<string, unknown> | undefined | null, locale?: string | null, o: { max?: number } = {}): string {
  if (!doc) return ''
  let text = ''
  if (type) {
    const f = titleField(type)
    text = f ? localizedText(doc[f], locale).trim() : ''
  } else {
    for (const n of TITLE_FIELDS) { text = localizedText(doc[n], locale).trim(); if (text) break }
  }
  return o.max && text.length > o.max ? text.slice(0, o.max) : text
}
