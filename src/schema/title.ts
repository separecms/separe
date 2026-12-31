// TES-631: the one way the server names a document: review queues, activity, releases, media usage, translation, the
// calendar, search, views, imports and MCP resources. The type decides the field (its Notion-style editor title, else
// the field preview.select.title names, else the first title-like field it has); a localized value is read in the
// given locale, else its first text. TES-1004: Studio-safe (type-options.ts, ../lib/json.ts and ../lib/names.ts only): the
// Studio names documents with these functions too (admin/src/lib/title-field.ts), so the two cannot disagree.
import type { TypeDef } from './types.ts'
import { editorTitle } from './type-options.ts'
import { isObj } from '../lib/json.ts'
import { IDENT } from '../lib/names.ts'

/** Field names that hold a document's title when its type names none. */
export const TITLE_FIELDS = ['title', 'name', 'label', 'heading', 'headline', 'siteName'] as const

/** What titleField reads of a type (as written or expanded; the Studio's types and the route engine's fit too). */
export interface TitledType {
  type?: string; fields?: readonly { name: string; type: string }[]; preview?: { select?: { title?: unknown } }
  editor?: unknown; taxonomy?: unknown; singleton?: unknown
}

/** The field a `preview.select.title` names (`headline`, `separe::locale(headline, $lang)`); undefined for any other expression. */
export function selectedField(select: unknown): string | undefined {
  const sel = typeof select === 'string' ? select.trim() : ''
  return IDENT.test(sel) ? sel : /^separe::locale\(\s*([a-zA-Z_]\w*)/.exec(sel)?.[1]
}

/** The field that names documents of a type, or undefined when it has none. */
export function titleField(t: TitledType | undefined): string | undefined {
  if (!t) return undefined
  const fields = Array.isArray(t.fields) ? t.fields : []
  const has = (n: string | null | undefined): n is string => !!n && fields.some((f) => f.name === n)
  const ed = editorTitle(t)
  if (has(ed)) return ed
  const named = selectedField(t.preview?.select?.title)
  if (has(named)) return named
  return TITLE_FIELDS.find((n) => has(n))
}

/** The text of a value: a string, or a localized object read in `locale` (several: the first with text), else its first non-empty text. */
export function localizedText(v: unknown, locale?: string | null | readonly string[]): string {
  if (typeof v === 'string') return v
  if (!isObj(v)) return ''
  for (const l of typeof locale === 'string' ? [locale] : locale ?? []) {
    const own = v[l]
    if (typeof own === 'string' && own.trim()) return own
  }
  const first = Object.values(v).find((x) => typeof x === 'string' && x.trim())
  return typeof first === 'string' ? first : ''
}

/**
 * The title of a document, '' when it has none. With its type: the type's title field (titleField). Without one: the
 * first title-like field of the document with text. `max` cuts it to that many characters.
 */
export function documentTitle(type: TypeDef | undefined | null, doc: Record<string, unknown> | undefined | null, locale?: string | null | readonly string[], o: { max?: number } = {}): string {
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
